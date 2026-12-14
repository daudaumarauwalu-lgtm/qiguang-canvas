export type CanvasSaveShortcutEvent = Pick<KeyboardEvent, "altKey" | "ctrlKey" | "key" | "metaKey" | "repeat" | "preventDefault">;

export function isCanvasSaveShortcut(event: Pick<KeyboardEvent, "altKey" | "ctrlKey" | "key" | "metaKey">) {
    return (event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "s";
}

export function createCanvasSaveShortcutHandler(save: () => Promise<void>) {
    return (event: CanvasSaveShortcutEvent, { allowSave = true } = {}) => {
        if (!isCanvasSaveShortcut(event)) return false;
        event.preventDefault();
        if (!allowSave || event.repeat) return true;
        void save().catch(() => undefined);
        return true;
    };
}
