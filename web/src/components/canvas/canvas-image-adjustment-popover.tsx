import { useEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Button, Tooltip } from "antd";
import { CircleHelp, SlidersHorizontal } from "lucide-react";

import { ParameterSlider } from "@/components/parameter-slider";
import { usePlatformModelDirectory } from "@/hooks/use-platform-model-directory";
import {
    imageAdjustmentParameterPatch,
    imageParameterPatch,
    selectImageModelParameters,
    type ImageAdjustmentParameterKey,
} from "@/lib/platform-model-parameters";
import { normalizeMidjourneyPersonalization } from "@/lib/canvas/canvas-prompt-metrics";
import { canvasThemes } from "@/lib/canvas-theme";
import { filterRemoteModels, matchRemoteModel } from "@/services/platform-model-directory";
import { resolveLocalImageModelParameters } from "@/lib/midjourney-local";
import type { AiConfig } from "@/stores/use-config-store";
import { useThemeStore } from "@/stores/use-theme-store";
import { canvasPopoverLayout } from "./canvas-popover-layout";
import { useCanvasDismissablePopover } from "./use-canvas-dismissable-popover";

type Props = {
    config: AiConfig;
    onConfigChange: (key: ImageAdjustmentParameterKey | "midjourneyPersonalization", value: number | string) => void;
    buttonClassName?: string;
    placement?: "topLeft" | "top" | "topRight" | "bottomLeft" | "bottom" | "bottomRight";
    disabled?: boolean;
};

export function CanvasImageAdjustmentPopover({ config, onConfigChange, buttonClassName, placement = "topLeft", disabled = false }: Props) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const buttonRef = useRef<HTMLSpanElement>(null);
    const panelRef = useRef<HTMLDivElement>(null);
    const [open, setOpen] = useState(false);
    const [buttonRect, setButtonRect] = useState<DOMRect | null>(null);
    const directory = usePlatformModelDirectory(config.channelMode === "remote");
    const selected = config.channelMode === "remote"
        ? matchRemoteModel(directory.models, config.model || config.imageModel, "image") || filterRemoteModels(directory.models, "image")[0]
        : resolveLocalImageModelParameters(config, config.model || config.imageModel);
    const repairLocal = config.channelMode !== "remote" && Boolean(selected);
    const effectiveConfig = repairLocal ? { ...config, ...imageParameterPatch(selected, config, true) } : config;
    const selection = selectImageModelParameters(selected, effectiveConfig, repairLocal);
    const controls = selection.adjustmentControls;
    const supportsPersonalization = selection.promptTextPolicy?.compiler === "duoyuan-midjourney-imagine-v1" && !selection.imageOperation;
    const savedPersonalization = config.midjourneyPersonalization ?? "";
    const [personalization, setPersonalization] = useState(savedPersonalization);
    const draftRef = useRef(savedPersonalization);
    const committedRef = useRef(savedPersonalization);
    useEffect(() => {
        draftRef.current = committedRef.current = savedPersonalization;
        setPersonalization(savedPersonalization);
    }, [savedPersonalization]);
    const commitPersonalization = () => {
        if (!supportsPersonalization || disabled) return;
        const next = normalizeMidjourneyPersonalization(draftRef.current) ?? draftRef.current.trim();
        draftRef.current = next;
        setPersonalization(next);
        if (next === committedRef.current) return;
        committedRef.current = next;
        onConfigChange("midjourneyPersonalization", next);
    };
    const close = () => { commitPersonalization(); setOpen(false); };
    const values = imageAdjustmentParameterPatch(selected, effectiveConfig);

    useEffect(() => {
        if ((!disabled && controls.length) || !open) return;
        setOpen(false);
    }, [controls.length, disabled, open]);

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

    useCanvasDismissablePopover({ open, triggerRef: buttonRef, panelRef, onClose: close });

    if (!controls.length) return null;
    const panel = open && !disabled && buttonRect
        ? <AdjustmentPortal buttonRect={buttonRect} anchor={buttonRef.current} panelRef={panelRef} placement={placement} theme={theme} controls={controls} values={values} personalization={supportsPersonalization ? personalization : undefined} onPersonalizationChange={(value) => { draftRef.current = value; setPersonalization(value); }} onPersonalizationCommit={commitPersonalization} onConfigChange={onConfigChange} />
        : null;

    return (
        <>
            <span ref={buttonRef} className="inline-flex min-w-0">
                <Button
                    size="small"
                    type="text"
                    className={`${buttonClassName || "!h-8 !rounded-full !px-2.5"} !min-w-0`}
                    style={{ background: open ? theme.toolbar.activeBg : "transparent", boxShadow: "none", color: open ? theme.toolbar.activeText : theme.node.text, fontSize: "13px" }}
                    title="Midjourney 画面调节"
                    aria-label="Midjourney 画面调节"
                    icon={<SlidersHorizontal className="size-3.5" />}
                    disabled={disabled}
                    onClick={() => open ? close() : setOpen(true)}
                >
                    调节
                </Button>
            </span>
            {panel}
        </>
    );
}

function AdjustmentPortal({ buttonRect, anchor, panelRef, placement, theme, controls, values, personalization, onPersonalizationChange, onPersonalizationCommit, onConfigChange }: {
    buttonRect: DOMRect;
    anchor: HTMLElement | null;
    panelRef: RefObject<HTMLDivElement | null>;
    placement: Props["placement"];
    theme: (typeof canvasThemes)[keyof typeof canvasThemes];
    controls: ReturnType<typeof selectImageModelParameters>["adjustmentControls"];
    values: ReturnType<typeof imageAdjustmentParameterPatch>;
    personalization?: string;
    onPersonalizationChange: (value: string) => void;
    onPersonalizationCommit: () => void;
    onConfigChange: Props["onConfigChange"];
}) {
    const style = {
        ...canvasPopoverLayout(buttonRect, placement, 356, anchor),
        background: theme.toolbar.panel,
        borderRadius: 18,
        boxShadow: "0 18px 54px rgba(28, 25, 23, 0.16)",
        padding: 18,
        overflowY: "auto",
        color: theme.node.text,
    } as const;
    return createPortal(
        <div ref={panelRef} data-canvas-settings-popover="image-adjustment" data-canvas-no-zoom className="space-y-4" style={style} onPointerDown={(event) => event.stopPropagation()} onMouseDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()}>
            <div>
                <div className="text-sm font-semibold">画面调节</div>
                <div className="mt-1 text-xs" style={{ color: theme.node.muted }}>拖动后松手确认；点击数字可输入，点击空白处确认。</div>
            </div>
            {personalization !== undefined && <div>
                <div className="flex items-center justify-between gap-3">
                    <label htmlFor="canvas-mj-personalization" className="flex shrink-0 items-center gap-1.5 text-sm">
                        P 值
                        <Tooltip title="填写个性化风格代码，也可粘贴 --p 代码。填写后优先于提示词中的 P 码；留空时沿用提示词设置。"><CircleHelp className="size-3.5" style={{ color: theme.node.muted }} /></Tooltip>
                    </label>
                    <input id="canvas-mj-personalization" aria-label="P 值" type="text" autoComplete="off" spellCheck={false}
                        placeholder="请输入你的 P 值" value={personalization}
                        aria-invalid={normalizeMidjourneyPersonalization(personalization) === null}
                        className="min-w-0 w-48 rounded-xl border bg-transparent px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-current"
                        style={{ borderColor: theme.node.muted, color: theme.node.text }}
                        onChange={(event) => onPersonalizationChange(event.target.value)}
                        onBlur={onPersonalizationCommit}
                        onKeyDown={(event) => {
                            event.stopPropagation();
                            if (event.nativeEvent.isComposing) return;
                            if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); }
                            if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") onPersonalizationCommit();
                        }} />
                </div>
                {normalizeMidjourneyPersonalization(personalization) === null && <div role="alert" className="mt-1 text-xs">请只填写 P 码，不要包含其他参数。</div>}
            </div>}
            {controls.map((control) => (
                <div key={control.key} className="space-y-1.5">
                    <div className="flex items-center gap-1.5 text-sm">
                        <span>{control.label}</span>
                        {control.tooltip ? <Tooltip title={control.tooltip}><CircleHelp className="size-3.5" style={{ color: theme.node.muted }} /></Tooltip> : null}
                    </div>
                    <ParameterSlider
                        ariaLabelForHandle={control.label}
                        min={control.min}
                        max={control.max}
                        step={control.step}
                        value={values[control.key] ?? control.defaultValue}
                        outputClassName="w-12"
                        onCommit={(value) => onConfigChange(control.key, value)}
                    />
                </div>
            ))}
        </div>,
        document.body,
    );
}
