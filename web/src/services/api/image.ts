import { imageOperationInputError } from "@/lib/canvas/canvas-image-operation";
import { checkImageMaterialSpecs, imageDataUrlFacts } from "@/lib/canvas/canvas-image-material-specs";
import { platformGenerationProgress } from "./generation-progress";
import { prepareReferenceDataUrls } from "./reference-preparation";
import axios from "axios";
import { platformResultPreviews } from "./platform-result-preview";

import i18n from "@/i18n";
import { buildApiUrl, buildChannelRequestHeaders, resolveModelChannel, resolveModelRequestConfig, resolveModelScript, resolveModelTemplate, withLocalProxy, type AiConfig } from "@/stores/use-config-store";
import { runCustomModelTemplate } from "./custom-template-runner";
import { normalizePluginImages, runModelPlugin } from "./model-plugin";
import { nanoid } from "nanoid";
import { dataUrlToFile } from "@/lib/image-utils";
import { imageToDataUrl } from "@/services/image-storage";
import type { ReferenceImage } from "@/types/image";
import { createPlatformGeneration, isPlatformErrorCode, platformErrorMessage, platformImageContentUrl, platformImageTaskResultOrdinal, readPlatformImageTask, requestPlatformChat, resolvePlatformModel, resolvePlatformModelId, type PlatformGenerationResponse } from "./platform";
import { imagePlatformParameters, selectImageModelParameters, normalizeImageCount, resolveImageGenerationCount } from "@/lib/platform-model-parameters";
import { assertPlatformRemoteCapability } from "./platform-boundary";
import { assertPlatformGenerationIdentity, isClosedPlatformUnrecoverableTask, isConfirmedPlatformSubmissionUnknownRefund, isConfirmedPlatformTaskFailure, isPlatformSubmissionUnknownRefunded, markSubmissionUnknownRefund, platformTaskReviewRequired, throwIfPlatformSubmissionUnknown, withPlatformGenerationIdentity, type PlatformGenerationIdentityOptions } from "./platform-generation-request";
import { createPlatformTaskObservation, isTransientPlatformTaskQueryError, PLATFORM_IMAGE_OBSERVATION_TIMEOUT_MS, PLATFORM_TASK_READ_TIMEOUT_MS, type PlatformTaskObservationOptions } from "./platform-task-observation";

const apiText = (key: string, options?: Record<string, unknown>) => i18n.t(`apiErrors.${key}`, options);

export type AiTextMessage = {
    role: "system" | "user" | "assistant";
    content: string | Array<{ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } }>;
};

type ResponseToolCall = {
    id: string;
    type: "function";
    function: { name: string; arguments: string };
    thoughtSignature?: string;
};

type ResponseInputMessage =
    | AiTextMessage
    | { type: "function_call"; call_id: string; name: string; arguments: string; thoughtSignature?: string }
    | { role: "tool"; tool_call_id: string; content: string };

type ResponseFunctionTool = {
    type: "function";
    function: {
        name: string;
        description?: string;
        parameters: Record<string, unknown>;
        strict?: boolean;
    };
};

type ToolResponseResult = {
    content: string;
    toolCalls: ResponseToolCall[];
};

type ToolChoice = "auto" | "required" | { type: "function"; name: string };
type ResponseMessageContent = AiTextMessage["content"] | string;
type ResponseInputContent = { type: "input_text"; text: string } | { type: "input_image"; image_url: string };
type ResponseInputItem =
    | { role: "system" | "user" | "assistant"; content: string | ResponseInputContent[] }
    | { type: "function_call"; call_id: string; name: string; arguments: string }
    | { type: "function_call_output"; call_id: string; output: string };
type ResponseApiToolDefinition = {
    type: "function";
    name: string;
    description?: string;
    parameters: Record<string, unknown>;
    strict?: boolean;
};
type ResponseApiOutputItem =
    | { type?: "message"; content?: Array<{ type?: string; text?: string }> }
    | { type?: "function_call"; id?: string; call_id?: string; name?: string; arguments?: string };
type ResponseApiPayload = {
    id?: string;
    output?: ResponseApiOutputItem[];
    output_text?: string;
    error?: { message?: string };
    code?: number;
    msg?: string;
};
type ResponseStreamState = { buffer: string; text: string; payload?: ResponseApiPayload; error?: string };

type ImageApiResponse = {
    data?: Array<Record<string, unknown>>;
    error?: { message?: string };
    code?: number;
    msg?: string;
};
export type GeneratedImage = { id: string; dataUrl: string; resultOrdinal?: number };
export type ImageGenerationResult = { images: GeneratedImage[]; error?: string; taskId?: string };
type GeminiPart = {
    text?: string;
    inlineData?: { mimeType?: string; data?: string };
    inline_data?: { mime_type?: string; mimeType?: string; data?: string };
    fileData?: { mimeType?: string; fileUri?: string };
    functionCall?: { id?: string; name?: string; args?: Record<string, unknown> };
    functionResponse?: { id?: string; name?: string; response?: Record<string, unknown> };
    thoughtSignature?: string;
    thought_signature?: string;
};
type GeminiContent = { role?: "user" | "model"; parts: GeminiPart[] };
type GeminiPayload = {
    candidates?: Array<{ content?: { parts?: GeminiPart[] }; finishReason?: string }>;
    models?: Array<{ name?: string }>;
    error?: { message?: string };
    promptFeedback?: { blockReason?: string };
};
type GeminiStreamState = { buffer: string; text: string; toolCalls: ResponseToolCall[]; error?: string };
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

const GEMINI_SUPPORTED_RATIOS = ["1:1", "1:4", "1:8", "2:3", "3:2", "3:4", "4:1", "4:3", "4:5", "5:4", "8:1", "9:16", "16:9", "21:9"];
const GEMINI_IMAGE_SIZE_BY_QUALITY: Record<string, string> = { low: "1K", medium: "2K", high: "4K", standard: "1K", hd: "2K" };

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
        const longSideRaw = Math.sqrt(targetPixels * longRatio);
        longSide = Math.floor(longSideRaw / IMAGE_SIZE_STEP) * IMAGE_SIZE_STEP;
        shortSide = Math.round(longSide / longRatio / IMAGE_SIZE_STEP) * IMAGE_SIZE_STEP;
    } else {
        shortSide = DEFAULT_IMAGE_SHORT_SIDE;
        longSide = Math.round((shortSide * longRatio) / IMAGE_SIZE_STEP) * IMAGE_SIZE_STEP;
    }

    const width = isLandscape ? longSide : shortSide;
    const height = isLandscape ? shortSide : longSide;
    validateImageSize(width, height);
    return `${width}x${height}`;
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

function resolveRequestSize(quality: string | undefined, size: string) {
    const value = size.trim();
    if (!value || value.toLowerCase() === "auto") return undefined;
    const dimensions = parseImageDimensions(value);
    if (dimensions) {
        validateImageSize(dimensions.width, dimensions.height);
        return `${dimensions.width}x${dimensions.height}`;
    }
    if (value.includes(":")) return resolveSize(quality, value);
    throw new Error(apiText("invalidImageSizeFormat"));
}

function resolveGeminiImageConfig(config: AiConfig) {
    const value = config.size.trim();
    const dimensions = parseImageDimensions(value);
    const ratio = dimensions ? `${dimensions.width}:${dimensions.height}` : value;
    const aspectRatio = value && value.toLowerCase() !== "auto" ? closestGeminiAspectRatio(ratio) : undefined;
    const imageSize = supportsGeminiImageSize(config.model) ? resolveGeminiImageSize(config.quality, dimensions) : undefined;
    const image = { ...(aspectRatio ? { aspectRatio } : {}), ...(imageSize ? { imageSize } : {}) };
    return Object.keys(image).length ? { imageConfig: image } : {};
}

function closestGeminiAspectRatio(value: string) {
    const ratio = parseImageRatio(value);
    const target = ratio.width / ratio.height;
    return GEMINI_SUPPORTED_RATIOS.reduce((best, item) => {
        const current = parseRatioValue(item);
        const bestRatio = parseRatioValue(best);
        return Math.abs(current.width / current.height - target) < Math.abs(bestRatio.width / bestRatio.height - target) ? item : best;
    });
}

function resolveGeminiImageSize(quality: string, dimensions: { width: number; height: number } | null) {
    const normalizedQuality = normalizeQuality(quality);
    if (normalizedQuality) return GEMINI_IMAGE_SIZE_BY_QUALITY[normalizedQuality];
    if (!dimensions) return undefined;
    const edge = Math.max(dimensions.width, dimensions.height);
    if (edge <= 768) return "512";
    if (edge <= 1536) return "1K";
    if (edge <= 3072) return "2K";
    return "4K";
}

function supportsGeminiImageSize(model: string) {
    const value = model.toLowerCase();
    return value.includes("gemini-3") || value.includes("3.1") || value.includes("3-pro");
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

function readApiErrorMessage(value: unknown): string {
    if (!value) return "";
    if (typeof value === "string") {
        // The value may be serialized JSON, such as error.message, or a plain-text error.
        try {
            const parsed = JSON.parse(value);
            const inner = readApiErrorMessage(parsed) || value;
            // Treat an empty parsed object such as "{}" as having no useful message.
            if (inner === value && typeof parsed === "object" && Object.keys(parsed).length === 0) return "";
            return inner;
        } catch {
            // Detect HTML error pages.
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
    if (axios.isAxiosError(error)) {
        if (!error.response && error.code === "ERR_NETWORK") return apiText("requestFailed");
        const responseData = error.response?.data;
        // Prefer the API error from the response body.
        const apiMsg = readApiErrorMessage(responseData);
        if (apiMsg) return apiMsg;
        // Infer the error from the HTTP status when the response body has no usable message.
        const statusMsg = readStatusError(error.response?.status, fallback);
        if (statusMsg) return statusMsg;
        // Fall back to Axios's own error message.
        return error.message || fallback;
    }
    if (error instanceof DOMException && error.name === "AbortError") return apiText("requestCanceled");
    return error instanceof Error ? readApiErrorMessage(error.message) || error.message : fallback;
}

function readStatusError(status: number | undefined, fallback: string) {
    if (status === 401 || status === 403) return apiText("authenticationFailed");
    if (status === 429) return apiText("rateLimited");
    if (status === 404) return apiText("notFound");
    if (status === 502) return apiText("badGateway");
    if (status === 503) return apiText("serviceBusy");
    return status ? apiText("httpFailed", { status }) : fallback;
}

function withSystemPrompt(config: AiConfig, prompt: string) {
    const systemPrompt = config.systemPrompt.trim();
    return systemPrompt ? `${systemPrompt}\n\n${prompt}` : prompt;
}

function aiApiUrl(config: AiConfig, path: string) {
    return buildApiUrl(config.baseUrl, path);
}

function aiHeaders(config: AiConfig, contentType?: string) {
    const channel = resolveModelChannel(config, config.model || config.imageModel || config.textModel);
    return {
        Authorization: `Bearer ${config.apiKey}`,
        ...(contentType ? { "Content-Type": contentType } : {}),
        ...buildChannelRequestHeaders(channel),
    };
}

function geminiBaseUrl(config: Pick<AiConfig, "baseUrl">) {
    const normalizedBaseUrl = config.baseUrl.trim().replace(/\/+$/, "");
    const lowerBaseUrl = normalizedBaseUrl.toLowerCase();
    return lowerBaseUrl.endsWith("/v1") || lowerBaseUrl.endsWith("/v1beta") ? normalizedBaseUrl : `${normalizedBaseUrl}/v1beta`;
}

function geminiModelName(model: string) {
    return model.trim().replace(/^models\//, "");
}

function geminiApiUrl(config: Pick<AiConfig, "baseUrl" | "model">, action?: "generateContent" | "streamGenerateContent") {
    const baseUrl = geminiBaseUrl(config);
    if (!action) return withLocalProxy(`${baseUrl}/models`);
    return withLocalProxy(`${baseUrl}/models/${encodeURIComponent(geminiModelName(config.model))}:${action}`);
}

function geminiHeaders(config: Pick<AiConfig, "apiKey"> & Partial<AiConfig>) {
    const channel = config.channels ? resolveModelChannel(config as AiConfig, config.model || config.imageModel || config.textModel || "") : undefined;
    return {
        "x-goog-api-key": config.apiKey,
        "Content-Type": "application/json",
        ...buildChannelRequestHeaders(channel),
    };
}

function withSystemMessage<T extends ResponseInputMessage>(config: AiConfig, messages: T[]): ResponseInputMessage[] {
    const systemPrompt = config.systemPrompt.trim();
    return systemPrompt ? [{ role: "system" as const, content: systemPrompt }, ...messages] : messages;
}

function toResponseInput(messages: ResponseInputMessage[]): ResponseInputItem[] {
    return messages.flatMap((message): ResponseInputItem[] => {
        if ("type" in message) return [message];
        if (message.role === "tool") return [{ type: "function_call_output", call_id: message.tool_call_id, output: message.content }];
        return [{ role: message.role, content: toResponseContent(message.content || "") }];
    });
}

function toResponseContent(content: ResponseMessageContent): string | ResponseInputContent[] {
    if (!Array.isArray(content)) return String(content || "");
    return content.map((item) => (item.type === "text" ? { type: "input_text" as const, text: item.text } : { type: "input_image" as const, image_url: item.image_url.url }));
}

function toResponseTool(tool: ResponseFunctionTool): ResponseApiToolDefinition {
    return {
        type: "function",
        name: tool.function.name,
        description: tool.function.description,
        parameters: tool.function.parameters,
        strict: tool.function.strict,
    };
}

function parseToolResponse(payload: ResponseApiPayload): ToolResponseResult {
    const output = payload.output || [];
    const content =
        payload.output_text ||
        output
            .flatMap((item) => (item.type === "message" ? item.content || [] : []))
            .map((item) => item.text || "")
            .join("");
    const toolCalls = output
        .filter((item): item is Extract<ResponseApiOutputItem, { type?: "function_call" }> => item.type === "function_call")
        .map((item) => ({
            id: item.call_id || item.id || "",
            type: "function" as const,
            function: { name: item.name || "", arguments: item.arguments || "{}" },
        }))
        .filter((item) => item.id && item.function.name);
    return { content, toolCalls };
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function responseErrorMessage(value: unknown) {
    if (!isRecord(value)) return "";
    const error = isRecord(value.error) ? value.error : undefined;
    const response = isRecord(value.response) ? value.response : undefined;
    const responseError = response && isRecord(response.error) ? response.error : undefined;
    return stringValue(value.msg) || stringValue(error?.message) || stringValue(responseError?.message);
}

function stringValue(value: unknown) {
    return typeof value === "string" ? value : "";
}

function validateResponsePayload(payload: ResponseApiPayload) {
    if (typeof payload.code === "number" && payload.code !== 0) throw new Error(payload.msg || apiText("requestFailed"));
    if (payload.error?.message) throw new Error(payload.error.message);
}

function validateGeminiPayload(payload: GeminiPayload) {
    if (payload.error?.message) throw new Error(payload.error.message);
    if (payload.promptFeedback?.blockReason) throw new Error(apiText("geminiRejected", { reason: payload.promptFeedback.blockReason }));
}

async function readFetchError(response: Response, fallback: string) {
    const text = await response.text();
    if (!text) return readStatusError(response.status, fallback);
    try {
        return responseErrorMessage(JSON.parse(text)) || readStatusError(response.status, fallback);
    } catch {
        return text.slice(0, 300) || readStatusError(response.status, fallback);
    }
}

function consumeResponseStreamBlock(block: string, state: ResponseStreamState, onDelta?: (text: string) => void) {
    const data = block
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).replace(/^ /, ""))
        .join("\n")
        .trim();
    if (!data || data === "[DONE]") return;
    const event = JSON.parse(data) as Record<string, unknown>;
    const type = stringValue(event.type);
    const errorMessage = responseErrorMessage(event);
    if (errorMessage) state.error = errorMessage;
    if (type === "response.output_text.delta" && typeof event.delta === "string") {
        state.text += event.delta;
        onDelta?.(state.text);
    }
    if (type === "response.output_text.done" && !state.text && typeof event.text === "string") {
        state.text = event.text;
        onDelta?.(state.text);
    }
    if (type === "response.completed" && isRecord(event.response)) {
        state.payload = event.response as ResponseApiPayload;
    } else if (Array.isArray(event.output)) {
        state.payload = event as ResponseApiPayload;
    }
}

function consumeResponseStreamText(state: ResponseStreamState, text: string, onDelta?: (text: string) => void, flush = false) {
    state.buffer += text;
    for (;;) {
        const match = state.buffer.match(/\r?\n\r?\n/);
        if (!match) break;
        const index = match.index ?? 0;
        consumeResponseStreamBlock(state.buffer.slice(0, index), state, onDelta);
        state.buffer = state.buffer.slice(index + match[0].length);
    }
    if (flush && state.buffer.trim()) {
        consumeResponseStreamBlock(state.buffer, state, onDelta);
        state.buffer = "";
    }
}

async function requestStreamingResponse(config: AiConfig, body: Record<string, unknown>, onDelta?: (text: string) => void, options?: RequestOptions): Promise<ToolResponseResult> {
    const response = await fetch(aiApiUrl(config, "/responses"), {
        method: "POST",
        headers: { ...aiHeaders(config, "application/json"), Accept: "text/event-stream" },
        body: JSON.stringify({ ...body, stream: true }),
        signal: options?.signal,
    });
    if (!response.ok) throw new Error(await readFetchError(response, apiText("requestFailed")));
    if (!response.body) {
        const payload = (await response.json()) as ResponseApiPayload;
        validateResponsePayload(payload);
        return parseToolResponse(payload);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const state: ResponseStreamState = { buffer: "", text: "" };
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        consumeResponseStreamText(state, decoder.decode(value, { stream: true }), onDelta);
        if (state.error) throw new Error(state.error);
    }
    consumeResponseStreamText(state, decoder.decode(), onDelta, true);
    if (state.error) throw new Error(state.error);
    if (!state.payload) return { content: state.text, toolCalls: [] };
    validateResponsePayload(state.payload);
    const result = parseToolResponse(state.payload);
    return { ...result, content: state.text || result.content };
}

function toGeminiBody(config: AiConfig, messages: ResponseInputMessage[], extra?: Record<string, unknown>) {
    const systemText = [
        config.systemPrompt.trim(),
        ...messages.flatMap((message) => (!("type" in message) && message.role === "system" ? [geminiTextContent(message.content)] : [])),
    ]
        .filter(Boolean)
        .join("\n\n");
    const contents = toGeminiContents(messages.filter((message) => ("type" in message ? true : message.role !== "system")));
    return {
        contents,
        ...(systemText ? { systemInstruction: { parts: [{ text: systemText }] } } : {}),
        ...extra,
    };
}

function toGeminiContents(messages: ResponseInputMessage[]): GeminiContent[] {
    const callNameById = new Map<string, string>();
    return messages.flatMap((message): GeminiContent[] => {
        if ("type" in message) {
            callNameById.set(message.call_id, message.name);
            return [{ role: "model", parts: [{ functionCall: { id: message.call_id, name: message.name, args: jsonObject(message.arguments) }, ...(message.thoughtSignature ? { thoughtSignature: message.thoughtSignature } : {}) }] }];
        }
        if (message.role === "tool") {
            const name = callNameById.get(message.tool_call_id) || "tool_result";
            return [{ role: "user", parts: [{ functionResponse: { id: message.tool_call_id, name, response: { result: jsonValue(message.content) } } }] }];
        }
        return [{ role: message.role === "assistant" ? "model" : "user", parts: toGeminiParts(message.content) }];
    });
}

function toGeminiParts(content: ResponseMessageContent): GeminiPart[] {
    if (!Array.isArray(content)) return [{ text: String(content || "") }];
    return content.map((item) => (item.type === "text" ? { text: item.text } : toGeminiImagePart(item.image_url.url)));
}

function toGeminiImagePart(url: string): GeminiPart {
    const match = url.match(/^data:([^;,]+);base64,(.+)$/);
    if (match) return { inlineData: { mimeType: match[1], data: match[2] } };
    return { fileData: { fileUri: url, mimeType: "image/png" } };
}

function geminiTextContent(content: ResponseMessageContent) {
    if (!Array.isArray(content)) return String(content || "");
    return content.map((item) => (item.type === "text" ? item.text : item.image_url.url)).join("\n");
}

function jsonObject(value: string): Record<string, unknown> {
    const parsed = jsonValue(value);
    return isRecord(parsed) ? parsed : {};
}

function jsonValue(value: string): unknown {
    try {
        return JSON.parse(value);
    } catch {
        return value;
    }
}

function toGeminiToolOptions(tools: ResponseFunctionTool[], toolChoice: ToolChoice) {
    if (!tools.length) return {};
    const functionDeclarations = tools.map((tool) => ({
        name: tool.function.name,
        description: tool.function.description,
        parameters: tool.function.parameters,
    }));
    const functionCallingConfig =
        typeof toolChoice === "object"
            ? { mode: "ANY", allowedFunctionNames: [toolChoice.name] }
            : { mode: toolChoice === "required" ? "ANY" : "AUTO" };
    return {
        tools: [{ functionDeclarations }],
        toolConfig: { functionCallingConfig },
    };
}

async function requestGeminiStreamingResponse(config: AiConfig, body: Record<string, unknown>, onDelta?: (text: string) => void, options?: RequestOptions): Promise<ToolResponseResult> {
    const response = await fetch(`${geminiApiUrl(config, "streamGenerateContent")}?alt=sse`, {
        method: "POST",
        headers: geminiHeaders(config),
        body: JSON.stringify(body),
        signal: options?.signal,
    });
    if (!response.ok) throw new Error(await readFetchError(response, apiText("requestFailed")));
    if (!response.body) {
        const payload = (await response.json()) as GeminiPayload;
        return parseGeminiToolResponse(payload);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const state: GeminiStreamState = { buffer: "", text: "", toolCalls: [] };
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        consumeGeminiStreamText(state, decoder.decode(value, { stream: true }), onDelta);
        if (state.error) throw new Error(state.error);
    }
    consumeGeminiStreamText(state, decoder.decode(), onDelta, true);
    if (state.error) throw new Error(state.error);
    return { content: state.text, toolCalls: state.toolCalls };
}

function consumeGeminiStreamText(state: GeminiStreamState, text: string, onDelta?: (text: string) => void, flush = false) {
    state.buffer += text;
    for (;;) {
        const match = state.buffer.match(/\r?\n\r?\n/);
        if (!match) break;
        const index = match.index ?? 0;
        consumeGeminiStreamBlock(state.buffer.slice(0, index), state, onDelta);
        state.buffer = state.buffer.slice(index + match[0].length);
    }
    if (flush && state.buffer.trim()) {
        consumeGeminiStreamBlock(state.buffer, state, onDelta);
        state.buffer = "";
    }
}

function consumeGeminiStreamBlock(block: string, state: GeminiStreamState, onDelta?: (text: string) => void) {
    const data = block
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).replace(/^ /, ""))
        .join("\n")
        .trim();
    if (!data || data === "[DONE]") return;
    const result = parseGeminiToolResponse(JSON.parse(data) as GeminiPayload);
    if (result.content) {
        state.text += result.content;
        onDelta?.(state.text);
    }
    state.toolCalls.push(...result.toolCalls);
}

function parseGeminiToolResponse(payload: GeminiPayload): ToolResponseResult {
    validateGeminiPayload(payload);
    const parts = payload.candidates?.flatMap((candidate) => candidate.content?.parts || []) || [];
    const content = parts.map((part) => part.text || "").join("");
    const toolCalls = parts
        .map((part) => part.functionCall)
        .filter((call): call is NonNullable<GeminiPart["functionCall"]> => Boolean(call?.name))
        .map((call) => {
            const part = parts.find((item) => item.functionCall === call);
            const thoughtSignature = part?.thoughtSignature || part?.thought_signature;
            return {
                id: call.id || nanoid(),
                type: "function" as const,
                function: { name: call.name || "", arguments: JSON.stringify(call.args || {}) },
                ...(thoughtSignature ? { thoughtSignature } : {}),
            };
        });
    return { content, toolCalls };
}

async function requestGeminiImages(config: AiConfig, prompt: string, references: ReferenceImage[], count: number, options?: RequestOptions) {
    const requests = Array.from({ length: count }, () => requestGeminiImagesOnce(config, prompt, references, options));
    return (await Promise.all(requests)).flat();
}

async function requestGeminiImagesOnce(config: AiConfig, prompt: string, references: ReferenceImage[], options?: RequestOptions) {
    const parts: GeminiPart[] = [{ text: prompt }];
    for (const image of references) {
        parts.push(toGeminiImagePart(await imageToDataUrl(image, options)));
    }
    options?.signal?.throwIfAborted();
    const response = await axios.post<GeminiPayload>(
        geminiApiUrl(config, "generateContent"),
        {
            ...toGeminiBody(config, [{ role: "user", content: prompt }], { generationConfig: { responseModalities: ["TEXT", "IMAGE"], ...resolveGeminiImageConfig(config) } }),
            contents: [{ role: "user", parts }],
        },
        { headers: geminiHeaders(config), signal: options?.signal },
    );
    return parseGeminiImagePayload(response.data);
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
    const template = resolveModelTemplate(config, selectedModel);
    if (template) {
        const quality = normalizeQuality(config.quality);
        const requestSize = resolveRequestSize(quality, config.size);
        const channel = resolveModelChannel(config, selectedModel);
        const res = await runCustomModelTemplate({
            capability: "image",
            channel,
            modelName: requestConfig.model,
            template,
            vars: {
                prompt: withSystemPrompt(requestConfig, prompt),
                size: requestSize || config.size || "1024x1024",
                ratio: config.size || "1:1",
                aspectRatio: config.size || "1:1",
                quality: quality || config.quality || "auto",
                count: n,
                images: [],
                systemPrompt: requestConfig.systemPrompt || "",
            },
            signal: options?.signal,
        });
        const items = [
            ...res.base64List.map((b64) => ({ id: nanoid(), dataUrl: b64.startsWith("data:") ? b64 : `data:image/png;base64,${b64}` })),
            ...res.urls.map((url) => ({ id: nanoid(), dataUrl: url })),
        ];
        return imageGenerationResult(items);
    }
    const script = resolveModelScript(config, selectedModel);
    if (script) {
        const quality = normalizeQuality(config.quality);
        const requestSize = resolveRequestSize(quality, config.size);
        const background = normalizeBackground(config.background);
        try {
            const result = await runModelPlugin({
                capability: "image",
                script,
                config: requestConfig,
                prompt: withSystemPrompt(requestConfig, prompt),
                images: [],
                params: { size: requestSize, quality, count: n, ...(background ? { background } : {}) },
                signal: options?.signal,
            });
            return imageGenerationResult(normalizePluginImages(result).map((dataUrl) => ({ id: nanoid(), dataUrl })));
        } catch (error) {
            throw new Error(readAxiosError(error, apiText("requestFailed")));
        }
    }
    if (requestConfig.apiFormat === "gemini") {
        try {
            return imageGenerationResult(await requestGeminiImages(requestConfig, prompt, [], n, options));
        } catch (error) {
            throw new Error(readAxiosError(error, apiText("requestFailed")));
        }
    }
    const quality = normalizeQuality(config.quality);
    const requestSize = resolveRequestSize(quality, config.size);
    const background = normalizeBackground(config.background);
    try {
        const response = await axios.post<ImageApiResponse>(
            aiApiUrl(requestConfig, "/images/generations"),
            {
                model: requestConfig.model,
                prompt: withSystemPrompt(requestConfig, prompt),
                n,
                ...(quality ? { quality } : {}),
                ...(requestSize ? { size: requestSize } : {}),
                ...(background ? { background } : {}),
                // gpt-image models reject response_format; they always return b64.
                ...(/gpt-image/.test(requestConfig.model) ? {} : { response_format: "b64_json" }),
                output_format: IMAGE_OUTPUT_FORMAT,
            },
            {
                headers: aiHeaders(requestConfig, "application/json"),
                signal: options?.signal,
            },
        );
        const images = await parseImagePayload(response.data);
        return imageGenerationResult(images);
    } catch (error) {
        throw new Error(readAxiosError(error, apiText("requestFailed")));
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
    const template = resolveModelTemplate(config, selectedModel);
    if (template) {
        const quality = normalizeQuality(config.quality);
        const requestSize = resolveRequestSize(quality, config.size);
        const channel = resolveModelChannel(config, selectedModel);
        const refs = await Promise.all(references.map((image) => imageToDataUrl(image, options)));
        options?.signal?.throwIfAborted();
        const res = await runCustomModelTemplate({
            capability: "image",
            channel,
            modelName: requestConfig.model,
            template,
            vars: {
                prompt: withSystemPrompt(requestConfig, requestPrompt),
                size: requestSize || config.size || "1024x1024",
                ratio: config.size || "1:1",
                aspectRatio: config.size || "1:1",
                quality: quality || config.quality || "auto",
                count: n,
                images: refs,
                systemPrompt: requestConfig.systemPrompt || "",
            },
            signal: options?.signal,
        });
        const items = [
            ...res.base64List.map((b64) => ({ id: nanoid(), dataUrl: b64.startsWith("data:") ? b64 : `data:image/png;base64,${b64}` })),
            ...res.urls.map((url) => ({ id: nanoid(), dataUrl: url })),
        ];
        return imageGenerationResult(items);
    }
    const script = resolveModelScript(config, selectedModel);
    if (script) {
        const quality = normalizeQuality(config.quality);
        const requestSize = resolveRequestSize(quality, config.size);
        const background = normalizeBackground(config.background);
        const refs = await Promise.all(references.map((image) => imageToDataUrl(image, options)));
        try {
            options?.signal?.throwIfAborted();
            const result = await runModelPlugin({
                capability: "image",
                script,
                config: requestConfig,
                prompt: withSystemPrompt(requestConfig, requestPrompt),
                images: refs,
                params: { size: requestSize, quality, count: n, ...(background ? { background } : {}) },
                signal: options?.signal,
            });
            return imageGenerationResult(normalizePluginImages(result).map((dataUrl) => ({ id: nanoid(), dataUrl })));
        } catch (error) {
            throw new Error(readAxiosError(error, apiText("requestFailed")));
        }
    }
    if (requestConfig.apiFormat === "gemini") {
        try {
            return imageGenerationResult(await requestGeminiImages(requestConfig, requestPrompt, references, n, options));
        } catch (error) {
            throw new Error(readAxiosError(error, apiText("requestFailed")));
        }
    }

    const quality = normalizeQuality(config.quality);
    const requestSize = resolveRequestSize(quality, config.size);
    const background = normalizeBackground(config.background);
    const formData = new FormData();
    formData.set("model", requestConfig.model);
    formData.set("prompt", withSystemPrompt(requestConfig, requestPrompt));
    formData.set("n", String(n));
    // gpt-image models reject response_format; they always return b64.
    if (!/gpt-image/.test(requestConfig.model)) {
        formData.set("response_format", "b64_json");
    }
    formData.set("output_format", IMAGE_OUTPUT_FORMAT);
    if (quality) {
        formData.set("quality", quality);
    }
    if (requestSize) {
        formData.set("size", requestSize);
    }
    if (background) {
        formData.set("background", background);
    }
    const files = await Promise.all(references.map(async (image) => {
        const dataUrl = await imageToDataUrl(image, options);
        options?.signal?.throwIfAborted();
        return dataUrlToFile({ ...image, dataUrl });
    }));
    const imageField = files.length > 1 ? "image[]" : "image";
    files.forEach((file) => formData.append(imageField, file));

    try {
        options?.signal?.throwIfAborted();
        const response = await axios.post<ImageApiResponse>(aiApiUrl(requestConfig, "/images/edits"), formData, { headers: aiHeaders(requestConfig), signal: options?.signal });
        const images = await parseImagePayload(response.data);
        return imageGenerationResult(images);
    } catch (error) {
        throw new Error(readAxiosError(error, apiText("requestFailed")));
    }
}

export async function requestImageQuestion(config: AiConfig, messages: AiTextMessage[], onDelta: (text: string) => void, options?: RequestOptions) {
    if (config.channelMode === "remote") {
        const modelId = await resolvePlatformModelId(config, config.model || config.textModel, "text");
        if (!modelId) throw new Error("模型目录不可用，请重新选择模型");
        const answer = await requestPlatformChat(modelId, messages, options?.signal) || apiText("noContent");
        onDelta(answer);
        return answer;
    }
    assertPlatformRemoteCapability(config, "text");
    const requestConfig = resolveModelRequestConfig(config, config.model || config.textModel);
    const selectedTextModel = config.model || config.textModel;
    const textTemplate = resolveModelTemplate(config, selectedTextModel);
    if (textTemplate) {
        const channel = resolveModelChannel(config, selectedTextModel);
        const lastUserText = [...messages]
            .reverse()
            .map((m) => (typeof m.content === "string" ? m.content : m.content.filter((p) => p.type === "text").map((p) => p.text).join("\n")))
            .find(Boolean) || "";
        const res = await runCustomModelTemplate({
            capability: "text",
            channel,
            modelName: requestConfig.model,
            template: textTemplate,
            vars: {
                prompt: lastUserText,
                messages: withSystemMessage(requestConfig, messages),
                systemPrompt: requestConfig.systemPrompt || "",
            },
            signal: options?.signal,
        });
        const answer = (res.text || "").trim() || apiText("noContent");
        onDelta(answer);
        return answer;
    }
    const script = resolveModelScript(config, selectedTextModel);
    if (script) {
        try {
            const answer = await runModelPlugin<string>({
                capability: "text",
                script,
                config: requestConfig,
                messages: withSystemMessage(requestConfig, messages),
                signal: options?.signal,
                onDelta,
            });
            const text = String(answer ?? "").trim() || apiText("noContent");
            if (text === apiText("noContent")) onDelta(text);
            return text;
        } catch (error) {
            throw new Error(readAxiosError(error, apiText("requestFailed")));
        }
    }
    try {
        if (requestConfig.apiFormat === "gemini") {
            const answer = (await requestGeminiStreamingResponse(requestConfig, toGeminiBody(requestConfig, messages), onDelta, options)).content || apiText("noContent");
            if (answer === apiText("noContent")) onDelta(answer);
            return answer;
        }
        const answer = (await requestStreamingResponse(requestConfig, {
            model: requestConfig.model,
            input: toResponseInput(withSystemMessage(requestConfig, messages)),
            ...(requestConfig.reasoningEffort === "auto" ? {} : { reasoning: { effort: requestConfig.reasoningEffort } }),
        }, onDelta, options)).content || apiText("noContent");
        if (answer === apiText("noContent")) onDelta(answer);
        return answer;
    } catch (error) {
        throw new Error(readAxiosError(error, apiText("requestFailed")));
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

function delay(ms: number, signal?: AbortSignal) {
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
