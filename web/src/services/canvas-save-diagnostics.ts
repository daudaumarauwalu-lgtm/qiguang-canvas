import { create } from "zustand";
import type { CanvasSaveDiagnostic } from "@/lib/canvas/canvas-save-diagnostic";

// Bounded page observations; account changes clear these, reload re-derives them
// from the original save attempt. Never persist them into the legacy strict ledger.
export const useCanvasSaveDiagnostics = create<{ entries: Record<string, CanvasSaveDiagnostic> }>(() => ({ entries: {} }));
export const canvasSaveDiagnosticKey = (userId: string, projectId: string) => JSON.stringify([userId, projectId]);
export function recordCanvasSaveDiagnostic(userId: string, projectId: string, diagnostic?: CanvasSaveDiagnostic) {
    useCanvasSaveDiagnostics.setState(state => {
        const key = canvasSaveDiagnosticKey(userId, projectId);
        const entries = { ...state.entries };
        delete entries[key];
        if (diagnostic) entries[key] = diagnostic;
        while (Object.keys(entries).length > 64) delete entries[Object.keys(entries)[0]];
        return { entries };
    });
}
export function resetCanvasSaveDiagnostics() { useCanvasSaveDiagnostics.setState({ entries: {} }); }
