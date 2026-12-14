import type { CanvasConnection, CanvasNodeData } from "@/types/canvas";
import { selectedCanvasGenerationCardView } from "@/lib/canvas/canvas-generation-cards";
import { resolveCanvasTaskImagePreview, type CanvasTransientTaskImage } from "./canvas-task-image-preview";

export type CanvasDownloadableMediaKind = "image" | "video" | "audio";

export type CanvasDownloadableMedia = {
    nodeId: string;
    originalSourceNodeId: string;
    kind: CanvasDownloadableMediaKind;
    storageKey?: string;
    content?: string;
    mimeType?: string;
    sourceIdentity: string;
    taskId?: string;
    resultOrdinal?: number;
};

type CanvasMediaSource = Omit<CanvasDownloadableMedia, "nodeId">;
export type CanvasDownloadTaskPreview = { scope: string; taskId: string; runId: string };
export type CanvasDownloadTaskContext = { scope: string; projectId: string; previews: Readonly<Record<string, CanvasDownloadTaskPreview>>; imagePreviews?: Readonly<Record<string, readonly CanvasTransientTaskImage[]>> };

const mediaKinds = new Set<CanvasDownloadableMediaKind>(["image", "video", "audio"]);

export function resolveCanvasDownloadableMedia(nodes: readonly CanvasNodeData[], connections: readonly CanvasConnection[], selectedNodeIds: ReadonlySet<string>, tasks?: CanvasDownloadTaskContext, imageSlotId?: string) {
    const nodesById = new Map(nodes.map((node) => [node.id, node]));
    const entries: CanvasDownloadableMedia[] = [];
    const seen = new Set<string>();
    const skipped = { total: 0, unsupported: 0, empty: 0, duplicate: 0 };

    for (const node of expandSelectedNodes(nodes, selectedNodeIds)) {
        if (node.type === "group") continue;
        const preview = tasks?.previews[node.id];
        const card = selectedCanvasGenerationCardView(node)?.card;
        const selectedTask = (node.type === "video" || node.type === "audio") && preview && preview.scope === tasks?.scope
            && preview.taskId === (node.type === "audio" ? node.metadata?.audioTaskId : node.metadata?.videoTaskId) && preview.runId === node.metadata?.generationRunId
            && (card ? card.taskId === preview.taskId || card.id === preview.runId : !node.metadata?.content && !node.metadata?.storageKey);
        const imagePreview = tasks && resolveCanvasTaskImagePreview(node, tasks.imagePreviews?.[node.id], tasks.scope, imageSlotId);
        if (imageSlotId && node.type === "image" && !imagePreview && !node.metadata?.images?.some(item => item.id === imageSlotId)) {
            skipped.empty += 1;
            skipped.total += 1;
            continue;
        }
        const source: CanvasMediaSource | null = imagePreview
            ? { originalSourceNodeId: node.id, kind: "image", taskId: imagePreview.taskId, resultOrdinal: imagePreview.resultOrdinal, sourceIdentity: `task:${imagePreview.taskId}:${imagePreview.resultOrdinal}` }
            : selectedTask
            ? { originalSourceNodeId: node.id, kind: node.type as "video" | "audio", taskId: preview.taskId, sourceIdentity: `task:${preview.taskId}:0` }
            : resolveNodeMediaSource(node, nodesById, connections);
        if (!source || seen.has(source.sourceIdentity)) {
            const reason = source ? "duplicate" : isMediaKind(node.type) || (node.type === "panorama:viewer" || node.type === "scene-plan") ? "empty" : "unsupported";
            skipped[reason] += 1;
            skipped.total += 1;
            continue;
        }
        seen.add(source.sourceIdentity);
        entries.push({ nodeId: node.id, ...source });
    }

    return { entries, skipped };
}

function expandSelectedNodes(nodes: readonly CanvasNodeData[], selectedNodeIds: ReadonlySet<string>) {
    const selected = new Set(selectedNodeIds);
    const members = new Map<string, CanvasNodeData[]>();
    for (const node of nodes) {
        const groupId = node.metadata?.groupId;
        if (groupId) members.set(groupId, [...(members.get(groupId) || []), node]);
    }
    const expanded = new Set<string>();
    const addGroupMembers = (groupId: string) => {
        if (expanded.has(groupId)) return;
        expanded.add(groupId);
        for (const node of members.get(groupId) || []) {
            selected.add(node.id);
            if (node.type === "group") addGroupMembers(node.id);
        }
    };
    for (const node of nodes) if (selected.has(node.id) && node.type === "group") addGroupMembers(node.id);
    return nodes.filter((node) => selected.has(node.id));
}

function resolveNodeMediaSource(node: CanvasNodeData, nodesById: ReadonlyMap<string, CanvasNodeData>, connections: readonly CanvasConnection[]): CanvasMediaSource | null {
    if ((node.type === "panorama:viewer" || node.type === "scene-plan")) {
        const own = asMediaSource(node, "image");
        if (own) return own;
        for (const connection of connections) {
            if (connection.toNodeId !== node.id) continue;
            const upstream = nodesById.get(connection.fromNodeId);
            if (!upstream) continue;
            const source = asMediaSource(upstream, "image");
            if (source) return source;
        }
        return null;
    }
    return isMediaKind(node.type) ? asMediaSource(node, node.type) : null;
}

function isMediaKind(type: string): type is CanvasDownloadableMediaKind {
    return mediaKinds.has(type as CanvasDownloadableMediaKind);
}

function asMediaSource(node: CanvasNodeData, kind: CanvasDownloadableMediaKind): CanvasMediaSource | null {
    if (selectedCanvasGenerationCardView(node)) return null;
    const storageKey = node.metadata?.storageKey;
    const content = node.metadata?.content;
    if (!storageKey && !content) return null;
    return {
        originalSourceNodeId: node.id,
        kind,
        ...(storageKey ? { storageKey } : {}),
        ...(content ? { content } : {}),
        ...(node.metadata?.mimeType ? { mimeType: node.metadata.mimeType } : {}),
        sourceIdentity: storageKey ? `storage:${storageKey}` : `content:${content}`,
    };
}
