import { useCallback, useEffect, useRef, useState } from "react";
import { timeCanvasSave } from "@/services/canvas-save-timing";
import { nanoid } from "nanoid";
import type { CanvasNodeData, Position } from "@/types/canvas";
import { createCanvasNode } from "@/lib/canvas/canvas-node-factory";
import { CanvasNodeType } from "@/types/canvas";
import { isAudioFile } from "@/lib/canvas/canvas-generation-helpers";
import { placeCanvasImportedNodes } from "../canvas-import-placement";
import { prepareCanvasFile } from "../canvas-file-import";
import { createCanvasImportBatch, type CanvasImportSnapshot, type PreparedCanvasImport } from "../canvas-import-batch";
import type { CanvasImportPlacementState } from "../canvas-import-placement";
import type { CanvasMediaOperations } from "../canvas-media-operation";

export type CanvasImportPlaceholder = { index: number; x: number; y: number; width: number; height: number; name: string };
export type CanvasImportFeedback = CanvasImportSnapshot & { id: string; placeholders: CanvasImportPlaceholder[] };
type Options = {
    projectId: string;
    userId: string;
    operations: CanvasMediaOperations;
    signal: AbortSignal;
    placementGap: number;
    beforeRun: () => Promise<boolean>;
    waitForCommit: (signal: AbortSignal) => Promise<void>;
    commit: (entries: PreparedCanvasImport[], position: Position, source: CanvasNodeData | undefined, gap: number, previousState?: CanvasImportPlacementState, referenceTarget?: CanvasNodeData) => CanvasImportPlacementState | false;
};

export function useCanvasFileImports(options: Options) {
    const sessions = useRef(new Map<string, ReturnType<typeof createCanvasImportBatch>>());
    const placements = useRef(new Map<string, CanvasImportPlaceholder[]>());
    const [feedback, setFeedback] = useState<CanvasImportFeedback[]>([]);
    const publish = useCallback(() => {
        const rows: CanvasImportFeedback[] = [];
        for (const [id, batch] of sessions.current) {
            const snapshot = batch.snapshot();
            if (!snapshot.running && !snapshot.failures.length) {
                batch.dispose();
                sessions.current.delete(id);
                placements.current.delete(id);
            } else rows.push({ id, ...snapshot, placeholders: (placements.current.get(id) || []).filter(item => snapshot.pending.includes(item.index)) });
        }
        setFeedback(rows);
    }, []);
    useEffect(() => {
        const clear = () => {
            sessions.current.forEach((batch) => batch.dispose());
            sessions.current.clear();
            placements.current.clear();
            setFeedback([]);
        };
        options.signal.addEventListener("abort", clear, { once: true });
        return () => {
            options.signal.removeEventListener("abort", clear);
            clear();
        };
    }, [options.signal]);
    const start = useCallback(
        async (files: File[], position: Position, source?: CanvasNodeData, signal?: AbortSignal, referenceTarget?: CanvasNodeData) => {
            if (options.signal.aborted || !files.length) return false;
            const id = nanoid();
            const placementGap = options.placementGap;
            let placementState: CanvasImportPlacementState | undefined;
            const referenceOperation = referenceTarget ? options.operations.begin(referenceTarget, signal) : undefined;
            const batch = createCanvasImportBatch(
                files,
                source,
                {
                    operations: options.operations,
                    prepare: (file, signal) => timeCanvasSave(options.projectId, "import-prepare", () => prepareCanvasFile(file, signal, { projectId: options.projectId, userId: options.userId })),
                    beforeRun: options.beforeRun,
                    waitForCommit: options.waitForCommit,
                    commit: (entries) => {
                        referenceOperation?.assertActive();
                        const nextState = options.commit(entries, position, source, placementGap, placementState, referenceTarget);
                        if (nextState === false) return false;
                        placementState = nextState;
                        return true;
                    },
                    onChange: publish,
                },
                referenceOperation?.signal || signal,
            );
            const dispose = batch.dispose;
            batch.dispose = () => { dispose(); referenceOperation?.dispose(); };
            const provisional = files.map((file, index) => {
                const kind = isAudioFile(file) ? CanvasNodeType.Audio : file.type.startsWith("video/") ? CanvasNodeType.Video : CanvasNodeType.Image;
                const node = createCanvasNode(kind, position);
                return { ...node, id: index === 0 && source ? source.id : String(index),
                    position: source && index === 0 ? source.position : { x: position.x - node.width / 2, y: position.y - node.height / 2 },
                    ...(source && index === 0 ? { width: source.width, height: source.height } : {}) };
            });
            const placed = placeCanvasImportedNodes(provisional, { origin: position, gap: placementGap, sourceId: source?.id, sourcePlaceholder: source });
            placements.current.set(id, placed.nodes.map((node, index) => ({ index, name: files[index].name,
                x: node.position.x, y: node.position.y, width: node.width, height: node.height })));
            sessions.current.set(id, batch);
            return batch.run();
        },
        [options.projectId, options.userId, options.operations, options.signal, options.placementGap, options.beforeRun, options.waitForCommit, options.commit, publish],
    );
    const retry = useCallback((id: string) => sessions.current.get(id)?.run(), []);
    const dismiss = useCallback(
        (id: string) => {
            sessions.current.get(id)?.dispose();
            sessions.current.delete(id);
            placements.current.delete(id);
            publish();
        },
        [publish],
    );
    return { start, feedback, retry, dismiss };
}
