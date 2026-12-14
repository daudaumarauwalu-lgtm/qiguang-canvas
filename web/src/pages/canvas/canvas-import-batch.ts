import type { CanvasNodeData } from "@/types/canvas";
import type { prepareCanvasFile } from "./canvas-file-import";
import type { CanvasMediaOperations } from "./canvas-media-operation";
import { describeCanvasImportError, type CanvasImportError } from "./canvas-import-error";

type Operation = ReturnType<CanvasMediaOperations["begin"]>;
type ApplyFile = Awaited<ReturnType<typeof prepareCanvasFile>>;
export type PreparedCanvasImport = { index: number; apply: ApplyFile; operation: Operation };
export type CanvasImportSnapshot = { running: boolean; pending: number[]; completed: number; total: number; failures: { index: number; name: string; error: CanvasImportError }[] };
type Runtime = {
    operations: CanvasMediaOperations;
    prepare: typeof prepareCanvasFile;
    beforeRun: () => Promise<boolean>;
    waitForCommit: (signal: AbortSignal) => Promise<void>;
    commit: (entries: PreparedCanvasImport[]) => boolean | void;
    onChange: () => void;
};

/** One selection of files. No upload queue or document state lives here. */
export function createCanvasImportBatch(files: File[], source: CanvasNodeData | undefined, runtime: Runtime, signal?: AbortSignal) {
    let running: Promise<boolean> | undefined;
    let completed = 0;
    let dismissed = false;
    const lifetime = new AbortController();
    const total = files.length;
    const items = files.map((file, index) => ({ index, file: file as File | undefined, name: file.name, operation: runtime.operations.begin(index === 0 ? source : undefined, signal), error: undefined as CanvasImportError | undefined }));
    const changed = () => runtime.onChange();
    for (const item of items)
        item.operation.signal.addEventListener(
            "abort",
            () => {
                item.file = undefined;
                item.error = undefined;
                if (!dismissed) changed();
            },
            { once: true },
        );
    const snapshot = (): CanvasImportSnapshot => ({
        running: Boolean(running),
        pending: items.filter(item => item.file && !item.operation.signal.aborted).map(item => item.index),
        completed,
        total,
        failures: items.flatMap((item) => (item.file && item.error && !item.operation.signal.aborted ? [{ index: item.index, name: item.name, error: item.error }] : [])),
    });
    async function execute() {
        if (dismissed) return false;
        let allowed = false;
        try {
            allowed = await new Promise<boolean>((resolve, reject) => {
                const cancel = () => resolve(false);
                if (lifetime.signal.aborted) return resolve(false);
                lifetime.signal.addEventListener("abort", cancel, { once: true });
                runtime
                    .beforeRun()
                    .then(resolve, reject)
                    .finally(() => lifetime.signal.removeEventListener("abort", cancel));
            });
        } catch {
            /* Preflight is retryable, and cannot discard the selected files. */
        }
        if (!allowed) {
            for (const item of items) if (item.file && !item.operation.signal.aborted) item.error = { code: "IMPORT_PREFLIGHT", message: "暂未开始导入，请确认账号和云空间状态后重试" };
            return false;
        }
        const prepared: PreparedCanvasImport[] = [];
        for (const item of items) {
            if (!item.file || item.operation.signal.aborted || dismissed) continue;
            item.error = undefined;
            try {
                const apply = await runtime.prepare(item.file, item.operation.signal);
                item.operation.assertActive();
                prepared.push({ index: item.index, apply, operation: item.operation });
            } catch (error) {
                if (!item.operation.signal.aborted && !dismissed) item.error = describeCanvasImportError(error);
            }
            changed();
        }
        // Waiting is local to this import; it never blocks other editing.
        const active = prepared.filter((entry) => !entry.operation.signal.aborted);
        for (const entry of active) {
            try {
                await runtime.waitForCommit(entry.operation.signal);
            } catch {
                /* Invalidated operations cannot commit. */
            }
        }
        const valid = active.filter((entry) => !entry.operation.signal.aborted && !dismissed);
        if (!valid.length) return false;
        if (runtime.commit(valid) === false) {
            for (const entry of valid) items[entry.index].error = { code: "CANVAS_WRITE_UNAVAILABLE", message: "当前画布暂时无法写入，文件已保留，可确认编辑权限后重试" };
            return false;
        }
        for (const entry of valid) {
            items[entry.index].file = undefined;
            completed++;
        }
        return true;
    }
    return {
        snapshot,
        run() {
            if (running) return running;
            running = execute().finally(() => {
                running = undefined;
                changed();
            });
            changed();
            return running;
        },
        dispose() {
            if (dismissed) return;
            dismissed = true;
            lifetime.abort();
            for (const item of items) {
                item.file = undefined;
                item.error = undefined;
                item.operation.cancel();
                item.operation.dispose();
            }
        },
    };
}
