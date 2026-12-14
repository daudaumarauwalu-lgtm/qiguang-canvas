export type PromptPanelLayout = { left: number; top: number; width: number; height: number; maxHeight: number };

const gap = 12;

export function ceilPromptContentHeight(height: number) {
    // Range geometry can report 181.0000305 for 181px after scrolling. Plain
    // ceil turns that noise into a 1px resize/scroll feedback loop. Only snap
    // within 0.001 CSS px of an integer; real fractions still round upward.
    const integer = Math.round(height);
    return Math.abs(height - integer) < 0.001 ? integer : Math.ceil(height);
}

export function fitTouchPromptPanel({ left, top, width: availableWidth, height: availableHeight, anchorX, anchorY, expanded, editing = false, contentHeight = 420 }: {
    left: number; top: number; width: number; height: number; anchorX: number; anchorY: number; expanded: boolean; editing?: boolean; contentHeight?: number;
}): PromptPanelLayout {
    const width = Math.max(0, Math.min(expanded ? 640 : 360, availableWidth - gap * 2));
    const maxHeight = Math.max(0, Math.min(expanded ? 420 : 300, availableHeight - gap * 2));
    const height = Math.max(0, Math.min(contentHeight, maxHeight));
    // Reserve the growth envelope so typing does not recenter the card.
    const stableTop = expanded ? top + (availableHeight - maxHeight) / 2
        : editing ? Math.max(top + gap, Math.min(anchorY + gap, top + availableHeight - gap - maxHeight)) : anchorY + gap;
    return {
        left: expanded ? left + (availableWidth - width) / 2
            : editing ? Math.max(left + gap, Math.min(anchorX - width / 2, left + availableWidth - gap - width)) : anchorX - width / 2,
        top: stableTop,
        width, height, maxHeight,
    };
}

// Keep the panel directly below its node. Position is intentionally not
// clamped to the viewport: a node near an edge should keep its panel attached
// instead of making the panel jump away and cover another node.
export function fitPromptPanel({ anchorX, anchorY, width, height, maxHeight }: { anchorX: number; anchorY: number; width: number; height: number; maxHeight: number }): PromptPanelLayout {
    const safeWidth = Math.max(0, width);
    const safeHeight = Math.max(0, Math.min(height, maxHeight));
    return {
        left: anchorX - safeWidth / 2,
        top: anchorY + gap,
        width: safeWidth,
        height: safeHeight,
        maxHeight: Math.max(0, maxHeight),
    };
}

export function resolvePromptPanelHeight({
    viewportHeight, collapsed, chromeHeight, minimumHeight, naturalContentHeight,
}: {
    viewportHeight: number;
    collapsed: boolean;
    chromeHeight: number;
    minimumHeight: number;
    naturalContentHeight: number;
}) {
    const maxHeight = Math.max(0, viewportHeight * 0.5);
    const minimumContentHeight = Math.max(80, minimumHeight - chromeHeight);
    const canCollapse = naturalContentHeight > minimumContentHeight + 1;
    const contentHeight = collapsed ? minimumContentHeight : Math.max(minimumContentHeight, naturalContentHeight);
    const height = Math.min(maxHeight, chromeHeight + contentHeight);
    return { height, maxHeight, canCollapse };
}
