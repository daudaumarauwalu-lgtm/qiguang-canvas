export type CanvasColorTheme = "dark" | "warm-paper";
export type CanvasBackgroundMode = "dots" | "lines" | "blank";

export const canvasThemes = {
    dark: {
        ruler: { limit: "#BC9658", pointer: "#E7CDC2" },
        canvas: {
            background: "#181715",
            dot: "rgba(245,245,244,.24)",
            line: "rgba(245,245,244,.10)",
            selectionStroke: "#fafaf9",
            selectionFill: "rgba(250,250,249,.10)",
        },
        node: {
            label: "#d6d3d1",
            fill: "#292524",
            panel: "#1f1d1a",
            stroke: "#44403c",
            activeStroke: "#fafaf9",
            selectionStroke: "rgba(255,255,255,.92)",
            selectionShadow: "0 0 0 1px rgba(255,255,255,.92), 0 0 18px rgba(255,255,255,.45)",
            placeholder: "#a8a29e",
            text: "#f5f5f4",
            muted: "#d6d3d1",
            faint: "#78716c",
        },
        toolbar: {
            panel: "rgba(31,29,26,.96)",
            border: "#44403c",
            item: "#d6d3d1",
            itemHover: "#292524",
            activeBg: "#3a3631",
            activeText: "#f5f5f4",
            accent: "#f5f5f4",
            link: "#7DB4D4",
        },
    },
    "warm-paper": {
        ruler: { limit: "#A8793E", pointer: "#537D96" },
        canvas: {
            background: "#F8F5ED",
            dot: "rgba(83,125,150,.34)",
            line: "rgba(83,125,150,.16)",
            selectionStroke: "#A8793E",
            selectionFill: "rgba(168,121,62,.12)",
        },
        node: {
            label: "#6B6F73",
            fill: "#F1EDE2",
            panel: "#FCFAF5",
            stroke: "rgba(83,125,150,.24)",
            activeStroke: "#537D96",
            selectionStroke: "#A8793E",
            selectionShadow: "0 0 0 1px #A8793E, 0 0 0 5px rgba(184,139,77,.18), 0 4px 22px rgba(153,108,49,.30)",
            placeholder: "#8E9196",
            text: "#3B3D3F",
            muted: "#6B6F73",
            faint: "#8E9196",
        },
        toolbar: {
            panel: "rgba(252,250,245,.94)",
            border: "rgba(83,125,150,.25)",
            item: "#59656C",
            itemHover: "rgba(83,125,150,.10)",
            activeBg: "rgba(83,125,150,.16)",
            activeText: "#3B3D3F",
            accent: "#537D96",
            link: "#537D96",
        },
    },
} as const;

export type CanvasTheme = (typeof canvasThemes)[CanvasColorTheme];
