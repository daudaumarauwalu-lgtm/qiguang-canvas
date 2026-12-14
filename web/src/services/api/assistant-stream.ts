import { createParser } from "eventsource-parser";
import { isAssistantExecution, type AssistantPublicEvent, type AssistantExecution } from "@/lib/assistant-execution";
export type AssistantResult = { reply?: string; creditsUsed?: number; searchSources?: unknown; execution?: AssistantExecution };
export type AssistantStreamOutcome = { result?: AssistantResult; error?: string; status?: string; execution?: AssistantExecution };
export async function readAssistantStream(response: Response, signal: AbortSignal, observe?: (event: AssistantPublicEvent) => void): Promise<AssistantStreamOutcome> {
    if (!response.body) throw new Error("暂时没有可读取的回答");
    const reader = response.body.getReader(),
        decoder = new TextDecoder();
    let terminal: AssistantStreamOutcome | undefined;
    const parser = createParser({
        onEvent({ data }) {
            const event = JSON.parse(data);
            if (terminal) return;
            if (event.type === "complete") terminal = { result: event.result };
            else if (event.type === "failed") terminal = { error: typeof event.error === "string" ? event.error : "原请求未完成", status: event.status, execution: isAssistantExecution(event.execution) ? event.execution : undefined };
            else if (event.type === "text" && typeof event.text === "string") observe?.({ type: "text", text: event.text });
            else if (event.type === "reset") observe?.({ type: "reset" });
            else if (event.type === 'wait' && typeof event.slow === 'boolean') observe?.({ type: 'wait', slow: event.slow });
            else if (event.type === "phase" && ["accepted", "analyzing", "writing", "settling"].includes(event.phase) && Number.isSafeInteger(event.at)) observe?.({ type: "phase", phase: event.phase, at: event.at });
            else if (event.type === "step" && ["director", "handbook", "search"].includes(event.kind) && ["running", "completed", "failed"].includes(event.status) && Number.isSafeInteger(event.at))
                observe?.({ type: "step", kind: event.kind, status: event.status, at: event.at });
        },
    });
    try {
        while (!terminal) {
            signal.throwIfAborted();
            const chunk = await reader.read();
            if (chunk.done) break;
            parser.feed(decoder.decode(chunk.value, { stream: true }));
        }
        parser.feed(decoder.decode());
        return terminal || {};
    } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
    }
}
