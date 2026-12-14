import type { CanvasNodeData } from "@/types/canvas";

export type CanvasFeedback = "generation-success" | "generation-failure" | "connection-success" | "connection-failure";

export function generationFeedback(previous: readonly CanvasNodeData[], current: readonly CanvasNodeData[]): CanvasFeedback | null {
    const before = new Map<string, CanvasNodeData>();
    for (const node of previous) {
        if (node.metadata?.status === "loading" || ((node.type === "video" || node.type === "audio" || node.type === "image") && node.metadata?.status === "error" && (node.metadata.videoTaskId || node.metadata.audioTaskId || node.metadata.imageTaskId))) before.set(node.id, node);
    }
    let succeeded = false;
    for (const node of current) {
        const prior = before.get(node.id);
        if (!prior || prior.type !== node.type || (node.metadata?.status !== "error" && node.metadata?.status !== "success")) continue;
        if (node.type === "video" || node.type === "audio" || node.type === "image") {
            // Review can outlive the active ID after a refund. Neither review nor
            // a retained ID confirms generation failure.
            if (node.metadata?.taskReviewRequired || node.metadata?.videoTaskId || node.metadata?.audioTaskId || node.metadata?.imageTaskId) continue;
        }
        if (node.metadata?.status === "error") return "generation-failure";
        succeeded = true;
    }
    return succeeded ? "generation-success" : null;
}

// Short synthesized cues need no network request or downloaded sound assets.
const tones: Record<CanvasFeedback, number[]> = {
    "generation-success": [523, 659, 784], "generation-failure": [330, 247],
    "connection-success": [660, 880], "connection-failure": [220, 165],
};
export function createCanvasSoundPlayer(preferences: () => { soundEffectsEnabled: boolean; mediaVolume: number }) {
    let context: AudioContext | null = null;
    let disposed = false;
    return {
        unlock() {
            if (disposed || !preferences().soundEffectsEnabled || typeof AudioContext === "undefined") return;
            try {
                context ??= new AudioContext();
                if (context.state === "suspended") void context.resume().catch(() => undefined);
            } catch { /* Audio support is optional and must not interrupt editing. */ }
        },
        play(kind: CanvasFeedback) {
            const { soundEffectsEnabled, mediaVolume } = preferences();
            if (disposed || !soundEffectsEnabled || mediaVolume <= 0 || context?.state !== "running") return;
            const audio = context;
            const duration = kind.startsWith("generation") ? 0.11 : 0.065;
            tones[kind].forEach((frequency, index) => {
                const oscillator = audio.createOscillator();
                const gain = audio.createGain();
                const start = audio.currentTime + index * duration;
                oscillator.type = "sine";
                oscillator.frequency.value = frequency;
                gain.gain.setValueAtTime(0, start);
                gain.gain.linearRampToValueAtTime(mediaVolume * 0.12, start + 0.01);
                gain.gain.exponentialRampToValueAtTime(0.001, start + duration);
                oscillator.connect(gain); gain.connect(audio.destination);
                oscillator.onended = () => { oscillator.disconnect(); gain.disconnect(); };
                oscillator.start(start); oscillator.stop(start + duration + 0.01);
            });
        },
        dispose() { disposed = true; if (context) void context.close().catch(() => undefined); context = null; },
    };
}
