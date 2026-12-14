import axios from "axios";
import { platformResultPreviews } from "./platform-result-preview";
import { createPlatformTaskObservation, type PlatformTaskObservationOptions } from "./platform-task-observation";
import type { PlatformGenerationResponse } from "./platform";
import { readCanvasGeneratedMedia } from "@/services/canvas-generated-media";
import { platformGenerationProgress, type GenerationProgressObservation } from "./generation-progress";

import i18n from "@/i18n";
import { audioMimeType, normalizeAudioFormatValue, normalizeAudioSpeedValue, normalizeAudioVoiceValue } from "@/lib/audio-generation";
import { uploadMediaFile, type UploadedFile } from "@/services/file-storage";
import { buildApiUrl, buildChannelRequestHeaders, resolveModelChannel, resolveModelRequestConfig, resolveModelScript, resolveModelTemplate, withLocalProxy, type AiConfig } from "@/stores/use-config-store";
import { runCustomModelTemplate } from "./custom-template-runner";
import { runModelPlugin } from "./model-plugin";
import { assertPlatformRemoteCapability } from "./platform-boundary";
import { audioPlatformParameters, selectAudioModelParameters } from "@/lib/platform-model-parameters";
import { readCanvasOriginal } from "@/services/canvas-original-read";
import { readFileAsDataUrl } from "@/lib/image-utils";
import type { ReferenceAudio } from "@/types/media";
import { prepareReferenceDataUrls } from "./reference-preparation";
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
    audios?: ReferenceAudio[];
    readReferenceAudio?: (audio: ReferenceAudio, signal: AbortSignal) => Promise<Blob | null>;
    onReferencePreparationError?: (error: unknown) => void;
    onPreview?: (url: string, taskId: string) => void;
    onProgress?: (value: GenerationProgressObservation) => void;
} & PlatformGenerationIdentityOptions & PlatformTaskObservationOptions;
const apiText = (key: string, options?: Record<string, unknown>) => i18n.t(`apiErrors.${key}`, options);

function aiApiUrl(config: AiConfig, path: string) {
    return buildApiUrl(config.baseUrl, path);
}

function aiHeaders(config: AiConfig) {
    const channel = resolveModelChannel(config, config.model || config.audioModel);
    return {
        Authorization: `Bearer ${config.apiKey}`,
        "Content-Type": "application/json",
        ...buildChannelRequestHeaders(channel),
    };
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
            throw new Error(readAxiosError(error, apiText("audioGenerationFailed")));
        }
    }
    assertAudioConfig(requestConfig, model);
    const instructions = config.audioInstructions.trim();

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
        await assertAudioBlob(response.data);
        return response.data.type.startsWith("audio/") ? response.data : new Blob([response.data], { type: audioMimeType(format) });
    } catch (error) {
        throw new Error(readAxiosError(error, apiText("audioGenerationFailed")));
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

function wait(milliseconds: number, signal?: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
        const onAbort = () => {
            clearTimeout(timer);
            reject(new DOMException("Aborted", "AbortError"));
        };
        const timer = setTimeout(() => {
            signal?.removeEventListener("abort", onAbort);
            resolve();
        }, milliseconds);
        signal?.addEventListener("abort", onAbort, { once: true });
    });
}

async function audioPluginBlob(result: unknown, format: string): Promise<Blob> {
    if (result instanceof Blob) return result.type.startsWith("audio/") ? result : new Blob([result], { type: audioMimeType(format) });
    let source = "";
    if (typeof result === "string") source = result;
    else if (result && typeof result === "object") {
        const record = result as Record<string, unknown>;
        source = typeof record.b64_json === "string" ? record.b64_json : typeof record.data === "string" ? record.data : typeof record.url === "string" ? record.url : "";
    }
    if (!source) throw new Error(apiText("scriptNoAudio"));
    const url = source.startsWith("data:") || /^https?:/i.test(source) ? source : `data:${audioMimeType(format)};base64,${source}`;
    const blob = await (await fetch(withLocalProxy(url))).blob();
    return blob.type.startsWith("audio/") ? blob : new Blob([blob], { type: audioMimeType(format) });
}

export async function storeGeneratedAudio(blob: Blob, format = "mp3", options?: { signal?: AbortSignal }): Promise<UploadedFile> {
    const audio = blob.type.startsWith("audio/") ? blob : new Blob([blob], { type: audioMimeType(format) });
    return uploadMediaFile(audio, "audio", {
        signal: options?.signal,
        ...(format === "pcm" ? { trustedRawAudioFormat: "pcm" } : {}),
    });
}

function assertAudioConfig(config: AiConfig, model: string) {
    if (!model) throw new Error(apiText("audioModelRequired"));
    if (!config.baseUrl.trim()) throw new Error(apiText("baseUrlRequired"));
    if (!config.apiKey.trim()) throw new Error(apiText("apiKeyRequired"));
    if (config.apiFormat === "gemini") throw new Error(apiText("geminiAudioUnsupported"));
}

async function assertAudioBlob(blob: Blob) {
    if (!blob.type.includes("json")) return;
    let payload: { code?: number; msg?: string; error?: { message?: string } };
    try {
        payload = JSON.parse(await blob.text()) as { code?: number; msg?: string; error?: { message?: string } };
    } catch {
        return;
    }
    if (typeof payload.code === "number" && payload.code !== 0) throw new Error(payload.msg || apiText("audioGenerationFailed"));
    if (payload.error?.message) throw new Error(payload.error.message);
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
    if (axios.isAxiosError(error)) {
        if (!error.response && error.code === "ERR_NETWORK") return apiText("requestFailed");
        const responseData = error.response?.data;
        const apiMsg = readApiErrorMessage(responseData);
        if (apiMsg) return apiMsg;
        const statusMsg = statusMessage(error.response?.status, fallback);
        if (statusMsg) return statusMsg;
        return error.message || fallback;
    }
    if (error instanceof DOMException && error.name === "AbortError") return apiText("requestCanceled");
    return error instanceof Error ? readApiErrorMessage(error.message) || error.message : fallback;
}

function statusMessage(status: number | undefined, fallback: string) {
    if (status === 401 || status === 403) return apiText("authenticationFailed");
    if (status === 429) return apiText("rateLimited");
    if (status === 404) return apiText("notFound");
    if (status === 502) return apiText("badGateway");
    if (status === 503) return apiText("serviceBusy");
    return status ? apiText("httpFailed", { status }) : fallback;
}
