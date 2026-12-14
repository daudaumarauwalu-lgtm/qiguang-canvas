import { useState, type ReactNode } from "react";

type Props = {
    value: number;
    min: number;
    max: number;
    step?: number | null;
    allowedValues?: number[];
    disabled?: boolean;
    label?: string;
    children: ReactNode;
    onCommit: (value: number) => void;
};

// Text is only an editing draft. Range/step validation and the document write
// happen together on blur, so typing a prefix never moves the slider.
export function ParameterNumberInput({ value, min, max, step = 1, allowedValues, disabled, label = "参数数值", children, onCommit }: Props) {
    const [text, setText] = useState<string | null>(null);
    if (disabled || min >= max) return <>{children}</>;
    const finish = () => {
        setText(null);
        if (text === null || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text.trim())) return;
        const parsed = Number(text);
        if (!Number.isFinite(parsed)) return;
        let next = Math.min(max, Math.max(min, parsed));
        if (allowedValues?.length) {
            next = allowedValues.reduce((nearest, option) => Math.abs(option - next) < Math.abs(nearest - next) ? option : nearest);
        } else if (step && step > 0) {
            next = Math.min(max, Math.max(min, Number((min + Math.round((next - min) / step) * step).toFixed(10))));
        }
        onCommit(next);
    };
    return text === null ? (
        <button type="button" aria-label={`编辑${label}`} className="w-full cursor-text bg-transparent p-0 text-right" onClick={() => setText(String(value))}>{children}</button>
    ) : (
        <input
            aria-label={label}
            type="text"
            inputMode="decimal"
            autoFocus
            value={text}
            className="w-full min-w-0 rounded-sm border border-current bg-transparent p-0 text-right outline-none"
            onFocus={(event) => event.currentTarget.select()}
            onChange={(event) => setText(event.target.value)}
            onBlur={finish}
            onKeyDown={(event) => {
                event.stopPropagation();
                if (event.nativeEvent.isComposing) return;
                if (event.key === "Enter") event.currentTarget.blur();
                if (event.key === "Escape") setText(null);
            }}
        />
    );
}
