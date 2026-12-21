import { collectCanvasHistoryNodes, commitCanvasHistory, stepCanvasHistory, type CanvasHistoryEntry } from "@/lib/canvas/canvas-edit-history";
import { createCanvasTaskObservationLedger, type CanvasTaskObservation } from "@/lib/canvas/canvas-node-observation";
import { createCanvasTextHistoryLinkLedger, type CanvasTextHistoryLinkOperation, type CanvasTextHistoryLinkSource } from "@/lib/canvas/canvas-text-history-link";
import { createCanvasGenerationHistoryLinkLedger, type CanvasGenerationHistoryLinkSource } from "@/lib/canvas/canvas-generation-history-link";
import { reconcileCanvasImagePrimary } from "./canvas-generation-history-association";

export type CanvasCommittedNodeSink = (nodeIds: readonly string[]) => void;

/** Document edits and undo boundaries only. Storage, network and UI stay with their owners. */
export function createCanvasDocumentEditor(initial: CanvasHistoryEntry, canWrite: () => boolean, projectId?: string, onCommittedNodeIds?: CanvasCommittedNodeSink) {
    let document = initial;
    let last = initial;
    let history = { past: [] as CanvasHistoryEntry[], future: [] as CanvasHistoryEntry[] };
    const groups = new Set<unknown>();
    const pruneDisconnectedGroups = () => {
        if (!groups.size || typeof Element === "undefined") return;
        for (const item of [...groups]) {
            if (item instanceof Element && !item.isConnected) groups.delete(item);
        }
    };
    const listeners = new Set<() => void>();
    const structureListeners = new Set<(before: CanvasHistoryEntry, after: CanvasHistoryEntry, reset: boolean) => void>();
    const structuralChange = (before: CanvasHistoryEntry, after: CanvasHistoryEntry, reset = false, changed?: boolean) => {
        if (reset || changed === true || changed !== false && (before.nodes.length !== after.nodes.length || before.nodes.some((node, i) => node.id !== after.nodes[i]?.id))) {
            structureListeners.forEach(listener => listener(before, after, reset));
        }
    };
    let queued = false;
    let commandDepth = 0;
    let snapshot = { document, canUndo: false, canRedo: false };
    const taskFacts = createCanvasTaskObservationLedger(projectId);
    const textHistoryLinks = createCanvasTextHistoryLinkLedger(projectId);
    const generationHistoryLinks = createCanvasGenerationHistoryLinkLedger(projectId);
    let retainedNodesCache: CanvasHistoryEntry["nodes"] = [];
    let retainedNodesDirty = true;
    const publish = () => {
        snapshot = { document, canUndo: history.past.length > 0 || last !== document, canRedo: history.future.length > 0 && last === document };
        listeners.forEach((listener) => listener());
    };
    const commit = (notify = true) => {
        const beforePast = history.past;
        const beforeFuture = history.future;
        const committedFrom = last;
        last = commitCanvasHistory(history, last, document);
        // Equal fields can arrive in a new wrapper, without constituting an edit.
        document = last;
        if (history.past !== beforePast || history.future !== beforeFuture) retainedNodesDirty = true;
        if (committedFrom !== document && onCommittedNodeIds) {
            const nodeIds = changedNodeIds(committedFrom, document);
            if (nodeIds.length) onCommittedNodeIds(nodeIds);
        }
        if (notify) publish();
    };
    const scheduleCommit = () => {
        if (queued) return;
        queued = true;
        queueMicrotask(() => {
            queued = false;
            pruneDisconnectedGroups();
            if (!groups.size && last !== document) commit();
        });
    };
    const replace = (next: CanvasHistoryEntry) => {
        if (!canWrite() || next === document) return;
        const reconciledNodes = textHistoryLinks.reconcileDocumentEdit(next.nodes);
        const accepted = reconciledNodes === next.nodes ? next : { ...next, nodes: reconciledNodes };
        const structureChanged = accepted.nodes.length !== document.nodes.length || accepted.nodes.some((node, index) => node.id !== document.nodes[index]?.id);
        if (structureChanged) retainedNodesDirty = true;
        taskFacts.recordDocumentEdit(document.nodes, accepted.nodes);
        textHistoryLinks.recordDocumentEdit(accepted.nodes);
        generationHistoryLinks.recordDocumentEdit(accepted.nodes);
        const before = document;
        document = accepted;
        structuralChange(before, document, false, structureChanged);
        if (!commandDepth) {
            publish();
            scheduleCommit();
        }
    };
    return {
        getSnapshot: () => snapshot,
        read: () => document,
        subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
        subscribeStructure(listener: (before: CanvasHistoryEntry, after: CanvasHistoryEntry, reset: boolean) => void) {
            structureListeners.add(listener);
            return () => { structureListeners.delete(listener); };
        },
        update<K extends keyof CanvasHistoryEntry>(field: K, next: CanvasHistoryEntry[K] | ((previous: CanvasHistoryEntry[K]) => CanvasHistoryEntry[K])) {
            if (!canWrite()) return;
            const value = typeof next === "function" ? (next as (previous: CanvasHistoryEntry[K]) => CanvasHistoryEntry[K])(document[field]) : next;
            const previous = document[field];
            // A mapper may find no affected node. Such an observation is not an edit.
            const unchanged = value === previous || (Array.isArray(value) && Array.isArray(previous)
                && value.length === previous.length && value.every((item, index) => item === previous[index]));
            if (!unchanged) replace({ ...document, [field]: value });
        },
        observeTaskNode(observation: CanvasTaskObservation) {
            if (!canWrite()) return false;
            const before = document;
            const observed = taskFacts.observe(document.nodes, observation);
            if (!observed.accepted) return false;
            if (observed.nodes !== document.nodes) {
                textHistoryLinks.recordDocumentEdit(observed.nodes);
                generationHistoryLinks.recordDocumentEdit(observed.nodes);
                document = { ...document, nodes: observed.nodes };
                if (last === before) last = document;
                else {
                    const rebased = taskFacts.project(last.nodes);
                    if (rebased !== last.nodes) last = { ...last, nodes: rebased };
                }
                if (!commandDepth) publish();
            }
            return true;
        },
        prepareTextHistoryLink(source: CanvasTextHistoryLinkSource): CanvasTextHistoryLinkOperation | null {
            if (!canWrite()) return null;
            const operation = textHistoryLinks.prepare(document.nodes, source);
            if (!operation) return null;
            return {
                complete(factId, generationHistoryText) {
                    if (!canWrite()) {
                        textHistoryLinks.dispose(operation);
                        return false;
                    }
                    const before = document;
                    const linked = textHistoryLinks.complete(document.nodes, operation, factId, generationHistoryText);
                    if (!linked.accepted) return false;
                    if (linked.nodes !== document.nodes) {
                        textHistoryLinks.recordDocumentEdit(linked.nodes);
                        document = { ...document, nodes: linked.nodes };
                        if (last === before) last = document;
                        else {
                            const taskProjected = taskFacts.project(last.nodes);
                            const projected = textHistoryLinks.project(taskProjected);
                            if (projected !== last.nodes) last = { ...last, nodes: projected };
                        }
                        if (!commandDepth) publish();
                    }
                    return true;
                },
                dispose: () => textHistoryLinks.dispose(operation),
            };
        },
        prepareGenerationHistoryLink(source: CanvasGenerationHistoryLinkSource) {
            if (!canWrite()) return null;
            const operation = generationHistoryLinks.prepare(document.nodes, source);
            if (!operation) return null;
            return {
                complete(recordId: string) {
                    if (!canWrite()) { generationHistoryLinks.dispose(operation); return false; }
                    const before = document;
                    const linked = generationHistoryLinks.complete(document.nodes, operation, recordId);
                    if (!linked.accepted) return false;
                    if (linked.nodes !== document.nodes) {
                        document = { ...document, nodes: linked.nodes };
                        if (last === before) last = document;
                        else {
                            const projected = generationHistoryLinks.project(last.nodes);
                            if (projected !== last.nodes) last = { ...last, nodes: projected };
                        }
                        if (!commandDepth) publish();
                    }
                    return true;
                },
                dispose: () => generationHistoryLinks.dispose(operation),
            };
        },
        invalidatePendingTextHistoryLinks: textHistoryLinks.invalidatePending,
        invalidatePendingHistoryLinks() {
            textHistoryLinks.invalidatePending();
            generationHistoryLinks.invalidatePending();
        },
        replace,
        /** Apply already-accepted remote fields to the live document and its
         * undo frames. The caller selects those fields once against current
         * edit evidence; this owner preserves gestures and task observations. */
        reconcileRemote(reconcile: (entry: CanvasHistoryEntry) => CanvasHistoryEntry) {
            if (!canWrite()) return;
            const mapped = new Map<CanvasHistoryEntry, CanvasHistoryEntry>();
            const apply = (entry: CanvasHistoryEntry) => {
                let next = mapped.get(entry);
                if (!next) {
                    next = reconcile(entry);
                    if (entry === document) taskFacts.recordDocumentEdit(entry.nodes, next.nodes);
                    else taskFacts.carryDocumentOwnership(entry.nodes, next.nodes);
                    mapped.set(entry, next);
                }
                return next;
            };
            const before = document;
            document = apply(document);
            last = apply(last);
            history = { past: history.past.map(apply), future: history.future.map(apply) };
            retainedNodesDirty = true;
            if (document !== before) publish();
        },
        reset(next: CanvasHistoryEntry) {
            structuralChange(document, next, true);
            document = last = next;
            history = { past: [], future: [] };
            retainedNodesDirty = true;
            groups.clear();
            taskFacts.reset();
            textHistoryLinks.reset();
            generationHistoryLinks.reset();
            publish();
        },
        begin(key: unknown) {
            pruneDisconnectedGroups();
            if (groups.has(key) || !canWrite()) return;
            if (!groups.size) commit();
            groups.add(key);
        },
        end(key: unknown, cancelled = false) {
            pruneDisconnectedGroups();
            if (!groups.delete(key)) return;
            // Geometry owners restore only their draft fields. Reuse equal node
            // identities at this boundary so a cancelled drag/resize does not
            // add an empty undo step. Concurrent task/text changes stay intact.
            if (cancelled && document.nodes !== last.nodes) {
                const prior = new Map(last.nodes.map(node => [node.id, node]));
                const nodes = document.nodes.map(node => {
                    const previous = prior.get(node.id);
                    if (!previous || Object.keys(node).length !== Object.keys(previous).length) return node;
                    return Object.keys(node).every(key => key === "position"
                        ? node.position?.x === previous.position?.x && node.position?.y === previous.position?.y
                        : node[key as keyof typeof node] === previous[key as keyof typeof previous]) ? previous : node;
                });
                document = { ...document, nodes: nodes.length === last.nodes.length && nodes.every((node, index) => node === last.nodes[index]) ? last.nodes : nodes };
            }
            if (!groups.size) commit();
        },
        command(run: () => void, _actor?: "user" | "agent") {
            if (!canWrite()) return;
            const outermost = commandDepth === 0;
            if (outermost) commit(false);
            commandDepth += 1;
            try { run(); } finally {
                commandDepth -= 1;
                if (outermost) commit(true);
            }
        },
        step(direction: "undo" | "redo", reconcile: (entry: CanvasHistoryEntry) => CanvasHistoryEntry = (entry) => entry) {
            pruneDisconnectedGroups();
            if (!canWrite() || groups.size) return false;
            commit();
            const before = document;
            const next = stepCanvasHistory(history, last, direction);
            if (!next) return false;
            retainedNodesDirty = true;
            const reconciled = reconcile(next);
            taskFacts.carryDocumentOwnership(next.nodes, reconciled.nodes);
            const taskProjectedNodes = taskFacts.project(reconciled.nodes);
            const linkedNodes = generationHistoryLinks.project(textHistoryLinks.project(taskProjectedNodes));
            let reconciledNodes = linkedNodes;
            linkedNodes.forEach((node, index) => {
                const next = reconcileCanvasImagePrimary(node);
                if (next === node) return;
                if (reconciledNodes === linkedNodes) reconciledNodes = linkedNodes.slice();
                reconciledNodes[index] = next;
            });
            taskFacts.carryDocumentOwnership(taskProjectedNodes, reconciledNodes);
            textHistoryLinks.recordDocumentEdit(reconciledNodes);
            generationHistoryLinks.recordDocumentEdit(reconciledNodes);
            document = last = reconciledNodes === reconciled.nodes ? reconciled : { ...reconciled, nodes: reconciledNodes };
            structuralChange(before, document);
            publish();
            return true;
        },
        retainedNodes: () => {
            if (retainedNodesDirty) {
                retainedNodesCache = collectCanvasHistoryNodes(history, last, document.nodes);
                retainedNodesDirty = false;
                taskFacts.prune(new Set(retainedNodesCache.map((node) => node.id)));
                textHistoryLinks.prune(retainedNodesCache);
                generationHistoryLinks.prune(retainedNodesCache);
            }
            return retainedNodesCache;
        },
        getTaskObservationMetrics: taskFacts.getMetrics,
    };
}

function changedNodeIds(before: CanvasHistoryEntry, after: CanvasHistoryEntry): string[] {
    const beforeNodes = new Map(before.nodes.map((node) => [node.id, node] as const));
    const nodeIds: string[] = [];
    for (const node of after.nodes) {
        if (beforeNodes.get(node.id) !== node) nodeIds.push(node.id);
    }
    return nodeIds;
}
