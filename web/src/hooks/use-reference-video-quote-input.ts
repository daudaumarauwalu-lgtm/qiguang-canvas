import { useCallback, useEffect, useState } from "react";
import { generationQuoteVideoReferenceInput } from "@/hooks/use-generation-credit-quote";
import { resolveReferenceVideoDurationMilliseconds } from "@/services/canvas-reference-video-metadata";
import { useUserStore } from "@/stores/use-user-store";
import type { ReferenceVideo } from "@/types/media";

export function useReferenceVideoQuoteInput(videos: readonly ReferenceVideo[], enabled: boolean) {
    const accountId = useUserStore(state => state.user?.id || "");
    const known = generationQuoteVideoReferenceInput(videos);
    const serialized = JSON.stringify(videos.map(({ url, storageKey, durationMs }) => ({ url, storageKey, durationMs })));
    const key = `${accountId}\n${serialized}`;
    const needsRead = enabled && known.hasVideoInput && known.referenceVideoSeconds === undefined;
    const [attempt, setAttempt] = useState(0);
    const knownDurations = videos.map((video) => Number(video.durationMs));
    const allDurationsKnown = knownDurations.every((milliseconds) => Number.isFinite(milliseconds) && milliseconds > 0);
    const [state, setState] = useState<{ key: string; durations?: number[]; error?: string }>();
    useEffect(() => {
        if (!needsRead) return;
        const controller = new AbortController();
        setState({ key });
        void resolveReferenceVideoDurationMilliseconds(JSON.parse(serialized), undefined, controller.signal)
            .then(durations => { if (!controller.signal.aborted) setState({ key, durations }); })
            .catch(error => { if (!controller.signal.aborted) setState({ key, error: error instanceof Error ? error.message : "参考视频信息读取失败" }); });
        return () => controller.abort();
    }, [key, serialized, needsRead, attempt]);
    const current = state?.key === key ? state : undefined;
    const durations = allDurationsKnown ? knownDurations : current?.durations;
    const seconds = durations?.reduce((total, milliseconds) => total + milliseconds / 1000, 0);
    const retry = useCallback(() => setAttempt(value => value + 1), []);
    return {
        input: needsRead && seconds !== undefined ? { hasVideoInput: true, referenceVideoCount: videos.length, referenceVideoSeconds: seconds } : known,
        resolvedDurationMilliseconds: durations,
        loading: needsRead && seconds === undefined && !current?.error,
        error: needsRead ? current?.error : undefined,
        retry,
    };
}
