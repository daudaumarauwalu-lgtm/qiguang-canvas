import { useEffect, useMemo, useState } from "react";
import { nanoid } from "nanoid";

// One page lifetime, shared by plugin work. React StrictMode may replay effects;
// replace its aborted trial scope instead of leaving the real page cancelled.
export function useCanvasPageScope(projectId: string, accountId: string) {
    const [trial, setTrial] = useState(0);
    const lifetime = useMemo(() => {
        const controller = new AbortController();
        return { controller, scope: { id: nanoid(), projectId, accountId: accountId === "local" ? null : accountId, signal: controller.signal } };
    }, [projectId, accountId, trial]);
    useEffect(() => {
        if (lifetime.controller.signal.aborted) setTrial(value => value + 1);
        return () => lifetime.controller.abort();
    }, [lifetime]);
    return lifetime.scope;
}
