import { useSettingsPanelHeight } from "./use-settings-panel-height";
import { useEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Button } from "antd";
import { useTranslation } from "react-i18next";

import { ImageSettingsPanel } from "@/components/image-settings-panel";
import { canvasThemes } from "@/lib/canvas-theme";
import { inferMediaScale } from "@/lib/media-size";
import { imageParameterPatch, normalizeImageCount } from "@/lib/platform-model-parameters";
import { imageGenerationSummary } from "@/lib/canvas/canvas-generation-summary";
import { resolveLocalImageModelParameters } from "@/lib/midjourney-local";
import { usePlatformModelDirectory } from "@/hooks/use-platform-model-directory";
import { filterRemoteModels, matchRemoteModel } from "@/services/platform-model-directory";
import { useThemeStore } from "@/stores/use-theme-store";
import type { AiConfig } from "@/stores/use-config-store";
import { canvasPopoverLayout } from "./canvas-popover-layout";
import { useCanvasDismissablePopover } from "./use-canvas-dismissable-popover";

type CanvasImageSettingsPopoverProps = {
    config: AiConfig;
    open?: boolean;
    label?: string;
    onConfigChange: (key: keyof AiConfig, value: string) => void;
    onImageVariantChange?: (variantId: string) => void;
    onImageOutputFormatChange?: (format: string) => void;
    onOpenChange?: (open: boolean) => void;
    buttonClassName?: string;
    getPopupContainer?: (triggerNode: HTMLElement) => HTMLElement;
    placement?: "topLeft" | "top" | "topRight" | "bottomLeft" | "bottom" | "bottomRight";
    autoAdjustOverflow?: boolean;
    disabled?: boolean;
};

export function CanvasImageSettingsPopover({ config, onConfigChange, onImageVariantChange, onImageOutputFormatChange, onOpenChange, buttonClassName, placement = "topLeft", disabled = false, open: controlledOpen, label }: CanvasImageSettingsPopoverProps) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const buttonRef = useRef<HTMLSpanElement>(null);
    const panelRef = useRef<HTMLDivElement>(null);
    const [internalOpen, setOpen] = useState(false);
    const open = controlledOpen ?? internalOpen;
    const [buttonRect, setButtonRect] = useState<DOMRect | null>(null);
    const directory = usePlatformModelDirectory(config.channelMode === "remote");
    const selected = config.channelMode === "remote"
        ? matchRemoteModel(directory.models, config.model || config.imageModel, "image") || filterRemoteModels(directory.models, "image")[0]
        : resolveLocalImageModelParameters(config, config.model || config.imageModel);
    const effectiveConfig = config.channelMode !== "remote" && selected
        ? { ...config, ...imageParameterPatch(selected, config, true) }
        : config;
    const remote = imageGenerationSummary(selected, effectiveConfig, t("settingsPanels.common.defaultVersion"));
    const scale = /^[124]k$/i.test(config.size) ? config.size : inferMediaScale(config.size);
    const localResolution = scale === "auto" ? t("settingsPanels.common.auto") : scale.toUpperCase();
    const summary = config.channelMode === "remote"
        ? remote ? `${remote.version}·${remote.resolution}·${t("canvas.controls.generations", { count: remote.count })}` : t("settingsPanels.common.parameters")
        : remote
            ? `${remote.version}·${remote.resolution}·直出4张`
            : `${t("settingsPanels.common.defaultVersion")}·${localResolution}·${t("canvas.controls.images", { count: normalizeImageCount(config.count) })}`;
    const updateOpen = (nextOpen: boolean) => {
        setOpen(nextOpen);
        onOpenChange?.(nextOpen);
    };

    useEffect(() => {
        if (!disabled || !open) return;
        setOpen(false);
        onOpenChange?.(false);
    }, [disabled, onOpenChange, open]);

    useEffect(() => {
        if (!open) return;
        const syncPosition = () => setButtonRect(buttonRef.current?.getBoundingClientRect() || null);
        syncPosition();
        const visualViewport = window.visualViewport;
        window.addEventListener("resize", syncPosition);
        window.addEventListener("scroll", syncPosition, true);
        visualViewport?.addEventListener("resize", syncPosition);
        visualViewport?.addEventListener("scroll", syncPosition);
        return () => {
            window.removeEventListener("resize", syncPosition);
            window.removeEventListener("scroll", syncPosition, true);
            visualViewport?.removeEventListener("resize", syncPosition);
            visualViewport?.removeEventListener("scroll", syncPosition);
        };
    }, [open]);

    useCanvasDismissablePopover({ open, triggerRef: buttonRef, panelRef, onClose: () => updateOpen(false) });

    const panel = open && !disabled && buttonRect ? <ImageSettingsPortal buttonRect={buttonRect} anchor={buttonRef.current} panelRef={panelRef} placement={placement} theme={theme} config={config} onConfigChange={onConfigChange} onImageVariantChange={onImageVariantChange} onImageOutputFormatChange={onImageOutputFormatChange} /> : null;

    return (
        <>
            <span ref={buttonRef} className="inline-flex min-w-0 max-w-[260px]">
                <Button
                    size="small"
                    type="text"
                    className={`${buttonClassName || "!h-8 !max-w-[180px] !justify-start !rounded-full !px-2.5"} !min-w-0 overflow-hidden`}
                    style={{ background: "transparent", boxShadow: "none", color: theme.node.text, fontSize: "13px" }}
                    title={summary}
                    aria-label={`图片生成参数：${summary}`}
                    disabled={disabled}
                    onClick={() => updateOpen(!open)}
                >
                    <span className="min-w-0 truncate">{label || summary}</span>
                </Button>
            </span>
            {panel}
        </>
    );
}

function ImageSettingsPortal({
    buttonRect,
    anchor,
    panelRef,
    placement,
    theme,
    config,
    onConfigChange,
    onImageVariantChange, onImageOutputFormatChange,
}: {
    buttonRect: DOMRect;
    anchor: HTMLElement | null;
    panelRef: RefObject<HTMLDivElement | null>;
    placement: CanvasImageSettingsPopoverProps["placement"];
    theme: (typeof canvasThemes)[keyof typeof canvasThemes];
    config: AiConfig;
    onConfigChange: (key: keyof AiConfig, value: string) => void;
    onImageVariantChange?: (variantId: string) => void;
    onImageOutputFormatChange?: (format: string) => void;
}) {
    const contentHeight = useSettingsPanelHeight(panelRef);
    const style = {
        ...canvasPopoverLayout(buttonRect, placement, 356, anchor, contentHeight),
        background: theme.toolbar.panel,
        borderRadius: 18,
        boxShadow: "0 18px 54px rgba(28, 25, 23, 0.16)",
        padding: 18,
        overflowY: "auto",
        color: theme.node.text,
    } as const;

    return createPortal(
        <div ref={panelRef} data-canvas-settings-popover="image" data-canvas-no-zoom className="canvas-image-settings-popover" style={style} onPointerDown={(event) => event.stopPropagation()} onMouseDown={(event) => event.stopPropagation()} onWheel={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()}>
            <ImageSettingsPanel config={config} model={config.model} synchronizeDefaults={false} onConfigChange={(key, value) => onConfigChange(key, value)} onImageVariantChange={onImageVariantChange} onImageOutputFormatChange={onImageOutputFormatChange} theme={theme} className="space-y-4" />
        </div>,
        document.body,
    );
}
