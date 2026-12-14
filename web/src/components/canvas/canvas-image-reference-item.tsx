import { Image, Popover } from "antd";
import { Image as ImageIcon, X } from "lucide-react";
import { useState } from "react";
import { appPopupLayer } from "@/lib/app-layers";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import { CanvasReferenceImagePreview, canvasReferencePreviewPopoverStyles } from "./canvas-reference-image-preview";

/** Shared reference thumbnail only. Media reading/upload and attachment ownership stay with callers. */
export function CanvasImageReferenceItem({
    url,
    name,
    nodeId,
    label,
    index,
    onInsert,
    onRemove,
    removeLabel,
    actionLabel,
}: {
    url?: string;
    name: string;
    nodeId?: string;
    label?: string;
    index?: string;
    onInsert?: () => void;
    onRemove?: () => void;
    removeLabel?: string;
    actionLabel?: string;
}) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [anchor, setAnchor] = useState<HTMLDivElement | null>(null);
    const [preview, setPreview] = useState(false);
    return (
        <>
            <Popover placement="topLeft" mouseEnterDelay={0.15} arrow={false} zIndex={appPopupLayer(anchor)} styles={canvasReferencePreviewPopoverStyles} content={url ? <CanvasReferenceImagePreview url={url} alt={name} /> : null}>
                <div
                    ref={setAnchor}
                    data-canvas-reference-kind="image"
                    data-canvas-reference-node={nodeId}
                    aria-label={label || name}
                    className="group relative grid size-12 shrink-0 place-items-center overflow-hidden rounded-xl border"
                    style={{ background: theme.toolbar.activeBg, borderColor: theme.toolbar.border, color: theme.node.muted }}
                    onPointerDown={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                    }}
                >
                    <button
                        type="button"
                        aria-label={actionLabel || `预览图片 ${name}`}
                        className="grid size-full place-items-center overflow-hidden"
                        onClick={(event) => {
                            event.stopPropagation();
                            if (onInsert) onInsert();
                            else if (url) setPreview(true);
                        }}
                    >
                        {url ? <img src={url} alt={name} draggable={false} className="size-full object-cover" /> : <ImageIcon className="size-4 opacity-65" />}
                    </button>
                    {index ? (
                        <span data-canvas-reference-index className="pointer-events-none absolute left-0.5 top-0.5 grid min-w-4 place-items-center rounded-full bg-black/75 px-1 text-[10px] leading-4 text-white shadow-sm" aria-hidden="true">
                            {index}
                        </span>
                    ) : null}
                    {onRemove ? (
                        <button
                            type="button"
                            className="absolute right-0 top-0 grid size-5 place-items-center rounded-full border opacity-0 shadow-sm transition-opacity group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
                            style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                            aria-label={removeLabel || `移除图片 ${name}`}
                            title={removeLabel || `移除图片 ${name}`}
                            onMouseDown={(event) => event.stopPropagation()}
                            onClick={(event) => {
                                event.stopPropagation();
                                onRemove();
                            }}
                        >
                            <X className="size-3" />
                        </button>
                    ) : null}
                </div>
            </Popover>
            {preview && url ? (
                <div className="hidden">
                    <Image src={url} alt={name} preview={{ visible: true, onVisibleChange: setPreview }} />
                </div>
            ) : null}
        </>
    );
}
