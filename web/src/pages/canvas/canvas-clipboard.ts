import type { CanvasClipboard } from "@/stores/canvas/use-canvas-ui-store";
import { isImportableCanvasMediaFile } from "@/lib/canvas/canvas-generation-helpers";

const NODE_PACKET = "qiguang-canvas-nodes-v1:";
const MAX_PACKET_LENGTH = 4 * 1024 * 1024;

export function isCanvasClipboardNodePacket(text: string) {
    return text.startsWith(NODE_PACKET);
}

const clipboardFailureMessages = {
    CLIPBOARD_TOO_LARGE: "复制内容过大，请分批复制节点",
    CLIPBOARD_INVALID: "复制的节点或素材授权已失效，请从原画布重新复制",
    CLIPBOARD_EMPTY: "剪贴板没有可粘贴的图片、文字或节点，请重新复制",
    CLIPBOARD_NOT_APPLIED: "粘贴未完成，请确认当前画布可编辑后重试；图片导入详情请查看导入提示",
} as const;

export function canvasClipboardError(code: keyof typeof clipboardFailureMessages) {
    return Object.assign(new Error(clipboardFailureMessages[code]), { code });
}

export function canvasClipboardFailureMessage(error: unknown) {
    const code = error && typeof error === "object" ? (error as { code?: string }).code : undefined;
    return code && Object.hasOwn(clipboardFailureMessages, code) ? clipboardFailureMessages[code as keyof typeof clipboardFailureMessages] : "复制或粘贴未完成，请重试；仍失败时可通过画布诊断记录查询原因";
}

export type CanvasClipboardTransfer = { token: string; mediaKind: "image" | "video" | "audio" };
export type CanvasClipboardTransfers = Record<string, CanvasClipboardTransfer>;

export function encodeCanvasClipboard(clipboard: CanvasClipboard, ownerId: string, sourceProjectId?: string,
    transfers?: CanvasClipboardTransfers) {
    const text = NODE_PACKET + JSON.stringify({ ownerId, sourceProjectId, transfers, ...clipboard });
    if (text.length > MAX_PACKET_LENGTH) throw canvasClipboardError("CLIPBOARD_TOO_LARGE");
    return text;
}

export function decodeCanvasClipboard(text: string, ownerId: string): (CanvasClipboard & {
    sourceProjectId?: string; crossAccount: boolean; transfers: CanvasClipboardTransfers;
}) | null {
    if (!text.startsWith(NODE_PACKET) || text.length > MAX_PACKET_LENGTH) return null;
    try {
        const value = JSON.parse(text.slice(NODE_PACKET.length));
        if (typeof value.ownerId !== "string" || !Array.isArray(value.nodes) || !value.nodes.length || !Array.isArray(value.connections)) return null;
        const crossAccount = value.ownerId !== ownerId;
        if (crossAccount && (!value.transfers || typeof value.transfers !== "object" || Array.isArray(value.transfers))) return null;
        const transfers: CanvasClipboardTransfers = {};
        for (const [key, entry] of Object.entries(value.transfers || {})) {
            const transfer = entry as Partial<CanvasClipboardTransfer> | null;
            if (!key || key.length > 512 || !transfer || typeof transfer !== "object"
                || !/^[A-Za-z0-9_-]{43}$/u.test(transfer.token || "")
                || !["image", "video", "audio"].includes(transfer.mediaKind || "")) return null;
            transfers[key] = transfer as CanvasClipboardTransfer;
        }
        if (value.sourceProjectId !== undefined && (typeof value.sourceProjectId !== "string" || value.sourceProjectId.length > 128)) return null;
        const ids = new Set<string>();
        for (const node of value.nodes) {
            if (!node || typeof node.id !== "string" || !node.id || ids.has(node.id) || typeof node.type !== "string"
                || typeof node.title !== "string" || !Number.isFinite(node.position?.x) || !Number.isFinite(node.position?.y)
                || !Number.isFinite(node.width) || node.width <= 0 || !Number.isFinite(node.height) || node.height <= 0) return null;
            const metadata = node.metadata;
            if (metadata !== undefined) {
                if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return null;
                for (const key of ["content", "storageKey", "prompt", "mimeType", "status", "generationHistoryRecordId"]) {
                    if (metadata[key] !== undefined && typeof metadata[key] !== "string") return null;
                }
                for (const key of ["references", "images", "texts"]) if (metadata[key] !== undefined && !Array.isArray(metadata[key])) return null;
                if (metadata.references?.some((item: unknown) => typeof item !== "string")) return null;
            }
            ids.add(node.id);
        }
        if (value.connections.some((edge: { id?: unknown; fromNodeId: string; toNodeId: string }) => !edge || typeof edge.id !== "string" || !ids.has(edge.fromNodeId) || !ids.has(edge.toNodeId))) return null;
        return { nodes: value.nodes, connections: value.connections, sourceProjectId: value.sourceProjectId,
            crossAccount, transfers };
    } catch { return null; }
}

/** Native paste data wins over any previous internal node copy. */
export function readCanvasPaste(data: Pick<DataTransfer, "items" | "files" | "getData">, ownerId: string) {
    // A packet from THIS native clipboard event owns the original identity even
    // when the browser also supplies image bytes. Never consult an old UI copy.
    const text = data.getData("text/plain");
    if (text.startsWith(NODE_PACKET)) {
        const clipboard = decodeCanvasClipboard(text, ownerId);
        return clipboard ? { kind: "nodes" as const, clipboard } : { kind: "invalid" as const };
    }
    const files = Array.from(data.items || [])
        .filter((item) => item.kind === "file")
        .map((item) => item.getAsFile())
        .filter((file): file is File => Boolean(file && isImportableCanvasMediaFile(file)));
    if (!files.length) files.push(...Array.from(data.files || []).filter((file) => isImportableCanvasMediaFile(file)));
    if (files.length) return { kind: "images" as const, files };
    return { kind: "text" as const, text };
}
