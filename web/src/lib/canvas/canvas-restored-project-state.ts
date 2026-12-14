import type { CanvasBackgroundMode } from "@/lib/canvas-theme";
import type { CanvasAssistantSession, CanvasConnection, CanvasNodeData, ViewportTransform } from "@/types/canvas";

export type RestoredCanvasProjectState = {
    projectId: string;
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
    chatSessions: CanvasAssistantSession[];
    activeChatId: string | null;
    backgroundMode: CanvasBackgroundMode;
    showImageInfo: boolean;
    viewport: ViewportTransform;
};

export function matchesRestoredCanvasProjectState(restored: RestoredCanvasProjectState | null, current: Omit<RestoredCanvasProjectState, "viewport">) {
    return Boolean(
        restored &&
        restored.projectId === current.projectId &&
        restored.nodes === current.nodes &&
        restored.connections === current.connections &&
        restored.chatSessions === current.chatSessions &&
        restored.activeChatId === current.activeChatId &&
        restored.backgroundMode === current.backgroundMode &&
        restored.showImageInfo === current.showImageInfo,
    );
}

export function matchesRestoredCanvasProjectViewport(restored: RestoredCanvasProjectState | null, current: Pick<RestoredCanvasProjectState, "projectId" | "viewport">) {
    return Boolean(restored && restored.projectId === current.projectId && restored.viewport.x === current.viewport.x && restored.viewport.y === current.viewport.y && restored.viewport.k === current.viewport.k);
}
