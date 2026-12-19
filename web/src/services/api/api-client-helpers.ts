import axios from "axios";

import i18n from "@/i18n";
import { buildApiUrl, buildChannelRequestHeaders, resolveModelChannel, withLocalProxy, type AiConfig } from "@/stores/use-config-store";
import { humanizeUpstreamRelayError } from "./qiguang-media";

export const apiText = (key: string, options?: Record<string, unknown>) => i18n.t(`apiErrors.${key}`, options);

export function isRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

export function withSystemPrompt(config: AiConfig, prompt: string) {
    const systemPrompt = config.systemPrompt.trim();
    return systemPrompt ? `${systemPrompt}\n\n${prompt}` : prompt;
}

export function aiApiUrl(config: Pick<AiConfig, "baseUrl">, path: string) {
    return buildApiUrl(config.baseUrl, path);
}

export function aiHeaders(config: AiConfig, contentType?: string, selectedModel?: string) {
    const channel = resolveModelChannel(config, selectedModel || config.model || config.imageModel || config.videoModel || config.audioModel || config.textModel);
    return {
        Authorization: `Bearer ${config.apiKey}`,
        ...(contentType ? { "Content-Type": contentType } : {}),
        ...buildChannelRequestHeaders(channel),
    };
}

export function geminiBaseUrl(config: Pick<AiConfig, "baseUrl">) {
    const normalizedBaseUrl = config.baseUrl.trim().replace(/\/+$/, "");
    const lowerBaseUrl = normalizedBaseUrl.toLowerCase();
    return lowerBaseUrl.endsWith("/v1") || lowerBaseUrl.endsWith("/v1beta") ? normalizedBaseUrl : `${normalizedBaseUrl}/v1beta`;
}

export function geminiModelName(model: string) {
    return model.trim().replace(/^models\//, "");
}

export function geminiApiUrl(config: Pick<AiConfig, "baseUrl" | "model">, action?: "generateContent" | "streamGenerateContent") {
    const baseUrl = geminiBaseUrl(config);
    if (!action) return withLocalProxy(`${baseUrl}/models`);
    return withLocalProxy(`${baseUrl}/models/${encodeURIComponent(geminiModelName(config.model))}:${action}`);
}

export function geminiHeaders(config: Pick<AiConfig, "apiKey"> & Partial<AiConfig>, selectedModel?: string) {
    const channel = config.channels
        ? resolveModelChannel(config as AiConfig, selectedModel || config.model || config.imageModel || config.videoModel || config.textModel || "")
        : undefined;
    return {
        "x-goog-api-key": config.apiKey,
        "Content-Type": "application/json",
        ...buildChannelRequestHeaders(channel),
    };
}

export function readApiErrorMessage(value: unknown): string {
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

export function readStatusError(status: number | undefined, fallback: string, compactFallback = false) {
    if (status === 401 || status === 403) return apiText("authenticationFailed");
    if (status === 429) return apiText("rateLimited");
    if (compactFallback) return status ? `${fallback}（${status}）` : fallback;
    if (status === 404) return apiText("notFound");
    if (status === 502) return apiText("badGateway");
    if (status === 503) return apiText("serviceBusy");
    return status ? apiText("httpFailed", { status }) : fallback;
}

export function readAxiosError(error: unknown, fallback: string, options?: { compactStatus?: boolean }) {
    if (axios.isCancel(error)) return apiText("requestCanceled");
    if (axios.isAxiosError(error)) {
        if (!error.response && error.code === "ERR_NETWORK") return apiText("requestFailed");
        const responseData = error.response?.data;
        const apiMsg = readApiErrorMessage(responseData);
        if (apiMsg) return humanizeUpstreamRelayError(apiMsg);
        const statusMsg = readStatusError(error.response?.status, fallback, options?.compactStatus);
        if (statusMsg) return statusMsg;
        return error.message || fallback;
    }
    if (error instanceof DOMException && error.name === "AbortError") return apiText("requestCanceled");
    return error instanceof Error ? humanizeUpstreamRelayError(readApiErrorMessage(error.message) || error.message) : fallback;
}

export async function readAxiosErrorAsync(error: unknown, fallback: string, options?: { compactStatus?: boolean }): Promise<string> {
    if (axios.isAxiosError(error) && error.response?.data instanceof Blob) {
        try {
            const text = await error.response.data.text();
            const apiMsg = readApiErrorMessage(text);
            if (apiMsg) return humanizeUpstreamRelayError(apiMsg);
        } catch {
            // Fall back to sync reader
        }
    }
    return readAxiosError(error, fallback, options);
}

export function delay(ms: number, signal?: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
        if (signal?.aborted) {
            reject(new DOMException("Aborted", "AbortError"));
            return;
        }
        const onAbort = () => {
            clearTimeout(timer);
            signal?.removeEventListener("abort", onAbort);
            reject(new DOMException("Aborted", "AbortError"));
        };
        const timer = setTimeout(() => {
            signal?.removeEventListener("abort", onAbort);
            resolve();
        }, ms);
        signal?.addEventListener("abort", onAbort, { once: true });
    });
}
