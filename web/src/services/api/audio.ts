import axios from "axios";
import { nanoid } from "nanoid";
import type { GenerationProgressObservation } from "./generation-progress";

import { audioMimeType, normalizeAudioFormatValue, normalizeAudioSpeedValue, normalizeAudioVoiceValue } from "@/lib/audio-generation";
import { readFileAsDataUrl } from "@/lib/image-utils";
import { isQiguangOfficialChannel } from "@/lib/qiguang-relay-preset";
import { scheduleQiguangBalanceRefresh } from "@/stores/use-qiguang-balance-store";
import { readMediaMeta, uploadMediaFile, type UploadedFile } from "@/services/file-storage";
import { outboundReferenceImageToDataUrl, outboundReferenceImageToFile } from "@/lib/outbound-image-slim";
import { outboundReferenceVideoToFile } from "@/lib/outbound-video-slim";
import { resolveModelChannel, resolveModelRequestConfig, resolveModelScript, resolveModelTemplate, withLocalProxy, type AiConfig, type ModelChannel } from "@/stores/use-config-store";
import { aiApiUrl, aiHeaders as sharedAiHeaders, apiText, delay as wait, readApiErrorMessage, readAxiosErrorAsync, readStatusError as statusMessage } from "./api-client-helpers";
import { runCustomModelTemplate } from "./custom-template-runner";
import { runModelPlugin } from "./model-plugin";
import { readCanvasOriginal } from "@/services/canvas-original-read";
import type { ReferenceImage } from "@/types/image";
import type { ReferenceAudio, ReferenceVideo } from "@/types/media";
import { humanizeUpstreamRelayError, isPublicHttpUrl, resolveQiguangReferenceUrl } from "./qiguang-media";

type RequestOptions = {
    signal?: AbortSignal;
    images?: ReferenceImage[];
    videos?: ReferenceVideo[];
    audios?: ReferenceAudio[];
    readReferenceAudio?: (audio: ReferenceAudio, signal: AbortSignal) => Promise<Blob | null>;
    onPreview?: (url: string, taskId: string) => void;
    onProgress?: (value: GenerationProgressObservation) => void;
};
function aiHeaders(config: AiConfig) {
    return sharedAiHeaders(config, "application/json", config.model || config.audioModel);
}

export async function requestAudioGeneration(config: AiConfig, prompt: string, options?: RequestOptions): Promise<Blob> {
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
                if (isQiguang) {
                    const url = await resolveQiguangReferenceUrl({
                        config: requestConfig,
                        publicUrl: image.dataUrl,
                        cacheKey: image.storageKey,
                        channel,
                        signal: options?.signal,
                        defaultFileName: "reference.png",
                        skipImageSlim: true,
                        prepareFile: async () => {
                            const file = await outboundReferenceImageToFile(image, { signal: options?.signal });
                            if (isSeedAudio && file.size > SEED_AUDIO_MAX_IMAGE_BYTES) {
                                throw new Error(`参考图片「${file.name}」超过音频模型 10 MB 限制，请压缩后再试`);
                            }
                            return file;
                        },
                    });
                    tickRef();
                    return { type: "image", role: "reference", source: url };
                }
                if (isPublicHttpUrl(image.dataUrl)) {
                    tickRef();
                    return { type: "image", role: "reference", source: image.dataUrl.trim() };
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
                if (isQiguang) {
                    const source = await resolveQiguangReferenceUrl({
                        config: requestConfig,
                        publicUrl: video.url,
                        cacheKey: video.storageKey,
                        channel,
                        signal: options?.signal,
                        defaultFileName: "ref.mp4",
                        prepareFile: () =>
                            outboundReferenceVideoToFile(video, {
                                signal: options?.signal,
                                fallbackErrorMessage: apiText("invalidReferenceVideo"),
                            }),
                    });
                    tickRef();
                    return { type: "video", role: "reference", source };
                }
                if (isPublicHttpUrl(video.url)) {
                    tickRef();
                    return { type: "video", role: "reference", source: String(video.url).trim() };
                }
                const file = await outboundReferenceVideoToFile(video, {
                    signal: options?.signal,
                    fallbackErrorMessage: apiText("invalidReferenceVideo"),
                });
                const source = await readFileAsDataUrl(file, { signal: options?.signal });
                tickRef();
                return { type: "video", role: "reference", source };
            }),
        ),
        Promise.all(
            audios.map(async (audio): Promise<{ type: "audio"; role: "reference"; source: string }> => {
                options?.signal?.throwIfAborted();
                const prepareAudioFile = async () => {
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
                    return new File([blob], audio.name || "ref.mp3", { type: audio.type || blob.type || "audio/mpeg" });
                };
                if (isQiguang) {
                    const source = await resolveQiguangReferenceUrl({
                        config: requestConfig,
                        publicUrl: audio.url,
                        cacheKey: audio.storageKey,
                        channel,
                        signal: options?.signal,
                        defaultFileName: "ref.mp3",
                        prepareFile: prepareAudioFile,
                    });
                    tickRef();
                    return { type: "audio", role: "reference", source };
                }
                if (isPublicHttpUrl(audio.url)) {
                    tickRef();
                    return { type: "audio", role: "reference", source: String(audio.url).trim() };
                }
                const file = await prepareAudioFile();
                const source = await readFileAsDataUrl(file, { signal: options?.signal });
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

async function requestAudioGenerationsResult(
    requestConfig: AiConfig,
    channel: Partial<ModelChannel> | undefined,
    model: string,
    prompt: string,
    format: string,
    instructions: string,
    options?: RequestOptions,
): Promise<{ blob?: Blob; remoteUrl?: string }> {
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
            return { blob: await audioPluginBlob(immediateB64, format) };
        }
        const immediateUrl = extractAudioGenerationResultUrl(initial);
        if (immediateUrl) {
            return /^https?:\/\//i.test(immediateUrl)
                ? { remoteUrl: immediateUrl }
                : { blob: await downloadGeneratedAudioBlob(immediateUrl, format, options) };
        }

        const taskId = String(initial.id || initial.task_id || "").trim();
        if (!taskId) {
            throw new Error(humanizeUpstreamRelayError(readApiErrorMessage(initial) || apiText("audioGenerationFailed")));
        }
        options?.onProgress?.({ stage: "accepted", taskId });

        const maxWaitMs = isQiguang ? 7_320_000 : 3_600_000;
        const startedAt = Date.now();
        const deadline = startedAt + maxWaitMs;
        const audioPollDelayMs = (elapsedMs: number) => {
            if (elapsedMs < 2 * 60_000) return 3000;
            if (elapsedMs < 10 * 60_000) return 6000;
            return 12_000;
        };
        let consecutivePollErrors = 0;
        while (Date.now() < deadline) {
            options?.signal?.throwIfAborted();
            await wait(audioPollDelayMs(Date.now() - startedAt), options?.signal);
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
                if (consecutivePollErrors >= 12 || Date.now() >= deadline) throw pollErr;
                await wait(Math.min(30_000, 3_000 * consecutivePollErrors), options?.signal);
                continue;
            }
            const polled = unwrapAudioGenerationPayload(pollRes.data);
            const url = extractAudioGenerationResultUrl(polled);
            if (url) {
                return /^https?:\/\//i.test(url)
                    ? { remoteUrl: url }
                    : { blob: await downloadGeneratedAudioBlob(url, format, options) };
            }
            const b64 = extractAudioGenerationBase64(polled);
            if (b64) {
                return { blob: await audioPluginBlob(b64, format, options?.signal) };
            }
            const status = String(polled.status || "").trim().toLowerCase();
            if (status === "completed" || status === "succeeded" || status === "success") {
                const contentRes = await axios.get<Blob>(
                    aiApiUrl(requestConfig, `/audio/generations/${encodeURIComponent(taskId)}/content`),
                    { headers: aiHeaders(requestConfig), responseType: "blob", signal: options?.signal },
                );
                const contentBlob = normalizeBinaryBlob(contentRes.data, audioMimeType(format));
                await assertAudioBlob(contentBlob);
                if (contentBlob.type.startsWith("video/")) return { blob: contentBlob };
                return { blob: contentBlob.type.startsWith("audio/") ? contentBlob : new Blob([contentBlob], { type: audioMimeType(format) }) };
            }
            if (status === "failed" || status === "cancelled" || status === "canceled" || status === "error") {
                const errMsg =
                    readApiErrorMessage(polled.error) ||
                    readApiErrorMessage(polled.error_msg) ||
                    readApiErrorMessage(polled.fail_reason) ||
                    apiText("audioGenerationFailed");
                throw new Error(humanizeUpstreamRelayError(errMsg));
            }
            options?.onProgress?.({ stage: "processing", taskId, taskStatus: status || "processing" });
        }
        throw new Error(isQiguang ? "音频生成超过2小时未完成，中转站会自动退费，请稍后刷新查看" : "音频生成超时，请稍后重试");
    } catch (error) {
        throw new Error(await readAxiosErrorAsync(error, apiText("audioGenerationFailed")));
    }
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
    const out = await requestAudioGenerationsResult(requestConfig, channel, model, prompt, format, instructions, options);
    if (out.blob) return out.blob;
    if (out.remoteUrl) return downloadGeneratedAudioBlob(out.remoteUrl, format, options);
    throw new Error(apiText("audioGenerationFailed"));
}

function extractPluginAudioRemoteUrl(result: unknown): string {
    if (typeof result === "string" && /^https?:\/\//i.test(result.trim())) return result.trim();
    if (result && typeof result === "object" && !(result instanceof Blob)) {
        const record = result as Record<string, unknown>;
        if (typeof record.b64_json !== "string" && typeof record.data !== "string" && typeof record.url === "string" && /^https?:\/\//i.test(record.url.trim())) {
            return record.url.trim();
        }
    }
    return "";
}

async function prepareImmediateRemoteAudio(remoteUrl: string, format: string, signal?: AbortSignal): Promise<UploadedFile & { pendingRemoteUrl: string }> {
    const cleanUrl = remoteUrl.trim();
    const probeController = new AbortController();
    const onAbort = () => probeController.abort(signal?.reason);
    if (signal?.aborted) {
        onAbort();
        throw signal.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError");
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    const timer = typeof window !== "undefined" ? window.setTimeout(() => probeController.abort(), 1000) : undefined;
    let durationMs: number | undefined;
    try {
        const meta = await readMediaMeta(withLocalProxy(cleanUrl), "audio", probeController.signal);
        durationMs = meta.durationMs;
    } catch {
        durationMs = undefined;
    } finally {
        if (timer !== undefined && typeof window !== "undefined") window.clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
    }
    signal?.throwIfAborted();
    return {
        url: cleanUrl,
        storageKey: "",
        bytes: 0,
        mimeType: audioMimeType(format),
        ...(durationMs !== undefined ? { durationMs } : {}),
        pendingRemoteUrl: cleanUrl,
    };
}

async function requestLocalCanvasAudioImmediate(config: AiConfig, prompt: string, options?: RequestOptions): Promise<UploadedFile & { pendingRemoteUrl?: string }> {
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
        if (res.urls[0] && /^https?:\/\//i.test(res.urls[0].trim())) {
            return prepareImmediateRemoteAudio(res.urls[0], format, options?.signal);
        }
        if (res.urls[0]) return storeGeneratedAudio(await audioPluginBlob(res.urls[0], format, options?.signal), format, options);
        if (res.base64List[0]) return storeGeneratedAudio(await audioPluginBlob(res.base64List[0], format, options?.signal), format, options);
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
            const pluginRemoteUrl = extractPluginAudioRemoteUrl(result);
            if (pluginRemoteUrl) {
                return prepareImmediateRemoteAudio(pluginRemoteUrl, format, options?.signal);
            }
            return storeGeneratedAudio(await audioPluginBlob(result, format, options?.signal), format, options);
        } catch (error) {
            throw new Error(await readAxiosErrorAsync(error, apiText("audioGenerationFailed")));
        }
    }
    assertAudioConfig(requestConfig, model);
    const channel = resolveModelChannel(config, selectedModel);
    const instructions = config.audioInstructions.trim();
    const isQiguang = isQiguangOfficialChannel(channel, requestConfig.baseUrl);
    if (shouldUseAudioGenerationsEndpoint(channel, requestConfig.baseUrl, model)) {
        try {
            const out = await requestAudioGenerationsResult(requestConfig, channel, model, prompt, format, instructions, options);
            if (out.remoteUrl) {
                return await prepareImmediateRemoteAudio(out.remoteUrl, format, options?.signal);
            }
            if (out.blob) {
                return await storeGeneratedAudio(out.blob, format, options);
            }
            throw new Error(apiText("audioGenerationFailed"));
        } finally {
            if (isQiguang) scheduleQiguangBalanceRefresh();
        }
    }
    return storeGeneratedAudio(await requestAudioGeneration(config, prompt, options), format, options);
}

/** Local/plugin remote URLs display immediately and archive in background. */
export async function requestCanvasAudioGeneration(config: AiConfig, prompt: string, options?: RequestOptions): Promise<UploadedFile & { taskId?: string; pendingRemoteUrl?: string }> {
    return requestLocalCanvasAudioImmediate(config, prompt, options);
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
