import { useMemo } from "react";

import type { AiConfig } from "@/stores/use-config-store";
import { findChannelModel } from "@/stores/use-config-store";
import { estimateQiguangModelPrice, isQiguangOfficialChannel } from "@/lib/qiguang-relay-preset";
import { resolveLocalImageModelParameters } from "@/lib/midjourney-local";
import { useQiguangBalanceStore } from "@/stores/use-qiguang-balance-store";

export type GenerationCreditQuoteState =
    | { status: "idle" }
    | { status: "loading" }
    | {
          status: "available";
          totalCredits: number;
          perResultCredits: number;
          resultCount: number;
          currencyAmount?: number;
          currencySymbol?: string;
      }
    | { status: "unavailable"; message: string; statusCode?: number; code?: string };

export type UseGenerationCreditQuoteOptions = {
    config: AiConfig;
    mode: "image" | "video" | "audio" | "text";
    referenceImageCount?: number;
    hasVideoInput?: boolean;
    referenceVideoCount?: number;
    referenceVideoSeconds?: number;
    promptLength?: number;
    referenceAudioCount?: number;
    enabled?: boolean;
};

const noopRetry = () => undefined;

export function useGenerationCreditQuote({
    config,
    mode,
    enabled = true,
}: UseGenerationCreditQuoteOptions): { quote: GenerationCreditQuoteState; retry: () => void } {
    const qiguangCurrencySymbol = useQiguangBalanceStore((state) => state.currencySymbol);
    const localQiguangQuote = useMemo<GenerationCreditQuoteState | null>(() => {
        if (!enabled || (mode !== "image" && mode !== "video" && mode !== "audio")) {
            return null;
        }
        const selected = config.model || (mode === "image" ? config.imageModel : mode === "video" ? config.videoModel : config.audioModel);
        if (!selected) return null;
        const entry = findChannelModel(config, selected);
        if (!entry || !isQiguangOfficialChannel(entry.channel)) return null;
        const isLocalMidjourney = mode === "image" && Boolean(resolveLocalImageModelParameters(config, selected));
        const estimate = estimateQiguangModelPrice(entry.model, {
            mode,
            count: mode === "image" ? (isLocalMidjourney ? 1 : (config.count || config.canvasImageCount || "1")) : 1,
            vquality: config.vquality,
            videoSeconds: config.videoSeconds,
            currencySymbol: qiguangCurrencySymbol,
        });
        if (!estimate) return null;
        return {
            status: "available",
            totalCredits: estimate.amount,
            perResultCredits: estimate.perResultAmount,
            resultCount: estimate.resultCount,
            currencyAmount: estimate.amount,
            currencySymbol: estimate.currencySymbol,
        };
    }, [config, enabled, mode, qiguangCurrencySymbol]);

    return { quote: enabled && localQiguangQuote ? localQiguangQuote : { status: "idle" }, retry: noopRetry };
}
