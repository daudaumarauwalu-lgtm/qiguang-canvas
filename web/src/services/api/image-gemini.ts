import axios from "axios";
import { nanoid } from "nanoid";

import { outboundReferenceImageToDataUrl } from "@/lib/outbound-image-slim";
import type { AiConfig } from "@/stores/use-config-store";
import type { ReferenceImage } from "@/types/image";
import type { GenerationProgressObservation } from "./generation-progress";
import { apiText, geminiApiUrl, geminiHeaders } from "./api-client-helpers";
import { toGeminiBody, toGeminiImagePart, validateGeminiPayload, type GeminiPart, type GeminiPayload } from "./text-chat";

const GEMINI_SUPPORTED_RATIOS = ["1:1", "1:4", "1:8", "2:3", "3:2", "3:4", "4:1", "4:3", "4:5", "5:4", "8:1", "9:16", "16:9", "21:9"];
const GEMINI_IMAGE_SIZE_BY_QUALITY: Record<string, string> = { low: "1K", medium: "2K", high: "4K", standard: "1K", hd: "2K" };
const QUALITY_ALIASES: Record<string, string> = { "1k": "low", "2k": "medium", "4k": "high" };

function parseRatioValue(value: string) {
    const parts = value.split(":");
    if (parts.length !== 2) throw new Error(apiText("invalidImageSizeFormat"));
    const w = Number(parts[0]);
    const h = Number(parts[1]);
    if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) throw new Error(apiText("positiveImageRatio"));
    return { width: w, height: h };
}

function parseImageDimensions(value: string) {
    const match = value.match(/^(\d+)x(\d+)$/i);
    if (!match) return null;
    return { width: Number(match[1]), height: Number(match[2]) };
}

function closestGeminiAspectRatio(value: string) {
    const trimmed = value.trim();
    if (GEMINI_SUPPORTED_RATIOS.includes(trimmed)) return trimmed;
    const ratio = parseRatioValue(trimmed);
    const target = ratio.width / ratio.height;
    return GEMINI_SUPPORTED_RATIOS.reduce((best, item) => {
        const current = parseRatioValue(item);
        const bestRatio = parseRatioValue(best);
        return Math.abs(current.width / current.height - target) < Math.abs(bestRatio.width / bestRatio.height - target) ? item : best;
    });
}

function resolveGeminiImageSize(quality: string, dimensions: { width: number; height: number } | null) {
    const raw = quality.trim().toLowerCase();
    const normalizedQuality = QUALITY_ALIASES[raw] || raw;
    if (GEMINI_IMAGE_SIZE_BY_QUALITY[normalizedQuality]) return GEMINI_IMAGE_SIZE_BY_QUALITY[normalizedQuality];
    if (!dimensions) return undefined;
    const edge = Math.max(dimensions.width, dimensions.height);
    if (edge <= 768) return "512";
    if (edge <= 1536) return "1K";
    if (edge <= 3072) return "2K";
    return "4K";
}

function supportsGeminiImageSize(model: string) {
    const value = model.toLowerCase();
    return (
        value.includes("gemini-3") ||
        value.includes("3.1") ||
        value.includes("3-pro") ||
        value.includes("nano-banana") ||
        value.includes("2.5-flash-image")
    );
}

export function resolveGeminiImageConfig(config: AiConfig) {
    const value = config.size.trim();
    const isScaleToken = /^[124]k$/i.test(value);
    const dimensions = isScaleToken ? null : parseImageDimensions(value);
    const ratio = isScaleToken
        ? (config.imageAspectRatio?.trim() || "1:1")
        : dimensions
          ? `${dimensions.width}:${dimensions.height}`
          : value;
    const aspectRatio = ratio && ratio.toLowerCase() !== "auto" ? closestGeminiAspectRatio(ratio) : undefined;
    const imageSize = supportsGeminiImageSize(config.model)
        ? (isScaleToken ? value.toUpperCase() : resolveGeminiImageSize(config.quality, dimensions))
        : undefined;
    const image = { ...(aspectRatio ? { aspectRatio } : {}), ...(imageSize ? { imageSize } : {}) };
    return Object.keys(image).length ? { imageConfig: image } : {};
}

function parseGeminiImagePayload(payload: GeminiPayload) {
    validateGeminiPayload(payload);
    const images =
        payload.candidates
            ?.flatMap((candidate) => candidate.content?.parts || [])
            .map((part) => {
                const inlineData = part.inlineData || (part.inline_data ? { mimeType: part.inline_data.mimeType || part.inline_data.mime_type, data: part.inline_data.data } : undefined);
                if (inlineData?.data) return `data:${inlineData.mimeType || "image/png"};base64,${inlineData.data}`;
                return part.fileData?.fileUri || null;
            })
            .filter((value): value is string => Boolean(value))
            .map((dataUrl) => ({ id: nanoid(), dataUrl })) || [];
    if (!images.length) throw new Error(apiText("geminiNoImage"));
    return images;
}

async function requestGeminiImagesOnce(config: AiConfig, prompt: string, refParts: GeminiPart[], options?: { signal?: AbortSignal }) {
    const parts: GeminiPart[] = [{ text: prompt }, ...refParts];
    options?.signal?.throwIfAborted();
    const response = await axios.post<GeminiPayload>(
        geminiApiUrl(config, "generateContent"),
        {
            ...toGeminiBody(config, [{ role: "user", content: prompt }], { generationConfig: { responseModalities: ["TEXT", "IMAGE"], ...resolveGeminiImageConfig(config) } }),
            contents: [{ role: "user", parts }],
        },
        { headers: geminiHeaders(config, config.model || config.imageModel), signal: options?.signal },
    );
    return parseGeminiImagePayload(response.data);
}

export async function requestGeminiImages(
    config: AiConfig,
    prompt: string,
    references: ReferenceImage[],
    count: number,
    options?: { signal?: AbortSignal; onProgress?: (value: GenerationProgressObservation) => void },
) {
    let refParts: GeminiPart[] = [];
    if (references.length) {
        let completed = 0;
        const total = references.length;
        options?.onProgress?.({ stage: "preparing", referenceCompleted: 0, referenceTotal: total });
        refParts = await Promise.all(
            references.map(async (image) => {
                const dataUrl = await outboundReferenceImageToDataUrl(image, options);
                options?.signal?.throwIfAborted();
                completed += 1;
                options?.onProgress?.({ stage: "preparing", referenceCompleted: completed, referenceTotal: total });
                return toGeminiImagePart(dataUrl);
            }),
        );
    }
    options?.signal?.throwIfAborted();
    options?.onProgress?.({ stage: "submitting" });
    let finished = false;
    const processingTimer = globalThis.setTimeout(() => {
        if (!finished && !options?.signal?.aborted) {
            options?.onProgress?.({ stage: "processing" });
        }
    }, 150);
    try {
        const requests = Array.from({ length: count }, () => requestGeminiImagesOnce(config, prompt, refParts, options));
        const nested = await Promise.all(requests);
        finished = true;
        if (!options?.signal?.aborted) {
            options?.onProgress?.({ stage: "delivering" });
        }
        return nested.flat();
    } finally {
        finished = true;
        globalThis.clearTimeout(processingTimer);
    }
}
