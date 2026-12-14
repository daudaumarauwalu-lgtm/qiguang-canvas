import type { CanvasProject } from "@/stores/canvas/use-canvas-store";

export type CanvasHistoryEntry = Pick<CanvasProject, "nodes" | "connections" | "chatSessions" | "activeChatId" | "backgroundMode" | "showImageInfo" | "sharedText">;
type History = { past: CanvasHistoryEntry[]; future: CanvasHistoryEntry[] };

export function collectCanvasHistoryNodes(history: History, current: CanvasHistoryEntry | null, liveNodes: CanvasProject["nodes"]) {
    const nodes = new Set(liveNodes);
    for (const entry of [...history.past, ...history.future, ...(current ? [current] : [])]) {
        for (const node of entry.nodes) nodes.add(node);
    }
    return Array.from(nodes);
}

export function commitCanvasHistory(history: History, previous: CanvasHistoryEntry | null, current: CanvasHistoryEntry) {
    if (!previous) return current;
    if (previous.nodes === current.nodes && previous.connections === current.connections
        && previous.chatSessions === current.chatSessions && previous.activeChatId === current.activeChatId
        && previous.backgroundMode === current.backgroundMode && previous.showImageInfo === current.showImageInfo) return previous;
    history.past = [...history.past.slice(-49), previous];
    history.future = [];
    return current;
}

export function stepCanvasHistory(history: History, current: CanvasHistoryEntry | null, direction: "undo" | "redo") {
    if (!current) return null;
    const from = direction === "undo" ? history.past : history.future;
    const to = direction === "undo" ? history.future : history.past;
    const next = from.pop();
    if (!next) return null;
    to.push(current);
    return next;
}
