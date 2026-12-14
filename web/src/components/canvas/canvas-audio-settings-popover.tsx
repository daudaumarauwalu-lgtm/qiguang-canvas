import { useSettingsPanelHeight } from "./use-settings-panel-height";
import { useEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { AudioLines, Languages, Library, SlidersHorizontal } from "lucide-react";
import { Button, Tooltip } from "antd";

import { AudioSettingsPanel, type AudioSettingKey } from "@/components/audio-settings-panel";
import { audioFormatLabel, audioSpeedLabel, audioVoiceLabel } from "@/lib/audio-generation";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import type { AiConfig } from "@/stores/use-config-store";
import { canvasPopoverLayout } from "./canvas-popover-layout";
import { useCanvasDismissablePopover } from "./use-canvas-dismissable-popover";
import { selectAudioModelParameters, type PlatformModelParameters } from "@/lib/platform-model-parameters";
import { useAssetStore } from "@/stores/use-asset-store";

export type CanvasAudioSettingKey = AudioSettingKey;

type CanvasAudioSettingsPopoverProps = {
    config: AiConfig;
    onConfigChange: (key: CanvasAudioSettingKey, value: string) => void;
    buttonClassName?: string;
    placement?: "topLeft" | "top" | "topRight" | "bottomLeft" | "bottom" | "bottomRight";
    disabled?: boolean;
    platformModel?: PlatformModelParameters;
    onConfigPatch?: (patch: Partial<Pick<AiConfig, CanvasAudioSettingKey>>) => void;
    section?: "scene" | "library" | "adjustment" | "language";
    connectedAudioName?: string;
};

export function CanvasAudioSettingsPopover({ config, onConfigChange, onConfigPatch, platformModel, section, connectedAudioName, buttonClassName, placement = "topLeft", disabled = false }: CanvasAudioSettingsPopoverProps) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const buttonRef = useRef<HTMLSpanElement>(null);
    const panelRef = useRef<HTMLDivElement>(null);
    const [open, setOpen] = useState(false);
    const [buttonRect, setButtonRect] = useState<DOMRect | null>(null);

    useEffect(() => {
        if (disabled) setOpen(false);
    }, [disabled]);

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

    const panel = open && !disabled && buttonRect ? <AudioSettingsPortal buttonRect={buttonRect} anchor={buttonRef.current} panelRef={panelRef} placement={placement} theme={theme} config={config} platformModel={platformModel} section={section} onConfigChange={onConfigChange} onConfigPatch={onConfigPatch} /> : null;
    const remoteView = config.channelMode === "remote" ? selectAudioModelParameters(platformModel, config) : null;
    const selectedAsset = config.audioCloneSampleAssetId ? useAssetStore.getState().assets.find((asset) => asset.id === config.audioCloneSampleAssetId && asset.kind === "audio") : undefined;
    const sceneLabel = remoteView?.card?.lane === "speech"
        ? remoteView?.voiceAction === "voice_design" ? "音色设计" : "文字转语音"
        : remoteView?.card?.sceneLabel || remoteView?.card?.displayName || "音乐生成";
    const summary = section === "scene"
        ? sceneLabel
        : section === "library"
            ? selectedAsset ? `我的 · ${selectedAsset.title}` : config.audioVoiceLibraryEntryId ? "已选音色" : config.audioCloneSampleAssetId ? "已选音频" : connectedAudioName ? `连线 · ${connectedAudioName}` : "选择音色"
            : section === "adjustment"
                ? "调节"
                : section === "language"
                    ? remoteView?.languageOptions.find((item) => item.value === remoteView.languageHint)?.label || "语言"
                : remoteView?.card
                    ? sceneLabel
                    : `${audioVoiceLabel(config.audioVoice)} · ${audioFormatLabel(config.audioFormat)} · ${audioSpeedLabel(config.audioSpeed)}`;
    const Icon = section === "scene" ? AudioLines : section === "library" ? Library : section === "language" ? Languages : SlidersHorizontal;
    const button = <Button size="small" type="text" disabled={disabled} aria-label={section === "adjustment" ? "调节" : summary} className={buttonClassName || "!h-8 !max-w-[170px] !justify-start !rounded-full !px-2.5"} style={{ background: "transparent", boxShadow: "none", color: theme.node.text }} icon={<Icon className="size-3.5" />} onClick={() => setOpen((current) => !current)}>
        {section === "adjustment" ? null : <span className="truncate">{summary}</span>}
    </Button>;

    return (
        <>
            <span ref={buttonRef} className="inline-flex min-w-0">
                {section === "adjustment" ? <Tooltip title="调节">{button}</Tooltip> : button}
            </span>
            {panel}
        </>
    );
}

function AudioSettingsPortal({
    buttonRect,
    anchor,
    panelRef,
    placement,
    theme,
    config,
    onConfigChange,
    onConfigPatch,
    platformModel,
    section,
}: {
    buttonRect: DOMRect;
    anchor: HTMLElement | null;
    panelRef: RefObject<HTMLDivElement | null>;
    placement: CanvasAudioSettingsPopoverProps["placement"];
    theme: (typeof canvasThemes)[keyof typeof canvasThemes];
    config: AiConfig;
    onConfigChange: (key: CanvasAudioSettingKey, value: string) => void;
    onConfigPatch?: CanvasAudioSettingsPopoverProps["onConfigPatch"];
    platformModel?: PlatformModelParameters;
    section?: CanvasAudioSettingsPopoverProps["section"];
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
        <div
            ref={panelRef}
            data-canvas-settings-popover="audio"
            className="canvas-image-settings-popover"
            style={style}
            onPointerDown={(event) => event.stopPropagation()}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
        >
            <AudioSettingsPanel config={config} platformModel={platformModel} section={section} showTitle={false} onConfigChange={(key, value) => onConfigChange(key, value)} onConfigPatch={onConfigPatch} theme={theme} className="space-y-4" />
        </div>,
        document.body,
    );
}
