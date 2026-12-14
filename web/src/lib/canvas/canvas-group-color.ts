export const CANVAS_GROUP_COLOR_IDS = ["default", "red", "orange", "yellow", "green", "cyan", "blue", "purple", "pink", "light"] as const;

export type CanvasGroupColor = (typeof CANVAS_GROUP_COLOR_IDS)[number];

export function isCanvasGroupColor(value: unknown): value is CanvasGroupColor {
    return typeof value === "string" && (CANVAS_GROUP_COLOR_IDS as readonly string[]).includes(value);
}
