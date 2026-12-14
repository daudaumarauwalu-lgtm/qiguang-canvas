import { useCallback, useSyncExternalStore } from "react";
import type { CanvasMediaOperations } from "@/pages/canvas/canvas-media-operation";

// Subscribe to one node's existing operation owner, never the entire canvas.
export function useCanvasHistorySelection(operations: CanvasMediaOperations | undefined, nodeId: string) {
    return useSyncExternalStore(
        useCallback(listener => operations?.subscribeSelection(nodeId, listener) || (() => undefined), [operations, nodeId]),
        useCallback(() => operations?.selection(nodeId), [operations, nodeId]),
        () => undefined,
    );
}
