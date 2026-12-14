import { isCanvasSettingsPopoverTarget } from "@/lib/canvas/canvas-interaction-target";

const ignoredCanvasShortcutSelector = "[contenteditable='true'],[data-canvas-no-zoom],[data-canvas-shortcuts-ignore],.ant-modal,.ant-drawer,.ant-dropdown,.ant-popover";
const blockedCanvasSaveSelector = "[data-canvas-shortcuts-ignore],.ant-modal,.ant-drawer,.ant-dropdown,.ant-popover";

export function ignoresCanvasShortcutTarget(target: EventTarget | null) {
    const element = target instanceof Element ? target : null;
    return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement || isCanvasSettingsPopoverTarget(target) || Boolean(element?.closest(ignoredCanvasShortcutSelector));
}

export function blocksCanvasSaveTarget(target: EventTarget | null) {
    const element = target instanceof Element ? target : null;
    return Boolean(element?.closest(blockedCanvasSaveSelector));
}

export function isCanvasMediaHistoryTarget(target: EventTarget | null) {
    return target instanceof Element && Boolean(target.matches("video,audio") && target.closest("[data-node-id]")) && !blocksCanvasSaveTarget(target);
}
