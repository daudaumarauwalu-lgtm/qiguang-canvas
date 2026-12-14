import { MAX_CANVAS_CLOUD_IDENTIFIER_CHARACTERS, MAX_CANVAS_RECENT_EDITED_NODE_IDS } from "@/types/canvas-cloud";

type CanvasRecentNode = { id: string; type?: string };

export function rememberCanvasEditedNodeIds(current: readonly string[], editedNodeIds: readonly string[]) {
    const next: string[] = [];
    const seen = new Set<string>();
    for (const id of [...editedNodeIds].reverse().concat(current as string[])) {
        if (!isCanvasRecentNodeId(id) || seen.has(id)) continue;
        seen.add(id);
        next.push(id);
        if (next.length === MAX_CANVAS_RECENT_EDITED_NODE_IDS) break;
    }
    return next;
}

export function normalizeCanvasRecentEditedNodeIds(value: unknown) {
    if (!Array.isArray(value)) return [];
    const normalized: string[] = [];
    const seen = new Set<string>();
    for (const id of value) {
        if (!isCanvasRecentNodeId(id) || seen.has(id)) continue;
        seen.add(id);
        normalized.push(id);
        if (normalized.length === MAX_CANVAS_RECENT_EDITED_NODE_IDS) break;
    }
    return normalized;
}

export function resolveCanvasRecentEditedNode<T extends CanvasRecentNode>(nodes: readonly T[], recentEditedNodeIds: readonly string[]) {
    const byId = new Map(nodes.map((node) => [node.id, node] as const));
    for (const id of recentEditedNodeIds) {
        const node = byId.get(id);
        if (node) return node;
    }
    return undefined;
}

function isCanvasRecentNodeId(id: unknown): id is string {
    return typeof id === "string" && Array.from(id).length > 0 && Array.from(id).length <= MAX_CANVAS_CLOUD_IDENTIFIER_CHARACTERS;
}
