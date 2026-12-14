import { create } from "zustand";
import { persist } from "zustand/middleware";

export type LeavesLayer = "below" | "above";

export type WarmPaperAppearance = {
    interfaceShadow: boolean;
    serif: boolean;
    paperTexture: boolean;
    sunny: boolean;
    leavesLayer: LeavesLayer;
};

type AppearanceStore = {
    warmPaper: WarmPaperAppearance;
    setWarmPaper: <Key extends keyof WarmPaperAppearance>(key: Key, value: WarmPaperAppearance[Key]) => void;
};

export const useAppearanceStore = create<AppearanceStore>()(
    persist(
        (set) => ({
            warmPaper: { interfaceShadow: true, serif: true, paperTexture: true, sunny: true, leavesLayer: "below" },
            setWarmPaper: (key, value) => set((state) => ({ warmPaper: { ...state.warmPaper, [key]: value } })),
        }),
        { name: "infinite-canvas:warm-paper-appearance" },
    ),
);
