import { useEffect, useMemo, useRef, useState } from "react";

import { usePlatformModelDirectory } from "@/hooks/use-platform-model-directory";
import {
    imagePlatformParameters,
    audioPlatformParameters,
    selectAudioModelParameters,
    selectImageModelParameters,
    selectVideoModelParameters,
    videoPlatformParameters,
} from "@/lib/platform-model-parameters";
import { requestPlatformGenerationQuote, type PlatformGenerationQuote, type PlatformGenerationQuoteRequest } from "@/services/api/platform-generation-quote";
import { matchRemoteModel } from "@/services/platform-model-directory";
import type { AiConfig } from "@/stores/use-config-store";
import { findChannelModel } from "@/stores/use-config-store";
import { estimateQiguangModelPrice, isQiguangOfficialChannel } from "@/lib/qiguang-relay-preset";
import { resolveLocalImageModelParameters } from "@/lib/midjourney-local";
import { useQiguangBalanceStore } from "@/stores/use-qiguang-balance-store";
import { useUserStore } from "@/stores/use-user-store";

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

type QuoteReader = (input: PlatformGenerationQuoteRequest, signal: AbortSignal) => Promise<PlatformGenerationQuote>;
type QuotePublisher = (state: GenerationCreditQuoteState) => void;

export function createGenerationQuoteRequestController(readQuote: QuoteReader = requestPlatformGenerationQuote) {
    let sequence = 0;
    let active: { key: string; controller: AbortController; promise: Promise<void> } | null = null;

    return {
        load(key: string, input: PlatformGenerationQuoteRequest, publish: QuotePublisher) {
            if (active?.key === key) return active.promise;
            active?.controller.abort();
            const controller = new AbortController();
            const currentSequence = ++sequence;
            publish({ status: "loading" });
            const promise = readQuote(input, controller.signal)
                .then((quote) => {
                    if (sequence !== currentSequence || controller.signal.aborted) return;
                    publish({
                        status: "available",
                        totalCredits: quote.totalCredits,
                        perResultCredits: quote.perResultCredits,
                        resultCount: quote.resultCount,
                    });
                })
                .catch((error: unknown) => {
                    if (sequence !== currentSequence || controller.signal.aborted) return;
                    const details = error && typeof error === "object" ? error as { status?: unknown; code?: unknown } : {};
                    publish({
                        status: "unavailable",
                        message: error && typeof error === "object" && typeof (error as { message?: unknown }).message === "string"
                            ? String((error as { message: string }).message)
                            : "暂时无法预估本次积分",
                        ...(typeof details.status === "number" ? { statusCode: details.status } : {}),
                        ...(typeof details.code === "string" ? { code: details.code } : {}),
                    });
                })
                .finally(() => {
                    if (sequence === currentSequence && active?.controller === controller) active = null;
                });
            active = { key, controller, promise };
            return promise;
        },
        cancel() {
            sequence += 1;
            active?.controller.abort();
            active = null;
        },
    };
}

export function generationQuoteRequestKey(input: PlatformGenerationQuoteRequest & { accountId: string }) {
    return JSON.stringify({
        accountId: input.accountId,
        modelId: input.modelId,
        parameters: input.parameters,
        referenceImageCount: input.referenceImageCount,
        hasVideoInput: input.hasVideoInput === true,
        referenceVideoCount: input.referenceVideoCount,
        referenceVideoSeconds: input.referenceVideoSeconds,
        audioCharacterCount: input.audioCharacterCount,
        referenceAudioCount: input.referenceAudioCount,
    });
}

export function generationQuoteVideoReferenceInput(referenceVideos: ReadonlyArray<{ durationMs?: number }>) {
    if (!referenceVideos.length) return { hasVideoInput: false as const, referenceVideoCount: 0 };
    const durationMilliseconds = referenceVideos.map((video) => Number(video.durationMs));
    if (durationMilliseconds.some((duration) => !Number.isFinite(duration) || duration <= 0)) {
        return { hasVideoInput: true as const, referenceVideoCount: referenceVideos.length };
    }
    return {
        hasVideoInput: true as const,
        referenceVideoCount: referenceVideos.length,
        referenceVideoSeconds: durationMilliseconds.reduce((total, duration) => total + duration, 0) / 1000,
    };
}

export function missingGenerationQuoteState(directoryStatus: string, directoryError: string): GenerationCreditQuoteState {
    if (directoryStatus === "ready") return { status: "unavailable", message: "当前模型暂时无法报价" };
    if (directoryStatus === "error") return { status: "unavailable", message: directoryError || "暂时无法预估本次积分" };
    return { status: "loading" };
}

export function fenceGenerationQuoteState(
    stored: { key: string; state: GenerationCreditQuoteState },
    currentKey: string,
    enabled: boolean,
): GenerationCreditQuoteState {
    if (!enabled) return { status: "idle" };
    if (!currentKey || stored.key !== currentKey) return { status: "loading" };
    return stored.state;
}

export function retryGenerationQuote(
    directoryStatus: string,
    retryDirectory: () => void,
    retryQuote: () => void,
) {
    if (directoryStatus === "error") {
        retryDirectory();
        return;
    }
    retryQuote();
}

export function useGenerationCreditQuote({ config, mode, referenceImageCount, referenceAudioCount = 0, hasVideoInput = false, referenceVideoCount = 0, referenceVideoSeconds, promptLength = 0, enabled: enabledOption = true }: UseGenerationCreditQuoteOptions): { quote: GenerationCreditQuoteState; retry: () => void } {
    const accountId = useUserStore((state) => state.sessionStatus === "authenticated" ? state.user?.id || null : null);
    const qiguangCurrencySymbol = useQiguangBalanceStore((state) => state.currencySymbol);
    const requiresQuote = config.channelMode === "remote" && (mode === "image" || mode === "video" || mode === "audio");
    const enabled = enabledOption && requiresQuote && Boolean(accountId);
    const localQiguangQuote = useMemo<GenerationCreditQuoteState | null>(() => {
        if (!enabledOption || config.channelMode === "remote" || (mode !== "image" && mode !== "video" && mode !== "audio")) {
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
    }, [config, enabledOption, mode, qiguangCurrencySymbol]);
    const directory = usePlatformModelDirectory(enabled);
    const audioCharacterCount = mode === "audio" ? Math.max(0, Math.floor(Number(promptLength) || 0)) : 0;
    const [quotedAudioCharacterCount, setQuotedAudioCharacterCount] = useState(audioCharacterCount);
    useEffect(() => {
        if (mode !== "audio") {
            setQuotedAudioCharacterCount(0);
            return;
        }
        const timer = setTimeout(() => setQuotedAudioCharacterCount(audioCharacterCount), 300);
        return () => clearTimeout(timer);
    }, [audioCharacterCount, mode]);
    const selectedModel = config.model || (mode === "image" ? config.imageModel : mode === "video" ? config.videoModel : config.audioModel);
    const model = matchRemoteModel(directory.models, selectedModel, mode === "image" ? "image" : mode === "video" ? "video" : "audio");
    const parameterView = model && mode === "image"
        ? selectImageModelParameters(model, config)
        : model && mode === "video"
            ? selectVideoModelParameters(model, config, { hasVideoInput })
            : model && mode === "audio"
                ? selectAudioModelParameters(model, config)
            : null;
    const referenceImageCountInvalid = (mode === "image" || mode === "video") && referenceImageCount !== undefined
        && (!Number.isSafeInteger(referenceImageCount) || Number(referenceImageCount) < 0);
    const request = useMemo<PlatformGenerationQuoteRequest | null>(() => {
        if (!enabled || !model?.id || !parameterView?.isValid || referenceImageCountInvalid) return null;
        const parameters = mode === "image"
            ? imagePlatformParameters(model, config)
            : mode === "video" ? videoPlatformParameters(model, config, { hasVideoInput }) : audioPlatformParameters(model, config);
        return {
            modelId: model.id,
            parameters,
            ...((mode === "image" || mode === "video") && Number.isSafeInteger(referenceImageCount) && Number(referenceImageCount) >= 0
                ? { referenceImageCount: Number(referenceImageCount) }
                : {}),
            ...(mode === "video" && hasVideoInput ? { hasVideoInput: true } : {}),
            ...(mode === "video" ? { referenceVideoCount } : {}),
            ...(mode === "video" && hasVideoInput && Number.isFinite(referenceVideoSeconds) && Number(referenceVideoSeconds) > 0
                ? { referenceVideoSeconds: Number(referenceVideoSeconds) }
                : {}),
            ...(mode === "audio" ? { audioCharacterCount: quotedAudioCharacterCount } : {}),
            ...(mode === "audio" || mode === "video" ? { referenceAudioCount } : {}),
        };
    }, [config, enabled, hasVideoInput, mode, model, parameterView?.isValid, quotedAudioCharacterCount, referenceAudioCount, referenceImageCount, referenceImageCountInvalid, referenceVideoCount, referenceVideoSeconds]);
    const requestKey = request && accountId ? generationQuoteRequestKey({ accountId, ...request }) : "";
    const [stored, setStored] = useState<{ key: string; state: GenerationCreditQuoteState }>({ key: "", state: { status: "idle" } });
    const [retryVersion, setRetryVersion] = useState(0);
    const controllerRef = useRef<ReturnType<typeof createGenerationQuoteRequestController> | null>(null);
    if (!controllerRef.current) controllerRef.current = createGenerationQuoteRequestController();

    useEffect(() => {
        const controller = controllerRef.current;
        if (!controller) return;
        if (!enabled) {
            controller.cancel();
            return;
        }
        if (!request || !requestKey) {
            controller.cancel();
            return;
        }
        void controller.load(requestKey, request, (state) => setStored({ key: requestKey, state }));
        return () => controller.cancel();
    // A catalog subscriber may refresh loading/ready without changing the actual
    // request. Only its account/parameter key or an explicit retry owns this call.
    }, [enabled, requestKey, retryVersion]);

    const retry = () => retryGenerationQuote(
        directory.status,
        () => {
            void directory.retry();
            setRetryVersion((version) => version + 1);
        },
        () => setRetryVersion((version) => version + 1),
    );
    if (!requiresQuote || !enabledOption) {
        return { quote: enabledOption && localQiguangQuote ? localQiguangQuote : { status: "idle" }, retry };
    }
    if (!accountId) return { quote: { status: "unavailable", message: "请先登录后查看本次积分", statusCode: 401, code: "AUTH_REQUIRED" }, retry };
    if (referenceImageCountInvalid) return { quote: { status: "unavailable", message: "参考图数量无效，请重新选择参考图", statusCode: 400, code: "LIGHT_REFERENCE_IMAGE_COUNT_INVALID" }, retry };
    if (model && parameterView && !parameterView.isValid) {
        return { quote: { status: "unavailable", message: parameterView.invalidReason || "当前参数组合不可用，请重新选择", statusCode: 400, code: "LIGHT_GENERATION_PARAMETERS_INVALID" }, retry };
    }
    if (mode === "audio" && quotedAudioCharacterCount !== audioCharacterCount) return { quote: { status: "loading" }, retry };
    if (!request || !requestKey) return { quote: missingGenerationQuoteState(directory.status, directory.error), retry };
    return { quote: fenceGenerationQuoteState(stored, requestKey, true), retry };
}
