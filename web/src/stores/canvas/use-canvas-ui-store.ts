import { create } from "zustand";

import type { CanvasConnection, CanvasNodeData } from "@/types/canvas";

export type CanvasClipboard = {
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
};

type CanvasUiStore = {
    editingProjectId: string | null;
    editingProjectTitle: string;
    canvasClipboard: CanvasClipboard | null;
    startEditingProject: (id: string, title: string) => void;
    setEditingProjectTitle: (title: string) => void;
    stopEditingProject: () => void;
    setCanvasClipboard: (clipboard: CanvasClipboard | null) => void;
};

export const useCanvasUiStore = create<CanvasUiStore>((set) => ({
    editingProjectId: null,
    editingProjectTitle: "",
    canvasClipboard: null,
    startEditingProject: (editingProjectId, editingProjectTitle) => set({ editingProjectId, editingProjectTitle }),
    setEditingProjectTitle: (editingProjectTitle) => set({ editingProjectTitle }),
    stopEditingProject: () => set({ editingProjectId: null }),
    setCanvasClipboard: (canvasClipboard) => set({ canvasClipboard }),
}));
