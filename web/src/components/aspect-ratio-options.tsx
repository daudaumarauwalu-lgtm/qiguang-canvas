import type { CanvasTheme } from "@/lib/canvas-theme";
import { Scan } from "lucide-react";
import { aspectRatioLabel } from "@/lib/media-size";
import { displayedAspectRatioOptions } from "@/lib/platform-model-parameters";

type RatioOption = { value: string; label: string; disabled?: boolean };

export function AspectRatioOptions({ options, value, onChange, theme }: {
    options: readonly RatioOption[];
    value: string;
    onChange: (value: string) => void;
    theme: CanvasTheme;
}) {
    // Stable sorting keeps unlisted ratios in their original relative order.
    const displayed = displayedAspectRatioOptions(options);

    return (
        <div className="grid w-full grid-cols-4 gap-1 px-1" data-aspect-ratio-options>
            {displayed.map((item) => {
                const selected = value === item.value;
                const [width, height] = item.value.split(":").map(Number);
                const validRatio = Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0;
                const scale = Math.max(width, height);
                return (
                    <button
                        key={item.value}
                        type="button"
                        aria-pressed={selected}
                        disabled={item.disabled}
                        className="flex h-12 min-w-0 cursor-pointer flex-col items-center justify-center gap-1 rounded-md px-1 transition hover:opacity-80 focus-visible:outline-1 focus-visible:outline-offset-1 disabled:cursor-not-allowed disabled:opacity-35"
                        style={{ fontSize: 12, background: selected ? theme.toolbar.activeBg : "transparent", color: selected ? theme.node.text : theme.node.muted }}
                        onMouseDown={(event) => event.stopPropagation()}
                        onClick={() => onChange(item.value)}
                    >
                        <span aria-hidden className="flex h-4 items-center justify-center">
                            {item.value === "adaptive" ? <Scan size={15} /> : validRatio ? <span className="block rounded-[1px] border" style={{ width: width / scale * 15, height: height / scale * 15, borderColor: "currentColor" }} /> : null}
                        </span>
                        <span className="max-w-full break-all leading-3">{item.value === "adaptive" ? aspectRatioLabel(item.value) : item.label}</span>
                    </button>
                );
            })}
        </div>
    );
}
