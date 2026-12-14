export const CANVAS_NODE_SPACING_MIN = 0;
export const CANVAS_NODE_SPACING_DEFAULT = 32;
export const CANVAS_NODE_SPACING_MAX = 128;
export const CANVAS_NODE_SPACING_STEP = 4;

export function normalizeCanvasNodeSpacing(value: unknown) {
    if (typeof value !== "number" || !Number.isFinite(value)) return CANVAS_NODE_SPACING_DEFAULT;
    const bounded = Math.max(CANVAS_NODE_SPACING_MIN, Math.min(CANVAS_NODE_SPACING_MAX, value));
    return Math.round(bounded / CANVAS_NODE_SPACING_STEP) * CANVAS_NODE_SPACING_STEP;
}
