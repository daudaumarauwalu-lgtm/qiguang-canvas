import type { CanvasNodeData, CanvasNodeMetadata, CanvasConnection } from "@/types/canvas";
import type { SceneDocument } from "./core/types";

// Compare only on explicit save/close, never on pointer movement.
export function sameSceneContent(left: SceneDocument, right?: SceneDocument): boolean {
    if (!right) return false;
    const content = ({ revision: _revision, ...scene }: SceneDocument) =>
        JSON.stringify({ ...scene, ...(scene.inactiveViews ? { inactiveViews: [...scene.inactiveViews].sort((a, b) => a.id.localeCompare(b.id)) } : {}) }, (_key, value) =>
            value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value,
        );
    return left === right || content(left) === content(right);
}

/** Saving the paper updates its content, never the user's canvas frame. */
export function scenePlanSaveResult(document: { nodes: CanvasNodeData[]; connections: CanvasConnection[] }, sourceId: string, saved: CanvasNodeMetadata, historyId?: string) {
    const source = document.nodes.find((node) => node.id === sourceId);
    if (source?.type !== "scene-plan") throw new Error("调度图已变化，请重新打开后保存");
    const { scenePlanOutputId: _legacyOutput, ...previous } = source.metadata || {};
    const next: CanvasNodeData = {
            ...source,
            metadata: {
                ...previous,
                ...saved,
                status: "success",
                errorDetails: undefined,
                freeResize: false,
                generationHistoryRecordId: historyId,
            },
        };
    // Legacy output nodes and their references belong to existing user documents.
    return { nodes: document.nodes.map((node) => (node.id === sourceId ? next : node)), connections: document.connections };
}
