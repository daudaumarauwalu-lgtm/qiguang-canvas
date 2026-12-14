import { useSettingsPanelHeight } from "./use-settings-panel-height";
import { useEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Button } from "antd";

import { VideoSettingsPanel, videoModeLabel, videoSecondsLabel, type VideoSettingsChangeReason, type VideoSettingsPatch } from "@/components/video-settings-panel";
import { videoGenerationSummary } from "@/lib/canvas/canvas-generation-summary";
import { parseVideoResolution } from "@/lib/media-size";
import { usePlatformModelDirectory } from "@/hooks/use-platform-model-directory";
import { filterRemoteModels, matchRemoteModel } from "@/services/platform-model-directory";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import type { AiConfig } from "@/stores/use-config-store";
import { canvasPopoverLayout } from "./canvas-popover-layout";
import { useCanvasDismissablePopover } from "./use-canvas-dismissable-popover";

type CanvasVideoSettingsPopoverProps = {
    config: AiConfig;
    onConfigChange: (key: keyof AiConfig, value: string, reason?: VideoSettingsChangeReason) => void;
    onConfigPatch?: (patch: VideoSettingsPatch, reason?: VideoSettingsChangeReason) => void;
    onVideoVariantChange?: (variantId: string) => void;
    buttonClassName?: string;
    placement?: "topLeft" | "top" | "topRight" | "bottomLeft" | "bottom" | "bottomRight";
    disabled?: boolean;
    hasVideoInput?: boolean;
};

export function CanvasVideoSettingsPopover({ config, onConfigChange, onConfigPatch, onVideoVariantChange, buttonClassName, placement = "topLeft", disabled = false, hasVideoInput = false }: CanvasVideoSettingsPopoverProps) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const buttonRef = useRef<HTMLSpanElement>(null);
    const panelRef = useRef<HTMLDivElement>(null);
    const [open, setOpen] = useState(false);
    const [buttonRect, setButtonRect] = useState<DOMRect | null>(null);
    const { t } = useTranslation();
    const directory = usePlatformModelDirectory(config.channelMode === "remote");
    const selected = matchRemoteModel(directory.models, config.model || config.videoModel, "video") || filterRemoteModels(directory.models, "video")[0];
    const summary = config.channelMode === "remote"
        ? videoGenerationSummary(selected, config, t("settingsPanels.common.defaultVersion"), videoSecondsLabel) || t("settingsPanels.common.parameters")
        : `${t("settingsPanels.common.defaultVersion")}·${videoModeLabel(config.videoMode)}·${parseVideoResolution(config.vquality)}P·${videoSecondsLabel(config.videoSeconds)}`;

    useEffect(() => {
        if (disabled && open) setOpen(false);
    }, [disabled, open]);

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

    useCanvasDismissablePopover({ open, triggerRef: buttonRef, panelRef, onClose: () => setOpen(false) });

    const panel = open && !disabled && buttonRect ? <VideoSettingsPortal buttonRect={buttonRect} anchor={buttonRef.current} panelRef={panelRef} placement={placement} theme={theme} config={config} onConfigChange={onConfigChange} onConfigPatch={onConfigPatch} onVideoVariantChange={onVideoVariantChange} hasVideoInput={hasVideoInput} /> : null;

    return (
        <>
            <span ref={buttonRef} className="inline-flex min-w-0">
                <Button
                    size="small"
                    type="text"
                    className={buttonClassName || "!h-8 !max-w-[220px] !justify-start !rounded-full !px-2.5"}
                    style={{ background: "transparent", boxShadow: "none", color: theme.node.text, fontSize: "13px" }}
                    title={summary}
                    disabled={disabled}
                    onClick={() => setOpen((current) => !current)}
                >
                    <span className="whitespace-nowrap">{summary}</span>
                </Button>
            </span>
            {panel}
        </>
    );
}

function VideoSettingsPortal({
    buttonRect,
    anchor,
    panelRef,
    placement,
    theme,
    config,
    onConfigChange,
    onConfigPatch,
    onVideoVariantChange,
    hasVideoInput,
}: {
    buttonRect: DOMRect;
    anchor: HTMLElement | null;
    panelRef: RefObject<HTMLDivElement | null>;
    placement: CanvasVideoSettingsPopoverProps["placement"];
    theme: (typeof canvasThemes)[keyof typeof canvasThemes];
    config: AiConfig;
    onConfigChange: (key: keyof AiConfig, value: string, reason?: VideoSettingsChangeReason) => void;
    onConfigPatch?: CanvasVideoSettingsPopoverProps["onConfigPatch"];
    onVideoVariantChange?: CanvasVideoSettingsPopoverProps["onVideoVariantChange"];
    hasVideoInput: boolean;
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
        <div ref={panelRef} data-canvas-settings-popover="video" className="canvas-image-settings-popover" style={style} onPointerDown={(event) => event.stopPropagation()} onMouseDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()}>
            <VideoSettingsPanel config={config} model={config.model} onConfigChange={onConfigChange} onConfigPatch={onConfigPatch} onVideoVariantChange={onVideoVariantChange} theme={theme} className="space-y-4" hasVideoInput={hasVideoInput} />
        </div>,
        document.body,
    );
}
