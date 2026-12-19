import { imageOperationInputError } from "@/lib/canvas/canvas-image-operation";
import { checkImageMaterialSpecs, imageDataUrlFacts } from "@/lib/canvas/canvas-image-material-specs";
import { platformGenerationProgress } from "./generation-progress";
import { prepareReferenceDataUrls } from "./reference-preparation";
import axios from "axios";
import { platformResultPreviews } from "./platform-result-preview";

import i18n from "@/i18n";
import { resolveModelChannel, resolveModelRequestConfig, resolveModelScript, resolveModelTemplate, type AiConfig } from "@/stores/use-config-store";
import { runCustomModelTemplate } from "./custom-template-runner";
import { normalizePluginImages, runModelPlugin } from "./model-plugin";
import { nanoid } from "nanoid";
import { imageToDataUrl } from "@/services/image-storage";
import { outboundReferenceImageToDataUrl, outboundReferenceImageToFile } from "@/lib/outbound-image-slim";
import type { ReferenceImage } from "@/types/image";
import { createPlatformGeneration, isPlatformErrorCode, platformErrorMessage, platformImageContentUrl, platformImageTaskResultOrdinal, readPlatformImageTask, resolvePlatformModel, resolvePlatformModelId, type PlatformGenerationResponse } from "./platform";
import { imagePlatformParameters, selectImageModelParameters, normalizeImageCount, resolveImageGenerationCount } from "@/lib/platform-model-parameters";
import { computeMediaSize, inferMediaRatio, inferMediaScale, normalizeValidImageDimensions } from "@/lib/media-size";
import { isQiguangOfficialChannel } from "@/lib/qiguang-relay-preset";
import { scheduleQiguangBalanceRefresh } from "@/stores/use-qiguang-balance-store";
import { getCachedQiguangMediaUrl, isPublicHttpUrl, uploadQiguangMediaFile } from "./qiguang-media";
import {
    compileMidjourneyOutboundPrompt,
    expandMidjourneyImagesToFour,
    resolveLocalImageModelParameters,
    runLocalMidjourneyProxyTask,
    shouldUseNativeMidjourneyProxyApi,
} from "@/lib/midjourney-local";
import { assertPlatformGenerationIdentity, isClosedPlatformUnrecoverableTask, isConfirmedPlatformSubmissionUnknownRefund, isConfirmedPlatformTaskFailure, isPlatformSubmissionUnknownRefunded, markSubmissionUnknownRefund, platformTaskReviewRequired, throwIfPlatformSubmissionUnknown, withPlatformGenerationIdentity, type PlatformGenerationIdentityOptions } from "./platform-generation-request";
import { createPlatformTaskObservation, isTransientPlatformTaskQueryError, PLATFORM_IMAGE_OBSERVATION_TIMEOUT_MS, PLATFORM_TASK_READ_TIMEOUT_MS, type PlatformTaskObservationOptions } from "./platform-task-observation";
import { aiApiUrl, aiHeaders, apiText, delay, readAxiosError, withSystemPrompt } from "./api-client-helpers";
import { requestGeminiImages } from "./image-gemini";

export { requestImageQuestion, type AiTextMessage } from "./text-chat";

type ImageApiResponse = {
    data?: Array<Record<string, unknown>>;
    error?: { message?: string };
    code?: number;
    msg?: string;
};
export type GeneratedImage = { id: string; dataUrl: string; blob?: Blob; resultOrdinal?: number };
export type ImageGenerationResult = { images: GeneratedImage[]; error?: string; taskId?: string };
export type RequestOptions = PlatformGenerationIdentityOptions & PlatformTaskObservationOptions & {
    signal?: AbortSignal; taskId?: string;
    onPreview?: (images: readonly { url: string; resultOrdinal: number }[], taskId: string) => void;
    readReferenceImage?: (image: ReferenceImage, signal: AbortSignal) => Promise<string>;
    resolveReferenceImageSource?: (image: ReferenceImage) => { projectId: string; mediaId: string } | undefined;
    onReferencePreparationError?: (error: unknown) => void;
    onQueryRecovery?: (recovering: boolean) => void; onReviewResolved?: () => void | Promise<void>;
};

const QUALITY_BASE: Record<string, number> = {
    low: 1024,
    medium: 2048,
    high: 2880,
    standard: 1024,
    hd: 2048,
};
const QUALITY_ALIASES: Record<string, string> = {
    "1k": "low",
    "2k": "medium",
    "4k": "high",
};
const DEFAULT_IMAGE_SHORT_SIDE = 1024;
const IMAGE_SIZE_STEP = 16;
const IMAGE_MIN_PIXELS = 655360;
const IMAGE_MAX_PIXELS = 8294400;
const IMAGE_MAX_EDGE = 3840;
const IMAGE_MAX_RATIO = 3;
const IMAGE_OUTPUT_FORMAT = "png";

function normalizeQuality(quality: string) {
    const value = quality.trim().toLowerCase();
    const normalized = QUALITY_ALIASES[value] || value;
    return QUALITY_BASE[normalized] ? normalized : undefined;
}

/** Only "transparent" is forwarded; any other value (incl. empty) means keep the default opaque background. */
function normalizeBackground(background: string | undefined) {
    return background?.trim().toLowerCase() === "transparent" ? "transparent" : undefined;
}

/** Map "quality + ratio" to an explicit pixel dimension like "3840x2160". */
function resolveSize(quality: string | undefined, ratio: string): string {
    const parsedRatio = parseImageRatio(ratio);
    const basePixels = quality ? QUALITY_BASE[quality] : undefined;
    const isLandscape = parsedRatio.width >= parsedRatio.height;
    const longRatio = isLandscape ? parsedRatio.width / parsedRatio.height : parsedRatio.height / parsedRatio.width;
    let longSide: number;
    let shortSide: number;

    if (basePixels) {
        const targetPixels = basePixels * basePixels;
        longSide = Math.sqrt(targetPixels * longRatio);
        shortSide = longSide / longRatio;
    } else {
        shortSide = DEFAULT_IMAGE_SHORT_SIDE;
        longSide = shortSide * longRatio;
    }

    const rawWidth = isLandscape ? longSide : shortSide;
    const rawHeight = isLandscape ? shortSide : longSide;
    const normalized = normalizeValidImageDimensions(rawWidth, rawHeight, {
        step: IMAGE_SIZE_STEP,
        minPixels: IMAGE_MIN_PIXELS,
        maxPixels: IMAGE_MAX_PIXELS,
        maxEdge: IMAGE_MAX_EDGE,
        maxRatio: IMAGE_MAX_RATIO,
    });
    if (!normalized) throw new Error(apiText("imageRatioLimit"));
    validateImageSize(normalized.width, normalized.height);
    return `${normalized.width}x${normalized.height}`;
}

function parseRatioValue(value: string) {
    const parts = value.split(":");
    if (parts.length !== 2) throw new Error(apiText("invalidImageSizeFormat"));
    const w = Number(parts[0]);
    const h = Number(parts[1]);
    if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) throw new Error(apiText("positiveImageRatio"));
    return { width: w, height: h };
}

function parseImageRatio(value: string) {
    const ratio = parseRatioValue(value);
    if (Math.max(ratio.width, ratio.height) / Math.min(ratio.width, ratio.height) > IMAGE_MAX_RATIO) throw new Error(apiText("imageRatioLimit"));
    return ratio;
}

function parseImageDimensions(value: string) {
    const match = value.match(/^(\d+)x(\d+)$/i);
    if (!match) return null;
    return { width: Number(match[1]), height: Number(match[2]) };
}

function validateImageSize(width: number, height: number) {
    if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) throw new Error(apiText("positiveImageDimensions"));
    if (width % IMAGE_SIZE_STEP !== 0 || height % IMAGE_SIZE_STEP !== 0) throw new Error(apiText("imageDimensionStep"));
    if (Math.max(width, height) > IMAGE_MAX_EDGE) throw new Error(apiText("imageEdgeLimit"));
    if (Math.max(width, height) / Math.min(width, height) > IMAGE_MAX_RATIO) throw new Error(apiText("imageRatioLimit"));
    const pixels = width * height;
    if (pixels < IMAGE_MIN_PIXELS || pixels > IMAGE_MAX_PIXELS) throw new Error(apiText("imagePixelLimit"));
}

function resolveRequestSize(quality: string | undefined, size: string, fallbackAspectRatio?: string) {
    const value = size.trim();
    if (!value || value.toLowerCase() === "auto") return undefined;
    if (/^[124]k$/i.test(value)) {
        const rawRatio = String(fallbackAspectRatio || "").trim();
        let targetRatio = "1:1";
        if (rawRatio && rawRatio.toLowerCase() !== "auto" && rawRatio.includes(":")) {
            try {
                parseImageRatio(rawRatio);
                targetRatio = rawRatio;
            } catch {
                targetRatio = "1:1";
            }
        }
        const computed = computeMediaSize(value.toLowerCase(), targetRatio);
        const computedDims = parseImageDimensions(computed);
        if (computedDims) {
            validateImageSize(computedDims.width, computedDims.height);
            return `${computedDims.width}x${computedDims.height}`;
        }
        return resolveSize(quality, targetRatio);
    }
    const dimensions = parseImageDimensions(value);
    if (dimensions) {
        if (!Number.isInteger(dimensions.width) || !Number.isInteger(dimensions.height) || dimensions.width <= 0 || dimensions.height <= 0) {
            throw new Error(apiText("positiveImageDimensions"));
        }
        const normalized = normalizeValidImageDimensions(dimensions.width, dimensions.height, {
            step: IMAGE_SIZE_STEP,
            minPixels: IMAGE_MIN_PIXELS,
            maxPixels: IMAGE_MAX_PIXELS,
            maxEdge: IMAGE_MAX_EDGE,
            maxRatio: IMAGE_MAX_RATIO,
        });
        if (!normalized) throw new Error(apiText("imageRatioLimit"));
        validateImageSize(normalized.width, normalized.height);
        return `${normalized.width}x${normalized.height}`;
    }
    if (value.includes(":")) return resolveSize(quality, value);
    throw new Error(apiText("invalidImageSizeFormat"));
}

function resolveImageSource(item: Record<string, unknown>) {
    if (typeof item.b64_json === "string" && item.b64_json) {
        return `data:image/png;base64,${item.b64_json}`;
    }
    if (typeof item.url === "string" && item.url) {
        return item.url;
    }
    return null;
}

function parseImagePayload(payload: ImageApiResponse) {
    if (typeof payload.code === "number" && payload.code !== 0) {
        throw new Error(payload.msg || apiText("requestFailed"));
    }
    // Support data, images, and results response fields used by different APIs.
    const imageList = payload.data
        || (payload as Record<string, unknown>).images as Array<Record<string, unknown>> | undefined
        || (payload as Record<string, unknown>).results as Array<Record<string, unknown>> | undefined
        || [];
    const images = imageList
        .map(resolveImageSource)
        .filter((value): value is string => Boolean(value))
        .map((dataUrl) => ({ id: nanoid(), dataUrl }));

    if (images.length === 0) {
        // Check whether the response contains data in an unrecognized format.
        const rawKeys = Object.keys(payload).filter((k) => k !== "code" && k !== "msg" && k !== "error");
        throw new Error(rawKeys.length > 0
            ? apiText("unknownImageResponse", { fields: rawKeys.join(", ") })
            : apiText("noImageReturned"));
    }

    return images;
}

export async function requestGeneration(config: AiConfig, prompt: string, options?: RequestOptions) {
    options?.signal?.throwIfAborted();
    const n = normalizeImageCount(config.count);
    if (options?.taskId?.trim()) return requestPlatformImages("images/generations", {}, n, options);
    const requestConfig = resolveModelRequestConfig(config, config.model || config.imageModel);
    if (requestConfig.channelMode === "remote") {
        const modelId = await resolvePlatformModelId(config, config.model || config.imageModel, "image");
        if (!modelId) throw new Error("模型目录不可用，请重新选择模型");
        const platformModel = await resolvePlatformModel(config, config.model || config.imageModel, "image");
        const parameters = { ...(platformModel ? imagePlatformParameters(platformModel, config) : {}), count: resolveImageGenerationCount(platformModel || undefined, config, true) };
        return requestPlatformImages("images/generations", {
            modelId,
            prompt,
            parameters,
        }, parameters.count, options);
    }
    const selectedModel = config.model || config.imageModel;
    const localMjParams = resolveLocalImageModelParameters(config, selectedModel);
    const effectivePromptText = localMjParams
        ? compileMidjourneyOutboundPrompt(prompt, config, 0, localMjParams)
        : prompt;
    const outboundCount = localMjParams ? 1 : n;
    if (localMjParams && shouldUseNativeMidjourneyProxyApi(requestConfig, requestConfig.model)) {
        const channel = resolveModelChannel(config, selectedModel);
        const urls = await runLocalMidjourneyProxyTask(
            requestConfig,
            withSystemPrompt(requestConfig, effectivePromptText),
            [],
            {
                channel,
                signal: options?.signal,
                onProgress: options?.onProgress,
            },
        );
        if (isQiguangOfficialChannel(channel, requestConfig.baseUrl)) scheduleQiguangBalanceRefresh();
        const expanded = await expandMidjourneyImagesToFour(
            urls.map((url) => ({ id: nanoid(), dataUrl: url })),
            options?.signal,
        );
        return imageGenerationResult(expanded);
    }
    const finalizeLocalImages = async (items: GeneratedImage[]) => {
        if (!localMjParams) return imageGenerationResult(items);
        return imageGenerationResult(await expandMidjourneyImagesToFour(items, options?.signal));
    };
    const template = resolveModelTemplate(config, selectedModel);
    if (template) {
        const quality = normalizeQuality(config.quality);
        const requestSize = resolveRequestSize(quality, config.size, config.imageAspectRatio);
        const channel = resolveModelChannel(config, selectedModel);
        options?.onProgress?.({ stage: "submitting" });
        let settled = false;
        const processingTimer = globalThis.setTimeout(() => {
            if (!settled && !options?.signal?.aborted) options?.onProgress?.({ stage: "processing" });
        }, 150);
        try {
            const res = await runCustomModelTemplate({
                capability: "image",
                channel,
                modelName: requestConfig.model,
                template,
                vars: {
                    prompt: withSystemPrompt(requestConfig, effectivePromptText),
                    size: requestSize || config.size || "1024x1024",
                    ratio: config.imageAspectRatio || inferMediaRatio(config.size) || "1:1",
                    aspectRatio: config.imageAspectRatio || inferMediaRatio(config.size) || "1:1",
                    quality: quality || config.quality || "auto",
                    count: outboundCount,
                    images: [],
                    systemPrompt: requestConfig.systemPrompt || "",
                },
                signal: options?.signal,
            });
            settled = true;
            if (!options?.signal?.aborted) options?.onProgress?.({ stage: "delivering" });
            const items = [
                ...res.base64List.map((b64) => ({ id: nanoid(), dataUrl: b64.startsWith("data:") ? b64 : `data:image/png;base64,${b64}` })),
                ...res.urls.map((url) => ({ id: nanoid(), dataUrl: url })),
            ];
            return finalizeLocalImages(items);
        } finally {
            settled = true;
            globalThis.clearTimeout(processingTimer);
        }
    }
    const script = resolveModelScript(config, selectedModel);
    if (script) {
        const quality = normalizeQuality(config.quality);
        const requestSize = resolveRequestSize(quality, config.size, config.imageAspectRatio);
        const background = normalizeBackground(config.background);
        options?.onProgress?.({ stage: "submitting" });
        let settled = false;
        const processingTimer = globalThis.setTimeout(() => {
            if (!settled && !options?.signal?.aborted) options?.onProgress?.({ stage: "processing" });
        }, 150);
        try {
            const result = await runModelPlugin({
                capability: "image",
                script,
                config: requestConfig,
                prompt: withSystemPrompt(requestConfig, effectivePromptText),
                images: [],
                params: { size: requestSize, quality, count: outboundCount, ...(background ? { background } : {}) },
                signal: options?.signal,
            });
            settled = true;
            if (!options?.signal?.aborted) options?.onProgress?.({ stage: "delivering" });
            return finalizeLocalImages(normalizePluginImages(result).map((dataUrl) => ({ id: nanoid(), dataUrl })));
        } catch (error) {
            throw new Error(readAxiosError(error, apiText("requestFailed")));
        } finally {
            settled = true;
            globalThis.clearTimeout(processingTimer);
        }
    }
    if (requestConfig.apiFormat === "gemini") {
        try {
            return finalizeLocalImages(await requestGeminiImages(requestConfig, effectivePromptText, [], outboundCount, options));
        } catch (error) {
            throw new Error(readAxiosError(error, apiText("requestFailed")));
        }
    }
    const quality = normalizeQuality(config.quality);
    const requestSize = resolveRequestSize(quality, config.size, config.imageAspectRatio);
    const background = normalizeBackground(config.background);
    const channel = resolveModelChannel(config, selectedModel);
    const isQiguang = isQiguangOfficialChannel(channel, requestConfig.baseUrl);
    const isGptImage = /gpt-image/i.test(requestConfig.model);
    const inferredScale = inferMediaScale(config.size);
    const inferredRatio = inferMediaRatio(config.size, "");
    const qiguangRatio = isQiguang
        ? (config.imageAspectRatio && config.imageAspectRatio !== "auto" ? config.imageAspectRatio.trim() : inferredRatio && inferredRatio !== "auto" ? inferredRatio : "")
        : "";
    const qiguangTier = isQiguang
        ? (/^[124]k$/i.test(String(config.size || "").trim())
            ? String(config.size).trim().toUpperCase()
            : /^[124]k$/i.test(inferredScale)
              ? inferredScale.toUpperCase()
              : "")
        : "";
    options?.onProgress?.({ stage: "submitting" });
    let genSettled = false;
    const genTimer = globalThis.setTimeout(() => {
        if (!genSettled && !options?.signal?.aborted) options?.onProgress?.({ stage: "processing" });
    }, 150);
    try {
        const response = await axios.post<ImageApiResponse>(
            aiApiUrl(requestConfig, "/images/generations"),
            {
                model: requestConfig.model,
                prompt: withSystemPrompt(requestConfig, effectivePromptText),
                n: outboundCount,
                ...(quality ? { quality } : {}),
                ...(requestSize ? { size: requestSize } : {}),
                ...(qiguangRatio ? { aspect_ratio: qiguangRatio } : {}),
                ...(qiguangTier ? { image_size: qiguangTier } : {}),
                ...(background ? { background } : {}),
                // gpt-image models, Qiguang gateway wrappers, and Midjourney either reject response_format or prefer native outputs.
                ...(isGptImage || localMjParams || isQiguang ? {} : { response_format: "b64_json" }),
                ...(isGptImage ? { output_format: IMAGE_OUTPUT_FORMAT } : {}),
            },
            {
                headers: aiHeaders(requestConfig, "application/json"),
                signal: options?.signal,
            },
        );
        genSettled = true;
        if (!options?.signal?.aborted) options?.onProgress?.({ stage: "delivering" });
        const images = await parseImagePayload(response.data);
        return finalizeLocalImages(images);
    } catch (error) {
        throw new Error(readAxiosError(error, apiText("requestFailed")));
    } finally {
        genSettled = true;
        globalThis.clearTimeout(genTimer);
        if (isQiguang) scheduleQiguangBalanceRefresh();
    }
}

export async function requestEdit(config: AiConfig, prompt: string, references: ReferenceImage[], options?: RequestOptions) {
    options?.signal?.throwIfAborted();
    const n = normalizeImageCount(config.count);
    if (options?.taskId?.trim()) return requestPlatformImages("images/edits", {}, n, options);
    const requestConfig = resolveModelRequestConfig(config, config.model || config.imageModel);
    const requestPrompt = prompt.trim();
    if (requestConfig.channelMode === "remote") {
        const modelId = await resolvePlatformModelId(config, config.model || config.imageModel, "image");
        if (!modelId) throw new Error("模型目录不可用，请重新选择模型");
        const platformModel = await resolvePlatformModel(config, config.model || config.imageModel, "image");
        const operation = selectImageModelParameters(platformModel || undefined, config).imageOperation;
        const operationError = imageOperationInputError(operation, references.length);
        if (operationError) throw new Error(operationError);
        let referenceImages: Array<string | { projectId: string; mediaId: string }>;
        // Freeze identities before any asynchronous work. Replaced local originals have a new storage key.
        const sources = references.map(image => {
            const source = options?.resolveReferenceImageSource?.(image);
            return source ? { ...source } : undefined;
        });
        try {
            referenceImages = await prepareReferenceDataUrls<string | { projectId: string; mediaId: string }>(references.map((image, index) => ({
                key: image.storageKey,
                read: signal => sources[index] ? Promise.resolve(sources[index]!) : options?.readReferenceImage ? options.readReferenceImage(image, signal) : imageToDataUrl(image, { ...options, signal }),
            })), options?.signal, { onProgress: value => options?.onProgress?.({ stage: "preparing", referenceCompleted: value.completed, referenceTotal: value.total, retryingReference: value.retryingIndex }) });
        } catch (error) {
            if (!options?.signal?.aborted) options?.onReferencePreparationError?.(error);
            throw error;
        }
        const spec = checkImageMaterialSpecs(selectImageModelParameters(platformModel || undefined, config).referenceImageLimit, referenceImages.map((data, index) => typeof data === "string" ? imageDataUrlFacts(data, references[index]?.name) : { name: references[index]?.name }));
        if (spec.message) throw new Error(spec.message);
        const parameters = { ...(platformModel ? imagePlatformParameters(platformModel, config) : {}), count: resolveImageGenerationCount(platformModel || undefined, config, true) };
        try {
            return await requestPlatformImages("images/edits", {
                modelId,
                prompt: operation ? "" : requestPrompt,
                ...(sources.some(Boolean) ? { referenceImageSources: referenceImages } : { referenceImages }),
                parameters,
            }, parameters.count, options);
        } catch (error) {
            // Cloud references are read by the server after the browser preparation.
            // Observe only definite pre-submission rejections; never retry the POST.
            const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
            if (!options?.signal?.aborted && (code === "LIGHT_REFERENCE_UNAVAILABLE" || code === "LIGHT_REFERENCE_INPUT_INVALID")) {
                try { options?.onReferencePreparationError?.(error); } catch { /* Diagnostics cannot replace the original failure. */ }
            }
            throw error;
        }
    }
    const selectedModel = config.model || config.imageModel;
    const localMjParams = resolveLocalImageModelParameters(config, selectedModel);
    const effectiveEditPrompt = localMjParams
        ? compileMidjourneyOutboundPrompt(requestPrompt, config, references.length, localMjParams)
        : requestPrompt;
    const outboundEditCount = localMjParams ? 1 : n;
    const prepareOutboundDataUrls = async () => {
        if (!references.length) return [];
        let completed = 0;
        const total = references.length;
        options?.onProgress?.({ stage: "preparing", referenceCompleted: 0, referenceTotal: total });
        return Promise.all(
            references.map(async (image) => {
                const url = await outboundReferenceImageToDataUrl(image, options);
                options?.signal?.throwIfAborted();
                completed += 1;
                options?.onProgress?.({ stage: "preparing", referenceCompleted: completed, referenceTotal: total });
                return url;
            }),
        );
    };

    if (localMjParams && shouldUseNativeMidjourneyProxyApi(requestConfig, requestConfig.model)) {
        const mjChannel = resolveModelChannel(config, selectedModel);
        try {
            const refDataUrls = await prepareOutboundDataUrls();
            options?.signal?.throwIfAborted();
            const urls = await runLocalMidjourneyProxyTask(
                requestConfig,
                withSystemPrompt(requestConfig, effectiveEditPrompt),
                refDataUrls,
                {
                    channel: mjChannel,
                    signal: options?.signal,
                    onProgress: options?.onProgress,
                },
            );
            if (!options?.signal?.aborted) options?.onProgress?.({ stage: "delivering" });
            const expanded = await expandMidjourneyImagesToFour(
                urls.map((url) => ({ id: nanoid(), dataUrl: url })),
                options?.signal,
            );
            return imageGenerationResult(expanded);
        } finally {
            if (isQiguangOfficialChannel(mjChannel, requestConfig.baseUrl)) scheduleQiguangBalanceRefresh();
        }
    }
    const finalizeLocalEditImages = async (items: GeneratedImage[]) => {
        if (!localMjParams) return imageGenerationResult(items);
        return imageGenerationResult(await expandMidjourneyImagesToFour(items, options?.signal));
    };
    const template = resolveModelTemplate(config, selectedModel);
    if (template) {
        const quality = normalizeQuality(config.quality);
        const requestSize = resolveRequestSize(quality, config.size, config.imageAspectRatio);
        const channel = resolveModelChannel(config, selectedModel);
        const refs = await prepareOutboundDataUrls();
        options?.signal?.throwIfAborted();
        options?.onProgress?.({ stage: "submitting" });
        let settled = false;
        const timer = globalThis.setTimeout(() => {
            if (!settled && !options?.signal?.aborted) options?.onProgress?.({ stage: "processing" });
        }, 150);
        try {
            const res = await runCustomModelTemplate({
                capability: "image",
                channel,
                modelName: requestConfig.model,
                template,
                vars: {
                    prompt: withSystemPrompt(requestConfig, effectiveEditPrompt),
                    size: requestSize || config.size || "1024x1024",
                    ratio: config.imageAspectRatio || inferMediaRatio(config.size) || "1:1",
                    aspectRatio: config.imageAspectRatio || inferMediaRatio(config.size) || "1:1",
                    quality: quality || config.quality || "auto",
                    count: outboundEditCount,
                    images: refs,
                    systemPrompt: requestConfig.systemPrompt || "",
                },
                signal: options?.signal,
            });
            settled = true;
            if (!options?.signal?.aborted) options?.onProgress?.({ stage: "delivering" });
            const items = [
                ...res.base64List.map((b64) => ({ id: nanoid(), dataUrl: b64.startsWith("data:") ? b64 : `data:image/png;base64,${b64}` })),
                ...res.urls.map((url) => ({ id: nanoid(), dataUrl: url })),
            ];
            return finalizeLocalEditImages(items);
        } finally {
            settled = true;
            globalThis.clearTimeout(timer);
        }
    }
    const script = resolveModelScript(config, selectedModel);
    if (script) {
        const quality = normalizeQuality(config.quality);
        const requestSize = resolveRequestSize(quality, config.size, config.imageAspectRatio);
        const background = normalizeBackground(config.background);
        const refs = await prepareOutboundDataUrls();
        options?.signal?.throwIfAborted();
        options?.onProgress?.({ stage: "submitting" });
        let settled = false;
        const timer = globalThis.setTimeout(() => {
            if (!settled && !options?.signal?.aborted) options?.onProgress?.({ stage: "processing" });
        }, 150);
        try {
            const result = await runModelPlugin({
                capability: "image",
                script,
                config: requestConfig,
                prompt: withSystemPrompt(requestConfig, effectiveEditPrompt),
                images: refs,
                params: { size: requestSize, quality, count: outboundEditCount, ...(background ? { background } : {}) },
                signal: options?.signal,
            });
            settled = true;
            if (!options?.signal?.aborted) options?.onProgress?.({ stage: "delivering" });
            return finalizeLocalEditImages(normalizePluginImages(result).map((dataUrl) => ({ id: nanoid(), dataUrl })));
        } catch (error) {
            throw new Error(readAxiosError(error, apiText("requestFailed")));
        } finally {
            settled = true;
            globalThis.clearTimeout(timer);
        }
    }
    if (requestConfig.apiFormat === "gemini") {
        try {
            return finalizeLocalEditImages(await requestGeminiImages(requestConfig, effectiveEditPrompt, references, outboundEditCount, options));
        } catch (error) {
            throw new Error(readAxiosError(error, apiText("requestFailed")));
        }
    }

    const quality = normalizeQuality(config.quality);
    const requestSize = resolveRequestSize(quality, config.size, config.imageAspectRatio);
    const background = normalizeBackground(config.background);
    const channel = resolveModelChannel(config, selectedModel);
    const isQiguang = isQiguangOfficialChannel(channel, requestConfig.baseUrl);
    const isGptImage = /gpt-image/i.test(requestConfig.model);
    const inferredScale = inferMediaScale(config.size);
    const inferredRatio = inferMediaRatio(config.size, "");
    const qiguangRatio = isQiguang
        ? (config.imageAspectRatio && config.imageAspectRatio !== "auto" ? config.imageAspectRatio.trim() : inferredRatio && inferredRatio !== "auto" ? inferredRatio : "")
        : "";
    const qiguangTier = isQiguang
        ? (/^[124]k$/i.test(String(config.size || "").trim())
            ? String(config.size).trim().toUpperCase()
            : /^[124]k$/i.test(inferredScale)
              ? inferredScale.toUpperCase()
              : "")
        : "";

    const resolveEditReferenceUrls = async (preparedFiles?: File[]) => {
        let completed = 0;
        const total = references.length;
        if (total > 0) options?.onProgress?.({ stage: "preparing", referenceCompleted: 0, referenceTotal: total });
        return Promise.all(
            references.map(async (image, idx) => {
                if (isPublicHttpUrl(image.dataUrl)) {
                    completed += 1;
                    options?.onProgress?.({ stage: "preparing", referenceCompleted: completed, referenceTotal: total });
                    return image.dataUrl.trim();
                }
                if (!isQiguang) {
                    const dataUrl = await outboundReferenceImageToDataUrl(image, options);
                    options?.signal?.throwIfAborted();
                    completed += 1;
                    options?.onProgress?.({ stage: "preparing", referenceCompleted: completed, referenceTotal: total });
                    return dataUrl;
                }
                const cachedUrl = getCachedQiguangMediaUrl(requestConfig, image.storageKey);
                if (cachedUrl) {
                    completed += 1;
                    options?.onProgress?.({ stage: "preparing", referenceCompleted: completed, referenceTotal: total });
                    return cachedUrl;
                }
                const file = preparedFiles?.[idx] || await outboundReferenceImageToFile(image, options);
                options?.signal?.throwIfAborted();
                const uploadedUrl = await uploadQiguangMediaFile(requestConfig, file, file.name || "reference.png", {
                    signal: options?.signal,
                    channel,
                    cacheKey: image.storageKey,
                    skipImageSlim: true,
                });
                completed += 1;
                options?.onProgress?.({ stage: "preparing", referenceCompleted: completed, referenceTotal: total });
                return uploadedUrl;
            }),
        );
    };

    if (isQiguang && localMjParams) {
        let settled = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            const refUrls = await resolveEditReferenceUrls();
            options?.signal?.throwIfAborted();
            options?.onProgress?.({ stage: "submitting" });
            timer = globalThis.setTimeout(() => {
                if (!settled && !options?.signal?.aborted) options?.onProgress?.({ stage: "processing" });
            }, 150);
            const mjPrompt = withSystemPrompt(requestConfig, effectiveEditPrompt);
            const response = await axios.post<ImageApiResponse>(
                aiApiUrl(requestConfig, "/images/generations"),
                {
                    model: requestConfig.model,
                    prompt: mjPrompt,
                    n: outboundEditCount,
                    ...(quality ? { quality } : {}),
                    ...(requestSize ? { size: requestSize } : {}),
                    ...(refUrls.length ? { image: refUrls } : {}),
                },
                { headers: aiHeaders(requestConfig, "application/json"), signal: options?.signal },
            );
            settled = true;
            if (!options?.signal?.aborted) options?.onProgress?.({ stage: "delivering" });
            const images = await parseImagePayload(response.data);
            return finalizeLocalEditImages(images);
        } catch (error) {
            throw new Error(readAxiosError(error, apiText("requestFailed")));
        } finally {
            settled = true;
            if (timer !== undefined) globalThis.clearTimeout(timer);
            scheduleQiguangBalanceRefresh();
        }
    }

    const formData = new FormData();
    formData.set("model", requestConfig.model);
    formData.set("prompt", withSystemPrompt(requestConfig, effectiveEditPrompt));
    formData.set("n", String(outboundEditCount));
    // gpt-image models, Qiguang gateway wrappers, and Midjourney either reject response_format or prefer native outputs.
    if (!isGptImage && !localMjParams && !isQiguang) {
        formData.set("response_format", "b64_json");
    }
    if (isGptImage) {
        formData.set("output_format", IMAGE_OUTPUT_FORMAT);
    }
    if (quality) {
        formData.set("quality", quality);
    }
    if (requestSize) {
        formData.set("size", requestSize);
    }
    if (qiguangRatio) {
        formData.set("aspect_ratio", qiguangRatio);
    }
    if (qiguangTier) {
        formData.set("image_size", qiguangTier);
    }
    if (background) {
        formData.set("background", background);
    }
    let preparedCount = 0;
    const totalRefs = references.length;
    if (totalRefs > 0) options?.onProgress?.({ stage: "preparing", referenceCompleted: 0, referenceTotal: totalRefs });
    const files = await Promise.all(
        references.map(async (image) => {
            const file = await outboundReferenceImageToFile(image, options);
            preparedCount += 1;
            options?.onProgress?.({ stage: "preparing", referenceCompleted: preparedCount, referenceTotal: totalRefs });
            return file;
        }),
    );
    const imageField = files.length > 1 ? "image[]" : "image";
    files.forEach((file) => formData.append(imageField, file));

    let editSettled = false;
    let editTimer: ReturnType<typeof setTimeout> | undefined;
    try {
        options?.signal?.throwIfAborted();
        options?.onProgress?.({ stage: "submitting" });
        editTimer = globalThis.setTimeout(() => {
            if (!editSettled && !options?.signal?.aborted) options?.onProgress?.({ stage: "processing" });
        }, 150);
        const response = await axios.post<ImageApiResponse>(aiApiUrl(requestConfig, "/images/edits"), formData, { headers: aiHeaders(requestConfig), signal: options?.signal });
        editSettled = true;
        if (!options?.signal?.aborted) options?.onProgress?.({ stage: "delivering" });
        const images = await parseImagePayload(response.data);
        return finalizeLocalEditImages(images);
    } catch (error) {
        editSettled = true;
        if (editTimer !== undefined) globalThis.clearTimeout(editTimer);
        const status = axios.isAxiosError(error) ? error.response?.status : undefined;
        if (status === 404 || status === 405 || status === 415) {
            let fallbackSettled = false;
            let fallbackTimer: ReturnType<typeof setTimeout> | undefined;
            try {
                const refUrls = await resolveEditReferenceUrls(files);
                options?.signal?.throwIfAborted();
                options?.onProgress?.({ stage: "submitting" });
                fallbackTimer = globalThis.setTimeout(() => {
                    if (!fallbackSettled && !options?.signal?.aborted) options?.onProgress?.({ stage: "processing" });
                }, 150);
                const fallbackResponse = await axios.post<ImageApiResponse>(
                    aiApiUrl(requestConfig, "/images/generations"),
                    {
                        model: requestConfig.model,
                        prompt: withSystemPrompt(requestConfig, effectiveEditPrompt),
                        n: outboundEditCount,
                        ...(quality ? { quality } : {}),
                        ...(requestSize ? { size: requestSize } : {}),
                        ...(qiguangRatio ? { aspect_ratio: qiguangRatio } : {}),
                        ...(qiguangTier ? { image_size: qiguangTier } : {}),
                        ...(background ? { background } : {}),
                        ...(isGptImage || localMjParams || isQiguang ? {} : { response_format: "b64_json" }),
                        ...(isGptImage ? { output_format: IMAGE_OUTPUT_FORMAT } : {}),
                        ...(refUrls.length === 1 ? { image: refUrls[0] } : {}),
                        ...(refUrls.length ? { images: refUrls } : {}),
                    },
                    { headers: aiHeaders(requestConfig, "application/json"), signal: options?.signal },
                );
                fallbackSettled = true;
                if (!options?.signal?.aborted) options?.onProgress?.({ stage: "delivering" });
                const images = await parseImagePayload(fallbackResponse.data);
                return finalizeLocalEditImages(images);
            } catch (fallbackError) {
                throw new Error(readAxiosError(fallbackError, apiText("requestFailed")));
            } finally {
                fallbackSettled = true;
                if (fallbackTimer !== undefined) globalThis.clearTimeout(fallbackTimer);
            }
        }
        throw new Error(readAxiosError(error, apiText("requestFailed")));
    } finally {
        editSettled = true;
        if (editTimer !== undefined) globalThis.clearTimeout(editTimer);
        if (isQiguang) scheduleQiguangBalanceRefresh();
    }
}

function imageGenerationResult(images: GeneratedImage[], error?: string): ImageGenerationResult {
    if (!images.length) throw new Error(error || apiText("noImageReturned"));
    return { images, ...(error ? { error } : {}) };
}

async function requestPlatformImages(path: "images/generations" | "images/edits", body: Record<string, unknown>, expectedCount: number, options?: RequestOptions): Promise<ImageGenerationResult> {
    options?.signal?.throwIfAborted();
    const observation = createPlatformTaskObservation(PLATFORM_IMAGE_OBSERVATION_TIMEOUT_MS, options);
    // One budget covers the POST receipt and recovery of an already persisted
    // task. Successful status reads do not replenish it.
    let recoveryAttempts = 0;
    const readTask = async (id: string): Promise<PlatformGenerationResponse> => {
        let recovering = false;
        try {
            for (;;) {
                options?.signal?.throwIfAborted();
                observation.throwIfExpired(id);
                try {
                    return await readPlatformImageTaskOrClear(id, options, Math.min(PLATFORM_TASK_READ_TIMEOUT_MS, observation.remainingMs()));
                } catch (error) {
                    options?.signal?.throwIfAborted();
                    if (isPlatformSubmissionUnknownRefunded(error)) throw error;
                    if (!isTransientPlatformTaskQueryError(error) || recoveryAttempts >= 2) throw error;
                    if (!recovering) { recovering = true; options?.onQueryRecovery?.(true); }
                    const wait = [1000, 3000][recoveryAttempts++];
                    await delay(Math.min(wait * (0.9 + Math.random() * 0.2), observation.remainingMs()), options?.signal);
                    observation.throwIfExpired(id);
                }
            }
        } finally {
            if (recovering) options?.onQueryRecovery?.(false);
        }
    };
    let taskId = options?.taskId?.trim() || "";
    let lastPreview = "";
    const publishPreview = (payload: PlatformGenerationResponse) => {
        if (!taskId || options?.signal?.aborted) return;
        const images = platformResultPreviews(payload, taskId, "image");
        const identity = JSON.stringify(images);
        if (!images.length || identity === lastPreview) return;
        lastPreview = identity;
        options?.onPreview?.(images, taskId);
    };
    let submittedTaskId = "";
    if (!taskId) options?.onProgress?.({ stage: "confirming" });
    let payload = taskId
        ? await readTask(taskId)
        : await withPlatformGenerationIdentity(options, async (identity) => {
              options?.signal?.throwIfAborted();
              submittedTaskId = identity.requestId;
              observation.throwIfExpired(submittedTaskId);
              options?.onProgress?.({ stage: "submitting" });
              return createPlatformGeneration(path, { ...body, ...identity }, options?.signal, observation.remainingMs());
          });
    taskId ||= submittedTaskId || (typeof payload.id === "string" ? payload.id.trim() : "");
    if (submittedTaskId) assertPlatformGenerationIdentity(payload, submittedTaskId);
    await throwIfPlatformSubmissionUnknown(payload, taskId, options);
    const review = platformTaskReviewRequired(payload, taskId);
    if (review) {
        if (isClosedPlatformUnrecoverableTask(review, taskId)) await options?.onTaskId?.(undefined);
        throw review;
    }
    publishPreview(payload);
    await options?.onReviewResolved?.();
    options?.onProgress?.(platformGenerationProgress(payload));
    while (taskId && !isTerminalPlatformImage(payload)) {
        observation.throwIfExpired(taskId);
        await delay(Math.min(2500, observation.remainingMs()), options?.signal);
        observation.throwIfExpired(taskId);
        payload = await readTask(taskId);
        options?.onProgress?.(platformGenerationProgress(payload));
        await throwIfPlatformSubmissionUnknown(payload, taskId, options);
        const review = platformTaskReviewRequired(payload, taskId);
        if (review) {
            if (isClosedPlatformUnrecoverableTask(review, taskId)) await options?.onTaskId?.(undefined);
            throw review;
        }
        publishPreview(payload);
        await options?.onReviewResolved?.();
    }
    // Successful results still need local delivery. Only a result-less terminal failure clears here.
    if (taskId && !payload.data?.some((item) => item?.url || item?.b64_json)) await options?.onTaskId?.(undefined);
    return { ...platformImages(payload, expectedCount), ...(taskId ? { taskId } : {}) };
}

async function readPlatformImageTaskOrClear(taskId: string, options?: RequestOptions, timeoutMs?: number) {
    try {
        const payload = await readPlatformImageTask(taskId, options?.signal, timeoutMs);
        assertPlatformGenerationIdentity(payload, taskId);
        return payload;
    } catch (error) {
        if (isConfirmedPlatformTaskFailure(error, taskId) || isConfirmedPlatformSubmissionUnknownRefund(error, taskId)) {
            if (isConfirmedPlatformSubmissionUnknownRefund(error, taskId)) markSubmissionUnknownRefund(error);
            await options?.onTaskId?.(undefined);
            throw error;
        }
        if (!isPlatformErrorCode(error, "LIGHT_TASK_GONE")) throw error;
        await options?.onTaskId?.(undefined);
        throw Object.assign(new Error(i18n.t("platformMessages.imageTaskGone")), { code: "LIGHT_TASK_GONE", taskId });
    }
}

export async function readImageGenerationTaskResult(taskId: string, expectedCount: number, signal?: AbortSignal) {
    const payload = await readPlatformImageTaskOrClear(taskId, { signal }, 30_000);
    await throwIfPlatformSubmissionUnknown(payload, taskId);
    const review = platformTaskReviewRequired(payload, taskId);
    if (review) throw review;
    if (!isTerminalPlatformImage(payload)) return null;
    const result = platformImages(payload, expectedCount);
    if (!result.images.length) throw Object.assign(new Error(result.error || "图片任务没有可交付结果"), { code: "HISTORY_CONTENT_UNAVAILABLE" });
    return result;
}

/** Observe an existing image until its durable receipt, without model lookup or submission. */
export function waitForPlatformImageTask(taskId: string, signal?: AbortSignal) {
    if (!taskId.trim()) throw new Error("找不到原图片任务");
    return requestPlatformImages("images/generations", {}, 1, { taskId, signal });
}

function isTerminalPlatformImage(payload: PlatformGenerationResponse) {
    const status = payload.status?.toLowerCase() || "";
    if (["queued", "pending", "processing", "running"].includes(status)) return false;
    if (["completed", "succeeded", "success", "failed", "cancelled", "error"].includes(status)) return true;
    return Boolean(payload.data?.some((item) => item?.url || item?.b64_json));
}

function platformImages(payload: PlatformGenerationResponse, expectedCount: number) {
    const images = (payload.data || []).flatMap((item) => {
        if (item.url) {
            const resultOrdinal = platformImageTaskResultOrdinal(item.url);
            return [{ id: nanoid(), dataUrl: /^(?:https?:\/\/|\/api\/v1\/images\/)/i.test(item.url) ? platformImageContentUrl(item.url) : item.url, ...(resultOrdinal === undefined ? {} : { resultOrdinal }) }];
        }
        if (item.b64_json) return [{ id: nanoid(), dataUrl: `data:image/png;base64,${item.b64_json}` }];
        return [];
    });
    const backendError = payload.error ? platformErrorMessage(payload, apiText("requestFailed")) : "";
    const stableSparseTaskResults = images.length > 0 && images.every((image) => image.resultOrdinal !== undefined);
    const error = backendError || (!stableSparseTaskResults && images.length < expectedCount ? apiText("noImageReturned") : "");
    return imageGenerationResult(images, error);
}
