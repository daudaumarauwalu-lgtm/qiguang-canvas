// Available levels always come from the server model catalog; null means provider default.
export const reasoningLabels = { none: '关闭', minimal: '极低', low: '低', medium: '中', high: '高', xhigh: '极高', max: '最高' } as const;
export type ReasoningEffort = keyof typeof reasoningLabels;
export const isReasoningEffort = (value: unknown): value is ReasoningEffort => typeof value === 'string' && Object.hasOwn(reasoningLabels, value);
export function resolveReasoningEffort(value: ReasoningEffort | null | undefined, supported: readonly ReasoningEffort[] | undefined): ReasoningEffort | null {
    return value && supported?.includes(value) ? value : null;
}
