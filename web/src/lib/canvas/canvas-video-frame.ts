/** Decode an original, never the editor's display proxy. All resources belong to this click. */
export async function extractCanvasVideoFrame(original: Blob, seconds: number, signal: AbortSignal): Promise<Blob> {
    signal.throwIfAborted();
    if (!Number.isFinite(seconds) || seconds < 0) throw new Error("视频帧时间无效");
    const video = document.createElement("video");
    const url = URL.createObjectURL(original);
    video.muted = true;
    video.preload = "auto";
    const wait = (event: "loadeddata" | "seeked", start: () => void) => new Promise<void>((resolve, reject) => {
        const finish = (error?: unknown) => {
            clearTimeout(timer);
            video.removeEventListener(event, ready);
            video.removeEventListener("error", failed);
            signal.removeEventListener("abort", aborted);
            error ? reject(error) : resolve();
        };
        const ready = () => finish();
        const failed = () => finish(new Error("浏览器无法解码原视频，未使用低清预览替代"));
        const aborted = () => finish(signal.reason || new DOMException("已取消", "AbortError"));
        // Same local decode budget as the existing video-cover decoder; network reading happens earlier.
        const timer = setTimeout(() => finish(new Error("原视频帧读取超时，请重试")), 10_000);
        video.addEventListener(event, ready, { once: true });
        video.addEventListener("error", failed, { once: true });
        signal.addEventListener("abort", aborted, { once: true });
        if (signal.aborted) aborted();
        else { try { start(); } catch (error) { finish(error); } }
    });
    try {
        await wait("loadeddata", () => { video.src = url; });
        signal.throwIfAborted();
        if (!video.videoWidth || !video.videoHeight || !Number.isFinite(video.duration)) throw new Error("原视频帧信息不可用");
        const at = Math.min(seconds, Math.max(0, video.duration - 0.001));
        if (Math.abs(video.currentTime - at) > 0.0001) await wait("seeked", () => { video.currentTime = at; });
        signal.throwIfAborted();
        const canvas = document.createElement("canvas");
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        const context = canvas.getContext("2d");
        if (!context) throw new Error("浏览器无法提取视频帧");
        context.drawImage(video, 0, 0);
        const image = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/png"));
        signal.throwIfAborted();
        if (!image) throw new Error("原视频帧提取失败");
        return image;
    } finally {
        video.pause();
        video.removeAttribute("src");
        video.load();
        URL.revokeObjectURL(url);
    }
}
