import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { CanvasColorTheme } from "@/lib/canvas-theme";

export type ThemeName = CanvasColorTheme;

type ThemeStore = {
    theme: ThemeName;
    setTheme: (theme: ThemeName) => void;
};

export const useThemeStore = create<ThemeStore>()(
    persist(
        (set) => ({
            theme: "dark",
            setTheme: (theme) => set({ theme }),
        }),
        {
            name: "infinite-canvas:theme_store",
            version: 1,
            migrate: (persistedState) => {
                const state = (persistedState && typeof persistedState === "object" ? persistedState : {}) as Record<string, unknown>;
                const legacyTheme = state.theme;
                return {
                    ...state,
                    theme: legacyTheme === "light" || legacyTheme === "warm-paper" ? "warm-paper" : "dark",
                } as ThemeStore;
            },
        },
    ),
);
