import { nanoid } from "nanoid";

import { resolveModelChannel, resolveModelRequestConfig, resolveModelScript, resolveModelTemplate, type AiConfig } from "@/stores/use-config-store";
import {
    aiApiUrl,
    aiHeaders,
    apiText,
    geminiApiUrl,
    geminiHeaders,
    isRecord,
    readAxiosError,
    readStatusError,
} from "./api-client-helpers";
import { runCustomModelTemplate } from "./custom-template-runner";
import { runModelPlugin } from "./model-plugin";
import { requestPlatformChat, resolvePlatformModelId } from "./platform";
import { assertPlatformRemoteCapability } from "./platform-boundary";
import { humanizeUpstreamRelayError } from "./qiguang-media";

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

type ToolResponseResult = {
    content: string;
    toolCalls: ResponseToolCall[];
};

type ResponseMessageContent = AiTextMessage["content"] | string;
type ResponseInputContent = { type: "input_text"; text: string } | { type: "input_image"; image_url: string };
type ResponseInputItem =
    | { role: "system" | "user" | "assistant"; content: string | ResponseInputContent[] }
    | { type: "function_call"; call_id: string; name: string; arguments: string }
    | { type: "function_call_output"; call_id: string; output: string };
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

export type GeminiPart = {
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
export type GeminiPayload = {
    candidates?: Array<{ content?: { parts?: GeminiPart[] }; finishReason?: string }>;
    models?: Array<{ name?: string }>;
    error?: { message?: string };
    promptFeedback?: { blockReason?: string };
};
type GeminiStreamState = { buffer: string; text: string; toolCalls: ResponseToolCall[]; error?: string };

function stringValue(value: unknown) {
    return typeof value === "string" ? value : "";
}

function responseErrorMessage(value: unknown) {
    if (!isRecord(value)) return "";
    const error = isRecord(value.error) ? value.error : undefined;
    const response = isRecord(value.response) ? value.response : undefined;
    const responseError = response && isRecord(response.error) ? response.error : undefined;
    return stringValue(value.msg) || stringValue(error?.message) || stringValue(responseError?.message);
}

function validateResponsePayload(payload: ResponseApiPayload) {
    if (typeof payload.code === "number" && payload.code !== 0) throw new Error(payload.msg || apiText("requestFailed"));
    if (payload.error?.message) throw new Error(payload.error.message);
}

export function validateGeminiPayload(payload: GeminiPayload) {
    if (payload.error?.message) throw new Error(payload.error.message);
    if (payload.promptFeedback?.blockReason) throw new Error(apiText("geminiRejected", { reason: payload.promptFeedback.blockReason }));
}

async function readFetchError(response: Response, fallback: string) {
    const text = await response.text();
    if (!text) return readStatusError(response.status, fallback);
    try {
        return humanizeUpstreamRelayError(responseErrorMessage(JSON.parse(text)) || readStatusError(response.status, fallback));
    } catch {
        return humanizeUpstreamRelayError(text.slice(0, 300) || readStatusError(response.status, fallback));
    }
}

class ChatEndpointHttpError extends Error {
    constructor(message: string, readonly status: number) {
        super(message);
    }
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

function consumeChatCompletionStreamBlock(block: string, state: ResponseStreamState, onDelta?: (text: string) => void) {
    const data = block
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).replace(/^ /, ""))
        .join("\n")
        .trim();
    if (!data || data === "[DONE]") return;
    let event: Record<string, unknown>;
    try {
        event = JSON.parse(data) as Record<string, unknown>;
    } catch {
        return;
    }
    const errorMessage = responseErrorMessage(event);
    if (errorMessage) state.error = humanizeUpstreamRelayError(errorMessage);
    const choices = Array.isArray(event.choices) ? (event.choices as Array<Record<string, unknown>>) : [];
    const first = choices[0];
    if (!first) return;
    const delta = isRecord(first.delta) ? first.delta : undefined;
    const message = isRecord(first.message) ? first.message : undefined;
    const chunk = typeof delta?.content === "string"
        ? delta.content
        : typeof message?.content === "string"
          ? message.content
          : "";
    if (chunk) {
        state.text += chunk;
        onDelta?.(state.text);
    }
}

function consumeChatCompletionStreamText(state: ResponseStreamState, text: string, onDelta?: (text: string) => void, flush = false) {
    state.buffer += text;
    for (;;) {
        const match = state.buffer.match(/\r?\n\r?\n/);
        if (!match) break;
        const index = match.index ?? 0;
        consumeChatCompletionStreamBlock(state.buffer.slice(0, index), state, onDelta);
        state.buffer = state.buffer.slice(index + match[0].length);
    }
    if (flush && state.buffer.trim()) {
        consumeChatCompletionStreamBlock(state.buffer, state, onDelta);
        state.buffer = "";
    }
}

function parseChatCompletionJsonContent(payload: unknown): string {
    if (!isRecord(payload)) return "";
    const err = responseErrorMessage(payload);
    if (err) throw new Error(humanizeUpstreamRelayError(err));
    const choices = Array.isArray(payload.choices) ? (payload.choices as Array<Record<string, unknown>>) : [];
    const message = choices[0] && isRecord(choices[0].message) ? choices[0].message : undefined;
    if (typeof message?.content === "string") return message.content;
    if (Array.isArray(message?.content)) {
        return message.content
            .map((part) => (isRecord(part) && typeof part.text === "string" ? part.text : ""))
            .join("");
    }
    return "";
}

async function requestChatCompletionsStreaming(config: AiConfig, messages: AiTextMessage[], onDelta?: (text: string) => void, options?: { signal?: AbortSignal }): Promise<ToolResponseResult> {
    const response = await fetch(aiApiUrl(config, "/chat/completions"), {
        method: "POST",
        headers: { ...aiHeaders(config, "application/json", config.model || config.textModel), Accept: "text/event-stream, application/json" },
        body: JSON.stringify({
            model: config.model,
            messages: withSystemMessage(config, messages),
            stream: true,
            ...(config.reasoningEffort === "auto" ? {} : { reasoning_effort: config.reasoningEffort }),
        }),
        signal: options?.signal,
    });
    if (!response.ok) {
        throw new ChatEndpointHttpError(await readFetchError(response, apiText("requestFailed")), response.status);
    }
    const contentType = String(response.headers.get("content-type") || "").toLowerCase();
    if (!response.body || contentType.includes("application/json")) {
        const payload = await response.json();
        const content = parseChatCompletionJsonContent(payload);
        if (content) onDelta?.(content);
        return { content, toolCalls: [] };
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const state: ResponseStreamState = { buffer: "", text: "" };
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            consumeChatCompletionStreamText(state, decoder.decode(value, { stream: true }), onDelta);
            if (state.error) throw new Error(state.error);
        }
        consumeChatCompletionStreamText(state, decoder.decode(), onDelta, true);
        if (state.error) throw new Error(state.error);
        return { content: state.text, toolCalls: [] };
    } finally {
        await reader.cancel().catch(() => {});
        try {
            reader.releaseLock();
        } catch {}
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
    let event: Record<string, unknown>;
    try {
        event = JSON.parse(data) as Record<string, unknown>;
    } catch {
        return;
    }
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

async function requestStreamingResponse(config: AiConfig, body: Record<string, unknown>, onDelta?: (text: string) => void, options?: { signal?: AbortSignal }): Promise<ToolResponseResult> {
    const response = await fetch(aiApiUrl(config, "/responses"), {
        method: "POST",
        headers: { ...aiHeaders(config, "application/json", config.model || config.textModel), Accept: "text/event-stream" },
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
    try {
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
    } finally {
        await reader.cancel().catch(() => {});
        try {
            reader.releaseLock();
        } catch {}
    }
}

function jsonValue(value: string): unknown {
    try {
        return JSON.parse(value);
    } catch {
        return value;
    }
}

function jsonObject(value: string): Record<string, unknown> {
    const parsed = jsonValue(value);
    return isRecord(parsed) ? parsed : {};
}

function geminiTextContent(content: ResponseMessageContent) {
    if (!Array.isArray(content)) return String(content || "");
    return content.map((item) => (item.type === "text" ? item.text : item.image_url.url)).join("\n");
}

export function toGeminiImagePart(url: string): GeminiPart {
    const match = url.match(/^data:([^;,]+);base64,(.+)$/);
    if (match) return { inlineData: { mimeType: match[1], data: match[2] } };
    return { fileData: { fileUri: url, mimeType: "image/png" } };
}

function toGeminiParts(content: ResponseMessageContent): GeminiPart[] {
    if (!Array.isArray(content)) return [{ text: String(content || "") }];
    return content.map((item) => (item.type === "text" ? { text: item.text } : toGeminiImagePart(item.image_url.url)));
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

export function toGeminiBody(config: AiConfig, messages: ResponseInputMessage[], extra?: Record<string, unknown>) {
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

function consumeGeminiStreamBlock(block: string, state: GeminiStreamState, onDelta?: (text: string) => void) {
    const data = block
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).replace(/^ /, ""))
        .join("\n")
        .trim();
    if (!data || data === "[DONE]") return;
    let parsed: GeminiPayload;
    try {
        parsed = JSON.parse(data) as GeminiPayload;
    } catch {
        return;
    }
    const result = parseGeminiToolResponse(parsed);
    if (result.content) {
        state.text += result.content;
        onDelta?.(state.text);
    }
    state.toolCalls.push(...result.toolCalls);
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

async function requestGeminiStreamingResponse(config: AiConfig, body: Record<string, unknown>, onDelta?: (text: string) => void, options?: { signal?: AbortSignal }): Promise<ToolResponseResult> {
    const response = await fetch(`${geminiApiUrl(config, "streamGenerateContent")}?alt=sse`, {
        method: "POST",
        headers: geminiHeaders(config, config.model || config.textModel),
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
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            consumeGeminiStreamText(state, decoder.decode(value, { stream: true }), onDelta);
            if (state.error) throw new Error(state.error);
        }
        consumeGeminiStreamText(state, decoder.decode(), onDelta, true);
        if (state.error) throw new Error(state.error);
        return { content: state.text, toolCalls: state.toolCalls };
    } finally {
        await reader.cancel().catch(() => {});
        try {
            reader.releaseLock();
        } catch {}
    }
}

export async function requestImageQuestion(config: AiConfig, messages: AiTextMessage[], onDelta: (text: string) => void, options?: { signal?: AbortSignal }) {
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
        try {
            const answer = (await requestChatCompletionsStreaming(requestConfig, messages, onDelta, options)).content || apiText("noContent");
            if (answer === apiText("noContent")) onDelta(answer);
            return answer;
        } catch (chatError) {
            if (
                chatError instanceof ChatEndpointHttpError &&
                (chatError.status === 404 || chatError.status === 405 || /\/v1\/responses|responses\s*api|not\s*found/i.test(chatError.message))
            ) {
                const answer = (await requestStreamingResponse(requestConfig, {
                    model: requestConfig.model,
                    input: toResponseInput(withSystemMessage(requestConfig, messages)),
                    ...(requestConfig.reasoningEffort === "auto" ? {} : { reasoning: { effort: requestConfig.reasoningEffort } }),
                }, onDelta, options)).content || apiText("noContent");
                if (answer === apiText("noContent")) onDelta(answer);
                return answer;
            }
            throw chatError;
        }
    } catch (error) {
        throw new Error(readAxiosError(error, apiText("requestFailed")));
    }
}
