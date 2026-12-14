import { collectCanvasHistoryNodes, commitCanvasHistory, stepCanvasHistory, type CanvasHistoryEntry } from "@/lib/canvas/canvas-edit-history";
import { createCanvasTaskObservationLedger, type CanvasTaskObservation } from "@/lib/canvas/canvas-node-observation";
import { createCanvasTextHistoryLinkLedger, type CanvasTextHistoryLinkOperation, type CanvasTextHistoryLinkSource } from "@/lib/canvas/canvas-text-history-link";
import { createCanvasGenerationHistoryLinkLedger, type CanvasGenerationHistoryLinkSource } from "@/lib/canvas/canvas-generation-history-link";
import type { CanvasChangeSource, CanvasChangeOperation, CanvasChangeTarget } from "@/types/canvas-change-records";
import { createCanvasSharedTextDocument, type CanvasSharedTextState } from "./canvas-shared-text-document";
import { reconcileCanvasImagePrimary } from "./canvas-generation-history-association";

/** Only the local change origin leaves the editor; storage, network and UI stay with their owners. */
export type CanvasChangeSink = (sources: readonly CanvasChangeSource[], operations?: readonly CanvasChangeOperation[]) => void;
export type CanvasCommittedNodeSink = (nodeIds: readonly string[]) => void;

/** Document edits and undo boundaries only. Storage, network and UI stay with their owners. */
export function createCanvasDocumentEditor(initial: CanvasHistoryEntry, canWrite: () => boolean, projectId?: string, onChangeSources?: CanvasChangeSink, onCommittedNodeIds?: CanvasCommittedNodeSink) {
    let document = initial;
    let last = initial;
    let sharedText = initial.sharedText ? createCanvasSharedTextDocument(initial.sharedText) : undefined;
    const textMarkers = new WeakMap<CanvasHistoryEntry, unknown>();
    let history = { past: [] as CanvasHistoryEntry[], future: [] as CanvasHistoryEntry[] };
    const groups = new Set<unknown>();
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
    const recordChangeSources = (sources: CanvasChangeSource[]) => {
        if (sources.length) onChangeSources?.(sources);
    };
    const commit = (notify = true, operations?: CanvasChangeOperation[]) => {
        const beforePast = history.past;
        const beforeFuture = history.future;
        const committedFrom = last;
        last = commitCanvasHistory(history, last, document);
        // Equal fields can arrive in a new wrapper, without constituting an edit.
        document = last;
        if (sharedText) { textMarkers.set(last, sharedText.marker()); sharedText.boundary(); }
        if (history.past !== beforePast || history.future !== beforeFuture) retainedNodesDirty = true;
        // One discrete commit boundary (gesture, input session, command) describes the
        // whole batch, so several operations never collapse into the last action.
        if (committedFrom !== document) {
            const change = documentChangeDetails(committedFrom, document);
            onChangeSources?.(change.sources, operations);
            if (change.nodeIds.length) onCommittedNodeIds?.(change.nodeIds);
        }
        if (notify) publish();
    };
    const scheduleCommit = () => {
        if (queued) return;
        queued = true;
        queueMicrotask(() => {
            queued = false;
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
        document = sharedText ? sharedText.local(document, accepted) : accepted;
        structuralChange(before, document, false, structureChanged);
        if (!commandDepth) {
            publish();
            scheduleCommit();
        }
    };
    return {
        getSnapshot: () => snapshot,
        read: () => document,
        sharedTitle: () => sharedText?.title(),
        applyDeferredTitle(base: CanvasSharedTextState, nodeId: string, title: string) {
            if (!canWrite() || !sharedText || !document.nodes.some(node => node.id === nodeId)) return false;
            sharedText.deferred(base, JSON.stringify([nodeId, 'title']), title);
            replace(sharedText.project(document));
            return true;
        },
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
                const marker = textMarkers.get(last);
                textHistoryLinks.recordDocumentEdit(observed.nodes);
                generationHistoryLinks.recordDocumentEdit(observed.nodes);
                const observedDocument = { ...document, nodes: observed.nodes };
                document = sharedText ? sharedText.local(document, observedDocument, false) : observedDocument;
                if (last === before) last = document;
                else {
                    const rebased = taskFacts.project(last.nodes);
                    if (rebased !== last.nodes) last = { ...last, nodes: rebased };
                }
                recordChangeSources(["task_result"]);
                textMarkers.set(last, marker);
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
                        const marker = textMarkers.get(last);
                        textHistoryLinks.recordDocumentEdit(linked.nodes);
                        document = { ...document, nodes: linked.nodes };
                        if (last === before) last = document;
                        else {
                            const taskProjected = taskFacts.project(last.nodes);
                            const projected = textHistoryLinks.project(taskProjected);
                            if (projected !== last.nodes) last = { ...last, nodes: projected };
                        }
                        recordChangeSources(["history_link"]);
                        textMarkers.set(last, marker);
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
                        const marker = textMarkers.get(last);
                        document = { ...document, nodes: linked.nodes };
                        if (last === before) last = document;
                        else {
                            const projected = generationHistoryLinks.project(last.nodes);
                            if (projected !== last.nodes) last = { ...last, nodes: projected };
                        }
                        recordChangeSources(["history_link"]);
                        textMarkers.set(last, marker);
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
        reconcileRemote(reconcile: (entry: CanvasHistoryEntry) => CanvasHistoryEntry, textState?: CanvasSharedTextState, textBase?: Pick<CanvasHistoryEntry, 'nodes'>) {
            if (!canWrite()) return;
            if (textState) {
                if (!sharedText) {
                    sharedText = createCanvasSharedTextDocument(textState);
                    // The first receipt may arrive while the user keeps typing.
                    // Replay only edits after that submitted snapshot onto its
                    // server-seeded identities, never replace the current draft.
                    if (textBase) sharedText.local(textBase, document);
                }
                else sharedText.receive(textState);
            }
            const mapped = new Map<CanvasHistoryEntry, CanvasHistoryEntry>();
            const apply = (entry: CanvasHistoryEntry) => {
                let next = mapped.get(entry);
                if (!next) {
                    next = reconcile(entry);
                    // Retained undo frames project current text lazily when
                    // stepped into; no full text projection over 50 frames.
                    if (sharedText && textState && (entry === document || entry === last)) next = sharedText.project(next);
                    if (entry === document) taskFacts.recordDocumentEdit(entry.nodes, next.nodes);
                    else taskFacts.carryDocumentOwnership(entry.nodes, next.nodes);
                    textMarkers.set(next, textMarkers.get(entry));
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
            sharedText?.destroy();
            sharedText = next.sharedText ? createCanvasSharedTextDocument(next.sharedText) : undefined;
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
            if (groups.has(key) || !canWrite()) return;
            if (!groups.size) commit();
            groups.add(key);
        },
        end(key: unknown, cancelled = false) {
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
        command(run: () => void, actor?: "user" | "agent") {
            if (!canWrite()) return;
            const outermost = commandDepth === 0;
            if (outermost) commit(false);
            const before = document;
            let succeeded = false;
            commandDepth += 1;
            try { run(); succeeded = true; } finally {
                commandDepth -= 1;
                // Commands are synchronous publication boundaries. If run throws,
                // accepted edits remain committed once and the original error escapes.
                if (outermost) commit(true, succeeded && actor ? documentOperations(before, document, actor, false) : undefined);
            }
        },
        step(direction: "undo" | "redo", reconcile: (entry: CanvasHistoryEntry) => CanvasHistoryEntry = (entry) => entry) {
            if (!canWrite() || groups.size) return false;
            commit();
            const before = document;
            const next = stepCanvasHistory(history, last, direction);
            if (!next) return false;
            if (sharedText && textMarkers.get(last) !== textMarkers.get(next)) {
                if (direction === 'undo') sharedText.undo(); else sharedText.redo();
            }
            retainedNodesDirty = true;
            const reconciled = reconcile(next);
            taskFacts.carryDocumentOwnership(next.nodes, reconciled.nodes);
            const taskProjectedNodes = taskFacts.project(reconciled.nodes);
            // Sparse task facts may restore later batch slots after history
            // compacted the selected first result. Resolve selection only once
            // the complete projection is known, preserving the current original.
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
            if (sharedText) {
                const projected = sharedText.project(document);
                taskFacts.carryDocumentOwnership(document.nodes, projected.nodes);
                document = last = projected;
                textMarkers.set(last, sharedText.marker());
            }
            onChangeSources?.([direction], documentOperations(before, document, direction, true));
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

/**
 * Names what a committed edit actually did, from identifier and reference changes only.
 * It runs once per commit boundary instead of on every frame and never copies node data.
 */
function documentChangeDetails(before: CanvasHistoryEntry, after: CanvasHistoryEntry) {
    const beforeNodes = new Map(before.nodes.map((node) => [node.id, node] as const));
    const afterNodes = new Map(after.nodes.map((node) => [node.id, node] as const));
    let edited = false;
    let deleted = false;
    const nodeIds: string[] = [];
    for (const [id, node] of afterNodes) {
        const previous = beforeNodes.get(id);
        if (!previous || previous !== node) { edited = true; nodeIds.push(id); }
    }
    for (const id of beforeNodes.keys()) {
        if (!afterNodes.has(id)) deleted = true;
    }
    const beforeEdges = new Map((before.connections || []).map((edge) => [edge.id, edge] as const));
    const afterEdges = new Map((after.connections || []).map((edge) => [edge.id, edge] as const));
    let connected = false;
    for (const [id, edge] of afterEdges) {
        const previous = beforeEdges.get(id);
        if (!previous || previous !== edge) connected = true;
    }
    for (const id of beforeEdges.keys()) {
        if (!afterEdges.has(id)) connected = true;
    }
    if (before.backgroundMode !== after.backgroundMode || before.showImageInfo !== after.showImageInfo
        || before.chatSessions !== after.chatSessions || before.activeChatId !== after.activeChatId) edited = true;
    return {
        sources: [...(edited ? ["edit" as const] : []), ...(deleted ? ["delete" as const] : []), ...(connected ? ["connect" as const] : [])],
        nodeIds,
    };
}

/** Runs only on explicit commands/history steps, never on drag/zoom frames. */
function documentOperations(before: CanvasHistoryEntry, after: CanvasHistoryEntry, actor: CanvasChangeOperation["actor"], includeRestored: boolean): CanvasChangeOperation[] {
    const operations: CanvasChangeOperation[] = [];
    const collect = (from: CanvasHistoryEntry, to: CanvasHistoryEntry, action: CanvasChangeOperation["action"]) => {
        const targets: CanvasChangeTarget[] = [];
        const nodes = new Map(to.nodes.map(node => [node.id, node]));
        for (const node of from.nodes) {
            const other = nodes.get(node.id);
            if (node === other) continue;
            if (!other) targets.push({ kind: "node", id: node.id });
            const images = new Set(other?.metadata?.images?.map(image => image.id));
            for (const image of node.metadata?.images || []) {
                if (images.has(image.id)) continue;
                // Reuse original result identity and its existing deletion receipt. This
                // evidence owns no deletion state and never changes task reconciliation.
                const receipt = other?.metadata?.deletedImageResults?.find(result => result.taskId === image.generationTaskId && result.resultOrdinal === image.generationResultOrdinal);
                const taskId = receipt?.taskId || image.generationTaskId;
                const resultOrdinal = receipt?.resultOrdinal ?? image.generationResultOrdinal;
                targets.push({ kind: "image", id: image.id, nodeId: node.id, ...(taskId ? { taskId } : {}), ...(resultOrdinal !== undefined ? { resultOrdinal } : {}) });
            }
            const cards = new Set(other?.metadata?.generationCards?.map(card => card.id));
            for (const card of node.metadata?.generationCards || []) {
                if (cards.has(card.id)) continue;
                const id = other?.metadata?.deletedGenerationCardIds?.find(id => id === card.id) || card.id;
                targets.push({ kind: "generation_card", id, nodeId: node.id, ...(card.taskId ? { taskId: card.taskId } : {}) });
            }
        }
        const edges = new Set(to.connections.map(edge => edge.id));
        for (const edge of from.connections) if (!edges.has(edge.id)) targets.push({ kind: "edge", id: edge.id });
        if (targets.length) operations.push({ eventId: `operation-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${operations.length}`, actor, action, targets });
    };
    collect(before, after, "remove");
    if (includeRestored) collect(after, before, "restore");
    return operations;
}
