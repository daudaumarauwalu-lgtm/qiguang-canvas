import { create } from "zustand";

export type SettingsCategory = "models" | "storage" | "playback" | "appearance" | "reading" | "canvas" | "agent" | "usage" | "recharge";
type SettingsRequest = { category: SettingsCategory; projectId?: string; onContinue?: () => void };

function normalizeCategory(category: SettingsCategory): SettingsCategory {
    if (category === "recharge" || category === "usage" || category === "agent") return "models";
    return category;
}

export const useSettingsDialogStore = create<{
    request: SettingsRequest | null;
    open: (request?: SettingsRequest) => void;
    select: (category: SettingsCategory) => void;
    close: () => void;
}>((set) => ({
    request: null,
    open: (request) => set({ request: request ? { ...request, category: normalizeCategory(request.category) } : { category: "models" } }),
    select: (category) => set((state) => ({ request: state.request ? { ...state.request, category: normalizeCategory(category) } : null })),
    close: () => set({ request: null }),
}));
