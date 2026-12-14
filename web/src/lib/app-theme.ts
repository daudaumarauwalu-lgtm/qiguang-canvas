import { APP_LAYERS } from "./app-layers";
import type { ThemeConfig } from "antd";
import { theme as antdTheme } from "antd";
import type { CanvasColorTheme } from "@/lib/canvas-theme";

const neutral = {
    dark: {
        primary: "#fafafa",
        primaryHover: "#ffffff",
        primaryText: "#171717",
        elevatedBg: "#1c1917",
        itemHoverBg: "rgba(250, 250, 249, 0.08)",
        itemSelectedBg: "rgba(250, 250, 249, 0.12)",
        itemSelectedHoverBg: "rgba(250, 250, 249, 0.16)",
        itemText: "#fafafa",
        tableSelectedBg: "rgba(255, 255, 255, 0.08)",
        tableSelectedHoverBg: "rgba(255, 255, 255, 0.12)",
    },
    "warm-paper": {
        primary: "#537D96",
        primaryHover: "#456A80",
        primaryText: "#FFFEFA",
        elevatedBg: "#FCFAF5",
        itemHoverBg: "rgba(83, 125, 150, 0.08)",
        itemSelectedBg: "rgba(83, 125, 150, 0.15)",
        itemSelectedHoverBg: "rgba(83, 125, 150, 0.2)",
        itemText: "#3B3D3F",
        tableSelectedBg: "rgba(83, 125, 150, 0.08)",
        tableSelectedHoverBg: "rgba(83, 125, 150, 0.13)",
    },
};

export function getAntThemeConfig(theme: CanvasColorTheme): ThemeConfig {
    const dark = theme === "dark";
    const color = neutral[theme];

    return {
        algorithm: dark ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm,
        cssVar: { key: `infinite-canvas-${theme}` },
        token: {
            zIndexPopupBase: APP_LAYERS.modal,
            colorPrimary: color.primary,
            colorInfo: color.primary,
            colorLink: color.primary,
            colorLinkHover: color.primaryHover,
            colorLinkActive: color.primary,
            colorTextLightSolid: color.primaryText,
            colorBgElevated: color.elevatedBg,
            controlItemBgHover: color.itemHoverBg,
            controlItemBgActive: color.itemSelectedBg,
            controlItemBgActiveHover: color.itemSelectedHoverBg,
        },
        components: {
            Button: {
                primaryShadow: "none",
            },
            Dropdown: {
                colorBgElevated: color.elevatedBg,
                colorText: color.itemText,
                controlItemBgHover: color.itemHoverBg,
                controlItemBgActive: color.itemSelectedBg,
                controlItemBgActiveHover: color.itemSelectedHoverBg,
            },
            Menu: {
                popupBg: color.elevatedBg,
                itemActiveBg: color.itemSelectedBg,
                itemHoverBg: color.itemHoverBg,
                itemSelectedBg: color.itemSelectedBg,
                itemSelectedColor: color.itemText,
                darkPopupBg: neutral.dark.elevatedBg,
                darkItemHoverBg: neutral.dark.itemHoverBg,
                darkItemSelectedBg: neutral.dark.itemSelectedBg,
                darkItemSelectedColor: neutral.dark.itemText,
            },
            Select: {
                optionActiveBg: color.itemHoverBg,
                optionSelectedBg: color.itemSelectedBg,
                optionSelectedColor: color.itemText,
            },
            Table: {
                rowSelectedBg: color.tableSelectedBg,
                rowSelectedHoverBg: color.tableSelectedHoverBg,
            },
        },
    };
}
