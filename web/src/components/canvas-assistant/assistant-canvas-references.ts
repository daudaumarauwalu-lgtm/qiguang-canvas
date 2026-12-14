import { buildCanvasResourceReferences, getGroupResourceNodes, type CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import type { CanvasNodeData } from "@/types/canvas";
import type { Conversation } from "./assistant-conversations";
import { supportedImage } from "./assistant-conversations";
import { canvasMediaImportSource, isCanvasCloudMediaContentPath } from '@/services/canvas-cloud-media-identity';

/** A session-only selection snapshot. Never persisted as a canvas edit or draft attachment. */
export type AssistantCanvasReference = CanvasResourceReference & { previewKey?: string; file?: File };

function sameReferenceContent(previous: AssistantCanvasReference, current: AssistantCanvasReference) {
    if (previous.kind !== current.kind || previous.text !== current.text || previous.previewKey !== current.previewKey) return false;
    if (previous.storageKey !== current.storageKey) return false;
    if (previous.previewUrl === current.previewUrl) return true;
    // Blob previews and the two private content routes can locate the same immutable storage key.
    // Do not discard query strings on arbitrary URLs, or silently adopt another image/version.
    const aliasesStorage = (url: string | undefined) => !!url && (url.startsWith('blob:') || isCanvasCloudMediaContentPath(previous.storageKey, url));
    return !!previous.storageKey && aliasesStorage(previous.previewUrl) && aliasesStorage(current.previewUrl);
}

export function captureAssistantReferences(selected: readonly string[], nodes: CanvasNodeData[]): AssistantCanvasReference[] {
    const ids = new Set(selected);
    const expanded = nodes.filter(node => ids.has(node.id)).flatMap(node => node.type === "group" ? getGroupResourceNodes(node.id, nodes) : [node]);
    const unique = [...new Map(expanded.map(node => [node.id, node])).values()];
    const byId = new Map(unique.map(node => [node.id, node]));
    return buildCanvasResourceReferences(unique).map(reference => ({ ...reference, previewKey: byId.get(reference.nodeId)?.metadata?.generationHistoryRecordId }));
}

export function updateAssistantReferences(previous: AssistantCanvasReference[], incoming: AssistantCanvasReference[], mode: "replace" | "toggle"): AssistantCanvasReference[] {
    if (!incoming.length) return previous;
    const next = mode === "replace" ? [...previous.filter(item => item.file), ...incoming] : [
        ...previous.filter(item => !incoming.some(candidate => candidate.id === item.id)),
        ...incoming.filter(item => !previous.some(candidate => candidate.id === item.id)),
    ];
    return previous.length === next.length && previous.every((item, index) => {
        const candidate = next[index];
        return item.id === candidate.id && item.kind === candidate.kind && item.nodeId === candidate.nodeId
            && item.title === candidate.title && item.label === candidate.label && item.storageKey === candidate.storageKey
            && item.previewUrl === candidate.previewUrl && item.previewKey === candidate.previewKey && item.text === candidate.text && item.file === candidate.file;
    }) ? previous : next;
}

/** Prepare only supported media at submission, preserving the selected material identity. */
export function withAssistantReferences(thread: Conversation, references: AssistantCanvasReference[], nodes: CanvasNodeData[], cloudProjectId?: string): Conversation {
    const mediaReferences = references.filter(reference => reference.kind === "video" || reference.kind === "audio");
    if (mediaReferences.some(item => item.file || !cloudProjectId)) throw new Error('音视频请先上传到云端画布，再通过“从画布添加”发送。本次消息尚未发送。');
    const attachments = [...thread.attachments];
    const media = [...(thread.media || [])];
    const documents = [...(thread.documents || [])];
    const currentById = new Map(captureAssistantReferences(references.filter(item => !item.file).map(item => item.nodeId), nodes).map(item => [item.nodeId, item]));
    for (const reference of references) {
        const current = currentById.get(reference.nodeId);
        const name = `${reference.label}（${reference.title || '未命名素材'}）`;
        if (!current) throw new Error(nodes.some(node => node.id === reference.nodeId)
            ? `${name}当前没有可用内容，请重新选择或移除这条引用。本次消息尚未发送。`
            : `${name}对应的节点已从画布移除，请移除这条引用或重新选择。本次消息尚未发送。`);
        if (!sameReferenceContent(reference, current)) throw new Error(`${name}的内容或选中版本已变化，请重新选择或移除这条引用。本次消息尚未发送。`);
        if (reference.kind === "text") {
            documents.push({ id: crypto.randomUUID(), name: `${reference.title}.txt`, text: reference.text || "", status: "ready", original: new Blob([reference.text || ""], { type: "text/plain;charset=utf-8" }) });
        } else if (reference.kind === 'video' || reference.kind === 'audio') {
            const identity = canvasMediaImportSource(reference.storageKey, current.previewUrl);
            if (identity?.kind !== 'canvas' || identity.projectId !== cloudProjectId)
                throw new Error(`${name}尚未完成云端保存，请等待保存后重新选择。本次消息尚未发送。`);
            media.push({ nodeId: reference.nodeId, name: reference.title, kind: reference.kind, mediaRef: identity.mediaId });
        } else {
            const content = current.previewUrl || "";
            const identity=canvasMediaImportSource(reference.storageKey,content);
            const image = { id: crypto.randomUUID(), name: reference.title, url: supportedImage.test(content) ? content : "",
                canvasSource:{nodeId:reference.nodeId,...(identity?.kind==='canvas'?{mediaRef:identity.mediaId}:{})},
                ...(!supportedImage.test(content) ? { source: { storageKey: reference.storageKey, url: /^(https?:\/\/|\/(?!\/))/.test(content) ? content : "", previewKey: reference.previewKey } } : {}) };
            attachments.push(image);
        }
    }
    return { ...thread, attachments, documents, ...(media.length ? { media } : {}) };
}
