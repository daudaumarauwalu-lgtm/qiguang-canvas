import type { CanvasNodeData, ConnectionHandle, Position, ViewportTransform } from "@/types/canvas";

// Fixed canvas units: 22 / 236.25 is about 9% of a default 16:9 node height.
const CONNECTION_HANDLE_VISUAL_DIAMETER = 22;

export const CONNECTION_HANDLE_GEOMETRY = {
    visualDiameter: CONNECTION_HANDLE_VISUAL_DIAMETER,
    anchorRadius: CONNECTION_HANDLE_VISUAL_DIAMETER / 2,
    plusSize: 13,
    // The visible circle and pointer target share one canvas-space size.
    hitWidth: CONNECTION_HANDLE_VISUAL_DIAMETER,
    hitHeight: CONNECTION_HANDLE_VISUAL_DIAMETER,
    visibleGap: 4,
    hoverMagnetRadiusX: 36,
    hoverMagnetRadiusY: 56,
    dropRadius: 56,
} as const;

export const CONNECTION_HANDLE_DROP_RADIUS = CONNECTION_HANDLE_GEOMETRY.dropRadius;

export type ConnectionHandleDescriptor = {
    key: string;
    nodeId: string;
    nodeTitle: string;
    handleType: "source" | "target";
    zoom: number;
    anchorX: number;
    anchorY: number;
};

type ScreenNodeRect = {
    nodeId: string;
    left: number;
    top: number;
    right: number;
    bottom: number;
};

export type ConnectionHandleLayout = {
    handles: ConnectionHandleDescriptor[];
    nodeRects: ScreenNodeRect[];
};

export type ConnectionHandleTarget = ConnectionHandleDescriptor & {
    visible: boolean;
    x: number;
    y: number;
};

export type ConnectionHandleVisual = {
    x: number;
    y: number;
    opacity: number;
    scale: number;
};

export function translateConnectionHandleVisualWithAnchor(
    visual: ConnectionHandleVisual,
    previousAnchor: Pick<ConnectionHandleDescriptor, "anchorX" | "anchorY">,
    nextAnchor: Pick<ConnectionHandleDescriptor, "anchorX" | "anchorY">,
): ConnectionHandleVisual {
    return {
        ...visual,
        x: visual.x + nextAnchor.anchorX - previousAnchor.anchorX,
        y: visual.y + nextAnchor.anchorY - previousAnchor.anchorY,
    };
}

export function isPrimaryConnectionButton(button: number) {
    return button === 0;
}

function isInsideViewport(rect: ScreenNodeRect, viewportSize?: { width: number; height: number }, zoom = 1) {
    if (!viewportSize) return true;
    const marginX = (CONNECTION_HANDLE_GEOMETRY.anchorRadius + CONNECTION_HANDLE_GEOMETRY.visibleGap + CONNECTION_HANDLE_GEOMETRY.hoverMagnetRadiusX) * zoom;
    const marginY = CONNECTION_HANDLE_GEOMETRY.hoverMagnetRadiusY * zoom;
    return rect.right >= -marginX && rect.left <= viewportSize.width + marginX && rect.bottom >= -marginY && rect.top <= viewportSize.height + marginY;
}

export function buildConnectionHandleLayout(nodes: CanvasNodeData[], viewport: ViewportTransform, hasSourceHandle: (nodeType: string) => boolean, viewportSize?: { width: number; height: number }): ConnectionHandleLayout {
    const handles: ConnectionHandleDescriptor[] = [];
    const nodeRects: ScreenNodeRect[] = [];

    for (const node of nodes) {
        const left = viewport.x + node.position.x * viewport.k;
        const top = viewport.y + node.position.y * viewport.k;
        const width = node.width * viewport.k;
        const height = node.height * viewport.k;
        const rect = { nodeId: node.id, left, top, right: left + width, bottom: top + height };
        if (!isInsideViewport(rect, viewportSize, viewport.k)) continue;

        nodeRects.push(rect);
        const anchorY = top + height / 2;
        const anchorOffset = (CONNECTION_HANDLE_GEOMETRY.anchorRadius + CONNECTION_HANDLE_GEOMETRY.visibleGap) * viewport.k;
        if (node.type !== "group") {
            handles.push({ key: `${node.id}:target`, nodeId: node.id, nodeTitle: node.title, zoom: viewport.k, handleType: "target", anchorX: left - anchorOffset, anchorY });
        }
        if (hasSourceHandle(node.type)) {
            handles.push({ key: `${node.id}:source`, nodeId: node.id, nodeTitle: node.title, zoom: viewport.k, handleType: "source", anchorX: left + width + anchorOffset, anchorY });
        }
    }

    return { handles, nodeRects };
}

function findHoveredNodeId(nodeRects: ScreenNodeRect[], pointer: Position) {
    for (let index = nodeRects.length - 1; index >= 0; index -= 1) {
        const rect = nodeRects[index];
        if (pointer.x >= rect.left && pointer.x <= rect.right && pointer.y >= rect.top && pointer.y <= rect.bottom) return rect.nodeId;
    }
    return null;
}

function canReceiveConnection(handle: ConnectionHandleDescriptor, connectingHandle?: ConnectionHandle | null) {
    if (!connectingHandle) return true;
    return handle.nodeId !== connectingHandle.nodeId && handle.handleType !== connectingHandle.handleType;
}

function findMagnetizedHandle(handles: ConnectionHandleDescriptor[], pointer: Position, connectingHandle?: ConnectionHandle | null) {
    let nearest: ConnectionHandleDescriptor | null = null;
    let nearestNormalizedDistance = 1;

    for (const handle of handles) {
        if (!canReceiveConnection(handle, connectingHandle)) continue;
        const dx = (pointer.x - handle.anchorX) / (CONNECTION_HANDLE_GEOMETRY.hoverMagnetRadiusX * handle.zoom);
        const dy = (pointer.y - handle.anchorY) / (CONNECTION_HANDLE_GEOMETRY.hoverMagnetRadiusY * handle.zoom);
        const normalizedDistance = dx * dx + dy * dy;
        if (normalizedDistance > nearestNormalizedDistance) continue;
        nearest = handle;
        nearestNormalizedDistance = normalizedDistance;
    }

    return nearest;
}

export function resolveConnectionHandleTargets(layout: ConnectionHandleLayout, pointer: Position | null, connectingHandle?: ConnectionHandle | null, referenceSelectionActive = false, touchSelectedNodeIds: readonly string[] = []) {
    const hoveredNodeId = pointer ? findHoveredNodeId(layout.nodeRects, pointer) : null;
    const magnetized = pointer && !referenceSelectionActive ? findMagnetizedHandle(layout.handles, pointer, connectingHandle) : null;
    const originKey = connectingHandle ? `${connectingHandle.nodeId}:${connectingHandle.handleType}` : null;

    const targets = layout.handles.map((handle): ConnectionHandleTarget => {
        // During a connection drag, keep the source handle visible as the
        // single visual affordance. Drop-target detection still uses the full
        // layout below, so hiding target plus buttons does not change where a
        // connection can be released.
        const visible = !referenceSelectionActive && (connectingHandle ? handle.key === originKey : touchSelectedNodeIds.includes(handle.nodeId) || handle.nodeId === hoveredNodeId || handle.key === magnetized?.key);
        // Attraction changes position only; circle size and reach stay in canvas units.
        const followsPointer = visible && handle.key === magnetized?.key && pointer !== null;
        return {
            ...handle,
            visible,
            x: followsPointer ? (handle.handleType === "target" ? Math.min(pointer.x, handle.anchorX) : Math.max(pointer.x, handle.anchorX)) : handle.anchorX,
            y: followsPointer ? pointer.y : handle.anchorY,
        };
    });

    return { targets, hoveredNodeId, magnetizedKey: magnetized?.key || null };
}

export function advanceConnectionHandleVisual(current: ConnectionHandleVisual, target: ConnectionHandleVisual, elapsedMs: number, reducedMotion = false) {
    if (reducedMotion) return { visual: target, settled: true };
    const positionAlpha = 1 - Math.exp(-Math.min(Math.max(elapsedMs, 0), 48) / 58);
    const opacityAlpha = 1 - Math.exp(-Math.min(Math.max(elapsedMs, 0), 48) / 72);
    const next = {
        x: current.x + (target.x - current.x) * positionAlpha,
        y: current.y + (target.y - current.y) * positionAlpha,
        opacity: current.opacity + (target.opacity - current.opacity) * opacityAlpha,
        scale: current.scale + (target.scale - current.scale) * positionAlpha,
    };
    const settled = Math.abs(next.x - target.x) < 0.01 && Math.abs(next.y - target.y) < 0.01 && Math.abs(next.opacity - target.opacity) < 0.001 && Math.abs(next.scale - target.scale) < 0.001;
    return settled ? { visual: target, settled: true } : { visual: next, settled: false };
}
