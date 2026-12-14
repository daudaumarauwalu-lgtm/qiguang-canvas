const CANVAS_SETTINGS_POPOVER_SELECTOR = "[data-canvas-settings-popover]";

/**
 * Settings panels use React portals, so they are canvas descendants in React's
 * event tree while living outside the canvas element in the DOM. Keep this
 * target fact independent of either owner for every input boundary that needs
 * to leave those controls alone.
 */
export function isCanvasSettingsPopoverTarget(target: EventTarget | null) {
    const element = target instanceof Element ? target : null;
    return Boolean(element?.closest(CANVAS_SETTINGS_POPOVER_SELECTOR));
}
