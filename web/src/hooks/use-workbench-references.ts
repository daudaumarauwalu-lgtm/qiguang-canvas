import { useEffect, useRef, useState, type SetStateAction } from "react";
import { App } from "antd";
import type { ReferenceImage } from "@/types/image";

/** One admission path for uploads, assets and generated results in both studios. */
export function useWorkbenchReferences(validate: (count: number) => string) {
    const { message } = App.useApp();
    const [references, update] = useState<ReferenceImage[]>([]);
    const current = useRef(references);
    const revision = useRef(0);
    useEffect(() => () => { revision.current += 1; }, []);
    const validation = useRef(validate);
    validation.current = validate;
    const setReferences = (action: SetStateAction<ReferenceImage[]>) => {
        revision.current += 1;
        const next = typeof action === "function" ? action(current.current) : action;
        current.current = next;
        update(next);
    };
    const appendReferences = async (count: number, load: () => Promise<ReferenceImage[]>) => {
        const before = validation.current(current.current.length + count);
        if (before) { message.warning(before); return; }
        const started = revision.current;
        try {
            const incoming = await load();
            if (started !== revision.current) return;
            // Another upload, model change or history selection may finish while reading.
            const after = validation.current(current.current.length + incoming.length);
            if (after) { message.warning(after); return; }
            current.current = [...current.current, ...incoming];
            update(current.current);
        } catch (error) {
            message.error(error instanceof Error ? error.message : "参考图读取失败，请重试");
        }
    };
    return { references, setReferences, appendReferences };
}
