import { imageEditorInitialSize, useImageEditorPresentation, type ImageEditorSource } from "./use-image-editor-presentation";
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Alert, Button, InputNumber, Modal, Tooltip } from "antd";
import { Check, X, Undo2, Redo2, ZoomIn, ZoomOut } from "lucide-react";
import { useTranslation } from "react-i18next";

import { useImageEditorViewport } from "@/components/canvas/use-image-editor-viewport";
import { useCanvasImageDialogSubmit, type CanvasImageDialogConfirm } from "@/components/canvas/use-canvas-image-dialog-submit";

export type CanvasImageCropRect = {
    x: number;
    y: number;
    width: number;
    height: number;
};

type DragMode = "move" | "resize";
type ResizeHandle = "n" | "e" | "s" | "w" | "ne" | "nw" | "se" | "sw";

const handles: ResizeHandle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
const minSize = 0.06;
const defaultCrop = { x: 0.12, y: 0.12, width: 0.76, height: 0.76 };
export function CanvasNodeCropDialog({ dataUrl, open, onClose, onConfirm, source }: { source?: ImageEditorSource; dataUrl: string; open: boolean; onClose: () => void; onConfirm: CanvasImageDialogConfirm<CanvasImageCropRect> }) {
    const { t } = useTranslation();
    const [crop, setCrop] = useState<CanvasImageCropRect>(defaultCrop);
    const [ratioPreset, setRatioPreset] = useState("original");
    const [custom, setCustom] = useState({ width: 16, height: 9 });
    type Snapshot = { crop: CanvasImageCropRect; ratioPreset: string; custom: { width: number; height: number } };
    const history = useRef<{ past: Snapshot[]; future: Snapshot[] }>({ past: [], future: [] });
    const [, updateHistory] = useState(0);
    const [image, setImage] = useState<{ width: number; height: number } | null>(() => imageEditorInitialSize(source));
    const dragAbortRef = useRef<AbortController | null>(null);
    const viewport = useImageEditorViewport(image, open);
    const boxRef = viewport.stageRef;
    const cropSize = image ? { width: Math.max(1, Math.round(crop.width * image.width)), height: Math.max(1, Math.round(crop.height * image.height)) } : null;
    const presentation = useImageEditorPresentation({ source, dataUrl, stageRef: viewport.stageRef, viewportRef: viewport.viewportNodeRef, onReady: setImage, onClose });
    // Selection uses normalized coordinates; original pixels are required only for export.
    const selectionBlocked = !image || !presentation.canSubmit;
    const confirmRef = useRef(onConfirm); confirmRef.current = onConfirm;
    const submitState = useCanvasImageDialogSubmit({ open, operationKey: source?.node.id || dataUrl, onClose: presentation.close, onConfirm: async (value: CanvasImageCropRect, signal: AbortSignal) => { signal.throwIfAborted(); await confirmRef.current(value, signal); if (!signal.aborted) presentation.close(); }, fallbackError: t("canvas.editors.processingFailed") });

    useEffect(() => {
        if (open) {
            setCrop(defaultCrop);
            setRatioPreset("original");
            history.current = { past: [], future: [] };
        }
    }, [source?.node.id, open]);


    useEffect(() => {
        if (!open || submitState.busy) dragAbortRef.current?.abort();
        return () => dragAbortRef.current?.abort();
    }, [open, submitState.busy]);

    const snapshot = (): Snapshot => ({ crop, ratioPreset, custom });
    const remember = () => { history.current.past.push(snapshot()); history.current.future = []; updateHistory(n => n + 1); };
    const step = (redo: boolean) => {
        if (submitState.busy || selectionBlocked) return;
        dragAbortRef.current?.abort();
        const next = (redo ? history.current.future : history.current.past).pop(); if (!next) return;
        (redo ? history.current.past : history.current.future).push(snapshot());
        setCrop(next.crop); setRatioPreset(next.ratioPreset); setCustom(next.custom); updateHistory(n => n + 1);
    };
    useEffect(() => {
        if (!open) return;
        const handle = (event: KeyboardEvent) => {
            if (event.isComposing || !(event.ctrlKey || event.metaKey) || event.altKey) return;
            const key = event.key.toLowerCase(); if (key !== "z" && key !== "y") return;
            event.preventDefault(); event.stopImmediatePropagation(); step(key === "y" || event.shiftKey);
        };
        window.addEventListener("keydown", handle, true); return () => window.removeEventListener("keydown", handle, true);
    });
    const chooseRatio = (preset: string, nextCustom = custom) => {
        remember(); setRatioPreset(preset); setCustom(nextCustom);
        const ratio = resolveRatio(preset, image, nextCustom);
        if (ratio && image) setCrop(fitCropToRatio(crop, ratio, image));
    };
    const startDrag = (mode: DragMode, event: ReactPointerEvent, handle?: ResizeHandle) => {
        if (submitState.busy || selectionBlocked) return;
        const box = boxRef.current?.getBoundingClientRect();
        if (!box) return;
        event.preventDefault();
        event.stopPropagation();
        dragAbortRef.current?.abort();
        const controller = new AbortController();
        dragAbortRef.current = controller;
        remember();
        const start = { x: event.clientX, y: event.clientY, crop };
        const move = (event: PointerEvent) => {
            const dx = (event.clientX - start.x) / box.width;
            const dy = (event.clientY - start.y) / box.height;
            setCrop(mode === "move" ? moveCrop(start.crop, dx, dy) : resizeCrop(start.crop, dx, dy, handle || "se", resolveRatio(ratioPreset, image, custom), image || box));
        };
        const stop = () => controller.abort();
        document.addEventListener("pointermove", move, { signal: controller.signal });
        document.addEventListener("pointerup", stop, { signal: controller.signal });
        document.addEventListener("pointercancel", stop, { signal: controller.signal });
    };

    return (<>
        {presentation.flight}
        <Modal title={t("canvas.editors.cropTitle")} open={open && Boolean(dataUrl || source)} onCancel={submitState.cancel} footer={null} width={780} centered destroyOnHidden styles={{ container: presentation.panelStyle }} transitionName="" maskTransitionName="">
            <div className="space-y-4" data-canvas-shortcuts-ignore data-crop-editor data-image-editor-entering={presentation.entering || presentation.closing}>
                <div className="flex justify-end"><Button type="text" aria-label="撤销裁剪" icon={<Undo2 size={17}/>} disabled={!history.current.past.length || submitState.busy} onClick={() => step(false)} /><Button type="text" aria-label="重做裁剪" icon={<Redo2 size={17}/>} disabled={!history.current.future.length || submitState.busy} onClick={() => step(true)} /></div>
                <div
                    ref={viewport.viewportRef}
                    {...viewport.panHandlers}
                    className={`relative h-[min(62vh,620px)] min-h-[340px] rounded-lg bg-black/5 ${viewport.scrollClassName} ${viewport.isPanning ? "cursor-grabbing" : viewport.spacePressed ? "cursor-grab" : ""}`}
                >
                    <div className="relative" style={viewport.contentStyle}>
                        <div ref={boxRef} className="absolute isolate overflow-hidden rounded-lg bg-black select-none [backface-visibility:hidden] [contain:layout_paint] [transform:translateZ(0)]" style={viewport.stageStyle}>
                            <div className={`absolute left-0 top-0 [backface-visibility:hidden] ${presentation.error || source?.invalid ? "z-10" : ""}`} style={viewport.mediaStyle}>
                                {presentation.media}
                            </div>
                            {image && <><CropMask crop={crop} />
                            <div className="absolute cursor-move border-2 border-white shadow-[0_0_0_1px_rgba(0,0,0,.3),0_0_28px_rgba(0,0,0,.28)]" style={cropStyle(crop)} onPointerDown={(event) => startDrag("move", event)}>
                                <div className="pointer-events-none absolute inset-x-0 top-1/3 border-t border-white/50" />
                                <div className="pointer-events-none absolute inset-x-0 top-2/3 border-t border-white/50" />
                                <div className="pointer-events-none absolute inset-y-0 left-1/3 border-l border-white/50" />
                                <div className="pointer-events-none absolute inset-y-0 left-2/3 border-l border-white/50" />
                                {handles.map((handle) => (
                                    <button
                                        key={handle}
                                        type="button"
                                        className="absolute size-3 rounded-full border border-black bg-white"
                                        style={handleStyle(handle)}
                                        onPointerDown={(event) => startDrag("resize", event, handle)}
                                        aria-label={t("canvas.editors.adjustCrop")}
                                        disabled={submitState.busy || selectionBlocked}
                                    />
                                ))}
                            </div></>}
                        </div>
                    </div>
                </div>

                <div className="flex items-center justify-center gap-1">
                    <Tooltip title={t("canvas.editors.zoomOut")}>
                        <Button type="text" icon={<ZoomOut className="size-4" />} disabled={submitState.busy || !viewport.canZoomOut} aria-label={t("canvas.editors.zoomOut")} onClick={viewport.zoomOut} />
                    </Tooltip>
                    <button type="button" className="min-w-14 text-center text-xs font-semibold tabular-nums opacity-70" disabled={submitState.busy || selectionBlocked} onClick={viewport.resetZoom}>
                        {Math.round(viewport.zoom * 100)}%
                    </button>
                    <Tooltip title={t("canvas.editors.zoomIn")}>
                        <Button type="text" icon={<ZoomIn className="size-4" />} disabled={submitState.busy || !viewport.canZoomIn} aria-label={t("canvas.editors.zoomIn")} onClick={viewport.zoomIn} />
                    </Tooltip>
                    <span className="ml-2 text-xs opacity-55">{t("canvas.editors.cropHint")}</span>
                </div>

                <div className="flex flex-wrap items-center gap-3 text-xs opacity-65">
                    <span>{t("canvas.editors.cropSize", { size: presentation.ready && cropSize ? `${cropSize.width} x ${cropSize.height}` : t("canvas.editors.unknown") })}</span>
                    {presentation.ready && image && <span>{t("canvas.editors.original", { width: image.width, height: image.height })}</span>}
                    {!presentation.ready && !presentation.error && !source?.invalid && <span role="status">可先调整并确认裁剪，原图在后台处理</span>}
                </div>
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-1" aria-label="裁剪比例">
                        {[{ label: "原图", value: "original" }, ...["1:1", "4:3", "16:9", "9:16"].map(value => ({label:value,value})), { label: "自定义", value: "custom" }, { label: "自由", value: "free" }].map(option =>
                            <Button key={option.value} type={ratioPreset === option.value ? "primary" : "text"} size="small" aria-pressed={ratioPreset === option.value} disabled={submitState.busy || selectionBlocked} onClick={() => chooseRatio(option.value)}>{option.label}</Button>)}
                        {ratioPreset === "custom" && <div className="flex items-center gap-1"><InputNumber className="!w-16" aria-label="自定义比例宽" min={1} value={custom.width} disabled={submitState.busy || selectionBlocked} onChange={value => chooseRatio("custom", { ...custom, width: Number(value) || 1 })} /><span>:</span><InputNumber className="!w-16" aria-label="自定义比例高" min={1} value={custom.height} disabled={submitState.busy || selectionBlocked} onChange={value => chooseRatio("custom", { ...custom, height: Number(value) || 1 })} /></div>}
                    </div>
                    <div className="ml-auto flex items-center gap-2">
                        <Button disabled={submitState.busy || selectionBlocked} onClick={() => { remember(); setCrop(defaultCrop); setRatioPreset("original"); }}>{t("canvas.editors.reset")}</Button>
                        <Button icon={<X className="size-4" />} onClick={submitState.cancel}>{t("canvas.editors.cancel")}</Button>
                        <Button type="primary" icon={<Check className="size-4" />} loading={submitState.busy} disabled={submitState.busy || selectionBlocked} onClick={() => void submitState.submit(crop)}>{t("canvas.editors.confirmCrop")}</Button>
                    </div>
                </div>
                {submitState.busy ? (
                    <div className="text-sm opacity-65" role="status">
                        正在保存裁剪内容…
                    </div>
                ) : null}
                {submitState.error ? <Alert type="error" showIcon message={t("canvas.editors.processingFailed")} description={submitState.error} /> : null}
            </div>
        </Modal>
    </>);
}

function CropMask({ crop }: { crop: CanvasImageCropRect }) {
    return (
        <>
            <div className="absolute inset-x-0 top-0 bg-black/55" style={{ height: `${crop.y * 100}%` }} />
            <div className="absolute inset-x-0 bottom-0 bg-black/55" style={{ height: `${(1 - crop.y - crop.height) * 100}%` }} />
            <div className="absolute bg-black/55" style={{ left: 0, top: `${crop.y * 100}%`, width: `${crop.x * 100}%`, height: `${crop.height * 100}%` }} />
            <div className="absolute bg-black/55" style={{ right: 0, top: `${crop.y * 100}%`, width: `${(1 - crop.x - crop.width) * 100}%`, height: `${crop.height * 100}%` }} />
        </>
    );
}

function moveCrop(crop: CanvasImageCropRect, dx: number, dy: number): CanvasImageCropRect {
    return { ...crop, x: clamp(crop.x + dx, 0, 1 - crop.width), y: clamp(crop.y + dy, 0, 1 - crop.height) };
}

function resizeCrop(crop: CanvasImageCropRect, dx: number, dy: number, handle: ResizeHandle, aspectRatio: number | null, box: { width: number; height: number }): CanvasImageCropRect {
    const west = handle.includes("w"), east = handle.includes("e"), north = handle.includes("n"), south = handle.includes("s");
    if (!aspectRatio) {
        const left = west ? clamp(crop.x + dx, 0, crop.x + crop.width - minSize) : crop.x;
        const top = north ? clamp(crop.y + dy, 0, crop.y + crop.height - minSize) : crop.y;
        const right = east ? clamp(crop.x + crop.width + dx, crop.x + minSize, 1) : crop.x + crop.width;
        const bottom = south ? clamp(crop.y + crop.height + dy, crop.y + minSize, 1) : crop.y + crop.height;
        return { x: left, y: top, width: right - left, height: bottom - top };
    }
    // Keep the opposite corner (or opposite edge midpoint) anchored. Bound the
    // common scale once, so hitting the image border never distorts the ratio.
    const ratio = aspectRatio * box.height / box.width;
    const anchorX = west ? crop.x + crop.width : east ? crop.x : crop.x + crop.width / 2;
    const anchorY = north ? crop.y + crop.height : south ? crop.y : crop.y + crop.height / 2;
    const maxWidth = west ? anchorX : east ? 1 - anchorX : 2 * Math.min(anchorX, 1 - anchorX);
    const maxHeight = north ? anchorY : south ? 1 - anchorY : 2 * Math.min(anchorY, 1 - anchorY);
    const useWidth = (west || east) && (!(north || south) || Math.abs(dx * box.width) >= Math.abs(dy * box.height));
    const requested = useWidth ? crop.width + (west ? -dx : dx) : (crop.height + (north ? -dy : dy)) * ratio;
    const maximum = Math.min(maxWidth, maxHeight * ratio);
    const width = clamp(requested, Math.min(maximum, Math.max(minSize, minSize * ratio)), maximum);
    const height = width / ratio;
    return { x: west ? anchorX - width : east ? anchorX : anchorX - width / 2,
        y: north ? anchorY - height : south ? anchorY : anchorY - height / 2, width, height };
}

function resolveRatio(preset: string, image: { width: number; height: number } | null, custom: { width: number; height: number }) {
    if (preset === "free" || !image) return null;
    if (preset === "custom") return custom.width / custom.height;
    if (preset === "original") return image.width / image.height;
    const [width, height] = preset.split(":").map(Number);
    return width > 0 && height > 0 ? width / height : null;
}

function fitCropToRatio(crop: CanvasImageCropRect, ratio: number, image: { width: number; height: number }): CanvasImageCropRect {
    const normalizedRatio = ratio * (image.height / image.width);
    let width = defaultCrop.width;
    let height = width / normalizedRatio;
    if (height > defaultCrop.height) {
        height = defaultCrop.height;
        width = height * normalizedRatio;
    }
    if (width > 1) {
        width = 1;
        height = width / normalizedRatio;
    }
    if (height > 1) {
        height = 1;
        width = height * normalizedRatio;
    }
    return {
        x: clamp(crop.x + (crop.width - width) / 2, 0, 1 - width),
        y: clamp(crop.y + (crop.height - height) / 2, 0, 1 - height),
        width,
        height,
    };
}

function cropStyle(crop: CanvasImageCropRect) {
    return { left: `${crop.x * 100}%`, top: `${crop.y * 100}%`, width: `${crop.width * 100}%`, height: `${crop.height * 100}%` };
}

function handleStyle(handle: ResizeHandle) {
    const top = handle.includes("n") ? "-6px" : handle.includes("s") ? "calc(100% - 6px)" : "calc(50% - 6px)";
    const left = handle.includes("w") ? "-6px" : handle.includes("e") ? "calc(100% - 6px)" : "calc(50% - 6px)";
    return { top, left, cursor: `${handle}-resize` };
}

function clamp(value: number, min: number, max: number) {
    return Math.min(max, Math.max(min, value));
}
