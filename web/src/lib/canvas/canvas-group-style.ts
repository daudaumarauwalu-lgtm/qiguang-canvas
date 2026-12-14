import type { CanvasColorTheme, CanvasTheme } from "@/lib/canvas-theme";
import type { CanvasGroupColor } from "./canvas-group-color";
export { CANVAS_GROUP_COLOR_IDS } from "./canvas-group-color";

const accents: Record<Exclude<CanvasGroupColor, "default">, { dark: string; "warm-paper": string }> = {
    red: { dark: "#fca5a5", "warm-paper": "#b75a58" },
    orange: { dark: "#fdba74", "warm-paper": "#b86b35" },
    yellow: { dark: "#fde68a", "warm-paper": "#a88735" },
    green: { dark: "#86efac", "warm-paper": "#5f8a63" },
    cyan: { dark: "#67e8f9", "warm-paper": "#4f8f93" },
    blue: { dark: "#93c5fd", "warm-paper": "#537d96" },
    purple: { dark: "#c4b5fd", "warm-paper": "#7f6aa8" },
    pink: { dark: "#f9a8d4", "warm-paper": "#a96f8f" },
    light: { dark: "#e7e5e4", "warm-paper": "#8a8175" },
};

export function resolveCanvasGroupStyle(groupColor: CanvasGroupColor | undefined, colorTheme: CanvasColorTheme, theme: CanvasTheme) {
    const selected = groupColor || "default";
    const accent = selected === "default" ? theme.node.selectionStroke : accents[selected][colorTheme];
    return { accent, frame: accent, title: accent, icon: accent, handle: accent, swatch: accent };
}
