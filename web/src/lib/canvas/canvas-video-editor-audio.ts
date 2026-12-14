import { CANVAS_VIDEO_TIMELINE_MIN_SEGMENT_SECONDS as MIN, layoutCanvasVideoTimelineSegments, type CanvasVideoTimelineSegment } from "./canvas-video-editor-timeline";

export type CanvasVideoAudioSegment = CanvasVideoTimelineSegment & { offset: number };
export type CanvasVideoEditInput = { segments: Array<{ start: number; end: number }>; includeAudio: boolean; audioSegments?: Array<{ start: number; end: number; offset: number }> };
const round = (n: number) => Math.round(n * 1000) / 1000;

/** Project compact audio positions onto the editor's source axis without
 * changing audio data. One clip may be painted across several retained ranges. */
export function layoutCanvasVideoAudioOnSource(audio: CanvasVideoAudioSegment[], video: CanvasVideoTimelineSegment[]) {
    const layout = layoutCanvasVideoTimelineSegments(video);
    return audio.flatMap((clip) => layout.flatMap((entry) => {
        const from = Math.max(clip.offset, entry.outputStart);
        const to = Math.min(clip.offset + clip.end - clip.start, entry.outputEnd);
        if (to <= from) return [];
        return [{
            clip, key: `${clip.id}:${entry.segment.id}`,
            start: entry.segment.start + from - entry.outputStart,
            end: entry.segment.start + to - entry.outputStart,
            startHandle: from === clip.offset,
            endHandle: to === Math.min(clip.offset + clip.end - clip.start, layout[layout.length - 1].outputEnd),
        }];
    }));
}

export function detachCanvasVideoAudio(segments: CanvasVideoTimelineSegment[]): CanvasVideoAudioSegment[] {
    return layoutCanvasVideoTimelineSegments(segments).map(({ segment, outputStart }) => ({ ...segment, id: `audio-${segment.id}`, offset: outputStart }));
}

export function splitCanvasVideoAudio(segments: CanvasVideoAudioSegment[], at: number): CanvasVideoAudioSegment[] {
    return segments.flatMap((clip) => {
        const delta = round(at - clip.offset);
        if (delta < MIN || clip.end - clip.start - delta < MIN) return [clip];
        const cut = round(clip.start + delta);
        return [
            { ...clip, end: cut },
            { ...clip, id: `${clip.id}-${cut}`, start: cut, offset: round(at) },
        ];
    });
}

export function trimCanvasVideoAudio(segments: CanvasVideoAudioSegment[], id: string, edge: "start" | "end", delta: number, sourceDuration: number): CanvasVideoAudioSegment[] {
    return segments.map((clip, index) => {
        if (clip.id !== id || !Number.isFinite(delta)) return clip;
        if (edge === "start") {
            const previous = segments[index - 1];
            const leftLimit = previous ? previous.offset + previous.end - previous.start : 0;
            const shift = Math.max(-clip.start, leftLimit - clip.offset, Math.min(delta, clip.end - clip.start - MIN));
            return { ...clip, start: round(clip.start + shift), offset: round(clip.offset + shift) };
        }
        const next = segments[index + 1];
        const limit = Math.min(sourceDuration, next ? clip.start + next.offset - clip.offset : sourceDuration);
        return { ...clip, end: round(Math.max(clip.start + MIN, Math.min(limit, clip.end + delta))) };
    });
}

export function canvasVideoAudioAt(segments: CanvasVideoAudioSegment[], outputTime: number) {
    const clip = segments.find((part) => outputTime >= part.offset && outputTime < part.offset + part.end - part.start);
    return clip ? clip.start + outputTime - clip.offset : null;
}
