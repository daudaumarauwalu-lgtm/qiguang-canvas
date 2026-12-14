/** Revision notifications with acknowledged delivery. Fetch the document only
 * when its revision changes; a reconnect reads current state and edit evidence,
 * so it does not depend on retaining every intermediate notification. */
export function watchCanvasProject<T extends { revision: string }>(runtime: {
    summary: () => Promise<{ revision: string }>;
    read: () => Promise<T>;
    apply: (project: T) => Promise<void>;
    active: () => boolean;
    later: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
    cancel: (timer: ReturnType<typeof setTimeout>) => void;
    onError: (error: unknown) => void;
}) {
    let stopped = false, running = false, wakeAgain = false, denied = false;
    // Skip only the last applied revision or a revision this reader cannot decode.
    // Any later revision, including a rollback, gets a fresh read.
    let handledRevision: string | undefined;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cancel = () => { if (timer !== undefined) runtime.cancel(timer); timer = undefined; };
    const schedule = () => {
        cancel();
        // Two seconds bounds normal update latency without polling media or
        // serializing the local canvas. Failures back off to thirty seconds.
        if (!stopped && !denied) timer = runtime.later(() => void check(), failures ? Math.min(30_000, 2000 * 2 ** failures) : 2000);
    };
    async function check() {
        if (stopped) return;
        if (running) { wakeAgain = true; return; }
        cancel();
        if (!runtime.active()) { schedule(); return; }
        running = true;
        let readingRevision: string | undefined;
        try {
            const summary = await runtime.summary();
            if (stopped || !runtime.active()) return;
            if (summary.revision !== handledRevision) {
                readingRevision = summary.revision;
                const project = await runtime.read();
                if (stopped || !runtime.active()) return;
                await runtime.apply(project);
                if (!stopped && runtime.active()) handledRevision = project.revision;
            }
            failures = 0;
        } catch (error) {
            if (!stopped) {
                if (readingRevision && (error as { saveDiagnostic?: { code?: string } })?.saveDiagnostic?.code === "CANVAS_FIELD_UNSUPPORTED") handledRevision = readingRevision;
                const status = (error as { status?: number })?.status;
                denied = status === 401 || status === 403 || status === 404;
                failures++; runtime.onError(error);
            }
        } finally {
            running = false;
            if (wakeAgain && !stopped) { wakeAgain = false; void check(); }
            else schedule();
        }
    }
    void check();
    return { wake: () => { denied = false; void check(); }, stop: () => { stopped = true; cancel(); } };
}
