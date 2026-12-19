export function ModelSelectionOrderBox({ checked, order }: { checked: boolean; order?: number }) {
    return (
        <span
            aria-hidden="true"
            className={`mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-[5px] border text-[11px] font-semibold leading-none tabular-nums transition-colors ${
                checked
                    ? "border-emerald-500 bg-emerald-500/15 text-emerald-600 dark:border-emerald-400 dark:bg-emerald-500/20 dark:text-emerald-400"
                    : "border-current/25 bg-transparent"
            }`}
        >
            {checked ? (order ?? "✓") : ""}
        </span>
    );
}
