import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Slider } from "antd";
import { ParameterNumberInput } from "./parameter-number-input";
import type { SliderSingleProps } from "antd/es/slider";

type Props = Pick<SliderSingleProps, "min" | "max" | "step" | "marks" | "disabled" | "ariaLabelForHandle"> & {
    value: number;
    onCommit: (value: number) => void;
    formatValue?: (value: number) => ReactNode;
    outputClassName?: string;
    invalidValue?: string;
    fixed?: boolean;
    // A mixed selection still needs a commit when its anchor value is chosen.
    mixed?: boolean;
    // Displayed numbers for sliders whose internal positions are option indices.
    numericValues?: number[];
};
const adjustmentKeys = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"]);

// Pointer/key repeats belong to the control; only a completed value is a
// document edit. The existing document editor still owns save and undo.
export function ParameterSlider({ value, onCommit, formatValue = String, outputClassName = "w-8", invalidValue, fixed = false, mixed = false, numericValues, ...sliderProps }: Props) {
    const [draft, setDraft] = useState(value);
    const [revision, setRevision] = useState(0);
    const draftRef = useRef(value);
    const committedRef = useRef(value);
    const activeRef = useRef(false);
    const cancel = useCallback(() => {
        if (!activeRef.current) return;
        activeRef.current = false;
        draftRef.current = committedRef.current;
        setDraft(committedRef.current);
        // rc-slider listens to mouseup/touchend, but not cancellation. Remount
        // only on cancellation so its own cleanup releases those listeners.
        setRevision((current) => current + 1);
    }, []);
    useLayoutEffect(() => {
        if (value !== committedRef.current) {
            committedRef.current = value;
            cancel();
            draftRef.current = value;
            setDraft(value);
        }
        if (sliderProps.disabled) cancel();
    }, [cancel, sliderProps.disabled, value]);
    useEffect(() => {
        window.addEventListener("blur", cancel);
        return () => window.removeEventListener("blur", cancel);
    }, [cancel]);
    const commit = (next: number) => {
        if (!activeRef.current || sliderProps.disabled) return;
        draftRef.current = next;
        setDraft(next);
        if (next === committedRef.current && invalidValue === undefined && !mixed) return;
        committedRef.current = next;
        onCommit(next);
    };
    const inputOptions = numericValues ?? (sliderProps.step === null ? Object.keys(sliderProps.marks ?? {}).map(Number) : undefined);
    const inputMin = inputOptions?.length ? Math.min(...inputOptions) : sliderProps.min ?? 0;
    const inputMax = inputOptions?.length ? Math.max(...inputOptions) : sliderProps.max ?? 100;
    return (
        <div>
        <div
            className="flex items-center gap-3"
            data-parameter-slider
            onPointerDownCapture={(event) => { if (!(event.target as HTMLElement).closest("button, input") && event.button === 0 && !sliderProps.disabled) activeRef.current = true; }}
            onPointerCancel={cancel}
            onTouchCancel={cancel}
            onBlur={(event) => {
                const control = event.currentTarget;
                // Clicking the rail briefly blurs the thumb before rc-slider focuses it again.
                // Cancel only when focus has actually left this control.
                queueMicrotask(() => { if (!control.contains(document.activeElement)) cancel(); });
            }}
            onKeyDownCapture={(event) => {
                if ((event.target as HTMLElement).closest("button, input")) return;
                if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
                    // Synchronous callback precedes the canvas save handler.
                    // A continuing drag starts the next edit segment.
                    commit(draftRef.current);
                } else if (adjustmentKeys.has(event.key) && !sliderProps.disabled) {
                    activeRef.current = true;
                }
            }}
        >
            <Slider
                key={revision}
                {...sliderProps}
                disabled={sliderProps.disabled || fixed}
                className="min-w-0 flex-1"
                tooltip={{ open: false }}
                value={draft}
                onChange={(next) => {
                    if (!activeRef.current) return;
                    draftRef.current = next;
                    setDraft(next);
                }}
                onChangeComplete={(next) => {
                    commit(next);
                    activeRef.current = false;
                }}
            />
            <output className={`${outputClassName} shrink-0 text-right text-sm font-medium`}>
                <ParameterNumberInput
                    key={`${value}:${inputMin}:${inputMax}:${sliderProps.step}:${inputOptions?.join(",")}:${fixed}:${sliderProps.disabled}`}
                    value={numericValues?.[draft] ?? draft}
                    min={inputMin}
                    max={inputMax}
                    step={sliderProps.step}
                    allowedValues={inputOptions}
                    disabled={Boolean(sliderProps.disabled) || fixed}
                    label={Array.isArray(sliderProps.ariaLabelForHandle) ? sliderProps.ariaLabelForHandle[0] : sliderProps.ariaLabelForHandle}
                    onCommit={(number) => {
                        const next = numericValues ? numericValues.indexOf(number) : number;
                        if (next === committedRef.current && invalidValue === undefined && !mixed) return;
                        draftRef.current = next;
                        committedRef.current = next;
                        setDraft(next);
                        onCommit(next);
                    }}
                >{invalidValue === undefined ? formatValue(draft) : "待选择"}</ParameterNumberInput>
            </output>
        </div>
        {invalidValue !== undefined ? <div className="text-xs leading-5" role="status">
            当前值 {invalidValue} 不可用。{fixed && !sliderProps.disabled
                ? <button type="button" className="cursor-pointer underline underline-offset-2" onClick={() => onCommit(value)}>使用固定值 {formatValue(value)}</button>
                : "请在滑块上选择可用值。"}
        </div> : fixed ? <div className="text-xs leading-5">此模型固定为 {formatValue(value)}</div> : null}
        </div>
    );
}
