export type CanvasChromeTool = { id: string };

export function partitionCanvasTouchTools<T extends CanvasChromeTool>(tools: readonly T[], touch: boolean, preferredIds: readonly string[], limit: number) {
    if (!touch) return { primary: [...tools], more: [] as T[] };
    const preferred = new Set(preferredIds);
    const ordered = preferred.size ? [...tools.filter((tool) => preferred.has(tool.id)), ...tools.filter((tool) => !preferred.has(tool.id))] : [...tools];
    const primary = ordered.slice(0, Math.max(0, limit));
    const primaryIds = new Set(primary.map((tool) => tool.id));
    return { primary, more: tools.filter((tool) => !primaryIds.has(tool.id)) };
}

export function resolveCanvasTouchChromeMetrics(touch: boolean, viewportWidth: number, viewportHeight: number) {
    if (!touch) {
        return { historyWidth: 300, historyMaxHeight: 560, minimapWidth: 240, minimapHeight: 160 };
    }
    const phone = viewportWidth <= 480;
    return {
        historyWidth: Math.min(280, Math.max(0, viewportWidth - 16)),
        historyMaxHeight: Math.min(360, Math.floor(viewportHeight / 2)),
        minimapWidth: phone ? 144 : 168,
        minimapHeight: phone ? 96 : 112,
    };
}

// Below this canvas width the ~310px navigation dock and centred ~480px creation
// dock overlap. Keep the navigation/minimap pair above the existing creation dock.
export function canvasDesktopNavigationBottom(width: number) { return width < 1200 ? 96 : 24; }
