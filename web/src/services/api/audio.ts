import axios from "axios";
import { nanoid } from "nanoid";
import { platformResultPreviews } from "./platform-result-preview";
import { createPlatformTaskObservation, type PlatformTaskObservationOptions } from "./platform-task-observation";
import type { PlatformGenerationResponse } from "./platform";
import { readCanvasGeneratedMedia } from "@/services/canvas-generated-media";
import { platformGenerationProgress, type GenerationProgressObservation } from "./generation-progress";

import i18n from "@/i18n";
import { audioMimeType, normalizeAudioFormatValue, normalizeAudioSpeedValue, normalizeAudioVoiceValue } from "@/lib/audio-generation";
import { dataUrlToFile, readFileAsDataUrl } from "@/lib/image-utils";
import { isQiguangOfficialChannel } from "@/lib/qiguang-relay-preset";
import { scheduleQiguangBalanceRefresh } from "@/stores/use-qiguang-balance-store";
import { uploadMediaFile, type UploadedFile } from "@/services/file-storage";
import { outboundReferenceImageToDataUrl, outboundReferenceImageToFile } from "@/lib/outbound-image-slim";
import { outboundReferenceVideoToFile } from "@/lib/outbound-video-slim";
import { resolveModelChannel, resolveModelRequestConfig, resolveModelScript, resolveModelTemplate, withLocalProxy, type AiConfig, type ModelChannel } from "@/stores/use-config-store";
import { aiApiUrl, aiHeaders as sharedAiHeaders, apiText, delay as wait, readApiErrorMessage, readAxiosErrorAsync, readStatusError as statusMessage } from "./api-client-helpers";
import { runCustomModelTemplate } from "./custom-template-runner";
import { runModelPlugin } from "./model-plugin";
import { assertPlatformRemoteCapability } from "./platform-boundary";
import { audioPlatformParameters, selectAudioModelParameters } from "@/lib/platform-model-parameters";
import { readCanvasOriginal } from "@/services/canvas-original-read";
import type { ReferenceImage } from "@/types/image";
import type { ReferenceAudio, ReferenceVideo } from "@/types/media";
import { prepareReferenceDataUrls } from "./reference-preparation";
import { getCachedQiguangMediaUrl, humanizeUpstreamRelayError, isPublicHttpUrl, uploadQiguangMediaFile } from "./qiguang-media";
import {
    createPlatformGeneration,
    downloadPlatformAudioContent,
    readPlatformAudioTask,
    resolvePlatformModel,
    resolvePlatformModelId,
} from "./platform";
import {
    assertPlatformGenerationIdentity,
    isClosedPlatformUnrecoverableTask,
    platformTaskReviewRequired,
    throwIfPlatformSubmissionUnknown,
    withPlatformGenerationIdentity,
    type PlatformGenerationIdentityOptions,
} from "./platform-generation-request";

type RequestOptions = {
    signal?: AbortSignal;
    taskId?: string;
    images?: ReferenceImage[];
    videos?: ReferenceVideo[];
    audios?: ReferenceAudio[];
    readReferenceAudio?: (audio: ReferenceAudio, signal: AbortSignal) => Promise<Blob | null>;
    onReferencePreparationError?: (error: unknown) => void;
    onPreview?: (url: string, taskId: string) => void;
    onProgress?: (value: GenerationProgressObservation) => void;
} & PlatformGenerationIdentityOptions & PlatformTaskObservationOptions;
function aiHeaders(config: AiConfig) {
    return sharedAiHeaders(config, "application/json", config.model || config.audioModel);
}

export async function requestAudioGeneration(config: AiConfig, prompt: string, options?: RequestOptions): Promise<Blob> {
    assertPlatformRemoteCapability(config, "audio");
    if (config.channelMode === "remote") return requestPlatformAudioGeneration(config, prompt, options);
    const selectedModel = config.model || config.audioModel;
    const requestConfig = resolveModelRequestConfig(config, selectedModel);
    const model = requestConfig.model.trim();
    const format = normalizeAudioFormatValue(config.audioFormat);
    const template = resolveModelTemplate(config, selectedModel);
    if (template) {
        if (!model) throw new Error(apiText("audioModelRequired"));
        if (!requestConfig.baseUrl.trim()) throw new Error(apiText("baseUrlRequired"));
        if (!requestConfig.apiKey.trim()) throw new Error(apiText("apiKeyRequired"));
        const channel = resolveModelChannel(config, selectedModel);
        const res = await runCustomModelTemplate({
            capability: "audio",
            channel,
            modelName: model,
            template,
            vars: { prompt },
            signal: options?.signal,
        });
        if (res.urls[0]) return await audioPluginBlob(res.urls[0], format);
        if (res.base64List[0]) return await audioPluginBlob(res.base64List[0], format);
        throw new Error(apiText("audioGenerationFailed"));
    }
    const script = resolveModelScript(config, selectedModel);
    if (script) {
        if (!model) throw new Error(apiText("audioModelRequired"));
        if (!requestConfig.baseUrl.trim()) throw new Error(apiText("baseUrlRequired"));
        if (!requestConfig.apiKey.trim()) throw new Error(apiText("apiKeyRequired"));
        try {
            const result = await runModelPlugin({
                capability: "audio",
                script,
                config: requestConfig,
                prompt,
                params: { voice: normalizeAudioVoiceValue(config.audioVoice), format, speed: normalizeAudioSpeedValue(config.audioSpeed), instructions: config.audioInstructions.trim() },
                signal: options?.signal,
            });
            return await audioPluginBlob(result, format);
        } catch (error) {
            throw new Error(await readAxiosErrorAsync(error, apiText("audioGenerationFailed")));
        }
    }
    assertAudioConfig(requestConfig, model);
    const channel = resolveModelChannel(config, selectedModel);
    const instructions = config.audioInstructions.trim();
    const isQiguang = isQiguangOfficialChannel(channel, requestConfig.baseUrl);

    try {
        if (shouldUseAudioGenerationsEndpoint(channel, requestConfig.baseUrl, model)) {
            return await requestAudioGenerations(requestConfig, channel, model, prompt, format, instructions, options);
        }

        try {
            const response = await axios.post<Blob>(
                aiApiUrl(requestConfig, "/audio/speech"),
                {
                    model,
                    input: prompt,
                    voice: normalizeAudioVoiceValue(config.audioVoice),
                    response_format: format,
                    speed: Number(normalizeAudioSpeedValue(config.audioSpeed)),
                    ...(instructions ? { instructions } : {}),
                },
                { headers: aiHeaders(requestConfig), responseType: "blob", signal: options?.signal },
            );
            const blob = normalizeBinaryBlob(response.data, audioMimeType(format));
            await assertAudioBlob(blob);
            return blob.type.startsWith("audio/") ? blob : new Blob([blob], { type: audioMimeType(format) });
        } catch (error) {
            throw new Error(await readAxiosErrorAsync(error, apiText("audioGenerationFailed")));
        }
    } finally {
        if (isQiguang) scheduleQiguangBalanceRefresh();
    }
}

const AUDIO_GENERATIONS_MODEL_RE = /(?:^|[-_/])(seed-audio|suno|udio|musicgen|stable-audio|audiogen)/i;
const STANDARD_OPENAI_TTS_MODEL_RE = /^(?:tts-1(?:-hd)?|gpt-4o(?:-[a-z0-9-]+)?-tts)$/i;

function shouldUseAudioGenerationsEndpoint(channel: Partial<ModelChannel> | undefined, baseUrl: string, model: string): boolean {
    if (AUDIO_GENERATIONS_MODEL_RE.test(model)) return true;
    if (isQiguangOfficialChannel(channel, baseUrl) && !STANDARD_OPENAI_TTS_MODEL_RE.test(model)) {
        return true;
    }
    return false;
}

type AudioGenerationPayload = Record<string, unknown> & {
    id?: string;
    task_id?: string;
    status?: string;
    url?: string;
    audio_url?: string;
    result_url?: string;
    b64_json?: string;
    audio_base64?: string;
    fail_reason?: string;
    error_msg?: string;
    metadata?: { url?: string; audio_url?: string; result_url?: string } | null;
    output?: { url?: string; audio_url?: string } | null;
    data?: unknown;
    code?: number | string;
    msg?: string;
    error?: unknown;
};

function unwrapAudioGenerationPayload(raw: AudioGenerationPayload | null | undefined): AudioGenerationPayload {
    if (!raw || typeof raw !== "object") throw new Error(apiText("audioGenerationFailed"));
    if (typeof raw.code === "number" && raw.code !== 0) {
        throw new Error(humanizeUpstreamRelayError(readApiErrorMessage(raw) || apiText("audioGenerationFailed")));
    }
    if (raw.data && typeof raw.data === "object" && !Array.isArray(raw.data)) {
        return raw.data as AudioGenerationPayload;
    }
    return raw;
}

function extractAudioGenerationResultUrl(payload: AudioGenerationPayload): string {
    const dataFirst = Array.isArray(payload.data) ? (payload.data[0] as Record<string, unknown> | undefined) : undefined;
    const candidate = [
        payload.metadata?.url,
        payload.metadata?.audio_url,
        payload.metadata?.result_url,
        payload.audio_url,
        payload.result_url,
        payload.url,
        payload.output?.audio_url,
        payload.output?.url,
        dataFirst?.audio_url,
        dataFirst?.url,
    ].find((item) => typeof item === "string" && item.trim().length > 0);
    return typeof candidate === "string" ? candidate.trim() : "";
}

function extractAudioGenerationBase64(payload: AudioGenerationPayload): string {
    const dataFirst = Array.isArray(payload.data) ? (payload.data[0] as Record<string, unknown> | undefined) : undefined;
    const candidate = [payload.b64_json, payload.audio_base64, dataFirst?.b64_json].find(
        (item) => typeof item === "string" && item.trim().length > 0,
    );
    return typeof candidate === "string" ? candidate.trim() : "";
}

const SEED_AUDIO_MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const SEED_AUDIO_MAX_AUDIO_BYTES = 15 * 1024 * 1024;

function normalizeSeedAudioPromptTags(prompt: string, imageCount: number, videoCount: number, audioCount: number): string {
    if (!prompt || /@\d+/.test(prompt) || !/@(?:图片|图|视频|音频)\d+/.test(prompt)) {
        return prompt;
    }
    return prompt.replace(/@(图片|图|视频|音频)(\d+)/g, (full, kind: string, numStr: string) => {
        const idx = Number(numStr);
        if (!Number.isInteger(idx) || idx <= 0) return full;
        if ((kind === "图" || kind === "图片") && idx <= imageCount) return `@${idx}`;
        if (kind === "视频" && idx <= videoCount) return `@${imageCount + idx}`;
        if (kind === "音频" && idx <= audioCount) return `@${imageCount + videoCount + idx}`;
        return full;
    });
}

async function resolveAudioGenerationReferences(
    requestConfig: AiConfig,
    channel: Partial<ModelChannel> | undefined,
    model: string,
    options?: RequestOptions,
): Promise<{
    references: Array<{ type: "image" | "video" | "audio"; role: "reference"; source: string }>;
    images: string[];
    videos: string[];
    audios: string[];
}> {
    const isQiguang = isQiguangOfficialChannel(channel, requestConfig.baseUrl);
    const isSeedAudio = isQiguang || /seed-audio/i.test(model);
    const images = options?.images || [];
    const videos = options?.videos || [];
    const audios = options?.audios || [];
    const totalRefs = images.length + videos.length + audios.length;
    if (!totalRefs) return { references: [], images: [], videos: [], audios: [] };

    if (isSeedAudio) {
        if (images.length > 1) {
            throw new Error("音频模型最多支持 1 张参考图片，请精简后再试");
        }
        if (images.length > 0 && (videos.length > 0 || audios.length > 0)) {
            throw new Error("音频模型的参考图片不能与参考视频或参考音频同时混用（请只保留图片，或移除图片后再给视频配音/参考音色）");
        }
        if (videos.length > 1) {
            throw new Error("音频模型最多支持 1 段参考视频，请精简后再试");
        }
        if (audios.length > 6) {
            throw new Error("音频模型最多支持 6 段参考音频，请精简后再试");
        }
    }

    let completedRefs = 0;
    const tickRef = () => {
        completedRefs += 1;
        options?.onProgress?.({ stage: "preparing", referenceCompleted: completedRefs, referenceTotal: totalRefs });
    };
    options?.onProgress?.({ stage: "preparing", referenceCompleted: 0, referenceTotal: totalRefs });

    const [imageRefs, videoRefs, audioRefs] = await Promise.all([
        Promise.all(
            images.map(async (image): Promise<{ type: "image"; role: "reference"; source: string }> => {
                options?.signal?.throwIfAborted();
                if (isPublicHttpUrl(image.dataUrl)) {
                    tickRef();
                    return { type: "image", role: "reference", source: image.dataUrl.trim() };
                }
                if (isQiguang) {
                    const cachedUrl = getCachedQiguangMediaUrl(requestConfig, image.storageKey);
                    if (cachedUrl) {
                        tickRef();
                        return { type: "image", role: "reference", source: cachedUrl };
                    }
                    const file = await outboundReferenceImageToFile(image, { signal: options?.signal });
                    options?.signal?.throwIfAborted();
                    if (isSeedAudio && file.size > SEED_AUDIO_MAX_IMAGE_BYTES) {
                        throw new Error(`参考图片「${file.name}」超过音频模型 10 MB 限制，请压缩后再试`);
                    }
                    const url = await uploadQiguangMediaFile(requestConfig, file, file.name || "reference.png", {
                        signal: options?.signal,
                        channel,
                        cacheKey: image.storageKey,
                        skipImageSlim: true,
                    });
                    tickRef();
                    return { type: "image", role: "reference", source: url };
                }
                const dataUrl = await outboundReferenceImageToDataUrl(image, { signal: options?.signal });
                options?.signal?.throwIfAborted();
                tickRef();
                return { type: "image", role: "reference", source: dataUrl };
            }),
        ),
        Promise.all(
            videos.map(async (video): Promise<{ type: "video"; role: "reference"; source: string }> => {
                options?.signal?.throwIfAborted();
                if (isPublicHttpUrl(video.url)) {
                    tickRef();
                    return { type: "video", role: "reference", source: String(video.url).trim() };
                }
                if (isQiguang) {
                    const cachedUrl = getCachedQiguangMediaUrl(requestConfig, video.storageKey);
                    if (cachedUrl) {
                        tickRef();
                        return { type: "video", role: "reference", source: cachedUrl };
                    }
                }
                const file = await outboundReferenceVideoToFile(video, {
                    signal: options?.signal,
                    fallbackErrorMessage: apiText("invalidReferenceVideo"),
                });
                const source = isQiguang
                    ? await uploadQiguangMediaFile(requestConfig, file, file.name, { signal: options?.signal, channel, cacheKey: video.storageKey })
                    : await readFileAsDataUrl(file, { signal: options?.signal });
                tickRef();
                return { type: "video", role: "reference", source };
            }),
        ),
        Promise.all(
            audios.map(async (audio): Promise<{ type: "audio"; role: "reference"; source: string }> => {
                options?.signal?.throwIfAborted();
                if (isPublicHttpUrl(audio.url)) {
                    tickRef();
                    return { type: "audio", role: "reference", source: String(audio.url).trim() };
                }
                if (isQiguang) {
                    const cachedUrl = getCachedQiguangMediaUrl(requestConfig, audio.storageKey);
                    if (cachedUrl) {
                        tickRef();
                        return { type: "audio", role: "reference", source: cachedUrl };
                    }
                }
                let blob = options?.readReferenceAudio
                    ? await options.readReferenceAudio(audio, options.signal ?? new AbortController().signal)
                    : audio.storageKey
                      ? await readCanvasOriginal(audio.storageKey, { kind: "audio", content: audio.url, signal: options?.signal })
                      : null;
                options?.signal?.throwIfAborted();
                if (!blob && audio.url) {
                    const res = await fetch(withLocalProxy(audio.url), { signal: options?.signal });
                    if (res.ok) blob = await res.blob();
                }
                if (!blob?.size) throw new Error("声音样本读取失败");
                if (isSeedAudio && blob.size > SEED_AUDIO_MAX_AUDIO_BYTES) {
                    throw new Error(`参考音频「${audio.name || "声音样本"}」超过音频模型 15 MB 限制，请裁剪或压缩后再试`);
                }
                const file = new File([blob], audio.name || "ref.mp3", { type: audio.type || blob.type || "audio/mpeg" });
                const source = isQiguang
                    ? await uploadQiguangMediaFile(requestConfig, file, file.name, { signal: options?.signal, channel, cacheKey: audio.storageKey })
                    : await readFileAsDataUrl(file, { signal: options?.signal });
                tickRef();
                return { type: "audio", role: "reference", source };
            }),
        ),
    ]);

    return {
        references: [...imageRefs, ...videoRefs, ...audioRefs],
        images: imageRefs.map((r) => r.source),
        videos: videoRefs.map((r) => r.source),
        audios: audioRefs.map((r) => r.source),
    };
}

function normalizeBinaryBlob(data: unknown, fallbackMimeType: string): Blob {
    if (typeof Blob !== "undefined" && data instanceof Blob) return data;
    if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
        return new Blob([data as BlobPart], { type: fallbackMimeType });
    }
    return new Blob([String(data ?? "")], { type: fallbackMimeType });
}

async function downloadGeneratedAudioBlob(url: string, format: string, options?: RequestOptions): Promise<Blob> {
    const response = await fetch(withLocalProxy(url), { signal: options?.signal });
    if (!response.ok) {
        const errText = await response.text().catch(() => "");
        throw new Error(humanizeUpstreamRelayError(readApiErrorMessage(errText)) || statusMessage(response.status, apiText("audioGenerationFailed")));
    }
    const blob = await response.blob();
    await assertAudioBlob(blob);
    const respMime = String(response.headers.get("content-type") || blob.type || "").split(";")[0].trim().toLowerCase();
    if (respMime.startsWith("video/") || /\.(mp4|mov|webm)(\?|#|$)/i.test(url)) {
        const vidMime = respMime.startsWith("video/") ? respMime : "video/mp4";
        return blob.type === vidMime ? blob : new Blob([blob], { type: vidMime });
    }
    return blob.type.startsWith("audio/") ? blob : new Blob([blob], { type: audioMimeType(format) });
}

async function requestAudioGenerations(
    requestConfig: AiConfig,
    channel: Partial<ModelChannel> | undefined,
    model: string,
    prompt: string,
    format: string,
    instructions: string,
    options?: RequestOptions,
): Promise<Blob> {
    const isQiguang = isQiguangOfficialChannel(channel, requestConfig.baseUrl);
    const useSeedAudioArrays = isQiguang || /seed-audio/i.test(model);
    const resolved = await resolveAudioGenerationReferences(requestConfig, channel, model, options);
    options?.signal?.throwIfAborted();
    const rawCombinedPrompt = instructions ? `${prompt.trim()}\n\n${instructions}`.trim() : prompt.trim();
    const combinedPrompt = useSeedAudioArrays
        ? normalizeSeedAudioPromptTags(rawCombinedPrompt, resolved.images.length, resolved.videos.length, resolved.audios.length)
        : rawCombinedPrompt;
    const idempotencyKey = globalThis.crypto?.randomUUID?.() || nanoid();

    const submitPayload: Record<string, unknown> = {
        model,
        prompt: combinedPrompt,
    };
    if (useSeedAudioArrays) {
        if (resolved.images.length) submitPayload.images = resolved.images;
        if (resolved.videos.length) submitPayload.videos = resolved.videos;
        if (resolved.audios.length) submitPayload.audios = resolved.audios;
    } else if (resolved.references.length) {
        submitPayload.references = resolved.references;
    }

    options?.onProgress?.({ stage: "submitting" });
    try {
        const submitRes = await axios.post<AudioGenerationPayload>(
            aiApiUrl(requestConfig, "/audio/generations"),
            submitPayload,
            {
                headers: {
                    ...aiHeaders(requestConfig),
                    "Idempotency-Key": idempotencyKey,
                },
                signal: options?.signal,
            },
        );

        const initial = unwrapAudioGenerationPayload(submitRes.data);
        const immediateB64 = extractAudioGenerationBase64(initial);
        if (immediateB64) {
            return audioPluginBlob(immediateB64, format);
        }
        const immediateUrl = extractAudioGenerationResultUrl(initial);
        if (immediateUrl) {
            return downloadGeneratedAudioBlob(immediateUrl, format, options);
        }

        const taskId = String(initial.id || initial.task_id || "").trim();
        if (!taskId) {
            throw new Error(humanizeUpstreamRelayError(readApiErrorMessage(initial) || apiText("audioGenerationFailed")));
        }
        options?.onProgress?.({ stage: "accepted", taskId });

        let consecutivePollErrors = 0;
        for (let attempt = 0; attempt < 240; attempt += 1) {
            options?.signal?.throwIfAborted();
            await wait(2500, options?.signal);
            let pollRes;
            try {
                pollRes = await axios.get<AudioGenerationPayload>(
                    aiApiUrl(requestConfig, `/audio/generations/${encodeURIComponent(taskId)}`),
                    { headers: aiHeaders(requestConfig), signal: options?.signal },
                );
                consecutivePollErrors = 0;
            } catch (pollErr) {
                if (axios.isCancel(pollErr) || options?.signal?.aborted) throw pollErr;
                const status = axios.isAxiosError(pollErr) ? pollErr.response?.status : undefined;
                if (status === 401 || status === 403 || status === 404) throw pollErr;
                consecutivePollErrors += 1;
                if (consecutivePollErrors >= 4 || attempt >= 239) throw pollErr;
                continue;
            }
            const polled = unwrapAudioGenerationPayload(pollRes.data);
            const url = extractAudioGenerationResultUrl(polled);
            if (url) {
                return downloadGeneratedAudioBlob(url, format, options);
            }
            const b64 = extractAudioGenerationBase64(polled);
            if (b64) {
                return audioPluginBlob(b64, format, options?.signal);
            }
            const status = String(polled.status || "").trim().toLowerCase();
            if (status === "completed" || status === "succeeded" || status === "success") {
                const contentRes = await axios.get<Blob>(
                    aiApiUrl(requestConfig, `/audio/generations/${encodeURIComponent(taskId)}/content`),
                    { headers: aiHeaders(requestConfig), responseType: "blob", signal: options?.signal },
                );
                const contentBlob = normalizeBinaryBlob(contentRes.data, audioMimeType(format));
                await assertAudioBlob(contentBlob);
                if (contentBlob.type.startsWith("video/")) return contentBlob;
                return contentBlob.type.startsWith("audio/") ? contentBlob : new Blob([contentBlob], { type: audioMimeType(format) });
            }
            if (status === "failed" || status === "cancelled" || status === "canceled" || status === "error") {
                const errMsg =
                    readApiErrorMessage(polled.error) ||
                    readApiErrorMessage(polled.error_msg) ||
                    readApiErrorMessage(polled.fail_reason) ||
                    apiText("audioGenerationFailed");
                throw new Error(humanizeUpstreamRelayError(errMsg));
            }
        }
        throw new Error(apiText("audioGenerationFailed"));
    } catch (error) {
        throw new Error(await readAxiosErrorAsync(error, apiText("audioGenerationFailed")));
    }
}

async function requestPlatformAudioGeneration(config: AiConfig, prompt: string, options?: RequestOptions): Promise<Blob> {
    const taskId = await requestPlatformAudioTaskResult(config, prompt, options);
    const blob = await downloadPlatformAudioContent(taskId, options?.signal);
    await assertAudioBlob(blob);
    return blob;
}

/** Canvas platform results already belong to cloud storage; local/plugin results still upload. */
export async function requestCanvasAudioGeneration(config: AiConfig, prompt: string, options: RequestOptions & { cloudProjectId: () => string | undefined }): Promise<UploadedFile & { taskId?: string }> {
    assertPlatformRemoteCapability(config, "audio");
    if (config.channelMode !== "remote") return storeGeneratedAudio(await requestAudioGeneration(config, prompt, options), config.audioFormat, options);
    const taskId = await requestPlatformAudioTaskResult(config, prompt, options);
    const projectId = options.cloudProjectId();
    if (!projectId) throw new Error("画布云端身份尚未就绪，生成任务已保留");
    return { ...await readCanvasGeneratedMedia(projectId, taskId, 0, "audio", options.signal), taskId };
}

async function requestPlatformAudioTaskResult(config: AiConfig, prompt: string, options?: RequestOptions): Promise<string> {
    const selectedModel = (config.model || config.audioModel).trim();
    let taskId = options?.taskId?.trim() || "";
    let task;
    if (taskId) {
        task = await readPlatformAudioTask(taskId, options?.signal);
    } else {
        const [modelId, model] = await Promise.all([
            resolvePlatformModelId(config, selectedModel, "audio"),
            resolvePlatformModel(config, selectedModel, "audio"),
        ]);
        if (!modelId || !model) throw new Error("模型目录不可用，请重新选择模型");
        const view = selectAudioModelParameters(model, config);
        if (!view.isValid) throw new Error(view.invalidReason || "当前音频参数不可用");
        const parameters = audioPlatformParameters(model, config);
        const referenceAudios = view.isCosyVoice && view.voiceAction === "speech_synthesis" && view.voiceSourceMode === "sample"
            ? await prepareAudioSamples(options)
            : [];
        task = await withPlatformGenerationIdentity(options, async (identity) => {
            taskId = identity.requestId;
            options?.onProgress?.({ stage: "submitting" });
            return createPlatformGeneration("audios", { modelId, prompt, referenceAudios, parameters, ...identity }, options?.signal);
        });
    }
    await waitForPlatformAudioTask(taskId, options, task);
    return taskId;
}

async function prepareAudioSamples(options?: RequestOptions) {
    try {
        return await prepareReferenceDataUrls((options?.audios || []).map(audio => ({
            key: audio.storageKey || audio.url,
            read: async (signal: AbortSignal) => {
                let readStage = "source";
                try {
                    const blob = await (options?.readReferenceAudio
                        ? options.readReferenceAudio(audio, signal)
                        : readCanvasOriginal(audio.storageKey, { kind: "audio", content: audio.url, signal }));
                    signal.throwIfAborted();
                    if (!blob?.size) throw Object.assign(new Error("声音样本原件不存在"), { code: "CANVAS_ORIGINAL_MISSING", readStage });
                    readStage = "encoding";
                    return await readFileAsDataUrl(blob, { signal });
                } catch (error) {
                    signal.throwIfAborted();
                    if (error && typeof error === "object" && "code" in error && String(error.code).startsWith("CANVAS_ORIGINAL_")) throw error;
                    throw Object.assign(new Error("声音样本读取失败"), { code: "CANVAS_ORIGINAL_INVALID", readStage });
                }
            },
        })), options?.signal, {
            referenceLabel: "声音样本",
            onProgress: value => options?.onProgress?.({ stage: "preparing", referenceCompleted: value.completed, referenceTotal: value.total, retryingReference: value.retryingIndex }),
        });
    } catch (error) {
        options?.signal?.throwIfAborted();
        // Only this pre-create boundary can state that this attempt did not charge.
        if (error && typeof error === "object" && "code" in error && String(error.code).startsWith("REFERENCE_PREPARATION_") && error instanceof Error) {
            error.message += "，本次未扣积分";
        }
        try { options?.onReferencePreparationError?.(error); } catch { /* Diagnostics cannot replace the preparation failure. */ }
        throw error;
    }
}

/** The same one-shot read feeds history recovery; it never starts a nested poller. */
export async function readAudioGenerationTaskResult(taskId: string, options?: RequestOptions, initial?: PlatformGenerationResponse): Promise<boolean> {
    const task = initial || await readPlatformAudioTask(taskId, options?.signal);
    assertPlatformGenerationIdentity(task, taskId);
    await throwIfPlatformSubmissionUnknown(task, taskId, options);
    options?.signal?.throwIfAborted();
    const review = platformTaskReviewRequired(task, taskId);
    if (review) {
        if (isClosedPlatformUnrecoverableTask(review, taskId)) await options?.onTaskId?.(undefined);
        throw review;
    }
    const preview = platformResultPreviews(task, taskId, "audio")[0];
    if (preview) options?.onPreview?.(preview.url, taskId);
    const status = task.status?.toLowerCase();
    if (status === "failed" || status === "error" || status === "cancelled") {
        await options?.onTaskId?.(undefined);
        throw new Error(typeof task.error === "string" ? task.error : task.error?.message || apiText("audioGenerationFailed"));
    }
    options?.onProgress?.(platformGenerationProgress(task));
    return Boolean(task.data?.some(item => item.url));
}

/** Observe the existing audio task, with the same bounded-wait semantics as images/videos. */
export async function waitForPlatformAudioTask(taskId: string, options?: RequestOptions, initial?: PlatformGenerationResponse) {
    const observation = createPlatformTaskObservation(4 * 60_000, options);
    let task = initial;
    for (;;) {
        options?.signal?.throwIfAborted();
        observation.throwIfExpired(taskId);
        if (await readAudioGenerationTaskResult(taskId, options, task)) return;
        task = undefined;
        observation.throwIfExpired(taskId);
        await wait(Math.min(1200, observation.remainingMs()), options?.signal);
    }
}

async function audioPluginBlob(result: unknown, format: string, signal?: AbortSignal): Promise<Blob> {
    if (result instanceof Blob) return result.type.startsWith("audio/") ? result : new Blob([result], { type: audioMimeType(format) });
    let source = "";
    if (typeof result === "string") source = result;
    else if (result && typeof result === "object") {
        const record = result as Record<string, unknown>;
        source = typeof record.b64_json === "string" ? record.b64_json : typeof record.data === "string" ? record.data : typeof record.url === "string" ? record.url : "";
    }
    if (!source) throw new Error(apiText("scriptNoAudio"));
    const url = source.startsWith("data:") || /^https?:/i.test(source) ? source : `data:${audioMimeType(format)};base64,${source}`;
    const response = await fetch(withLocalProxy(url), { signal });
    if (!response.ok) {
        const errText = await response.text().catch(() => "");
        const parsed = readApiErrorMessage(errText);
        throw new Error(humanizeUpstreamRelayError(parsed) || statusMessage(response.status, apiText("audioGenerationFailed")));
    }
    const blob = await response.blob();
    await assertAudioBlob(blob);
    return blob.type.startsWith("audio/") ? blob : new Blob([blob], { type: audioMimeType(format) });
}

export async function storeGeneratedAudio(blob: Blob, format = "mp3", options?: { signal?: AbortSignal }): Promise<UploadedFile> {
    const isVideo = blob.type.startsWith("video/");
    const media = isVideo || blob.type.startsWith("audio/") ? blob : new Blob([blob], { type: audioMimeType(format) });
    return uploadMediaFile(media, isVideo ? "video" : "audio", {
        signal: options?.signal,
        ...(!isVideo && format === "pcm" ? { trustedRawAudioFormat: "pcm" } : {}),
    });
}

function assertAudioConfig(config: AiConfig, model: string) {
    if (!model) throw new Error(apiText("audioModelRequired"));
    if (!config.baseUrl.trim()) throw new Error(apiText("baseUrlRequired"));
    if (!config.apiKey.trim()) throw new Error(apiText("apiKeyRequired"));
    if (config.apiFormat === "gemini") throw new Error(apiText("geminiAudioUnsupported"));
}

async function assertAudioBlob(blob: Blob) {
    if (!String(blob?.type || "").includes("json")) return;
    let payload: { code?: number; msg?: string; error?: { message?: string } };
    try {
        payload = JSON.parse(await blob.text()) as { code?: number; msg?: string; error?: { message?: string } };
    } catch {
        return;
    }
    if (typeof payload.code === "number" && payload.code !== 0) throw new Error(payload.msg || apiText("audioGenerationFailed"));
    if (payload.error?.message) throw new Error(payload.error.message);
}
