import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { PromptLibraryItem } from "@/services/api/prompt-library";
import { CanvasPromptLibraryPanel } from "./canvas-prompt-library-panel";
import { useUserStore } from "@/stores/use-user-store";
import { createPromptLibraryShortcutController, hasVisiblePromptLibraryModal } from "./canvas-prompt-library-shortcut";

export { isPromptLibraryShortcut } from "./canvas-prompt-library-shortcut";

type Target = (item: PromptLibraryItem) => boolean;
type LibraryContext = {
    open: boolean;
    toggle: () => void;
    registerTarget: (target: Target) => () => void;
};
const Context = createContext<LibraryContext | null>(null);
export const useCanvasPromptLibrary = () => useContext(Context);

/** Page-local target only: never scans arbitrary inputs or holds a canvas document. */
export function CanvasPromptLibraryProvider({ children, accountId, canEdit }: { children: ReactNode; accountId: string; canEdit: () => boolean }) {
    const [open, setOpen] = useState(false);
    const [sessionKey, setSessionKey] = useState(0);
    const target = useRef<Target | null>(null);
    const canEditRef = useRef(canEdit);
    canEditRef.current = canEdit;
    const shortcutController = useRef<ReturnType<typeof createPromptLibraryShortcutController> | null>(null);
    shortcutController.current ??= createPromptLibraryShortcutController();
    const toggle = useCallback(() => setOpen((value) => !value), []);
    const close = useCallback(() => setOpen(false), []);
    const insert = useCallback((item: PromptLibraryItem) => canEditRef.current() && Boolean(target.current?.(item)), []);
    const registerTarget = useCallback((next: Target) => {
        target.current = next;
        return () => {
            if (target.current === next) target.current = null;
        };
    }, []);
    useEffect(() => {
        return useUserStore.subscribe((current, previous) => {
            if (current.user?.id !== previous.user?.id || (current.sessionStatus !== previous.sessionStatus && ["anonymous", "stale", "blocked"].includes(current.sessionStatus))) {
                setSessionKey((value) => value + 1);
            }
        });
    }, []);
    useEffect(() => {
        const handleShortcut = (event: KeyboardEvent) => {
            const controller = shortcutController.current!;
            const blocked = !event.repeat && controller.matches(event) && hasVisiblePromptLibraryModal();
            const result = controller.handle(event, blocked);
            if (result === "ignored") return;
            if (result !== "toggle-pass-through") {
                event.preventDefault();
                // Modifier events still reach the canvas so it can release a
                // Space-first temporary pan. Only Space is consumed.
                if (event.code === "Space" || event.key === " ") event.stopImmediatePropagation();
            }
            if (result === "toggle" || result === "toggle-pass-through") toggle();
        };
        const releaseShortcutCycle = () => shortcutController.current!.resetAfterBlur();
        window.addEventListener("keydown", handleShortcut, true);
        window.addEventListener("keyup", handleShortcut, true);
        window.addEventListener("blur", releaseShortcutCycle);
        return () => {
            window.removeEventListener("keydown", handleShortcut, true);
            window.removeEventListener("keyup", handleShortcut, true);
            window.removeEventListener("blur", releaseShortcutCycle);
        };
    }, [toggle]);
    const value = useMemo(() => ({ open, toggle, registerTarget }), [open, toggle, registerTarget]);
    return (
        <Context.Provider value={value}>
            {children}
            <CanvasPromptLibraryPanel key={`${accountId}:${sessionKey}`} open={open} accountId={accountId} onClose={close} onInsert={insert} />
        </Context.Provider>
    );
}
