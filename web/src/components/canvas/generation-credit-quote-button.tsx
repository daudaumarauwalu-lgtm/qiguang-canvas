import type { CSSProperties } from "react";
import { Button } from "antd";
import { LoaderCircle } from "lucide-react";

import type { GenerationCreditQuoteState } from "@/hooks/use-generation-credit-quote";
import { formatQiguangPrice } from "@/lib/qiguang-relay-preset";

export type GenerationCreditQuoteButtonProps = {
    quote: GenerationCreditQuoteState;
    mode: "image" | "video" | "audio" | "text";
    isRunning: boolean;
    disabled?: boolean;
    disabledReason?: string;
    isTaskRecovery?: boolean;
    onRetry?: () => void;
    onGenerate: () => void;
    className?: string;
    style?: CSSProperties;
};

export function GenerationCreditQuoteButton({
    quote,
    mode,
    isRunning,
    disabled = false,
    disabledReason,
    isTaskRecovery = false,
    onRetry,
    onGenerate,
    className = "",
    style,
}: GenerationCreditQuoteButtonProps) {
    const label = isTaskRecovery ? "继续查询" : generationCreditQuoteButtonText(quote, mode);
    const runningLabel = isTaskRecovery ? "查询中" : "生成中";
    const canRetry = !isTaskRecovery && !disabledReason && quote.status === "unavailable" && Boolean(onRetry) && isRetryableQuoteFailure(quote);
    const quoteBlocksGeneration = !isTaskRecovery && (mode === "image" || mode === "video" || mode === "audio")
        && quote.status !== "idle"
        && quote.status !== "available";
    const buttonDisabled = isRunning || (!canRetry && (disabled || quoteBlocksGeneration));
    const title = disabledReason || (!isTaskRecovery && quote.status === "unavailable" ? quote.message : undefined);
    const ariaLabel = isRunning ? runningLabel : isTaskRecovery ? "继续查询" : canRetry ? "重试报价" : disabledReason || "生成";
    return (
        <Button
            type="primary"
            className={`!h-10 !min-w-[92px] shrink-0 whitespace-nowrap !rounded-full !px-3 ${className}`.trim()}
            style={style}
            disabled={buttonDisabled}
            onClick={buttonDisabled ? undefined : canRetry ? onRetry : onGenerate}
            aria-label={ariaLabel}
            aria-busy={isRunning}
            title={title}
        >
            {isRunning ? (
                <span className="flex items-center gap-1.5">
                    <LoaderCircle className="size-4 animate-spin" />
                    <span className="text-xs font-medium">{runningLabel}</span>
                </span>
            ) : (
                <span className="text-xs font-medium tabular-nums">{label}</span>
            )}
        </Button>
    );
}

export function generationCreditQuoteButtonText(
    quote: GenerationCreditQuoteState,
    mode: GenerationCreditQuoteButtonProps["mode"],
) {
    if (mode !== "image" && mode !== "video" && mode !== "audio") return "生成";
    if (quote.status === "available") {
        if (typeof quote.currencyAmount === "number" && Number.isFinite(quote.currencyAmount)) {
            return `生成 ${formatQiguangPrice(quote.currencyAmount, quote.currencySymbol || "¥")}`;
        }
        return `${quote.totalCredits.toLocaleString("zh-CN")} 积分`;
    }
    if (quote.status === "loading") return "计算中";
    if (quote.status === "unavailable") {
        if (quote.code === "LIGHT_CREDIT_QUOTE_UNAVAILABLE") return "价格暂不可用";
        if (quote.statusCode === 401) return "请先登录";
        if (quote.statusCode === 403) return "暂无权限";
        if (quote.statusCode === 400) {
            if (quote.code === "LIGHT_REFERENCE_IMAGE_COUNT_INVALID") return "请检查参考图";
            if (quote.code === "LIGHT_GENERATION_PARAMETERS_INVALID" || (!quote.code && /参数|分辨率|比例|parameter/i.test(quote.message))) return "请调整参数";
            return "报价不可用";
        }
        return "重试报价";
    }
    return "生成";
}

function isRetryableQuoteFailure(quote: Extract<GenerationCreditQuoteState, { status: "unavailable" }>) {
    return quote.code === "LIGHT_CREDIT_QUOTE_UNAVAILABLE"
        || quote.statusCode === undefined
        || quote.statusCode >= 500;
}
