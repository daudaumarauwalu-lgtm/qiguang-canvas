import { useEffect, useRef } from "react";
import { invalidateMediaPreviewFamily } from "@/services/media-preview-cache";
import type { CanvasNodeData } from "@/types/canvas";
import { canvasMediaPreviewCacheKey } from "@/services/canvas-media-preview";

function previewKeys(nodes: CanvasNodeData[], scope: string) {
    const keys = new Set<string>();
    for (const node of nodes) {
        if (node.type !== "image" && node.type !== "video") continue;
        const kind = node.type === "video" ? "video" as const : "image" as const;
        const items = [node.metadata, ...(node.metadata?.images || [])];
        for (const item of items) {
            if (!item?.storageKey && !item?.content) continue;
            keys.add(canvasMediaPreviewCacheKey({ scope, kind, storageKey: item.storageKey, fallback: item.content, previewKey: item.generationHistoryRecordId }));
        }
    }
    return keys;
}

// Only removal from this document evicts previews. Merely navigating away or
// moving a node offscreen keeps bounded persistent thumbnails for return trips.
// The cache itself protects shared live consumers; originals/undo stay untouched.
export function useCanvasPreviewRetention(nodes: CanvasNodeData[], scope: string, suspended = false) {
    const previous = useRef({ scope, keys: new Set<string>() });
    useEffect(() => {
        if (suspended && previous.current.scope === scope) return;
        const keys = previewKeys(nodes, scope);
        if (previous.current.scope === scope) {
            for (const key of previous.current.keys) if (!keys.has(key)) invalidateMediaPreviewFamily(key);
        }
        previous.current = { scope, keys };
    }, [nodes, scope, suspended]);
}
