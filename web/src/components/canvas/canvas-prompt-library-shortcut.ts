type PromptLibraryShortcutEvent = Pick<KeyboardEvent,
    "type" | "code" | "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "isComposing" | "repeat"
>;

export type PromptLibraryShortcutResult = "toggle" | "toggle-pass-through" | "handled" | "ignored";

function isSpace(event: Pick<KeyboardEvent, "code" | "key">) {
    return event.code === "Space" || event.key === " ";
}

export function isPromptLibraryShortcut(event: PromptLibraryShortcutEvent, spaceHeld = false) {
    const completesChord = isSpace(event) || (spaceHeld && (event.key === "Control" || event.key === "Meta"));
    return completesChord && !event.altKey && !event.shiftKey && (event.ctrlKey || event.metaKey);
}

export function hasVisiblePromptLibraryModal(owner: Pick<Document, "querySelectorAll"> = document) {
    return Array.from(owner.querySelectorAll('[aria-modal="true"]')).some((modal) => modal.getClientRects().length > 0);
}

export function createPromptLibraryShortcutController() {
    let cycle: "idle" | "pending" | "handled" | "pass-through" | "suppressed" = "idle";
    let spaceComposing = false;
    let missingSpaceDownArmed = false;
    const isControlDown = (event: PromptLibraryShortcutEvent) => event.type === "keydown" && event.key === "Control" && !event.repeat;
    return {
        matches(event: PromptLibraryShortcutEvent) {
            return isPromptLibraryShortcut(event, cycle === "pending") || isControlDown(event);
        },
        handle(event: PromptLibraryShortcutEvent, blocked: boolean): PromptLibraryShortcutResult {
            if (event.type === "keyup") {
                if (isSpace(event)) {
                    // Sogou can swallow Space keydown while still delivering its keyup.
                    // Require a local Ctrl press and no observed Space down in this cycle.
                    const fallback = missingSpaceDownArmed && cycle === "idle" && event.ctrlKey
                        && isPromptLibraryShortcut(event) && !blocked;
                    cycle = "idle";
                    spaceComposing = false;
                    // Keep release events flowing to the canvas and IME.
                    if (fallback) return "toggle-pass-through";
                }
                if (event.key === "Control") missingSpaceDownArmed = false;
                // Let the canvas and focused input release their own key state.
                return "ignored";
            }
            if (event.type !== "keydown") return "ignored";
            if (isControlDown(event)) {
                missingSpaceDownArmed = cycle === "idle" && event.ctrlKey && !event.altKey && !event.shiftKey && !blocked;
            } else if (event.key !== "Control" && !isSpace(event)) {
                missingSpaceDownArmed = false;
            }
            // A non-repeating keydown starts a new physical press even if the
            // host lost the previous keyup. Repeats never toggle the panel.
            if (event.repeat) {
                if (isSpace(event) && cycle === "idle") cycle = "suppressed";
                return isSpace(event) && cycle === "handled" && !event.isComposing ? "handled" : "ignored";
            }
            if (isSpace(event)) {
                cycle = "pending";
                spaceComposing = event.isComposing;
            }
            if (cycle !== "pending" || !isPromptLibraryShortcut(event, true)) return "ignored";
            if (blocked) {
                cycle = "suppressed";
                return "ignored";
            }
            cycle = spaceComposing || event.isComposing ? "pass-through" : "handled";
            return cycle === "pass-through" ? "toggle-pass-through" : "toggle";
        },
        resetAfterBlur() {
            missingSpaceDownArmed = false;
            cycle = "idle";
            spaceComposing = false;
        },
    };
}
