export const CANVAS_SCALE_MIN = 0.05;
export const CANVAS_TOUCH_SCALE_MIN = CANVAS_SCALE_MIN;
export const CANVAS_OVERVIEW_SCALE_MAX = 0.4;
export const CANVAS_DESKTOP_OUTLINE_SCALE = 0.2;
export const CANVAS_TOUCH_OUTLINE_SCALE = 0.2;
export const CANVAS_WORK_SCALE_MIN = 0.5;
export const CANVAS_SCALE_MAX = 3;

type CanvasViewportNode = { position: { x: number; y: number }; width: number; height: number; type?: string };
type CanvasViewportSize = { width: number; height: number };
type CanvasViewport = { x: number; y: number; k: number };

function canvasBounds(nodes: ReadonlyArray<CanvasViewportNode>) {
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    for (const node of nodes) {
        if (![node.position.x, node.position.y, node.width, node.height].every(Number.isFinite)) continue;
        left = Math.min(left, node.position.x); top = Math.min(top, node.position.y);
        right = Math.max(right, node.position.x + Math.max(0, node.width)); bottom = Math.max(bottom, node.position.y + Math.max(0, node.height));
    }
    return Number.isFinite(left) ? { left, top, right, bottom } : null;
}

// The full document, never just the culled/visible nodes, determines the floor.
// A small/empty document still permits zooming out to 50%. Keep the existing
// 5% numerical floor for exceptionally large documents.
export function canvasContentMinScale(nodes: ReadonlyArray<CanvasViewportNode>, size: CanvasViewportSize) {
    const bounds = canvasBounds(nodes);
    if (!bounds || size.width <= 0 || size.height <= 0) return 0.5;
    return clampCanvasScale(Math.min(
        size.width * 0.75 / Math.max(1, bounds.right - bounds.left),
        size.height * 0.75 / Math.max(1, bounds.bottom - bounds.top),
    ), CANVAS_SCALE_MIN, 0.5);
}

export function scaleCanvasAtPoint(viewport: CanvasViewport, point: { x: number; y: number }, scale: number) {
    const currentScale = Number.isFinite(viewport.k) && viewport.k > 0 ? viewport.k : CANVAS_SCALE_MIN;
    return { x: point.x - (point.x - viewport.x) / currentScale * scale,
        y: point.y - (point.y - viewport.y) / currentScale * scale, k: scale };
}

export function centerCanvasViewport(nodes: ReadonlyArray<CanvasViewportNode>, size: CanvasViewportSize) {
    if (!nodes.length) return { x: size.width / 2, y: size.height / 2, k: 1 };
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    for (const node of nodes) {
        left = Math.min(left, node.position.x); top = Math.min(top, node.position.y);
        right = Math.max(right, node.position.x + node.width); bottom = Math.max(bottom, node.position.y + node.height);
    }
    return { x: size.width / 2 - (left + right) / 2, y: size.height / 2 - (top + bottom) / 2, k: 1 };
}

export function clampCanvasScale(scale: number, minScale = CANVAS_SCALE_MIN, maxScale = CANVAS_SCALE_MAX) {
    const safeMin = Number.isFinite(minScale) && minScale > 0 ? minScale : CANVAS_SCALE_MIN;
    const safeMax = Number.isFinite(maxScale) && maxScale >= safeMin ? maxScale : Math.max(safeMin, CANVAS_SCALE_MAX);
    const safeScale = Number.isFinite(scale) && scale > 0 ? scale : safeMin;
    return Math.min(Math.max(safeScale, safeMin), safeMax);
}

export function clampCanvasViewport<T extends { k: number }>(viewport: T, minScale = CANVAS_SCALE_MIN, maxScale = CANVAS_SCALE_MAX): T {
    return { ...viewport, k: clampCanvasScale(viewport.k, minScale, maxScale) };
}

export function zoomCanvasAtPoint(viewport: { x: number; y: number; k: number }, point: { x: number; y: number }, deltaY: number, minScale = CANVAS_SCALE_MIN) {
    const currentScale = clampCanvasScale(viewport.k, minScale);
    const factor = Math.pow(1.1, -deltaY / 100);
    const k = clampCanvasScale(currentScale * factor, minScale);
    return {
        x: point.x - ((point.x - viewport.x) / currentScale) * k,
        y: point.y - ((point.y - viewport.y) / currentScale) * k,
        k,
    };
}

export function fitCanvasViewport(
    nodes: ReadonlyArray<CanvasViewportNode>,
    size: CanvasViewportSize,
    options: { minScale?: number; maxScale?: number; padding?: number } = {},
) {
    const bounds = canvasBounds(nodes);
    if (!bounds) return { x: size.width / 2, y: size.height / 2, k: 1 };
    const padding = Number.isFinite(options.padding) ? Math.max(0, options.padding!) : 24;
    const availableWidth = Math.max(1, size.width - padding * 2);
    const availableHeight = Math.max(1, size.height - padding * 2);
    const boundsWidth = Math.max(1, bounds.right - bounds.left);
    const boundsHeight = Math.max(1, bounds.bottom - bounds.top);
    const maxScale = options.maxScale ?? 1;
    const k = clampCanvasScale(Math.min(availableWidth / boundsWidth, availableHeight / boundsHeight, maxScale), options.minScale, maxScale);
    return {
        x: size.width / 2 - ((bounds.left + bounds.right) / 2) * k,
        y: size.height / 2 - ((bounds.top + bounds.bottom) / 2) * k,
        k,
    };
}

// Keep the caller's preferred view whenever it already shows useful content.
// A large transparent group frame is only visible near its upper-left corner.
export function ensureCanvasNodeVisible(nodes: ReadonlyArray<CanvasViewportNode>, size: CanvasViewportSize, viewport: CanvasViewport): CanvasViewport {
    if (size.width <= 0 || size.height <= 0 || !Number.isFinite(viewport.k) || viewport.k <= 0) return viewport;
    const valid = nodes.filter((node) => [node.position.x, node.position.y, node.width, node.height].every(Number.isFinite) && node.width > 0 && node.height > 0);
    const content = valid.filter((node) => node.type !== "group");
    const targets = content.length ? content : valid;
    if (!targets.length) return viewport;

    const targetRect = (node: CanvasViewportNode) => ({
        x: node.position.x,
        y: node.position.y,
        width: node.type === "group" ? Math.min(node.width, 120) : node.width,
        height: node.type === "group" ? Math.min(node.height, 48) : node.height,
    });
    const margin = Math.min(24, size.width / 4, size.height / 4);
    const visible = targets.some((node) => {
        const rect = targetRect(node);
        const left = viewport.x + rect.x * viewport.k;
        const top = viewport.y + rect.y * viewport.k;
        const width = rect.width * viewport.k;
        const height = rect.height * viewport.k;
        const overlapWidth = Math.max(0, Math.min(left + width, size.width - margin) - Math.max(left, margin));
        const overlapHeight = Math.max(0, Math.min(top + height, size.height - margin) - Math.max(top, margin));
        return overlapWidth >= Math.min(48, width / 2, size.width / 4)
            && overlapHeight >= Math.min(48, height / 2, size.height / 4);
    });
    if (visible) return viewport;

    const worldCenterX = (size.width / 2 - viewport.x) / viewport.k;
    const worldCenterY = (size.height / 2 - viewport.y) / viewport.k;
    let nearest = targetRect(targets[0]);
    let bestDistance = Infinity;
    for (const node of targets) {
        const rect = targetRect(node);
        const centerX = rect.x + rect.width / 2;
        const centerY = rect.y + rect.height / 2;
        const distance = (centerX - worldCenterX) ** 2 + (centerY - worldCenterY) ** 2;
        if (distance < bestDistance) { nearest = rect; bestDistance = distance; }
    }
    return {
        x: size.width / 2 - (nearest.x + nearest.width / 2) * viewport.k,
        y: size.height / 2 - (nearest.y + nearest.height / 2) * viewport.k,
        k: viewport.k,
    };
}

export function isCanvasOverviewScale(scale: number) {
    return Number.isFinite(scale) && scale <= CANVAS_OVERVIEW_SCALE_MAX;
}

export function canvasWorkViewportForNode(node: CanvasViewportNode, size: CanvasViewportSize) {
    const width = node.type === "group" ? Math.min(node.width, 120) : node.width;
    const height = node.type === "group" ? Math.min(node.height, 48) : node.height;
    const worldX = node.position.x + Math.max(0, width) / 2;
    const worldY = node.position.y + Math.max(0, height) / 2;
    const k = clampCanvasScale(Math.min((size.width * 0.6) / Math.max(1, width), (size.height * 0.6) / Math.max(1, height)), CANVAS_WORK_SCALE_MIN, 1);
    return { x: size.width / 2 - worldX * k, y: size.height / 2 - worldY * k, k };
}

export function isCanvasOutlineScale(scale: number, touch: boolean) {
    return Number.isFinite(scale) && scale < (touch ? CANVAS_TOUCH_OUTLINE_SCALE : CANVAS_DESKTOP_OUTLINE_SCALE);
}

export function canvasGridScreenSpacing(scale: number, touch: boolean) {
    const spacing = 48 * clampCanvasScale(scale, CANVAS_TOUCH_OUTLINE_SCALE);
    return touch ? Math.max(12, spacing) : spacing;
}
