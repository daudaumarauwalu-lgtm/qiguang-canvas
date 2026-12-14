import { createElement, useCallback, useEffect, useMemo, useState } from "react";
import { App } from "antd";
import { saveAs } from "file-saver";

import { resolveCanvasDownloadableMedia, type CanvasDownloadableMedia, type CanvasDownloadTaskContext } from "@/lib/canvas/canvas-downloadable-media";
import { createZip } from "@/lib/zip";
import { canvasOriginalExtension, readCanvasOriginal, type CanvasOriginalReadState } from "@/services/canvas-original-read";
import type { CanvasConnection, CanvasNodeData } from "@/types/canvas";

type DownloadIo = {
    scope: string;
    signal?: AbortSignal;
    readOriginal?: typeof readCanvasOriginal;
    createZip?: typeof createZip;
    save?: (blob: Blob, filename: string) => void;
    scheduleRead?: ReturnType<typeof createCanvasDownloadQueue>;
    onProgress?: (progress: CanvasDownloadProgress) => void;
    onTiming?: (timing: CanvasDownloadTiming) => void;
    resolveTask?: (entry: CanvasDownloadableMedia, signal?: AbortSignal) => Promise<{ storageKey: string; url?: string }>;
    readTimeoutMs?: number;
};

export type CanvasDownloadTiming = {
    stage: "queue" | "resolve" | "headers" | "body" | "read" | "packing" | "handoff";
    durationMs: number;
    nodeId?: string;
    sourceKind?: CanvasOriginalReadState["source"];
    readStage?: CanvasOriginalReadState["phase"];
    bytes?: number;
    shared?: boolean;
    samples?: number;
    outcome: "completed" | "failed" | "cancelled";
};
type CanvasDownloadProgress = { phase: "reading" | "packing"; completed: number; total: number; failed: number; bytes: number; readPhase?: CanvasOriginalReadState["phase"]; waitingForSave?: number; totalBytes?: number };
export function canvasDownloadProgressText(progress: CanvasDownloadProgress) {
    if (progress.waitingForSave) return "结果已生成，正在保存，保存完成后开始下载";
    if (progress.phase === "packing") return "正在打包素材…";
    if (progress.total === 1 && !progress.bytes) {
        if (progress.readPhase === "resolving") return "正在查找素材原件…";
        if (progress.readPhase === "connecting") return "正在等待原件响应…";
    }
    const size = `${(progress.bytes / 1024 / 1024).toFixed(1)} MB`;
    const total = progress.total === 1 && progress.totalBytes && progress.totalBytes >= progress.bytes
        ? ` / ${(progress.totalBytes / 1024 / 1024).toFixed(1)} MB` : "";
    return `正在读取素材 ${progress.completed}/${progress.total}，已读取 ${size}${total}${progress.failed ? `，失败 ${progress.failed} 个` : ""}`;
}
// A page shares three read slots across all batches. Keep this separate from
// preview loading, which must not wait behind an export. See the download audit.
const DOWNLOAD_CONCURRENCY = 3;

export function createCanvasDownloadQueue() {
    let running = 0;
    const waiting: (() => void)[] = [];
    return <T,>(read: () => Promise<T>, signal?: AbortSignal): Promise<T> => new Promise((resolve, reject) => {
        const abort = () => {
            const index = waiting.indexOf(start);
            if (index >= 0) waiting.splice(index, 1);
            reject(signal?.reason);
        };
        const start = () => {
            signal?.removeEventListener("abort", abort);
            if (signal?.aborted) { reject(signal.reason); return; }
            running++;
            void Promise.resolve().then(read).then(resolve, reject).finally(() => {
                running--;
                waiting.shift()?.();
            });
        };
        if (signal?.aborted) { reject(signal.reason); return; }
        if (running < DOWNLOAD_CONCURRENCY) start();
        else { waiting.push(start); signal?.addEventListener("abort", abort, { once: true }); }
    });
}

export async function downloadCanvasMediaEntries(entries: readonly CanvasDownloadableMedia[], io: DownloadIo) {
    const readOriginal = io.readOriginal || readCanvasOriginal;
    const createArchive = io.createZip || createZip;
    const save = io.save || saveAs;
    const scheduleRead = io.scheduleRead || createCanvasDownloadQueue();
    // Keep one slowest sample per phase, not one persisted report per file/chunk.
    // Phase maxima may describe different files and must not be added together.
    const timings = new Map<CanvasDownloadTiming["stage"], CanvasDownloadTiming>();
    const timing = (value: CanvasDownloadTiming) => {
        const previous = timings.get(value.stage);
        timings.set(value.stage, { ...(!previous || value.durationMs >= previous.durationMs ? value : previous), samples: (previous?.samples || 0) + 1 });
    };
    const results: ({ name: string; data: Blob } | undefined)[] = new Array(entries.length);
    let failed = 0;
    let failureMessage = "";

    const progress: CanvasDownloadProgress = { phase: "reading", completed: 0, total: entries.length, failed: 0, bytes: 0 };
    let lastReport = -Infinity;
    const report = (force = false) => {
        if (io.signal?.aborted) return;
        const now = Date.now();
        if (!force && now - lastReport < 150) return;
        lastReport = now;
        io.onProgress?.({ ...progress });
    };
    report(true);

    const work = async (entry: CanvasDownloadableMedia, index: number) => {
        io.signal?.throwIfAborted();

        let queuedAt = Date.now();
        let readAt: number | undefined;
        let bytes = 0;
        const milestones = new Map<CanvasOriginalReadState["phase"], CanvasOriginalReadState>();
        let lastState: CanvasOriginalReadState | undefined;
        let outcome: CanvasDownloadTiming["outcome"] = "failed";
        try {
            let source = entry;
            if (entry.taskId) {
                if (!io.resolveTask) throw new Error("当前任务下载入口不可用，请重新打开画布");
                progress.waitingForSave = (progress.waitingForSave || 0) + 1;
                report(true);
                try {
                    const saved = await io.resolveTask(entry, io.signal);
                    io.signal?.throwIfAborted();
                    source = { ...entry, storageKey: saved.storageKey, content: saved.url };
                } finally {
                    progress.waitingForSave = Math.max(0, (progress.waitingForSave || 1) - 1);
                    report(true);
                }
            }
            queuedAt = Date.now();
            const blob = await scheduleRead(async () => {
                readAt = Date.now();
                const readController = io.readTimeoutMs ? new AbortController() : undefined;
                const abortRead = () => readController?.abort(io.signal?.reason);
                io.signal?.addEventListener("abort", abortRead, { once: true });
                if (io.signal?.aborted) abortRead();
                const timer = readController ? setTimeout(() => readController.abort(new Error("下载准备超时，请检查网络后重试")), io.readTimeoutMs) : undefined;
                try { return await readOriginal(source.storageKey, {
                    kind: entry.kind, content: source.content, scope: io.scope, signal: readController?.signal || io.signal,
                    onBytes: count => { bytes += count; progress.bytes += count; report(); },
                    onReadState: state => {
                        lastState = state; milestones.set(state.phase, state);
                        if (entries.length === 1) {
                            progress.readPhase = state.phase; progress.totalBytes = state.totalBytes;
                            // At most four phase transitions per single read, never one render per chunk.
                            if (state.phase !== "ready") report(true);
                        }
                    },
                }); } finally {
                    if (timer !== undefined) clearTimeout(timer);
                    io.signal?.removeEventListener("abort", abortRead);
                }
            }, io.signal);
            io.signal?.throwIfAborted();
            if (!blob) {
                failed += 1;
                failureMessage ||= "暂时找不到素材原件，素材引用已保留，请重试";
                return;
            }
            const mimeType = blob.type === "application/octet-stream" ? entry.mimeType || blob.type : blob.type || entry.mimeType || "";
            results[index] = { name: canvasDownloadFilename(entry, mimeType), data: blob };
            outcome = "completed";
        } catch (error) {
            if (io.signal?.aborted) throw error;
            failed += 1;
            failureMessage ||= error instanceof Error ? error.message : "下载失败，请重试";
        } finally {
            if (io.signal?.aborted) outcome = "cancelled";
            const detail = { nodeId: entry.nodeId, sourceKind: lastState?.source, readStage: lastState?.phase, bytes, shared: lastState?.shared, outcome };
            timing({ ...detail, stage: "queue", durationMs: Math.max(0, (readAt ?? Date.now()) - queuedAt) });
            if (readAt !== undefined) timing({ ...detail, stage: "read", durationMs: Math.max(0, Date.now() - readAt) });
            // Shared consumers can join after earlier milestones. Do not invent missing stage times.
            for (const [stage, from, to] of [["resolve", "resolving", "connecting"], ["headers", "connecting", "reading"], ["body", "reading", "ready"]] as const) {
                const start = milestones.get(from), end = milestones.get(to);
                if (start && end) timing({ ...detail, stage, durationMs: Math.max(0, end.elapsedMs - start.elapsedMs) });
            }
            progress.completed++;
            progress.failed = failed;
            report();
        }
    };
    try {
        await Promise.all(entries.map(work));
        io.signal?.throwIfAborted();
        const files = results.filter((file): file is { name: string; data: Blob } => Boolean(file));

        const handoff = (blob: Blob, name: string) => {
            const start = Date.now();
            save(blob, name);
            // This measures handing bytes to the browser, not completion of the disk write.
            timing({ stage: "handoff", durationMs: Math.max(0, Date.now() - start), outcome: "completed" });
        };
        if (files.length === 1) handoff(files[0].data, files[0].name);
        else if (files.length > 1) {
            progress.phase = "packing";
            report(true);
            const start = Date.now();
            let outcome: CanvasDownloadTiming["outcome"] = "failed";
            try {
                const archive = await createArchive(uniqueZipFiles(files), io.signal);
                io.signal?.throwIfAborted();
                outcome = "completed";
                timing({ stage: "packing", durationMs: Math.max(0, Date.now() - start), outcome });
                handoff(archive, "canvas-media.zip");
            } finally {
                if (outcome !== "completed") timing({ stage: "packing", durationMs: Math.max(0, Date.now() - start), outcome: io.signal?.aborted ? "cancelled" : outcome });
            }
        }
        return { succeeded: files.length, failed, failureMessage };
    } finally {
        for (const value of timings.values()) {
            try { io.onTiming?.(value); } catch { /* Diagnostics never control a download. */ }
        }
    }
}

export function useCanvasMediaDownload(scope: string, signal: AbortSignal, nodes: readonly CanvasNodeData[], connections: readonly CanvasConnection[], onTiming?: DownloadIo["onTiming"], tasks?: CanvasDownloadTaskContext) {
    const { message } = App.useApp();
    const active = useMemo(() => new Map<string, { controller: AbortController; nodeIds: readonly string[] }>(), [scope, signal]);
    const scheduleRead = useMemo(() => createCanvasDownloadQueue(), [scope, signal]);
    const [pendingNodeIds, setPendingNodeIds] = useState<ReadonlySet<string>>(new Set());

    const updatePending = useCallback(() => {
        setPendingNodeIds(new Set([...active.values()].flatMap((operation) => operation.nodeIds)));
    }, [active]);

    useEffect(() => {
        setPendingNodeIds(new Set());
        return () => {
            for (const operation of active.values()) operation.controller.abort();
            active.clear();
        };
    }, [active]);

    const download = useCallback(async (targets: CanvasNodeData | readonly CanvasNodeData[], imageSlotId?: string) => {
        const targetNodes = Array.isArray(targets) ? targets : [targets];
        const sources = imageSlotId && targetNodes.length === 1 ? nodes.map(node => {
            if (node.id !== targetNodes[0].id || node.type !== "image") return node;
            const slot = node.metadata?.images?.find(item => item.id === imageSlotId);
            return slot ? { ...node, metadata: { ...node.metadata, primaryImageId: slot.id, content: slot.content, storageKey: slot.storageKey } } : node;
        }) : nodes;
        const { entries, skipped } = resolveCanvasDownloadableMedia(sources, connections, new Set(targetNodes.map((node) => node.id)), tasks, targetNodes.length === 1 ? imageSlotId : undefined);
        if (!entries.length) {
            message.warning(`已下载 0 个素材，跳过 ${skipped.total} 个，失败 0 个`);
            return;
        }
        const operationKey = entries.map((entry) => entry.sourceIdentity).sort().join("\n");
        if (signal.aborted || active.has(operationKey) || [...active.values()].some(operation => entries.some(entry => operation.nodeIds.includes(entry.nodeId)))) return;

        const controller = new AbortController();
        const cancel = () => controller.abort();
        signal.addEventListener("abort", cancel, { once: true });
        active.set(operationKey, { controller, nodeIds: [...new Set([...targetNodes.map((node) => node.id), ...entries.map((entry) => entry.nodeId)])] });
        updatePending();
        const toastKey = `canvas-download:${scope}:${operationKey}`;
        try {
            const result = await downloadCanvasMediaEntries(entries, {
                scope, signal: controller.signal, scheduleRead, onTiming, readTimeoutMs: 15 * 60_000,
                resolveTask: async (entry, taskSignal) => {
                    if (!tasks || !entry.taskId) throw new Error("找不到原生成任务，请重新打开画布");
                    const { resolveCanvasTaskDownload } = await import("@/services/canvas-task-download");
                    return resolveCanvasTaskDownload(tasks.projectId, entry.taskId, taskSignal, entry.kind, entry.resultOrdinal ?? 0);
                },
                onProgress: progress => {
                    if (controller.signal.aborted) return;
                    const text = canvasDownloadProgressText(progress);
                    message.open({ key: toastKey, type: "loading", duration: 0, content: createElement("span", null,
                        text, " ", createElement("button", { type: "button", className: "ml-2 cursor-pointer border-0 bg-transparent text-inherit underline", onClick: cancel, "aria-label": "取消素材下载" }, "取消")),
                    });
                },
            });
            controller.signal.throwIfAborted();
            const summary = `已下载 ${result.succeeded} 个素材，跳过 ${skipped.total} 个，失败 ${result.failed} 个`;
            if (!result.succeeded) message.error(result.failureMessage ? `${summary}。${result.failureMessage}` : summary);
            else if (result.failed || skipped.total) message.warning(summary);
            else message.success(summary);
        } catch (error) {
            if (!signal.aborted && (!controller.signal.aborted || controller.signal.reason?.message?.includes("超时"))) {
                message.error(error instanceof Error ? error.message : "下载失败，请重试");
            }
        } finally {
            signal.removeEventListener("abort", cancel);
            message.destroy(toastKey);
            active.delete(operationKey);
            if (!signal.aborted) updatePending();
        }
    }, [active, connections, message, nodes, scope, signal, updatePending, scheduleRead, onTiming, tasks]);

    return { download, pendingNodeIds };
}

function canvasDownloadFilename(entry: CanvasDownloadableMedia, mimeType: string) {
    return `canvas-${entry.kind}-${entry.originalSourceNodeId}.${canvasOriginalExtension(mimeType)}`;
}

function uniqueZipFiles(files: readonly { name: string; data: Blob }[]) {
    const counts = new Map<string, number>();
    return files.map((file) => {
        const count = counts.get(file.name) || 0;
        counts.set(file.name, count + 1);
        if (!count) return file;
        const dot = file.name.lastIndexOf(".");
        const name = dot > 0 ? `${file.name.slice(0, dot)}-${count + 1}${file.name.slice(dot)}` : `${file.name}-${count + 1}`;
        return { ...file, name };
    });
}
