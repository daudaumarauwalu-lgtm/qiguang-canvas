import type { MouseEvent as ReactMouseEvent } from "react";
import type { App } from "antd";
import type { TFunction } from "i18next";

import type { useCanvasEditorAccess } from "@/components/canvas/canvas-editor-access";
import type { usePlatformModelDirectory } from "@/hooks/use-platform-model-directory";
import type { CanvasNodePointerGesture } from "@/lib/canvas/canvas-node-pointer-intent";
import type { CanvasSnapGuide, CanvasSnapLock, CanvasSnapTarget } from "@/lib/canvas/canvas-node-snap";
import type { UploadedImage } from "@/services/image-storage";
import type { Position } from "@/types/canvas";
import type { useCanvasDocument } from "./use-canvas-document";
import type { useCanvasPageScope } from "./use-canvas-page-scope";

export type ConnectionDropTarget = {
    nodeId: string | null;
    isNearNode: boolean;
    duplicate?: boolean;
};

export type BatchConnectionDrag = {
    sourceIds: string[];
    anchor: Position;
};

export type CanvasSelectionModifiers = Pick<ReactMouseEvent, "shiftKey" | "metaKey" | "ctrlKey">;

export type CanvasGenerationRequest = {
    targetNodeId: string;
    originNodeId: string;
    runningNodeId: string;
    controller: AbortController;
};

export type CanvasImageDeliveryReceipt = {
    uploaded: UploadedImage;
    displayUrl: string;
    generationHistoryRecordId?: string;
};

export type CanvasNodeDragState = {
    gesture: CanvasNodePointerGesture;
    copyPending: boolean;
    copySourceIds: Set<string> | null;
    startWorld: Position;
    initialSelectedNodes: { id: string; x: number; y: number }[];
    initialById: Map<string, Position>;
    snapLock: CanvasSnapLock;
    snapTargets: CanvasSnapTarget[];
};

export type CanvasDocumentHandle = ReturnType<typeof useCanvasDocument>;
export type CanvasEditorAccessHandle = ReturnType<typeof useCanvasEditorAccess>;
export type CanvasPageScopeHandle = ReturnType<typeof useCanvasPageScope>;
export type PlatformDirectoryHandle = ReturnType<typeof usePlatformModelDirectory>;
export type AntdMessageApi = ReturnType<typeof App.useApp>["message"];
export type CanvasTranslate = TFunction;

export const NODE_STATUS_IDLE = "idle" as const;
export const NODE_STATUS_LOADING = "loading" as const;
export const NODE_STATUS_SUCCESS = "success" as const;
export const NODE_STATUS_ERROR = "error" as const;

export function pausesAutomaticImageRecovery(error: unknown) {
    const name = error && typeof error === "object" && "name" in error ? String(error.name) : "";
    return ["MediaInspectionUnavailableError", "MediaInspectionTimeoutError", "MediaLocalStorageError"].includes(name);
}

export function sameSnapGuides(current: readonly CanvasSnapGuide[], next: readonly CanvasSnapGuide[]) {
    return current.length === next.length && current.every((guide, index) => {
        const candidate = next[index];
        return candidate?.targetId === guide.targetId
            && candidate.kind === guide.kind
            && candidate.x1 === guide.x1
            && candidate.y1 === guide.y1
            && candidate.x2 === guide.x2
            && candidate.y2 === guide.y2;
    });
}
