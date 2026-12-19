import { getMediaBlob, readMediaMeta } from "@/services/file-storage";
import type { ReferenceVideo } from "@/types/media";

const defaults = { getMediaBlob, readMediaMeta };

export async function resolveReferenceVideoSeconds(videos: readonly ReferenceVideo[], dependencies = defaults, signal?: AbortSignal) {
    const durations = await resolveReferenceVideoDurationMilliseconds(videos, dependencies, signal);
    return durations.reduce((total, milliseconds) => total + milliseconds / 1000, 0);
}

export async function resolveReferenceVideoDurationMilliseconds(videos: readonly ReferenceVideo[], dependencies = defaults, signal?: AbortSignal) {
    const durations: number[] = [];
    for (const video of videos) {
        signal?.throwIfAborted();
        let milliseconds = video.durationMs;
        if (!milliseconds || !Number.isFinite(milliseconds) || milliseconds <= 0) {
            const blob = video.storageKey ? await dependencies.getMediaBlob(video.storageKey) : null;
            signal?.throwIfAborted();
            const source = blob || video.url;
            if (source) milliseconds = (await dependencies.readMediaMeta(source, "video", signal)).durationMs;
        }
        signal?.throwIfAborted();
        if (!milliseconds || !Number.isFinite(milliseconds) || milliseconds <= 0) throw new Error("参考视频时长暂时无法读取，请重试读取素材信息");
        durations.push(milliseconds);
    }
    return durations;
}
