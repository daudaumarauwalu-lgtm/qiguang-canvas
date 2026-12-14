import { create } from "zustand";
import { browserPreferenceStorage } from "@/lib/browser-preference-storage";

export const CANVAS_SIDE_PANEL_MOTION_MS = 500;
export const CANVAS_SIDE_PANEL_MIN_WIDTH = 220;
export const CANVAS_SIDE_PANEL_MAX_WIDTH = 480;
export const CANVAS_SIDE_PANEL_DEFAULT_WIDTH = 280;

const WIDTH_KEY = "canvas-side-panel-width";
const OPEN_KEY = "canvas-side-panel-open";
const TAB_KEY = "canvas-side-panel-tab";
const HISTORY_COLUMNS_KEY = "canvas-generation-history-columns";
export type CanvasSidePanelTab = "canvas" | "assets" | "history";
export type CanvasHistoryColumns = 2 | 3 | 4;

function initialTab(): CanvasSidePanelTab {
    const tab = browserPreferenceStorage.getItem(TAB_KEY);
    return tab === "assets" || tab === "history" ? tab : "canvas";
}

function initialWidth() {
    const stored = Number(browserPreferenceStorage.getItem(WIDTH_KEY));
    if (!Number.isFinite(stored) || !stored) return CANVAS_SIDE_PANEL_DEFAULT_WIDTH;
    return Math.min(CANVAS_SIDE_PANEL_MAX_WIDTH, Math.max(CANVAS_SIDE_PANEL_MIN_WIDTH, stored));
}

function initialOpen() {
    return browserPreferenceStorage.getItem(OPEN_KEY) !== "0";
}

function initialHistoryColumns(): CanvasHistoryColumns {
    const stored = Number(browserPreferenceStorage.getItem(HISTORY_COLUMNS_KEY));
    return stored === 3 || stored === 4 ? stored : 2;
}

type CanvasSidePanelStore = {
    activeTab: CanvasSidePanelTab;
    setActiveTab: (tab: CanvasSidePanelTab) => void;
    width: number;
    panelOpen: boolean;
    panelMounted: boolean;
    panelClosing: boolean;
    historyColumns: CanvasHistoryColumns;
    setHistoryColumns: (columns: CanvasHistoryColumns) => void;
    setWidth: (width: number, persist?: boolean) => void;
    openPanel: () => void;
    closePanel: () => void;
    togglePanel: () => void;
};

export const useCanvasSidePanelStore = create<CanvasSidePanelStore>((set, get) => ({
    activeTab: initialTab(),
    setActiveTab: (activeTab) => {
        set({ activeTab });
        browserPreferenceStorage.setItem(TAB_KEY, activeTab);
    },
    width: initialWidth(),
    panelOpen: initialOpen(),
    panelMounted: initialOpen(),
    panelClosing: false,
    historyColumns: initialHistoryColumns(),
    setHistoryColumns: (historyColumns) => {
        set({ historyColumns });
        browserPreferenceStorage.setItem(HISTORY_COLUMNS_KEY, String(historyColumns));
    },
    setWidth: (width, persist = false) => {
        set({ width });
        if (persist) browserPreferenceStorage.setItem(WIDTH_KEY, String(width));
    },
    openPanel: () => {
        browserPreferenceStorage.setItem(OPEN_KEY, "1");
        set({ panelOpen: true, panelMounted: true, panelClosing: false });
    },
    closePanel: () => {
        if (!get().panelMounted || get().panelClosing) return;
        browserPreferenceStorage.setItem(OPEN_KEY, "0");
        set({ panelOpen: false, panelClosing: true });
        setTimeout(() => {
            if (get().panelClosing) set({ panelMounted: false, panelClosing: false });
        }, CANVAS_SIDE_PANEL_MOTION_MS);
    },
    togglePanel: () => (get().panelOpen ? get().closePanel() : get().openPanel()),
}));
