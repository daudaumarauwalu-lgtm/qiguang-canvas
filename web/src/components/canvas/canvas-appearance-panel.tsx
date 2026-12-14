import { Segmented, Switch } from "antd";
import { useEffect, useState, type ReactNode } from "react";
import { CircleDot, Grid2x2, Moon, Palette, Square } from "lucide-react";
import { useTranslation } from "react-i18next";

import { AnimatedThemeToggler } from "@/components/ui/animated-theme-toggler";
import { canvasThemes, type CanvasBackgroundMode, type CanvasColorTheme } from "@/lib/canvas-theme";
import { useAppearanceStore } from "@/stores/use-appearance-store";

type Props = {
    embedded?: boolean;
    colorTheme: CanvasColorTheme;
    backgroundMode: CanvasBackgroundMode;
    onThemeChange: (theme: CanvasColorTheme) => void;
    onBackgroundModeChange: (mode: CanvasBackgroundMode) => void;
};

export function CanvasAppearancePanel({ colorTheme, backgroundMode, onThemeChange, onBackgroundModeChange, embedded = false }: Props) {
    const { t } = useTranslation();
    const theme = canvasThemes[colorTheme];
    const warmPaper = useAppearanceStore((state) => state.warmPaper);
    const setWarmPaper = useAppearanceStore((state) => state.setWarmPaper);
    const warmPaperActive = colorTheme === "warm-paper";
    const [warmControlsMounted, setWarmControlsMounted] = useState(warmPaperActive);

    useEffect(() => {
        if (warmPaperActive) {
            setWarmControlsMounted(true);
            return;
        }
        const timeout = window.setTimeout(() => setWarmControlsMounted(false), 300);
        return () => window.clearTimeout(timeout);
    }, [warmPaperActive]);

    return (
        <div className={`hanako-appearance-panel pointer-events-auto overflow-hidden ${embedded ? "w-full" : "w-[272px] rounded-xl border p-2.5 shadow-xl backdrop-blur"}`} style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.toolbar.item }}>
            <div className="px-1 pb-2 font-medium opacity-65" style={{ fontSize: "14px" }}>
                {t("canvas.toolbar.appearance")}
            </div>
            <div className="px-1 pb-1.5 font-medium opacity-50" style={{ fontSize: "11px" }}>
                {t("canvas.toolbar.themeMode")}
            </div>
            <div className="grid grid-cols-2 gap-1 rounded-lg p-1" style={{ background: theme.toolbar.itemHover }}>
                <ThemeButton colorTheme={colorTheme} targetTheme="dark" onThemeChange={onThemeChange}>
                    <Moon className="size-4" />
                    {t("canvas.toolbar.dark")}
                </ThemeButton>
                <ThemeButton colorTheme={colorTheme} targetTheme="warm-paper" onThemeChange={onThemeChange}>
                    <Palette className="size-4" />
                    {t("canvas.toolbar.warmPaper")}
                </ThemeButton>
            </div>
            <div className="mt-3 px-1 pb-1.5 font-medium opacity-50" style={{ fontSize: "11px" }}>
                {t("canvas.toolbar.gridStyle")}
            </div>
            <Segmented
                className="w-full !p-1 [&_.ant-segmented-group]:!flex [&_.ant-segmented-item]:!min-h-8 [&_.ant-segmented-item]:!flex-1 [&_.ant-segmented-item-label]:!min-h-8 [&_.ant-segmented-item-label]:!leading-8"
                value={backgroundMode}
                onChange={(value) => onBackgroundModeChange(value as CanvasBackgroundMode)}
                options={[
                    {
                        value: "dots",
                        label: (
                            <span className="inline-flex items-center gap-1.5">
                                <CircleDot className="size-4" />
                                {t("canvas.toolbar.dots")}
                            </span>
                        ),
                    },
                    {
                        value: "lines",
                        label: (
                            <span className="inline-flex items-center gap-1.5">
                                <Grid2x2 className="size-4" />
                                {t("canvas.toolbar.lines")}
                            </span>
                        ),
                    },
                    {
                        value: "blank",
                        label: (
                            <span className="inline-flex items-center gap-1.5">
                                <Square className="size-4" />
                                {t("canvas.toolbar.blank")}
                            </span>
                        ),
                    },
                ]}
            />
            <div
                className="grid transition-[grid-template-rows,opacity] duration-300 ease-out"
                style={{ gridTemplateRows: warmPaperActive ? "1fr" : "0fr", opacity: warmPaperActive ? 1 : 0, pointerEvents: warmPaperActive ? "auto" : "none" }}
                aria-hidden={!warmPaperActive}
                inert={!warmPaperActive}
            >
                {warmControlsMounted ? (
                    <div className="min-h-0 overflow-hidden">
                        <div className="mt-3 border-t pt-3" style={{ borderColor: theme.toolbar.border }}>
                            <div className="px-1 pb-1.5 font-medium opacity-50" style={{ fontSize: "11px" }}>
                                {t("canvas.toolbar.warmPaperSettings")}
                            </div>
                            <Preference label={t("canvas.toolbar.interfaceShadow")} checked={warmPaper.interfaceShadow} onChange={(value) => setWarmPaper("interfaceShadow", value)} />
                            <Preference label={t("canvas.toolbar.serif")} checked={warmPaper.serif} onChange={(value) => setWarmPaper("serif", value)} />
                            <Preference label={t("canvas.toolbar.paperTexture")} checked={warmPaper.paperTexture} onChange={(value) => setWarmPaper("paperTexture", value)} />
                            <Preference label={t("canvas.toolbar.sunny")} checked={warmPaper.sunny} onChange={(value) => setWarmPaper("sunny", value)} />
                            {warmPaper.sunny ? (
                                <Segmented
                                    className="mt-2 w-full"
                                    value={warmPaper.leavesLayer}
                                    onChange={(value) => setWarmPaper("leavesLayer", value as "below" | "above")}
                                    options={[
                                        { value: "below", label: t("canvas.toolbar.leavesBelow") },
                                        { value: "above", label: t("canvas.toolbar.leavesAbove") },
                                    ]}
                                />
                            ) : null}
                        </div>
                    </div>
                ) : null}
            </div>
        </div>
    );
}

function ThemeButton({ colorTheme, targetTheme, onThemeChange, children }: { colorTheme: CanvasColorTheme; targetTheme: CanvasColorTheme; onThemeChange: (theme: CanvasColorTheme) => void; children: ReactNode }) {
    const { t } = useTranslation();
    const theme = canvasThemes[colorTheme];
    const active = colorTheme === targetTheme;
    const label = targetTheme === "dark" ? t("topNav.darkTheme") : t("topNav.warmPaperTheme");
    return (
        <AnimatedThemeToggler
            theme={colorTheme}
            targetTheme={targetTheme}
            onThemeChange={onThemeChange}
            className="inline-flex h-8 min-w-0 items-center justify-center gap-1 rounded-md px-1 transition"
            style={{ ...(active ? { background: theme.toolbar.activeBg, color: theme.toolbar.activeText } : { color: theme.toolbar.item }), fontSize: "12px" }}
            aria-label={label}
            title={label}
        >
            {children}
        </AnimatedThemeToggler>
    );
}

function Preference({ label, checked, onChange }: { label: string; checked: boolean; onChange: (value: boolean) => void }) {
    return (
        <div className="flex items-center justify-between gap-3 px-1.5 py-1" style={{ fontSize: "12px" }}>
            <span>{label}</span>
            <Switch size="small" aria-label={label} checked={checked} onChange={onChange} />
        </div>
    );
}
