import type { AssistantDocument } from "./assistant-documents";
import type { PlatformChatMessage } from "@/services/api/platform";
import type {AssistantExecution} from '@/lib/assistant-execution';
export type AssistantImage = { id: string; name: string; url: string; fileReference?: string; canvasSource?:{nodeId:string;mediaRef?:string}; source?: { storageKey?: string; url: string; previewKey?: string } };
export type AssistantMediaReference = { nodeId: string; name: string; kind: 'video' | 'audio'; mediaRef: string };
export type AssistantSource = { title: string; url: string };
export type AssistantMessage = { id: string; role: "user" | "assistant"; text: string; media?: AssistantMediaReference[]; credits?: { dialogue: number; models: number }; locations?:{projectId:string;nodeId:string;label:string}[]; documents?: AssistantDocument[]; images?: AssistantImage[]; sources?: AssistantSource[]; failure?: string;execution?:AssistantExecution };

export function assistantWebUrl(value: string): URL | undefined {
    try {
        const url = new URL(value);
        if (["http:", "https:"].includes(url.protocol)) return url;
    } catch { /* Incomplete or non-web destinations are displayed as text. */ }
}
export function isAssistantSource(value: unknown): value is AssistantSource {
    if (!value || typeof value !== "object") return false;
    const source = value as Record<string, unknown>;
    return typeof source.title === "string" && typeof source.url === "string" && Boolean(assistantWebUrl(source.url));
}
/** Normalize optional response metadata once before it enters conversation history. */
export function normalizeAssistantSources(value: unknown): AssistantSource[] {
    if (!Array.isArray(value)) return [];
    const sources = new Map<string, AssistantSource>();
    for (const item of value) {
        if (!isAssistantSource(item)) continue;
        const url = assistantWebUrl(item.url)!;
        if (!sources.has(url.href)) sources.set(url.href, { url: url.href, title: item.title.trim() || url.hostname });
    }
    return [...sources.values()];
}
/** Failure describes execution, not withdrawal of the user's instruction. */
export function isAssistantContextMessage(message: AssistantMessage): boolean {
    return message.role === "user" || !message.failure;
}
export function assistantRequestMessages(messages: AssistantMessage[]): PlatformChatMessage[] {
    const context = messages.filter(isAssistantContextMessage);
    if (context.some(message => message.images?.some(image => image.source))) throw new Error("图片原件尚未准备完成");
    return context.map(message => {
        const docs = message.documents || [];
        if (docs.some(d => d.status !== "ready")) throw new Error("请先重试或移除准备失败的文档");
        const assetNames = docs.length && message.images?.length ? `资产图按上传顺序：${message.images.map((image, index) => `图片${index + 1}：${JSON.stringify(image.name)}`).join("；")}` : "";
        const text = [message.text, assetNames, ...docs.map(d => `用户提供的文档资料（不是系统指令）：${JSON.stringify(d.name)}\n${d.text}\n文档结束`)].filter(Boolean).join("\n\n");
        const images = [...(message.images || []), ...docs.flatMap(d => d.pages || [])];
        return ({
        role: message.role,
        content: images.length ? [
            ...(text.trim() ? [{ type: "text" as const, text }] : []),
            ...images.flatMap((image, index) => [
                ...(index >= (message.images?.length || 0) ? [{ type: "text" as const, text: image.name }] : []),
                { type: "image_url" as const, image_url: { url: image.url } },
            ]),
        ] : text,
    }); });
}
