import { platformGenerationProgress } from "./generation-progress";
import { prepareReferenceDataUrls } from "./reference-preparation";
import axios from "axios";
import { platformResultPreviews } from "./platform-result-preview";
import { nanoid } from "nanoid";

import i18n from "@/i18n";
import { dataUrlToFile, readFileAsDataUrl } from "@/lib/image-utils";
import { clampVideoSeconds, computeVideoSize, inferVideoRatio, videoSecondsRangeForModel } from "@/lib/media-size";
import { resolveLocalVideoCapabilities } from "@/lib/local-video-capabilities";
import { isQiguangOfficialChannel } from "@/lib/qiguang-relay-preset";
import { scheduleQiguangBalanceRefresh } from "@/stores/use-qiguang-balance-store";
import { outboundReferenceImageToDataUrl, outboundReferenceImageToFile } from "@/lib/outbound-image-slim";
import { outboundReferenceVideoToFile } from "@/lib/outbound-video-slim";
import { imageToDataUrl } from "@/services/image-storage";
import { humanizeUpstreamRelayError, isPublicHttpUrl, getCachedQiguangMediaUrl, uploadQiguangMediaFile } from "./qiguang-media";
import { getMediaBlob, isMediaFetchAccessError, readMediaMeta, resolveMediaUrl, uploadMediaFile, type UploadedFile } from "@/services/file-storage";
import type { SegmentedDownloadProgress } from "@/services/segmented-media-download";
import { canvasCloudMediaContentPathForStorageKey } from "@/services/canvas-cloud-media-identity";
import { boolConfig, findChannelModel, modelOptionName, resolveModelChannel, resolveModelRequestConfig, resolveModelScript, resolveModelTemplate, withLocalProxy, type AiConfig } from "@/stores/use-config-store";
import { aiApiUrl, aiHeaders as sharedAiHeaders, apiText, delay, geminiBaseUrl as geminiVideoBaseUrl, geminiHeaders as sharedGeminiHeaders, readApiErrorMessage, readAxiosError, readAxiosErrorAsync } from "./api-client-helpers";
import { runCustomModelTemplate } from "./custom-template-runner";
import { runModelPlugin } from "./model-plugin";
import type { ReferenceImage } from "@/types/image";
import type { ReferenceAudio, ReferenceVideo } from "@/types/media";
import { createPlatformGeneration, isPlatformErrorCode, platformVideoContentUrl, readPlatformVideoTask, resolvePlatformModelId } from "./platform";
import { resolvePlatformModel } from "./platform";
import { selectVideoModelParameters, videoPlatformParameters } from "@/lib/platform-model-parameters";
import { assertPlatformGenerationIdentity, isClosedPlatformUnrecoverableTask, isConfirmedPlatformSubmissionUnknownRefund, isConfirmedPlatformTaskFailure, isPlatformSubmissionUnknownRefunded, platformSubmissionUnknownRefundMessage, platformTaskReviewRequired, platformGenerationTiming, throwIfPlatformSubmissionUnknown, withPlatformGenerationIdentity, type PlatformGenerationIdentityOptions } from "./platform-generation-request";
import { createPlatformTaskObservation, isTransientPlatformTaskQueryError, PLATFORM_TASK_READ_TIMEOUT_MS, PLATFORM_VIDEO_OBSERVATION_TIMEOUT_MS, type PlatformTaskObservationOptions } from "./platform-task-observation";

type VideoResponse = {
    id: string;
    status?: string;
    progress?: number | string;
    error?: string | { message?: string };
    error_msg?: string;
    fail_reason?: string;
    url?: string;
    result_url?: string;
    video_url?: string;
    metadata?: { url?: string; video_url?: string; result_url?: string } | null;
    output?: { url?: string; video_url?: string } | null;
    content?: { video_url?: string; url?: string } | null;
};
type ApiVideoResponse = VideoResponse | { code?: number | string; data?: VideoResponse | null; msg?: string; message?: string; error?: string | { message?: string } };
type ApiEnvelope<T> = T | { code?: number | string; data?: T | null; msg?: string; message?: string; error?: string | { message?: string } };
type RequestOptions = { signal?: AbortSignal };
type VideoMediaOptions = RequestOptions & PlatformGenerationIdentityOptions & PlatformTaskObservationOptions & { videos?: ReferenceVideo[]; audios?: ReferenceAudio[]; resolveReferenceVideo?: (video: ReferenceVideo, signal: AbortSignal) => Promise<string>; platformReadTimeoutMs?: number; onReviewResolved?: () => void | Promise<void>; onPreview?: (url: string, taskId: string) => void };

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
const pluginVideoResults = new Map<string, { result: VideoGenerationResult; createdAt: number }>();
const PLUGIN_VIDEO_RESULT_TTL_MS = 30 * 60 * 1000;

function storePluginVideoResult(id: string, result: VideoGenerationResult) {
    const now = Date.now();
    for (const [k, v] of pluginVideoResults.entries()) {
        if (now - v.createdAt > PLUGIN_VIDEO_RESULT_TTL_MS) pluginVideoResults.delete(k);
    }
    pluginVideoResults.set(id, { result, createdAt: now });
}

function aiHeaders(config: AiConfig, contentType?: string) {
    return sharedAiHeaders(config, contentType, config.model || config.videoModel);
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
    const channel = resolveModelChannel(config, task.model);
    const requestConfig = resolveModelRequestConfig(config, task.model);
    const isQiguang = isQiguangOfficialChannel(channel, requestConfig.baseUrl);
    try {
        let consecutivePollErrors = 0;
        for (let attempt = 0; attempt < 360; attempt += 1) {
            if (options?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
            let state: VideoGenerationTaskState;
            try {
                state = await pollVideoGenerationTask(config, task, options);
                consecutivePollErrors = 0;
            } catch (error) {
                if (options?.signal?.aborted || axios.isCancel(error) || (error instanceof DOMException && error.name === "AbortError")) {
                    throw error;
                }
                consecutivePollErrors += 1;
                if (consecutivePollErrors >= 4 || attempt >= 359) throw error;
                await delay(2500 * consecutivePollErrors, options?.signal);
                continue;
            }
            if (state.status === "completed") return state.result;
            if (state.status === "failed") throw videoTaskFailed(state.error, state.needsReview);
            if (attempt === 359) throw new Error(apiText("videoTimeout", { provider: "" }));
            await delay(2500, options?.signal);
        }
        throw new Error(apiText("videoTimeout", { provider: "" }));
    } finally {
        if (isQiguang) scheduleQiguangBalanceRefresh();
    }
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
        const entry = pluginVideoResults.get(task.id);
        if (entry) pluginVideoResults.delete(task.id);
        return entry ? { status: "completed", result: entry.result } : { status: "failed", error: apiText("pluginVideoExpired") };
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
    let completed = 0;
    const total = references.length;
    if (total > 0) options?.onProgress?.({ stage: "preparing", referenceCompleted: 0, referenceTotal: total });
    const refs = await Promise.all(
        references.map(async (image) => {
            const url = await outboundReferenceImageToDataUrl(image, options);
            options?.signal?.throwIfAborted();
            completed += 1;
            options?.onProgress?.({ stage: "preparing", referenceCompleted: completed, referenceTotal: total });
            return url;
        }),
    );
    options?.signal?.throwIfAborted();
    options?.onProgress?.({ stage: "submitting" });
    const channel = resolveModelChannel(fullConfig, model);
    const caps = resolveLocalVideoCapabilities(fullConfig, model);
    const mode = resolveVideoMode(requestConfig.videoMode, refs.length);
    const ratioVal = resolveVideoRatioForRequest(
        requestConfig,
        caps.supportsAdaptiveRatio || (mode === "video_edit" && caps.videoEditLocksAdaptiveRatio),
        mode === "video_edit" && caps.videoEditLocksAdaptiveRatio,
    );
    const resolutionVal = mode === "video_edit" && caps.videoEditLocksAdaptiveResolution
        ? "adaptive"
        : normalizeVideoResolution(requestConfig.vquality);
    const executed = await runCustomModelTemplate({
        capability: "video",
        channel,
        modelName: requestConfig.model,
        template,
        vars: {
            prompt,
            seconds: Number(normalizeVideoSeconds(requestConfig.videoSeconds)) || 5,
            size: normalizeVideoSize(requestConfig.size, requestConfig.vquality) || "1280x720",
            resolution: resolutionVal,
            videoMode: mode,
            ratio: ratioVal,
            aspectRatio: ratioVal,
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
    storePluginVideoResult(id, result);
    return { id, provider: "plugin", model };
}

async function createPluginVideoTask(config: AiConfig, model: string, script: string, prompt: string, references: ReferenceImage[], options?: VideoMediaOptions): Promise<VideoGenerationTask> {
    if (!config.baseUrl.trim()) throw new Error(apiText("baseUrlRequired"));
    if (!config.apiKey.trim()) throw new Error(apiText("apiKeyRequired"));
    const refVideos = options?.videos || [];
    const refAudios = options?.audios || [];
    const totalRefs = references.length + refVideos.length + refAudios.length;
    let completedRefs = 0;
    const tickRef = () => {
        completedRefs += 1;
        options?.onProgress?.({ stage: "preparing", referenceCompleted: completedRefs, referenceTotal: totalRefs });
    };
    if (totalRefs > 0) options?.onProgress?.({ stage: "preparing", referenceCompleted: 0, referenceTotal: totalRefs });
    const [refs, videos, audios] = await Promise.all([
        Promise.all(references.map(async (image) => {
            const url = await outboundReferenceImageToDataUrl(image, options);
            tickRef();
            return url;
        })),
        Promise.all(refVideos.map(async (video) => {
            const file = await outboundReferenceVideoToFile(video, {
                signal: options?.signal,
                fallbackErrorMessage: apiText("invalidReferenceVideo"),
            });
            tickRef();
            return file;
        })),
        Promise.all(refAudios.map(async (audio) => {
            const file = await referenceMediaToFile(audio, "ref.mp3", "invalidReferenceAudio", options);
            tickRef();
            return file;
        })),
    ]);
    options?.signal?.throwIfAborted();
    options?.onProgress?.({ stage: "submitting" });
    const pluginCaps = resolveLocalVideoCapabilities(config, model);
    const pluginMode = resolveVideoMode(config.videoMode, refs.length);
    const pluginRatio = resolveVideoRatioForRequest(
        config,
        pluginCaps.supportsAdaptiveRatio || (pluginMode === "video_edit" && pluginCaps.videoEditLocksAdaptiveRatio),
        pluginMode === "video_edit" && pluginCaps.videoEditLocksAdaptiveRatio,
    );
    const pluginResolution = pluginMode === "video_edit" && pluginCaps.videoEditLocksAdaptiveResolution
        ? "adaptive"
        : normalizeVideoResolution(config.vquality);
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
                resolution: pluginResolution,
                ratio: pluginRatio,
                generateAudio: boolConfig(config.videoGenerateAudio, true),
                audio: boolConfig(config.videoGenerateAudio, true),
                sound: boolConfig(config.videoGenerateAudio, true) ? "on" : "off",
                watermark: boolConfig(config.videoWatermark, false),
                mode: pluginMode,
            },
            signal: options?.signal,
        }),
    );
    const id = nanoid();
    storePluginVideoResult(id, result);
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

export type ImmediateGeneratedVideoPrepared = {
    file: UploadedFile & { error?: string };
    pendingRemoteUrl?: string;
};

function inferVideoMimeTypeFromUrl(url: string): string {
    const clean = String(url || "").split(/[?#]/)[0].toLowerCase();
    if (clean.endsWith(".webm")) return "video/webm";
    if (clean.endsWith(".mov")) return "video/quicktime";
    if (clean.endsWith(".mkv")) return "video/x-matroska";
    return "video/mp4";
}

export async function prepareImmediateGeneratedVideo(
    result: VideoGenerationResult,
    signal?: AbortSignal,
): Promise<ImmediateGeneratedVideoPrepared> {
    if (result.blob || !result.url || !/^https?:\/\//i.test(result.url) || isPlatformVideoContentUrl(result.url)) {
        const file = await storeGeneratedVideo(result, signal);
        return { file };
    }

    const remoteUrl = result.url.trim();
    const probeController = new AbortController();
    const onCallerAbort = () => probeController.abort(signal?.reason);
    if (signal?.aborted) {
        onCallerAbort();
        throw signal.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError");
    }
    signal?.addEventListener("abort", onCallerAbort, { once: true });
    const timer = typeof window !== "undefined"
        ? window.setTimeout(() => probeController.abort(), 4500)
        : undefined;

    let metadata: { width?: number; height?: number; durationMs?: number } = {};
    try {
        metadata = await readMediaMeta(withLocalProxy(remoteUrl), "video", probeController.signal);
    } catch {
        metadata = {};
    } finally {
        if (timer !== undefined && typeof window !== "undefined") window.clearTimeout(timer);
        signal?.removeEventListener("abort", onCallerAbort);
    }

    signal?.throwIfAborted();

    return {
        file: {
            url: remoteUrl,
            storageKey: "",
            bytes: 0,
            mimeType: result.mimeType || inferVideoMimeTypeFromUrl(remoteUrl),
            ...metadata,
            ...(result.error ? { error: result.error } : {}),
        },
        pendingRemoteUrl: remoteUrl,
    };
}

export async function storeGeneratedVideo(
    result: VideoGenerationResult,
    signalOrOptions?: AbortSignal | { signal?: AbortSignal; onProgress?: (progress: SegmentedDownloadProgress) => void },
): Promise<UploadedFile & { error?: string }> {
    const uploadOptions = signalOrOptions instanceof AbortSignal
        ? { signal: signalOrOptions }
        : signalOrOptions;
    if (result.blob) return { ...await uploadMediaFile(result.blob, "video", uploadOptions), error: result.error };
    if (result.url) {
        if (isPlatformVideoContentUrl(result.url)) {
            // Capture the authoritative media facts once at delivery. Playback
            // may load many times, so it must remain a read-only display path.
            const metadata = await readMediaMeta(result.url, "video", uploadOptions?.signal);
            return { url: result.url, storageKey: "", bytes: 0, mimeType: result.mimeType || "video/mp4", ...metadata, error: result.error };
        }
        try {
            const uploaded = await uploadMediaFile(result.url, "video", uploadOptions);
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

export type VideoAudioRequestFields = {
    generate_audio: boolean;
    sound?: "on" | "off";
    audio?: boolean;
    enable_audio?: boolean;
    generateAudio?: boolean;
};

/**
 * Map the unified boolean video audio switch to the exact parameter name(s)
 * expected by each major video model family across relays and direct APIs.
 */
export function resolveVideoAudioRequestFields(modelName: string, generateAudio: boolean): VideoAudioRequestFields {
    const lower = String(modelName || "").trim().toLowerCase();
    const fields: VideoAudioRequestFields = {
        generate_audio: generateAudio,
    };
    if (/(?:^|[-_/\s:])kling/.test(lower)) {
        fields.sound = generateAudio ? "on" : "off";
    }
    if (/(?:^|[-_/\s:])(wan|wanx|happywan)|happywan/.test(lower)) {
        fields.audio = generateAudio;
        fields.enable_audio = generateAudio;
    }
    if (/(?:^|[-_/\s:])vidu/.test(lower)) {
        fields.audio = generateAudio;
    }
    if (/(?:^|[-_/\s:])veo/.test(lower)) {
        fields.generateAudio = generateAudio;
    }
    return fields;
}

function isUnsupportedAudioParamError(error: unknown): boolean {
    if (!axios.isAxiosError(error)) return false;
    const status = error.response?.status;
    if (status !== 400 && status !== 422) return false;
    const raw = typeof error.response?.data === "string"
        ? error.response.data
        : (() => {
              try {
                  return JSON.stringify(error.response?.data || "");
              } catch {
                  return "";
              }
          })();
    const detail = `${raw} ${error.message || ""}`;
    if (!/(generate_audio|generateAudio|enable_audio|\bsound\b|\baudio\b)/i.test(detail)) return false;
    return /(unknown|invalid|unsupported|unexpected|not\s+allowed|additional|unrecognized|extra\s+inputs|cannot\s+find|no\s+such|不允许|不支持|未知)/i.test(detail);
}

function parseUpstreamVideoProgress(raw: unknown): number | undefined {
    if (typeof raw === "number" && Number.isFinite(raw)) {
        if (raw > 0 && raw < 1) return Math.round(raw * 100);
        if (raw >= 0 && raw <= 100) return Math.round(raw);
        return undefined;
    }
    if (typeof raw === "string") {
        const cleaned = raw.trim().replace(/%$/, "");
        if (!cleaned) return undefined;
        const parsed = Number(cleaned);
        if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 100) {
            return Math.round(parsed);
        }
    }
    return undefined;
}

const QIGUANG_NON_FRAME_VIDEO_MODELS = new Set([
    "happywan",
    "happywan-nv",
    "happywan-fixed-nv",
    "seedance2.5-flash-a",
    "seedance2.0-fast-a",
    "seedance2.0-mini-a",
]);
const QIGUANG_VIDEO_EDIT_MODELS = new Set([
    "seedance2.5-a",
    "seedance2.5-flash-a",
    "seedance2.0-a",
    "seedance2.0-fast-a",
    "seedance2.0-mini-a",
]);

async function createOpenAIVideoTask(config: AiConfig, model: string, prompt: string, references: ReferenceImage[], options?: VideoMediaOptions): Promise<VideoGenerationTask> {
    const channel = resolveModelChannel(config, model);
    const rawModelName = findChannelModel(config, model)?.model.name || modelOptionName(model);
    const rawModelLower = rawModelName.trim().toLowerCase();
    const caps = resolveLocalVideoCapabilities(config, model);
    const isQiguang = isQiguangOfficialChannel(channel, config.baseUrl);
    const mode = resolveVideoMode(config.videoMode, references.length);
    const secondsStr = normalizeVideoSeconds(config.videoSeconds, rawModelName);
    const generateAudio = boolConfig(config.videoGenerateAudio, true);
    const audioFields = resolveVideoAudioRequestFields(rawModelName, generateAudio);
    const refVideos = options?.videos || [];
    const refAudios = options?.audios || [];
    const totalRefs = references.length + refVideos.length + refAudios.length;
    let completedRefs = 0;
    const tickRef = () => {
        completedRefs += 1;
        options?.onProgress?.({ stage: "preparing", referenceCompleted: completedRefs, referenceTotal: totalRefs });
    };

    if (isQiguang) {
        const isKling45 = rawModelLower.startsWith("kling-4.5");
        const isQiguangEdit = mode === "video_edit" && QIGUANG_VIDEO_EDIT_MODELS.has(rawModelLower);
        if (isKling45) {
            if (references.length === 1) {
                throw new Error("可灵 4.5 首尾帧模式必须同时提供首帧和尾帧 2 张图片（不支持仅传 1 张图）；若要纯文生视频请移除参考图");
            }
            if (references.length > 2) {
                throw new Error("可灵 4.5 仅支持纯文生视频或首尾帧（最多 2 张图），不支持 3 张及以上参考图");
            }
            if (refVideos.length > 0 || refAudios.length > 0) {
                throw new Error("可灵 4.5 不支持参考视频或参考音频，请断开视频/音频连线后重试");
            }
        }
        if (isQiguangEdit) {
            if (refVideos.length !== 1) {
                throw new Error("视频编辑模式必须且仅连接 1 段参考视频，请检查视频连线后重试");
            }
            if (references.length > 0 || refAudios.length > 0) {
                throw new Error("视频编辑模式仅支持单段参考视频，不能同时混传图片或音频，请先断开多余的图片/音频连线");
            }
        }

        if (totalRefs > 0) options?.onProgress?.({ stage: "preparing", referenceCompleted: 0, referenceTotal: totalRefs });
        const [imageUrls, videoUrls, audioUrls] = await Promise.all([
            Promise.all(
                references.map(async (image) => {
                    if (isPublicHttpUrl(image.dataUrl)) {
                        tickRef();
                        return image.dataUrl.trim();
                    }
                    const cachedUrl = getCachedQiguangMediaUrl(config, image.storageKey);
                    if (cachedUrl) {
                        tickRef();
                        return cachedUrl;
                    }
                    const file = await outboundReferenceImageToFile(image, options);
                    options?.signal?.throwIfAborted();
                    const uploadedUrl = await uploadQiguangMediaFile(config, file, file.name || "reference.png", {
                        signal: options?.signal,
                        channel,
                        cacheKey: image.storageKey,
                        skipImageSlim: true,
                    });
                    tickRef();
                    return uploadedUrl;
                }),
            ),
            Promise.all(
                refVideos.map(async (video) => {
                    if (isPublicHttpUrl(video.url)) {
                        tickRef();
                        return String(video.url).trim();
                    }
                    const cachedUrl = getCachedQiguangMediaUrl(config, video.storageKey);
                    if (cachedUrl) {
                        tickRef();
                        return cachedUrl;
                    }
                    const file = await outboundReferenceVideoToFile(video, {
                        signal: options?.signal,
                        fallbackErrorMessage: apiText("invalidReferenceVideo"),
                    });
                    const uploadedUrl = await uploadQiguangMediaFile(config, file, file.name || "ref.mp4", {
                        signal: options?.signal,
                        channel,
                        cacheKey: video.storageKey,
                    });
                    tickRef();
                    return uploadedUrl;
                }),
            ),
            Promise.all(
                refAudios.map(async (audio) => {
                    if (isPublicHttpUrl(audio.url)) {
                        tickRef();
                        return String(audio.url).trim();
                    }
                    const cachedUrl = getCachedQiguangMediaUrl(config, audio.storageKey);
                    if (cachedUrl) {
                        tickRef();
                        return cachedUrl;
                    }
                    const file = await referenceMediaToFile(audio, "ref.mp3", "invalidReferenceAudio", options);
                    const uploadedUrl = await uploadQiguangMediaFile(config, file, file.name || "ref.mp3", {
                        signal: options?.signal,
                        channel,
                        cacheKey: audio.storageKey,
                    });
                    tickRef();
                    return uploadedUrl;
                }),
            ),
        ]);
        const qiguangRefs: Array<{ type: "image" | "video" | "audio"; role: "first_frame" | "last_frame" | "reference"; source: string }> = [];
        const useFrameRoles = mode === "frames" && !QIGUANG_NON_FRAME_VIDEO_MODELS.has(rawModelLower);
        if (isQiguangEdit) {
            if (videoUrls[0]) qiguangRefs.push({ type: "video", role: "reference", source: videoUrls[0] });
        } else if (useFrameRoles) {
            if (imageUrls[0]) qiguangRefs.push({ type: "image", role: "first_frame", source: imageUrls[0] });
            if (imageUrls[1]) qiguangRefs.push({ type: "image", role: "last_frame", source: imageUrls[1] });
            videoUrls.forEach((source) => qiguangRefs.push({ type: "video", role: "reference", source }));
            audioUrls.forEach((source) => qiguangRefs.push({ type: "audio", role: "reference", source }));
        } else {
            imageUrls.forEach((source) => qiguangRefs.push({ type: "image", role: "reference", source }));
            videoUrls.forEach((source) => qiguangRefs.push({ type: "video", role: "reference", source }));
            audioUrls.forEach((source) => qiguangRefs.push({ type: "audio", role: "reference", source }));
        }

        const rawRatioInput = String(config.videoAspectRatio || config.size || "").trim();
        const allowAdaptive = supportsQiguangAdaptiveRatio(rawModelName) && caps.supportsAdaptiveRatio;
        const forceAdaptiveEditRatio = mode === "video_edit" && caps.videoEditLocksAdaptiveRatio && allowAdaptive;
        const aspectRatio =
            forceAdaptiveEditRatio || ((rawRatioInput === "adaptive" || ((!rawRatioInput || rawRatioInput === "auto") && qiguangRefs.length > 0)) && allowAdaptive)
                ? "adaptive"
                : videoAspectRatio(rawRatioInput === "adaptive" || !rawRatioInput ? "16:9" : rawRatioInput);

        const basePayload: Record<string, unknown> = {
            model: rawModelName,
            prompt,
            seconds: Number(secondsStr),
            resolution: mode === "video_edit" && caps.videoEditLocksAdaptiveResolution ? "adaptive" : resolveQiguangVideoResolution(rawModelName, config.vquality, mode),
            aspect_ratio: aspectRatio,
            ...(isQiguangEdit ? { task_mode: "edit" } : {}),
            ...(qiguangRefs.length ? { references: qiguangRefs } : {}),
        };
        const submitQiguang = async (payload: Record<string, unknown>) => {
            options?.signal?.throwIfAborted();
            options?.onProgress?.({ stage: "submitting" });
            return unwrapVideoResponse((await axios.post<ApiVideoResponse>(aiApiUrl(config, "/videos"), payload, { headers: aiHeaders(config, "application/json"), signal: options?.signal })).data);
        };
        try {
            let created: VideoResponse;
            if (isKling45 || !caps.supportsAudio) {
                created = await submitQiguang(basePayload);
            } else {
                try {
                    created = await submitQiguang({ ...basePayload, ...audioFields });
                } catch (firstError) {
                    if (!isUnsupportedAudioParamError(firstError)) throw firstError;
                    const hasExtraAlias = Object.keys(audioFields).length > 1;
                    if (hasExtraAlias) {
                        try {
                            created = await submitQiguang({ ...basePayload, generate_audio: generateAudio });
                        } catch (secondError) {
                            if (!isUnsupportedAudioParamError(secondError)) throw secondError;
                            created = await submitQiguang(basePayload);
                        }
                    } else {
                        created = await submitQiguang(basePayload);
                    }
                }
            }
            if (!created.id) throw new Error(apiText("noVideoTaskId"));
            options?.onProgress?.({ stage: "accepted", taskId: created.id, taskStatus: created.status });
            scheduleQiguangBalanceRefresh();
            return { id: created.id, provider: "openai", model };
        } catch (error) {
            throw new Error(readAxiosError(error, apiText("videoTaskCreateFailed")));
        }
    }

    if (totalRefs > 0) options?.onProgress?.({ stage: "preparing", referenceCompleted: 0, referenceTotal: totalRefs });
    const [images, videos, audios] = await Promise.all([
        Promise.all(references.map(async (image) => {
            const file = await outboundReferenceImageToFile(image, options);
            tickRef();
            return file;
        })),
        Promise.all(refVideos.map(async (video) => {
            const file = await outboundReferenceVideoToFile(video, {
                signal: options?.signal,
                fallbackErrorMessage: apiText("invalidReferenceVideo"),
            });
            tickRef();
            return file;
        })),
        Promise.all(refAudios.map(async (audio) => {
            const file = await referenceMediaToFile(audio, "ref.mp3", "invalidReferenceAudio", options);
            tickRef();
            return file;
        })),
    ]);
    const buildFormBody = (audioMode: "full" | "standard" | "none") => {
        const body = new FormData();
        body.append("model", rawModelName);
        body.append("prompt", prompt);
        body.append("seconds", secondsStr);
        body.append("size", normalizeVideoSize(config.size, config.vquality) || "1280x720");
        body.append("resolution_name", mode === "video_edit" && caps.videoEditLocksAdaptiveResolution ? "adaptive" : normalizeVideoResolution(config.vquality));
        if (String(config.videoAspectRatio || "").trim() === "adaptive" || (mode === "video_edit" && caps.videoEditLocksAdaptiveRatio)) {
            body.append("aspect_ratio", "adaptive");
        }
        if (audioMode === "full") {
            for (const [key, value] of Object.entries(audioFields)) {
                if (value !== undefined) body.append(key, String(value));
            }
        } else if (audioMode === "standard") {
            body.append("generate_audio", String(generateAudio));
        }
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
        return body;
    };
    const submitForm = async (audioMode: "full" | "standard" | "none") => {
        options?.signal?.throwIfAborted();
        options?.onProgress?.({ stage: "submitting" });
        return unwrapVideoResponse((await axios.post<ApiVideoResponse>(aiApiUrl(config, "/videos"), buildFormBody(audioMode), { headers: aiHeaders(config), signal: options?.signal })).data);
    };
    try {
        let created: VideoResponse;
        try {
            created = await submitForm("full");
        } catch (firstError) {
            if (!isUnsupportedAudioParamError(firstError)) throw firstError;
            if (Object.keys(audioFields).length > 1) {
                try {
                    created = await submitForm("standard");
                } catch (secondError) {
                    if (!isUnsupportedAudioParamError(secondError)) throw secondError;
                    created = await submitForm("none");
                }
            } else {
                created = await submitForm("none");
            }
        }
        if (!created.id) throw new Error(apiText("noVideoTaskId"));
        options?.onProgress?.({ stage: "accepted", taskId: created.id, taskStatus: created.status });
        return { id: created.id, provider: "openai", model };
    } catch (error) {
        throw new Error(readAxiosError(error, apiText("videoTaskCreateFailed")));
    }
}

async function pollOpenAIVideoTask(config: AiConfig, task: VideoGenerationTask, options?: VideoMediaOptions): Promise<VideoGenerationTaskState> {
    try {
        const video = unwrapVideoResponse((await axios.get<ApiVideoResponse>(aiApiUrl(config, `/videos/${task.id}`), { headers: aiHeaders(config), signal: options?.signal })).data);
        const status = String(video.status || "").trim().toLowerCase();
        const parsedProgress = parseUpstreamVideoProgress(video.progress);
        const url = videoResultUrl(video);
        if (url) {
            options?.onProgress?.({ stage: "delivering", taskId: task.id, ...(status ? { taskStatus: status } : {}) });
            return { status: "completed", result: await videoResultFromUrl(url, options) };
        }
        if (status === "completed" || status === "succeeded" || status === "success") {
            options?.onProgress?.({ stage: "delivering", taskId: task.id, taskStatus: status });
            const content = await axios.get<Blob>(aiApiUrl(config, `/videos/${task.id}/content`), { headers: aiHeaders(config), responseType: "blob", signal: options?.signal });
            await assertVideoBlob(content.data);
            return { status: "completed", result: { blob: content.data } };
        }
        if (status === "failed" || status === "cancelled" || status === "canceled" || status === "error") {
            const message = readApiErrorMessage(video.error) || readApiErrorMessage(video.error_msg) || readApiErrorMessage(video.fail_reason) || apiText("videoGenerationFailed");
            return { status: "failed", error: humanizeUpstreamRelayError(message) };
        }
        const isQueued = status === "queued" || status === "pending" || status === "submitted";
        options?.onProgress?.({
            stage: isQueued ? "accepted" : "processing",
            ...(parsedProgress !== undefined ? { progress: parsedProgress } : {}),
            taskId: task.id,
            taskStatus: status || "processing",
        });
        return { status: "pending" };
    } catch (error) {
        throw new Error(await readAxiosErrorAsync(error, apiText("videoTaskQueryFailed")));
    }
}

async function videoResultFromUrl(url: string, options?: RequestOptions): Promise<VideoGenerationResult> {
    const cleanUrl = String(url || "").trim();
    if (/^https?:\/\//i.test(cleanUrl)) {
        return { url: cleanUrl, mimeType: inferVideoMimeTypeFromUrl(cleanUrl) };
    }
    try {
        const response = await axios.get<Blob>(withLocalProxy(cleanUrl), { responseType: "blob", signal: options?.signal });
        await assertVideoBlob(response.data);
        return { blob: response.data };
    } catch (error) {
        if (axios.isCancel(error) || options?.signal?.aborted) throw error;
        return { url: cleanUrl, mimeType: inferVideoMimeTypeFromUrl(cleanUrl) };
    }
}

async function createGeminiVideoTask(config: AiConfig, model: string, prompt: string, references: ReferenceImage[], options?: VideoMediaOptions): Promise<VideoGenerationTask> {
    const refVideos = options?.videos || [];
    const refAudios = options?.audios || [];
    const totalRefs = references.length + refVideos.length + refAudios.length;
    let completedRefs = 0;
    const tickRef = () => {
        completedRefs += 1;
        options?.onProgress?.({ stage: "preparing", referenceCompleted: completedRefs, referenceTotal: totalRefs });
    };
    if (totalRefs > 0) options?.onProgress?.({ stage: "preparing", referenceCompleted: 0, referenceTotal: totalRefs });
    const [images, videos, audios] = await Promise.all([
        Promise.all(references.map(async (image) => {
            const url = await outboundReferenceImageToDataUrl(image, options);
            tickRef();
            return url;
        })),
        Promise.all(refVideos.map(async (video) => {
            const file = await outboundReferenceVideoToFile(video, {
                signal: options?.signal,
                fallbackErrorMessage: apiText("invalidReferenceVideo"),
            });
            tickRef();
            return file;
        })),
        Promise.all(refAudios.map(async (audio) => {
            const file = await referenceMediaToFile(audio, "ref.mp3", "invalidReferenceAudio", options);
            tickRef();
            return file;
        })),
    ]);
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
    const baseParameters = {
        aspectRatio: videoAspectRatio(config.videoAspectRatio && config.videoAspectRatio !== "auto" && config.videoAspectRatio !== "adaptive" ? config.videoAspectRatio : config.size),
        durationSeconds: Number(normalizeVideoSeconds(config.videoSeconds)) || 8,
        resolution: normalizeVideoResolution(config.vquality),
        addWatermark: boolConfig(config.videoWatermark, false),
    };
    const submitGemini = async (includeAudio: boolean) => {
        options?.signal?.throwIfAborted();
        options?.onProgress?.({ stage: "submitting" });
        return unwrapEnvelope((await axios.post<ApiEnvelope<GeminiVideoOperation>>(geminiVideoUrl(config, model, "predictLongRunning"), {
            instances: [instance],
            parameters: includeAudio ? { ...baseParameters, generateAudio: boolConfig(config.videoGenerateAudio, true) } : baseParameters,
        }, { headers: geminiVideoHeaders(config), signal: options?.signal })).data, apiText("noVideoTask"));
    };
    try {
        let created: GeminiVideoOperation;
        try {
            created = await submitGemini(true);
        } catch (firstError) {
            if (!isUnsupportedAudioParamError(firstError)) throw firstError;
            created = await submitGemini(false);
        }
        if (!created.name) throw new Error(apiText("noVideoTaskId"));
        options?.onProgress?.({ stage: "accepted", taskId: created.name });
        return { id: created.name, provider: "gemini", model };
    } catch (error) {
        throw new Error(readAxiosError(error, apiText("videoTaskCreateFailed")));
    }
}

async function pollGeminiVideoTask(config: AiConfig, task: VideoGenerationTask, options?: VideoMediaOptions): Promise<VideoGenerationTaskState> {
    try {
        const state = unwrapEnvelope((await axios.get<ApiEnvelope<GeminiVideoOperation>>(geminiOperationUrl(config, task.id), { headers: geminiVideoHeaders(config), signal: options?.signal })).data, apiText("videoTaskQueryFailed"));
        if (state.error) return { status: "failed", error: readApiErrorMessage(state.error.message) || apiText("videoGenerationFailed") };
        if (!state.done) {
            options?.onProgress?.({ stage: "processing", taskId: task.id, taskStatus: "processing" });
            return { status: "pending" };
        }
        const uri = state.response?.generateVideoResponse?.generatedSamples?.[0]?.video?.uri;
        if (!uri) return { status: "failed", error: apiText("noPlayableVideo") };
        options?.onProgress?.({ stage: "delivering", taskId: task.id, taskStatus: "completed" });
        // Fetch Gemini video bytes directly into a Blob so config.apiKey is NEVER persisted in node metadata or backups.
        try {
            const downloadRes = await axios.get<Blob>(withLocalProxy(uri), {
                headers: geminiVideoHeaders(config),
                responseType: "blob",
                signal: options?.signal,
            });
            await assertVideoBlob(downloadRes.data);
            return { status: "completed", result: { blob: downloadRes.data } };
        } catch (dlError) {
            if (axios.isCancel(dlError) || options?.signal?.aborted) throw dlError;
            const keyUrl = uri.includes("key=") ? uri : `${uri}${uri.includes("?") ? "&" : "?"}key=${encodeURIComponent(config.apiKey)}`;
            const retryRes = await axios.get<Blob>(withLocalProxy(keyUrl), {
                responseType: "blob",
                signal: options?.signal,
            });
            await assertVideoBlob(retryRes.data);
            return { status: "completed", result: { blob: retryRes.data } };
        }
    } catch (error) {
        throw new Error(await readAxiosErrorAsync(error, apiText("videoTaskQueryFailed")));
    }
}

function assertVideoConfig(config: AiConfig, model: string) {
    if (!model) throw new Error(apiText("videoModelRequired"));
    if (!config.baseUrl.trim()) throw new Error(apiText("baseUrlRequired"));
    if (!config.apiKey.trim()) throw new Error(apiText("apiKeyRequired"));
}

function geminiVideoUrl(config: Pick<AiConfig, "baseUrl">, model: string, action: string) {
    return withLocalProxy(`${geminiVideoBaseUrl(config)}/models/${encodeURIComponent(modelOptionName(model).replace(/^models\//, ""))}:${action}`);
}

function geminiOperationUrl(config: Pick<AiConfig, "baseUrl">, name: string) {
    return withLocalProxy(`${geminiVideoBaseUrl(config)}/${name.replace(/^\//, "")}`);
}

function geminiVideoHeaders(config: Pick<AiConfig, "apiKey"> & Partial<AiConfig>) {
    return sharedGeminiHeaders(config, config.model || config.videoModel || "");
}

function videoAspectRatio(size: string) {
    const ratio = inferVideoRatio(size);
    return ratio === "auto" ? "16:9" : ratio;
}

function resolveVideoRatioForRequest(
    config: Pick<AiConfig, "videoAspectRatio" | "size">,
    allowAdaptive: boolean,
    forceAdaptive = false,
): string {
    if (forceAdaptive) return "adaptive";
    const rawRatio = String(config.videoAspectRatio || "").trim();
    const rawSize = String(config.size || "").trim();
    if (allowAdaptive && (rawRatio === "adaptive" || (!rawRatio && rawSize === "auto"))) {
        return "adaptive";
    }
    return videoAspectRatio(rawRatio && rawRatio !== "auto" && rawRatio !== "adaptive" ? rawRatio : rawSize);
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

function normalizeVideoSeconds(value: string, modelName?: string) {
    return clampVideoSeconds(value, videoSecondsRangeForModel(modelName).max);
}

function resolveVideoMode(mode: string | undefined, imageCount: number) {
    if (mode === "video_edit") return "video_edit";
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
    const raw = String(value || "").trim().toLowerCase();
    if (raw === "adaptive") return "adaptive";
    if (raw === "low") return "480p";
    if (raw === "auto" || raw === "high" || raw === "medium") return "720p";
    const stripped = raw.replace(/p$/i, "");
    if (stripped === "4k" || stripped === "2160") return "4k";
    const resolution = stripped || "720";
    return `${resolution}p`;
}

export function resolveQiguangVideoResolution(rawModelName: string, rawQuality: string, videoMode?: string): string {
    const m = String(rawModelName || "").trim().toLowerCase();
    if (m === "kling-4.5-1080") return "1080p";
    if (m === "kling-4.5-480") return "480p";
    const norm = normalizeVideoResolution(rawQuality);
    if (m === "seedance2.5-flash-a" || m === "seedance2.0-fast-a" || m === "seedance2.0-mini-a") {
        if (norm === "1080p" || norm === "4k") return "720p";
    }
    if (videoMode === "video_edit" && (m === "seedance2.5-a" || m === "seedance2.0-a")) {
        if (norm === "1080p" || norm === "4k") return "720p";
    }
    if (m.startsWith("happywan") && norm === "4k") {
        return "1080p";
    }
    return norm;
}

export function supportsQiguangAdaptiveRatio(rawModelName: string): boolean {
    const m = String(rawModelName || "").trim().toLowerCase();
    if (m.startsWith("happywan")) return false;
    if (m === "seedance2.5-flash-a" || m === "seedance2.0-fast-a" || m === "seedance2.0-mini-a") return false;
    return true;
}

function unwrapVideoResponse(payload: ApiVideoResponse): VideoResponse {
    return unwrapEnvelope<VideoResponse>(payload, apiText("noVideoTask"));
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
    const rawData = (payload as { data?: Array<{ url?: string; video_url?: string }> | null }).data;
    const dataFirst = Array.isArray(rawData) ? rawData[0] : undefined;
    return [
        payload.metadata?.url,
        payload.metadata?.video_url,
        payload.metadata?.result_url,
        payload.video_url,
        payload.result_url,
        payload.url,
        payload.output?.video_url,
        payload.output?.url,
        payload.content?.video_url,
        payload.content?.url,
        dataFirst?.video_url,
        dataFirst?.url,
    ].find((url) => typeof url === "string" && (isPublicMediaUrl(url) || /\.(mp4|webm|mov)(\?|#|$)/i.test(url)));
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
