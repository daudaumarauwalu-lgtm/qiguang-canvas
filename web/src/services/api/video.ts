import { platformGenerationProgress } from "./generation-progress";
import { prepareReferenceDataUrls } from "./reference-preparation";
import axios from "axios";
import { platformResultPreviews } from "./platform-result-preview";
import { nanoid } from "nanoid";

import i18n from "@/i18n";
import { dataUrlToFile, readFileAsDataUrl } from "@/lib/image-utils";
import { clampVideoSeconds, computeVideoSize, inferVideoRatio } from "@/lib/media-size";
import { getMediaBlob, isMediaFetchAccessError, readMediaMeta, resolveMediaUrl, uploadMediaFile, type UploadedFile } from "@/services/file-storage";
import { imageToDataUrl } from "@/services/image-storage";
import { canvasCloudMediaContentPathForStorageKey } from "@/services/canvas-cloud-media-identity";
import { boolConfig, buildApiUrl, buildChannelRequestHeaders, findChannelModel, modelOptionName, resolveModelChannel, resolveModelRequestConfig, resolveModelScript, resolveModelTemplate, withLocalProxy, type AiConfig } from "@/stores/use-config-store";
import { runCustomModelTemplate } from "./custom-template-runner";
import { runModelPlugin } from "./model-plugin";
import type { ReferenceImage } from "@/types/image";
import type { ReferenceAudio, ReferenceVideo } from "@/types/media";
import { createPlatformGeneration, isPlatformErrorCode, platformVideoContentUrl, readPlatformVideoTask, resolvePlatformModelId } from "./platform";
import { resolvePlatformModel } from "./platform";
import { selectVideoModelParameters, videoPlatformParameters } from "@/lib/platform-model-parameters";
import { assertPlatformGenerationIdentity, isClosedPlatformUnrecoverableTask, isConfirmedPlatformSubmissionUnknownRefund, isConfirmedPlatformTaskFailure, isPlatformSubmissionUnknownRefunded, platformSubmissionUnknownRefundMessage, platformTaskReviewRequired, platformGenerationTiming, throwIfPlatformSubmissionUnknown, withPlatformGenerationIdentity, type PlatformGenerationIdentityOptions } from "./platform-generation-request";
import { createPlatformTaskObservation, isTransientPlatformTaskQueryError, PLATFORM_TASK_READ_TIMEOUT_MS, PLATFORM_VIDEO_OBSERVATION_TIMEOUT_MS, type PlatformTaskObservationOptions } from "./platform-task-observation";

type VideoResponse = { id: string; status?: string; error?: { message?: string }; url?: string; result_url?: string; video_url?: string; content?: { video_url?: string; url?: string } | null };
type ApiVideoResponse = VideoResponse | { code?: number | string; data?: VideoResponse | null; msg?: string; message?: string; error?: { message?: string } };
type ApiEnvelope<T> = T | { code?: number | string; data?: T | null; msg?: string; message?: string; error?: { message?: string } };
type RequestOptions = { signal?: AbortSignal };
type VideoMediaOptions = RequestOptions & PlatformGenerationIdentityOptions & PlatformTaskObservationOptions & { videos?: ReferenceVideo[]; audios?: ReferenceAudio[]; resolveReferenceVideo?: (video: ReferenceVideo, signal: AbortSignal) => Promise<string>; platformReadTimeoutMs?: number; onReviewResolved?: () => void | Promise<void>; onPreview?: (url: string, taskId: string) => void };
const apiText = (key: string, options?: Record<string, unknown>) => i18n.t(`apiErrors.${key}`, options);

export type VideoGenerationResult = { blob?: Blob; url?: string; mimeType?: string; error?: string };
export type VideoGenerationTask = { id: string; provider: "openai" | "gemini" | "plugin" | "platform"; model: string };
type GeminiInlineData = { bytesBase64Encoded: string; mimeType: string };
type GeminiVideoOperation = {
    name?: string;
    done?: boolean;
    error?: { message?: string };
    response?: { generateVideoResponse?: { generatedSamples?: Array<{ video?: { uri?: string } }> } };
};
export type VideoGenerationTaskState = { status: "pending" } | { status: "completed"; result: VideoGenerationResult } | { status: "failed"; error: string; needsReview?: true };

/** Results for scripted (plugin) video models, which run their own create+poll in one shot at task creation. */
const pluginVideoResults = new Map<string, VideoGenerationResult>();

function aiApiUrl(config: AiConfig, path: string) {
    return buildApiUrl(config.baseUrl, path);
}

function aiHeaders(config: AiConfig, contentType?: string) {
    const channel = resolveModelChannel(config, config.model || config.videoModel);
    return {
        Authorization: `Bearer ${config.apiKey}`,
        ...(contentType ? { "Content-Type": contentType } : {}),
        ...buildChannelRequestHeaders(channel),
    };
}

export async function requestVideoGeneration(config: AiConfig, prompt: string, references: ReferenceImage[] = [], options?: VideoMediaOptions): Promise<VideoGenerationResult> {
    return waitForVideoGenerationTask(config, await createVideoGenerationTask(config, prompt, references, options), options);
}

/** Query the original platform task only; server-owned waiting and saving policy. */
export async function waitForPlatformVideoTask(task: VideoGenerationTask, options?: VideoMediaOptions): Promise<VideoGenerationResult> {
    // The server owns the admitted task's wait policy (including review and
    // archival). A fresh browser session must not reset or shorten it.
    // Explicit observation budgets remain available to bounded callers.
    const observation = createPlatformTaskObservation(Infinity, options);
    let recoveryAttempts = 0;
    let recovering = false;
    try {
        for (;;) {
            options?.signal?.throwIfAborted();
            observation.throwIfExpired(task.id);
            let state: VideoGenerationTaskState;
            try {
                state = await pollPlatformVideoTask(task, {
                    ...options,
                    platformReadTimeoutMs: Math.min(PLATFORM_TASK_READ_TIMEOUT_MS, observation.remainingMs()),
                });
            } catch (error) {
                options?.signal?.throwIfAborted();
                if (!isTransientPlatformTaskQueryError(error) || recoveryAttempts >= 2) throw error;
                if (!recovering) { recovering = true; options?.onQueryRecovery?.(true); }
                const wait = [1000, 3000][recoveryAttempts++];
                await delay(Math.min(wait * (0.9 + Math.random() * 0.2), observation.remainingMs()), options?.signal);
                observation.throwIfExpired(task.id);
                continue;
            }
            if (recovering) { recovering = false; options?.onQueryRecovery?.(false); }
            if (state.status === "completed") return state.result;
            if (state.status === "failed") throw videoTaskFailed(state.error, state.needsReview);
            await delay(Math.min(2500, observation.remainingMs()), options?.signal);
        }
    } finally {
        if (recovering) options?.onQueryRecovery?.(false);
    }
}

export async function waitForVideoGenerationTask(config: AiConfig, task: VideoGenerationTask, options?: VideoMediaOptions): Promise<VideoGenerationResult> {
    if (task.provider === "platform") return waitForPlatformVideoTask(task, options);
    for (let attempt = 0; attempt < 120; attempt += 1) {
        if (options?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
        const state = await pollVideoGenerationTask(config, task, options);
        if (state.status === "completed") return state.result;
        if (state.status === "failed") throw videoTaskFailed(state.error, state.needsReview);
        if (attempt === 119) throw new Error(apiText("videoTimeout", { provider: "" }));
        await delay(2500, options?.signal);
    }
    throw new Error(apiText("videoTimeout", { provider: "" }));
}

export function isVideoTaskFailed(error: unknown) {
    return error instanceof Error && error.name === "VideoTaskFailed";
}

function videoTaskFailed(message: string, needsReview?: true) {
    const error = new Error(message);
    error.name = "VideoTaskFailed";
    return needsReview ? Object.assign(error, { needsReview }) : error;
}

export async function createVideoGenerationTask(config: AiConfig, prompt: string, references: ReferenceImage[] = [], options?: VideoMediaOptions): Promise<VideoGenerationTask> {
    options?.signal?.throwIfAborted();
    const selectedModel = (config.model || config.videoModel).trim();
    const requestConfig = resolveModelRequestConfig(config, selectedModel);
    if (requestConfig.channelMode === "remote") return createPlatformVideoTask(requestConfig, selectedModel, prompt, references, options);
    const template = resolveModelTemplate(config, selectedModel);
    if (template) return createCustomTemplateVideoTask(config, requestConfig, selectedModel, template, prompt, references, options);
    const script = resolveModelScript(config, selectedModel);
    if (script) return createPluginVideoTask(requestConfig, selectedModel, script, prompt, references, options);
    assertVideoConfig(requestConfig, requestConfig.model);
    if (requestConfig.apiFormat === "gemini") return createGeminiVideoTask(requestConfig, selectedModel, prompt, references, options);
    return createOpenAIVideoTask(requestConfig, selectedModel, prompt, references, options);
}

export async function pollVideoGenerationTask(config: AiConfig, task: VideoGenerationTask, options?: VideoMediaOptions): Promise<VideoGenerationTaskState> {
    if (task.provider === "plugin") {
        const result = pluginVideoResults.get(task.id);
        return result ? { status: "completed", result } : { status: "failed", error: apiText("pluginVideoExpired") };
    }
    const requestConfig = resolveModelRequestConfig(config, task.model);
    if (task.provider === "platform") return pollPlatformVideoTask(task, options);
    assertVideoConfig(requestConfig, requestConfig.model);
    if (task.provider === "gemini") return pollGeminiVideoTask(requestConfig, task, options);
    return pollOpenAIVideoTask(requestConfig, task, options);
}

async function createPlatformVideoTask(config: AiConfig, model: string, prompt: string, references: ReferenceImage[], options?: VideoMediaOptions): Promise<VideoGenerationTask> {
    references = references.map(reference => ({ ...reference }));
    const videos = (options?.videos || []).map(video => ({ ...video }));
    const audios = (options?.audios || []).map(audio => ({ ...audio }));
    const modelId = await resolvePlatformModelId(config, model, "video");
    if (!modelId) throw new Error("模型目录不可用，请重新选择模型");
    const platformModel = await resolvePlatformModel(config, model, "video");
    const selectionContext = { hasVideoInput: Boolean(videos.length) };
    const parameterView = selectVideoModelParameters(platformModel ?? undefined, config, selectionContext);
    if (parameterView.hasPublicConfig && !parameterView.isValid) throw new Error(parameterView.invalidReason || "当前视频参数不可用，请重新选择");
    const parameters = platformModel ? videoPlatformParameters(platformModel, config, selectionContext) : {};
    if (references.length || options?.videos?.length || options?.audios?.length) options?.onProgress?.({ stage: "preparing" });
    const encoded = await prepareReferenceDataUrls([
        ...references.map(image => ({ key: image.storageKey, read: (signal: AbortSignal) => imageToDataUrl(image, { signal }) })),
        ...videos.map(video => ({ key: video.storageKey, read: (signal: AbortSignal) => {
            if (!options?.resolveReferenceVideo) throw new Error("参考视频尚未关联到云端原件，请在画布中重新选择后重试；尚未提交生成");
            return options.resolveReferenceVideo(video, signal);
        } })),
        ...audios.map(audio => ({ key: audio.storageKey, read: async (signal: AbortSignal) => readFileAsDataUrl(await referenceMediaToFile(audio, "ref.mp3", "invalidReferenceAudio", { signal }), { signal }) })),
    ], options?.signal);
    const referenceImages = encoded.slice(0, references.length);
    const referenceVideos = encoded.slice(references.length, references.length + videos.length);
    const referenceAudios = encoded.slice(references.length + videos.length);
    options?.signal?.throwIfAborted();
    const observation = createPlatformTaskObservation(PLATFORM_VIDEO_OBSERVATION_TIMEOUT_MS, options);
    let taskId = "";
    const payload = await withPlatformGenerationIdentity(options, async (identity) => {
        options?.signal?.throwIfAborted();
        taskId = identity.requestId;
        observation.throwIfExpired(taskId);
        options?.onProgress?.({ stage: "submitting" });
        return createPlatformGeneration("videos", {
            modelId,
            prompt,
            referenceImages,
            referenceVideos,
            referenceAudios,
            parameters,
            ...identity,
        }, options?.signal, observation.remainingMs());
    });
    assertPlatformGenerationIdentity(payload, taskId);
    await throwIfPlatformSubmissionUnknown(payload, taskId, options);
    options?.onProgress?.(platformGenerationProgress(payload));
    return { id: taskId, provider: "platform", model };
}

async function pollPlatformVideoTask(task: VideoGenerationTask, options?: VideoMediaOptions): Promise<VideoGenerationTaskState> {
    let video;
    try {
        video = await readPlatformVideoTask(task.id, options?.signal, options?.platformReadTimeoutMs);
    } catch (error) {
        if (isConfirmedPlatformSubmissionUnknownRefund(error, task.id)) {
            await options?.onTaskId?.(undefined);
            const closed = Boolean(error && typeof error === "object" && (error as { submissionClosed?: unknown }).submissionClosed === true);
            return { status: "failed", error: platformSubmissionUnknownRefundMessage(error), ...(closed ? {} : { needsReview: true as const }) };
        }
        if (isConfirmedPlatformTaskFailure(error, task.id)) return { status: "failed", error: error instanceof Error ? error.message : typeof (error as { message?: unknown })?.message === "string" ? (error as { message: string }).message : apiText("videoGenerationFailed") };
        if (isPlatformErrorCode(error, "LIGHT_TASK_GONE")) return { status: "failed", error: i18n.t("platformMessages.videoTaskGone") };
        throw error;
    }
    assertPlatformGenerationIdentity(video, task.id);
    if (video.delivery === "review") throw Object.assign(new Error("视频保存失败，自动恢复已停止。"), { taskId: task.id, failureStage: "saving", ...platformGenerationTiming(video) });
    const review = platformTaskReviewRequired(video, task.id);
    if (review) {
        if (isClosedPlatformUnrecoverableTask(review, task.id)) {
            await options?.onTaskId?.(undefined);
            return { status: "failed", error: review.message };
        }
        throw review;
    }
    const status = video.status?.toLowerCase();
    try {
        await throwIfPlatformSubmissionUnknown(video, task.id, options);
    } catch (error) {
        if (isPlatformSubmissionUnknownRefunded(error)) {
            const closed = Boolean(error && typeof error === "object" && (error as { submissionClosed?: unknown }).submissionClosed === true);
            return { status: "failed", error: platformSubmissionUnknownRefundMessage(error), ...(closed ? {} : { needsReview: true as const }) };
        }
        // A successful read of unknown acceptance is not new generation progress.
        if (isPlatformErrorCode(error, "LIGHT_SUBMISSION_UNKNOWN")) Object.assign(error as Error, { needsReview: true });
        throw error;
    }
    await options?.onReviewResolved?.();
    const preview = platformResultPreviews(video, task.id, "video")[0];
    if (preview && !options?.signal?.aborted) options?.onPreview?.(preview.url, task.id);
    options?.onProgress?.(platformGenerationProgress(video));
    const hasResult = video.data?.some((item) => item.url);
    if (!hasResult && (status === "failed" || status === "cancelled" || status === "error")) return { status: "failed", error: readApiErrorMessage(video.error) || apiText("videoGenerationFailed") };
    if (hasResult || status === "completed" || status === "succeeded" || status === "success") {
        return { status: "completed", result: { url: platformVideoPlaybackUrl(task.id), mimeType: "video/mp4", ...(video.error ? { error: readApiErrorMessage(video.error) } : {}) } };
    }
    return { status: "pending" };
}

async function createCustomTemplateVideoTask(
    fullConfig: AiConfig,
    requestConfig: AiConfig,
    model: string,
    template: NonNullable<ReturnType<typeof resolveModelTemplate>>,
    prompt: string,
    references: ReferenceImage[],
    options?: VideoMediaOptions,
): Promise<VideoGenerationTask> {
    if (!requestConfig.baseUrl.trim()) throw new Error(apiText("baseUrlRequired"));
    if (!requestConfig.apiKey.trim()) throw new Error(apiText("apiKeyRequired"));
    const refs = await Promise.all(references.map((image) => imageToDataUrl(image, options)));
    options?.signal?.throwIfAborted();
    const channel = resolveModelChannel(fullConfig, model);
    const executed = await runCustomModelTemplate({
        capability: "video",
        channel,
        modelName: requestConfig.model,
        template,
        vars: {
            prompt,
            seconds: Number(normalizeVideoSeconds(requestConfig.videoSeconds)) || 5,
            size: normalizeVideoSize(requestConfig.size, requestConfig.vquality) || "1280x720",
            resolution: normalizeVideoResolution(requestConfig.vquality),
            ratio: videoAspectRatio(requestConfig.size),
            aspectRatio: videoAspectRatio(requestConfig.size),
            generateAudio: boolConfig(requestConfig.videoGenerateAudio, true),
            watermark: boolConfig(requestConfig.videoWatermark, false),
            images: refs,
            systemPrompt: requestConfig.systemPrompt || "",
        },
        signal: options?.signal,
    });
    const url = executed.urls[0];
    if (!url) throw new Error(apiText("scriptNoVideo"));
    const result = await videoResultFromUrl(url, options);
    const id = nanoid();
    pluginVideoResults.set(id, result);
    return { id, provider: "plugin", model };
}

async function createPluginVideoTask(config: AiConfig, model: string, script: string, prompt: string, references: ReferenceImage[], options?: VideoMediaOptions): Promise<VideoGenerationTask> {
    if (!config.baseUrl.trim()) throw new Error(apiText("baseUrlRequired"));
    if (!config.apiKey.trim()) throw new Error(apiText("apiKeyRequired"));
    const refs = await Promise.all(references.map((image) => imageToDataUrl(image, options)));
    const videos = await Promise.all((options?.videos || []).map((video) => referenceMediaToFile(video, "ref.mp4", "invalidReferenceVideo", options)));
    const audios = await Promise.all((options?.audios || []).map((audio) => referenceMediaToFile(audio, "ref.mp3", "invalidReferenceAudio", options)));
    options?.signal?.throwIfAborted();
    const result = videoPluginResult(
        await runModelPlugin({
            capability: "video",
            script,
            config,
            prompt,
            images: refs,
            videos,
            audios,
            params: {
                seconds: normalizeVideoSeconds(config.videoSeconds),
                size: normalizeVideoSize(config.size, config.vquality),
                resolution: normalizeVideoResolution(config.vquality),
                ratio: videoAspectRatio(config.size),
                generateAudio: boolConfig(config.videoGenerateAudio, true),
                watermark: boolConfig(config.videoWatermark, false),
                mode: resolveVideoMode(config.videoMode, refs.length),
            },
            signal: options?.signal,
        }),
    );
    const id = nanoid();
    pluginVideoResults.set(id, result);
    return { id, provider: "plugin", model };
}

function videoPluginResult(result: unknown): VideoGenerationResult {
    if (result instanceof Blob) return { blob: result };
    if (typeof result === "string") return { url: result, mimeType: "video/mp4" };
    if (result && typeof result === "object") {
        const record = result as Record<string, unknown>;
        if (record.blob instanceof Blob) return { blob: record.blob };
        const url = [record.url, record.video_url, record.result_url].find((value) => typeof value === "string" && value) as string | undefined;
        if (url) return { url, mimeType: "video/mp4" };
    }
    throw new Error(apiText("scriptNoVideo"));
}

export async function storeGeneratedVideo(result: VideoGenerationResult): Promise<UploadedFile & { error?: string }> {
    if (result.blob) return { ...await uploadMediaFile(result.blob, "video"), error: result.error };
    if (result.url) {
        if (isPlatformVideoContentUrl(result.url)) {
            // Capture the authoritative media facts once at delivery. Playback
            // may load many times, so it must remain a read-only display path.
            const metadata = await readMediaMeta(result.url, "video");
            return { url: result.url, storageKey: "", bytes: 0, mimeType: result.mimeType || "video/mp4", ...metadata, error: result.error };
        }
        try {
            const uploaded = await uploadMediaFile(result.url, "video");
            return { ...uploaded, url: uploaded.url || result.url, error: result.error };
        } catch (error) {
            if (!isMediaFetchAccessError(error) || !(await canPlayRemoteVideo(result.url))) throw error;
            return { url: result.url, storageKey: "", bytes: 0, mimeType: result.mimeType || "video/mp4", error: result.error };
        }
    }
    throw new Error(apiText("noPlayableVideo"));
}

function canPlayRemoteVideo(url: string) {
    return new Promise<boolean>((resolve) => {
        if (typeof document === "undefined") return resolve(false);
        let video: HTMLVideoElement | undefined;
        let timer: number | undefined;
        let settled = false;
        const finish = (playable: boolean) => {
            if (settled) return;
            settled = true;
            if (timer !== undefined) window.clearTimeout(timer);
            if (video) {
                video.onloadedmetadata = null;
                video.onerror = null;
                try {
                    video.removeAttribute("src");
                    video.load();
                } catch {
                    // Cleanup failure does not change the playback result already observed.
                }
            }
            resolve(playable);
        };
        try {
            video = document.createElement("video");
            timer = window.setTimeout(() => finish(false), 10_000);
            video.preload = "metadata";
            video.muted = true;
            video.playsInline = true;
            video.onloadedmetadata = () => finish(true);
            video.onerror = () => finish(false);
            video.src = url;
            video.load();
        } catch {
            finish(false);
        }
    });
}

function isPlatformVideoContentUrl(value: string) {
    const pathPattern = /^\/api\/v1\/videos\/[^/?#]+\/content$/u;
    if (pathPattern.test(value)) return true;
    if (typeof window === "undefined") return false;
    try {
        const url = new URL(value);
        return url.origin === window.location.origin && pathPattern.test(url.pathname) && !url.search && !url.hash;
    } catch {
        return false;
    }
}

function platformVideoPlaybackUrl(taskId: string) {
    const path = platformVideoContentUrl(taskId);
    return typeof window === "undefined" ? path : new URL(path, window.location.origin).toString();
}

async function createOpenAIVideoTask(config: AiConfig, model: string, prompt: string, references: ReferenceImage[], options?: VideoMediaOptions): Promise<VideoGenerationTask> {
    const images = await Promise.all(references.map(async (image) => {
        const dataUrl = await imageToDataUrl(image, options);
        options?.signal?.throwIfAborted();
        return dataUrlToFile({ ...image, dataUrl });
    }));
    const videos = await Promise.all((options?.videos || []).map((video) => referenceMediaToFile(video, "ref.mp4", "invalidReferenceVideo", options)));
    const audios = await Promise.all((options?.audios || []).map((audio) => referenceMediaToFile(audio, "ref.mp3", "invalidReferenceAudio", options)));
    const mode = resolveVideoMode(config.videoMode, images.length);
    const body = new FormData();
    body.append("model", findChannelModel(config, model)?.model.name || modelOptionName(model));
    body.append("prompt", prompt);
    body.append("seconds", normalizeVideoSeconds(config.videoSeconds));
    body.append("size", normalizeVideoSize(config.size, config.vquality) || "1280x720");
    body.append("resolution_name", normalizeVideoResolution(config.vquality));
    body.append("generate_audio", String(boolConfig(config.videoGenerateAudio, true)));
    body.append("watermark", String(boolConfig(config.videoWatermark, false)));
    body.append("mode", mode);
    if (mode === "frames") {
        if (images[0]) body.append("first_frame", images[0], "first.png");
        if (images[1]) body.append("last_frame", images[1], "last.png");
    } else {
        images.forEach((file) => body.append("image[]", file, "ref.png"));
    }
    videos.forEach((file) => body.append("video[]", file));
    audios.forEach((file) => body.append("audio[]", file));
    try {
        options?.signal?.throwIfAborted();
        const created = unwrapVideoResponse((await axios.post<ApiVideoResponse>(aiApiUrl(config, "/videos"), body, { headers: aiHeaders(config), signal: options?.signal })).data);
        if (!created.id) throw new Error(apiText("noVideoTaskId"));
        return { id: created.id, provider: "openai", model };
    } catch (error) {
        throw new Error(readAxiosError(error, apiText("videoTaskCreateFailed")));
    }
}

async function pollOpenAIVideoTask(config: AiConfig, task: VideoGenerationTask, options?: RequestOptions): Promise<VideoGenerationTaskState> {
    try {
        const video = unwrapVideoResponse((await axios.get<ApiVideoResponse>(aiApiUrl(config, `/videos/${task.id}`), { headers: aiHeaders(config), signal: options?.signal })).data);
        const url = videoResultUrl(video);
        if (url) return { status: "completed", result: await videoResultFromUrl(url, options) };
        if (video.status === "completed") {
            const content = await axios.get<Blob>(aiApiUrl(config, `/videos/${task.id}/content`), { headers: aiHeaders(config), responseType: "blob", signal: options?.signal });
            await assertVideoBlob(content.data);
            return { status: "completed", result: { blob: content.data } };
        }
        if (video.status === "failed" || video.status === "cancelled") return { status: "failed", error: readApiErrorMessage(video.error?.message) || apiText("videoGenerationFailed") };
        return { status: "pending" };
    } catch (error) {
        throw new Error(readAxiosError(error, apiText("videoTaskQueryFailed")));
    }
}

async function videoResultFromUrl(url: string, options?: RequestOptions): Promise<VideoGenerationResult> {
    try {
        const response = await axios.get<Blob>(withLocalProxy(url), { responseType: "blob", signal: options?.signal });
        await assertVideoBlob(response.data);
        return { blob: response.data };
    } catch (error) {
        if (axios.isCancel(error) || options?.signal?.aborted) throw error;
        return { url, mimeType: "video/mp4" };
    }
}

async function createGeminiVideoTask(config: AiConfig, model: string, prompt: string, references: ReferenceImage[], options?: VideoMediaOptions): Promise<VideoGenerationTask> {
    const images = await Promise.all(references.map((image) => imageToDataUrl(image, options)));
    const videos = await Promise.all((options?.videos || []).map((video) => referenceMediaToFile(video, "ref.mp4", "invalidReferenceVideo", options)));
    const audios = await Promise.all((options?.audios || []).map((audio) => referenceMediaToFile(audio, "ref.mp3", "invalidReferenceAudio", options)));
    const mode = resolveVideoMode(config.videoMode, images.length);
    const instance: Record<string, unknown> = { prompt };
    if (mode === "frames") {
        if (images[0]) instance.image = parseDataUrlInline(images[0]);
        if (images[1]) instance.lastFrame = parseDataUrlInline(images[1]);
    } else {
        instance.referenceImages = images.map((dataUrl) => ({ image: parseDataUrlInline(dataUrl), referenceType: "asset" }));
    }
    if (videos[0]) instance.video = await fileToGeminiInline(videos[0], options);
    if (audios[0]) instance.audio = await fileToGeminiInline(audios[0], options);
    try {
        options?.signal?.throwIfAborted();
        const created = unwrapEnvelope((await axios.post<ApiEnvelope<GeminiVideoOperation>>(geminiVideoUrl(config, model, "predictLongRunning"), {
            instances: [instance],
            parameters: {
                aspectRatio: videoAspectRatio(config.size),
                durationSeconds: Number(normalizeVideoSeconds(config.videoSeconds)) || 8,
                resolution: normalizeVideoResolution(config.vquality),
                generateAudio: boolConfig(config.videoGenerateAudio, true),
                addWatermark: boolConfig(config.videoWatermark, false),
            },
        }, { headers: geminiVideoHeaders(config), signal: options?.signal })).data, apiText("noVideoTask"));
        if (!created.name) throw new Error(apiText("noVideoTaskId"));
        return { id: created.name, provider: "gemini", model };
    } catch (error) {
        throw new Error(readAxiosError(error, apiText("videoTaskCreateFailed")));
    }
}

async function pollGeminiVideoTask(config: AiConfig, task: VideoGenerationTask, options?: RequestOptions): Promise<VideoGenerationTaskState> {
    try {
        const state = unwrapEnvelope((await axios.get<ApiEnvelope<GeminiVideoOperation>>(geminiOperationUrl(config, task.id), { headers: geminiVideoHeaders(config), signal: options?.signal })).data, apiText("videoTaskQueryFailed"));
        if (state.error) return { status: "failed", error: readApiErrorMessage(state.error.message) || apiText("videoGenerationFailed") };
        if (!state.done) return { status: "pending" };
        const uri = state.response?.generateVideoResponse?.generatedSamples?.[0]?.video?.uri;
        if (!uri) return { status: "failed", error: apiText("noPlayableVideo") };
        const url = uri.includes("key=") ? uri : `${uri}${uri.includes("?") ? "&" : "?"}key=${config.apiKey}`;
        return { status: "completed", result: await videoResultFromUrl(url, options) };
    } catch (error) {
        throw new Error(readAxiosError(error, apiText("videoTaskQueryFailed")));
    }
}

function assertVideoConfig(config: AiConfig, model: string) {
    if (!model) throw new Error(apiText("videoModelRequired"));
    if (!config.baseUrl.trim()) throw new Error(apiText("baseUrlRequired"));
    if (!config.apiKey.trim()) throw new Error(apiText("apiKeyRequired"));
}

function geminiVideoBaseUrl(config: Pick<AiConfig, "baseUrl">) {
    const normalizedBaseUrl = config.baseUrl.trim().replace(/\/+$/, "");
    const lowerBaseUrl = normalizedBaseUrl.toLowerCase();
    return lowerBaseUrl.endsWith("/v1") || lowerBaseUrl.endsWith("/v1beta") ? normalizedBaseUrl : `${normalizedBaseUrl}/v1beta`;
}

function geminiVideoUrl(config: Pick<AiConfig, "baseUrl">, model: string, action: string) {
    return withLocalProxy(`${geminiVideoBaseUrl(config)}/models/${encodeURIComponent(modelOptionName(model).replace(/^models\//, ""))}:${action}`);
}

function geminiOperationUrl(config: Pick<AiConfig, "baseUrl">, name: string) {
    return withLocalProxy(`${geminiVideoBaseUrl(config)}/${name.replace(/^\//, "")}`);
}

function geminiVideoHeaders(config: Pick<AiConfig, "apiKey"> & Partial<AiConfig>) {
    const channel = config.channels ? resolveModelChannel(config as AiConfig, config.model || config.videoModel || "") : undefined;
    return { "x-goog-api-key": config.apiKey, "Content-Type": "application/json", ...buildChannelRequestHeaders(channel) };
}

function videoAspectRatio(size: string) {
    const ratio = inferVideoRatio(size);
    return ratio === "auto" ? "16:9" : ratio;
}

function parseDataUrlInline(dataUrl: string, fallbackType = "image/png"): GeminiInlineData {
    const match = dataUrl.match(/^data:([^;]+);base64,(.*)$/);
    return { bytesBase64Encoded: match?.[2] || "", mimeType: match?.[1] || fallbackType };
}

async function fileToGeminiInline(file: File, options?: RequestOptions): Promise<GeminiInlineData> {
    return parseDataUrlInline(await readFileAsDataUrl(file, options), file.type || "application/octet-stream");
}

async function referenceMediaToFile(item: { name: string; type?: string; url?: string; storageKey?: string }, fallbackName: string, errorKey: "invalidReferenceVideo" | "invalidReferenceAudio", options?: RequestOptions) {
    options?.signal?.throwIfAborted();
    let blob = item.storageKey ? await getMediaBlob(item.storageKey) : null;
    options?.signal?.throwIfAborted();
    if (!blob) {
        const fallback = item.url || canvasCloudMediaContentPathForStorageKey(item.storageKey) || "";
        const url = item.storageKey ? await resolveMediaUrl(item.storageKey, fallback) : fallback;
        options?.signal?.throwIfAborted();
        if (!url) throw new Error(apiText(errorKey));
        try {
            const response = await fetch(url, { signal: options?.signal });
            if (!response.ok) throw new Error(apiText(errorKey));
            blob = await response.blob();
        } catch (error) {
            if (error instanceof DOMException && error.name === "AbortError") throw error;
            throw new Error(apiText(errorKey));
        }
    }
    options?.signal?.throwIfAborted();
    if (!blob.size) throw new Error(apiText(errorKey));
    return new File([blob], item.name || fallbackName, { type: item.type || blob.type || "application/octet-stream" });
}

function normalizeVideoSeconds(value: string) {
    return clampVideoSeconds(value);
}

function resolveVideoMode(mode: string | undefined, imageCount: number) {
    if (mode === "reference" || imageCount > 2) return "reference";
    return "frames";
}

function normalizeVideoSize(value: string, resolution?: string) {
    if (value === "auto") return null;
    if (/^\d+x\d+$/.test(value || "")) return value;
    const ratio = inferVideoRatio(value || "16:9");
    if (ratio === "auto") return null;
    return computeVideoSize(resolution || "720", ratio);
}

function normalizeVideoResolution(value: string) {
    if (value === "low") return "480p";
    if (value === "auto" || value === "high" || value === "medium") return "720p";
    const resolution = value.replace(/p$/i, "") || "720";
    return `${resolution}p`;
}

function unwrapVideoResponse(payload: ApiVideoResponse) {
    return unwrapEnvelope(payload, apiText("noVideoTask"));
}

function unwrapEnvelope<T>(payload: ApiEnvelope<T>, emptyMessage: string): T {
    if (!payload) throw new Error(emptyMessage);
    if (typeof payload === "object" && "code" in payload && payload.code !== undefined) {
        if (payload.code !== 0 && payload.code !== "0") throw new Error(readApiErrorMessage(payload) || apiText("requestFailed"));
        if (!payload.data) throw new Error(emptyMessage);
        return payload.data;
    }
    return payload as T;
}

function videoResultUrl(payload: VideoResponse) {
    return [payload.video_url, payload.result_url, payload.url, payload.content?.video_url, payload.content?.url].find((url) => typeof url === "string" && (isPublicMediaUrl(url) || /\.mp4(\?|#|$)/i.test(url)));
}

function readApiErrorMessage(value: unknown): string {
    if (!value) return "";
    if (typeof value === "string") {
        try {
            const parsed = JSON.parse(value);
            const inner = readApiErrorMessage(parsed) || value;
            if (inner === value && typeof parsed === "object" && Object.keys(parsed).length === 0) return "";
            return inner;
        } catch {
            if (/<[a-z][\s\S]*>/i.test(value)) return apiText("htmlError", { preview: `${value.slice(0, 80)}...` });
            return value;
        }
    }
    if (typeof value !== "object") return "";
    const payload = value as { msg?: unknown; message?: unknown; error?: unknown; detail?: unknown };
    // error may be a string or an object containing a message.
    const errorMsg =
        typeof payload.error === "string"
            ? payload.error
            : (payload.error as { message?: unknown })?.message;
    return (
        readApiErrorMessage(payload.msg) ||
        readApiErrorMessage(payload.message) ||
        readApiErrorMessage(errorMsg) ||
        readApiErrorMessage(payload.detail) ||
        ""
    );
}

function readAxiosError(error: unknown, fallback: string) {
    if (axios.isCancel(error)) return apiText("requestCanceled");
    if (axios.isAxiosError<{ error?: { message?: string }; msg?: string; message?: string; code?: number | string }>(error)) {
        if (!error.response && error.code === "ERR_NETWORK") return apiText("requestFailed");
        const responseData = error.response?.data;
        return readApiErrorMessage(responseData) || statusMessage(error.response?.status, fallback);
    }
    if (error instanceof DOMException && error.name === "AbortError") return apiText("requestCanceled");
    return error instanceof Error ? readApiErrorMessage(error.message) || error.message : fallback;
}

function statusMessage(status: number | undefined, fallback: string) {
    if (status === 401 || status === 403) return apiText("authenticationFailed");
    if (status === 429) return apiText("rateLimited");
    return status ? `${fallback}（${status}）` : fallback;
}

async function assertVideoBlob(blob: Blob) {
    if (!blob.type.includes("json")) return;
    let payload: { code?: number; msg?: string; error?: { message?: string } };
    try {
        payload = JSON.parse(await blob.text()) as { code?: number; msg?: string; error?: { message?: string } };
    } catch {
        return;
    }
    if (typeof payload.code === "number" && payload.code !== 0) throw new Error(readApiErrorMessage(payload) || apiText("videoDownloadFailed"));
    if (payload.error?.message) throw new Error(readApiErrorMessage(payload.error.message) || payload.error.message);
}

function isPublicMediaUrl(value: string) {
    return /^https?:\/\//i.test(value || "");
}

function delay(ms: number, signal?: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
        if (signal?.aborted) {
            reject(new DOMException("Aborted", "AbortError"));
            return;
        }
        const timer = setTimeout(resolve, ms);
        signal?.addEventListener(
            "abort",
            () => {
                clearTimeout(timer);
                reject(new DOMException("Aborted", "AbortError"));
            },
            { once: true },
        );
    });
}
