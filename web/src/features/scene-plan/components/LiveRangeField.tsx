import { useEffect, useRef, useState } from "react";
import { NumberField } from "./NumberField";

export function LiveRangeField({
    label,
    value,
    min,
    max,
    suffix,
    onPreview,
    onCommit,
    bounded = false,
}: {
    bounded?: boolean;
    label: string;
    value: number;
    min: number;
    max: number;
    suffix: string;
    onPreview: (value?: number) => void;
    onCommit: (value: number) => void;
}) {
    const [draft, setDraft] = useState(value);
    const changing = useRef(false);
    useEffect(() => setDraft(value), [value]);
    const finish = (next: number) => {
        if (!changing.current) return;
        changing.current = false;
        onPreview();
        if (next !== value) onCommit(next);
    };
    const cancel = () => {
        changing.current = false;
        setDraft(value);
        onPreview();
    };
    return (
        <div className="paper-slider">
            <div className="paper-slider-title">{label}</div>
            <div className="paper-slider-row">
                <input
                    type="range"
                    aria-label={`${label}滑块`}
                    min={min}
                    max={max}
                    step={suffix === "m" ? 0.1 : 1}
                    value={Math.min(max, Math.max(min, draft))}
                    onChange={(e) => {
                        const n = Number(e.target.value);
                        changing.current = true;
                        setDraft(n);
                        onPreview(n);
                    }}
                    onPointerUp={(e) => finish(Number(e.currentTarget.value))}
                    onBlur={(e) => finish(Number(e.currentTarget.value))}
                    onPointerCancel={cancel}
                    onKeyDown={(e) => {
                        if (e.key === "Escape") {
                            e.preventDefault();
                            e.stopPropagation();
                            cancel();
                        }
                    }}
                    onKeyUp={(e) => {
                        if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"].includes(e.key)) finish(Number(e.currentTarget.value));
                    }}
                />
                <NumberField label={label} value={draft} min={bounded ? min : suffix === "%" ? Number.MIN_VALUE : undefined} max={bounded ? max : undefined} suffix={suffix} onCommit={onCommit} />
            </div>
        </div>
    );
}
