export const CANVAS_RESOURCE_MENTION_PANEL_WIDTH = 320;
const GAP = 6;
const VIEWPORT_MARGIN = 8;

export type CanvasResourceMentionAnchor = {
    left: number;
    right: number;
    top: number;
    bottom: number;
};

export type CanvasResourceMentionViewport = { left: number; top: number; width: number; height: number };
export type CanvasResourceMentionLayout = {
    left: number;
    top: number;
    height: number;
    maxHeight: number;
    mainWidth: number;
    compact: boolean;
    detailSide: "left" | "right";
};

export function resolveCanvasResourceMentionLayout(
    anchor: CanvasResourceMentionAnchor,
    viewport: CanvasResourceMentionViewport,
    showDetail: boolean,
    touch = false,
    contentHeight?: number,
): CanvasResourceMentionLayout {
    const right = viewport.left + viewport.width;
    const bottom = viewport.top + viewport.height;
    const availableWidth = Math.max(0, viewport.width - VIEWPORT_MARGIN * 2);
    const availableHeight = Math.max(0, viewport.height - VIEWPORT_MARGIN * 2);
    const mainWidth = Math.min(CANVAS_RESOURCE_MENTION_PANEL_WIDTH, availableWidth);
    const maxHeight = mentionPanelHeight(viewport, availableHeight, touch);
    const height = Math.min(maxHeight, Math.max(0, contentHeight ?? maxHeight));
    const pairedWidth = mainWidth + GAP + CANVAS_RESOURCE_MENTION_PANEL_WIDTH;
    const compact = showDetail && (touch || availableWidth < pairedWidth);
    const actualWidth = compact || !showDetail ? mainWidth : pairedWidth;
    let detailSide: CanvasResourceMentionLayout["detailSide"] = "right";
    let left = clamp(anchor.left, viewport.left + VIEWPORT_MARGIN, right - VIEWPORT_MARGIN - actualWidth);

    if (showDetail && !compact) {
        const rightFits = anchor.left + pairedWidth <= right - VIEWPORT_MARGIN;
        const leftFits = anchor.left - CANVAS_RESOURCE_MENTION_PANEL_WIDTH - GAP >= viewport.left + VIEWPORT_MARGIN
            && anchor.left + mainWidth <= right - VIEWPORT_MARGIN;
        if (!rightFits && leftFits) {
            detailSide = "left";
            left = anchor.left - CANVAS_RESOURCE_MENTION_PANEL_WIDTH - GAP;
        } else if (!rightFits) {
            const spaceOnLeft = anchor.left - viewport.left;
            const spaceOnRight = right - anchor.left;
            detailSide = spaceOnLeft > spaceOnRight ? "left" : "right";
            left = clamp(
                detailSide === "left" ? anchor.left - CANVAS_RESOURCE_MENTION_PANEL_WIDTH - GAP : anchor.left,
                viewport.left + VIEWPORT_MARGIN,
                right - VIEWPORT_MARGIN - pairedWidth,
            );
        }
    }

    const below = anchor.bottom + GAP;
    const above = anchor.top - GAP - height;
    const top = below >= viewport.top + VIEWPORT_MARGIN && below + height <= bottom - VIEWPORT_MARGIN
        ? below
        : above >= viewport.top + VIEWPORT_MARGIN && above + height <= bottom - VIEWPORT_MARGIN
            ? above
            : clamp(below, viewport.top + VIEWPORT_MARGIN, bottom - VIEWPORT_MARGIN - height);

    return { left, top, height, maxHeight, mainWidth, compact, detailSide };
}

function mentionPanelHeight(viewport: CanvasResourceMentionViewport, availableHeight: number, touch: boolean) {
    if (!touch) return Math.min(availableHeight, viewport.height * 0.5);

    const shortSide = Math.min(viewport.width, viewport.height);
    const landscapePhone = viewport.width > viewport.height && shortSide < 600;
    const tablet = shortSide >= 600;
    const ratio = tablet ? 0.44 : landscapePhone ? 0.46 : 0.42;
    const minimum = tablet ? 200 : landscapePhone ? 128 : 180;
    const maximum = tablet ? 360 : landscapePhone ? 240 : 320;
    const target = Math.min(maximum, Math.max(Math.min(minimum, availableHeight), viewport.height * ratio));
    return Math.min(availableHeight, target);
}

function clamp(value: number, min: number, max: number) {
    return Math.min(Math.max(value, min), Math.max(min, max));
}
