import { useCallback, useEffect, useRef, useState } from "react";
import { updateAssistantReferences, type AssistantCanvasReference } from "./assistant-canvas-references";

const EMPTY: AssistantCanvasReference[] = [];
const INITIAL = "before-first-open";

/** One in-memory owner per mounted account/project, keyed by the existing conversation identity. */
export function useAssistantCanvasReferences(id: string | undefined, ready: boolean, canChange: boolean) {
    const drafts = useRef(new Map<string, AssistantCanvasReference[]>());
    const target = useRef({ id, ready, canChange });
    target.current = { id, ready, canChange };
    const [, refresh] = useState(0);
    useEffect(() => {
        if (!ready || !id || !drafts.current.has(INITIAL)) return;
        drafts.current.set(id, drafts.current.get(INITIAL)!);
        drafts.current.delete(INITIAL);
        refresh(value => value + 1);
    }, [ready, id]);
    const update = useCallback((incoming: AssistantCanvasReference[], mode: "replace" | "toggle" = "replace") => {
        const current = target.current;
        if (!current.canChange) return;
        const key = current.ready && current.id ? current.id : INITIAL;
        if (key !== INITIAL && drafts.current.has(INITIAL)) {
            drafts.current.set(key, drafts.current.get(INITIAL)!);
            drafts.current.delete(INITIAL);
        }
        const old = drafts.current.get(key) || EMPTY;
        const next = updateAssistantReferences(old, incoming, mode);
        if (next !== old) { drafts.current.set(key, next); refresh(value => value + 1); }
    }, []);
    const clear = useCallback((key: string, submitted?: AssistantCanvasReference[]) => {
        const old = drafts.current.get(key) || EMPTY;
        // A slow response must not clear a newer selection or another conversation.
        if (submitted && old !== submitted) return;
        drafts.current.delete(key);
        refresh(value => value + 1);
    }, []);
    const remove = useCallback((referenceId: string) => {
        const current = target.current;
        if (!current.canChange || !current.id) return;
        const old = drafts.current.get(current.id) || EMPTY;
        drafts.current.set(current.id, old.filter(item => item.id !== referenceId));
        refresh(value => value + 1);
    }, []);
    return { references: (id && drafts.current.get(id)) || (!ready && drafts.current.get(INITIAL)) || EMPTY, update, clear, remove,
        read: (key: string) => drafts.current.get(key) || EMPTY };
}
