import axios from "axios";

import { platformApiUrl } from "@/services/api/platform";
import { platformRequestError } from "@/services/api/platform-http-error";

export const PLATFORM_GENERATION_QUOTE_TIMEOUT_MS = 15_000;

export type PlatformGenerationQuoteRequest = {
    modelId: string;
    parameters: Record<string, unknown>;
    referenceImageCount?: number;
    hasVideoInput?: boolean;
    referenceVideoCount?: number;
    referenceVideoSeconds?: number;
    audioCharacterCount?: number;
    referenceAudioCount?: number;
};

export type PlatformGenerationQuote = {
    modelId: string;
    modelType: "image" | "video" | "audio";
    resultCount: number;
    totalCredits: number;
    perResultCredits: number;
};

export async function requestPlatformGenerationQuote(input: PlatformGenerationQuoteRequest, signal?: AbortSignal) {
    try {
        const request = sanitizePlatformGenerationQuoteRequest(input);
        const response = await axios.post<unknown>(platformApiUrl("generation-quotes"), request, {
            headers: { "Content-Type": "application/json" },
            signal,
            timeout: PLATFORM_GENERATION_QUOTE_TIMEOUT_MS,
        });
        const quote = sanitizePlatformGenerationQuote(response.data);
        if (!quote) throw platformRequestError(response.data, "暂时无法预估本次积分");
        return quote;
    } catch (error) {
        if (axios.isCancel(error)) throw error;
        if (axios.isAxiosError(error)) {
            const timedOut = error.code === "ECONNABORTED" || error.code === "ETIMEDOUT";
            throw platformRequestError(error.response?.data, timedOut ? "积分价格计算超时，请点击重试报价" : "暂时无法预估本次积分", error.response?.status);
        }
        throw error && typeof error === "object" && typeof (error as { message?: unknown }).message === "string"
            ? error
            : platformRequestError(undefined, "暂时无法预估本次积分");
    }
}

export function sanitizePlatformGenerationQuoteRequest(input: PlatformGenerationQuoteRequest): PlatformGenerationQuoteRequest {
    if (input.referenceImageCount !== undefined
        && (!Number.isSafeInteger(input.referenceImageCount) || input.referenceImageCount < 0)) {
        throw platformRequestError(undefined, "参考图数量无效，请重新选择参考图");
    }
    if (input.audioCharacterCount !== undefined
        && (!Number.isSafeInteger(input.audioCharacterCount) || input.audioCharacterCount < 0 || input.audioCharacterCount > 200_000)) {
        throw platformRequestError(undefined, "音频文本字符数无效，请重新输入");
    }
    if (input.referenceAudioCount !== undefined
        && (!Number.isSafeInteger(input.referenceAudioCount) || input.referenceAudioCount < 0 || input.referenceAudioCount > 10)) {
        throw platformRequestError(undefined, "参考音频数量无效，请重新选择声音样本");
    }
    if (input.referenceVideoCount !== undefined
        && (!Number.isSafeInteger(input.referenceVideoCount) || input.referenceVideoCount < 0 || input.referenceVideoCount > 100)) {
        throw platformRequestError(undefined, "参考视频数量无效，请重新选择参考视频");
    }
    return {
        modelId: input.modelId,
        parameters: input.parameters,
        ...(input.referenceImageCount !== undefined ? { referenceImageCount: input.referenceImageCount } : {}),
        ...(input.hasVideoInput === true ? { hasVideoInput: true } : {}),
        ...(input.referenceVideoCount !== undefined ? { referenceVideoCount: input.referenceVideoCount } : {}),
        ...(input.referenceVideoSeconds !== undefined ? { referenceVideoSeconds: input.referenceVideoSeconds } : {}),
        ...(input.audioCharacterCount !== undefined ? { audioCharacterCount: input.audioCharacterCount } : {}),
        ...(input.referenceAudioCount !== undefined ? { referenceAudioCount: input.referenceAudioCount } : {}),
    };
}

export function sanitizePlatformGenerationQuote(value: unknown): PlatformGenerationQuote | null {
    if (!value || typeof value !== "object") return null;
    const source = value as Record<string, unknown>;
    const modelId = typeof source.modelId === "string" ? source.modelId.trim() : "";
    const modelType = source.modelType === "image" || source.modelType === "video" || source.modelType === "audio" ? source.modelType : null;
    const resultCount = toSafeInteger(source.resultCount, true);
    const totalCredits = toSafeInteger(source.totalCredits);
    const perResultCredits = toSafeNonNegativeNumber(source.perResultCredits);
    if (!modelId || !modelType || resultCount === null || totalCredits === null || perResultCredits === null) return null;
    return { modelId, modelType, resultCount, totalCredits, perResultCredits };
}

function toSafeInteger(value: unknown, positive = false) {
    const number = typeof value === "number" ? value : Number.NaN;
    if (!Number.isFinite(number) || !Number.isSafeInteger(number) || number < (positive ? 1 : 0)) return null;
    return number;
}

function toSafeNonNegativeNumber(value: unknown) {
    const number = typeof value === "number" ? value : Number.NaN;
    return Number.isFinite(number) && number >= 0 ? number : null;
}
