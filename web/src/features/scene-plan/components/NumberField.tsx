import { useEffect, useRef, useState } from "react";

const formatNumber = (value: number) => String(Math.abs(value) < 1e15 ? Math.round(value * 100) / 100 : value);

export function NumberField({ label, value, onCommit, step = 0.1, min, max, suffix }: { label: string; value: number; onCommit: (n: number) => void; step?: number; min?: number; max?: number; suffix?: string }) {
    const [draft, setDraft] = useState(formatNumber(value)),
        focused = useRef(false),
        cancelled = useRef(false),
        dirty = useRef(false);
    useEffect(() => {
        if (!focused.current) setDraft(formatNumber(value));
    }, [value]);
    const commit = () => {
        focused.current = false;
        if (cancelled.current) {
            cancelled.current = false;
            dirty.current = false;
            setDraft(String(value));
            return;
        }
        if (!dirty.current) return;
        dirty.current = false;
        const n = Number(draft);
        if (draft.trim() && Number.isFinite(n) && (min === undefined || n >= min) && (max === undefined || n <= max)) {
            if (n !== value) onCommit(n);
            setDraft(formatNumber(value));
        } else setDraft(String(value));
    };
    return (
        <label className="number-field">
            <span>{label}</span>
            <div>
                <input
                    aria-label={label}
                    type="number"
                    value={draft}
                    step={step}
                    min={min}
                    max={max}
                    onFocus={(e) => {
                        e.currentTarget.select();
                        focused.current = true;
                        dirty.current = false;
                        cancelled.current = false;
                    }}
                    onChange={(e) => {
                        dirty.current = true;
                        setDraft(e.target.value);
                    }}
                    onBlur={commit}
                    onKeyDown={(e) => {
                        if (e.key === "Enter") e.currentTarget.blur();
                        if (e.key === "Escape") {
                            cancelled.current = true;
                            setDraft(String(value));
                            e.currentTarget.blur();
                        }
                    }}
                />
                {suffix && <small>{suffix}</small>}
            </div>
        </label>
    );
}
