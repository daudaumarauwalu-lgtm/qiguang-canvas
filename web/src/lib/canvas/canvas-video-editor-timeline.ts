/**
 * Pure timeline model for the canvas video editor.
 *
 * A timeline keeps one source video plus the retained ranges (segments) of it.
 * Every number is in seconds. `start`/`end` are positions inside the source
 * video (also the editor's visual axis); output time skips discarded gaps.
 * The model knows nothing about playback, saving, cloud state or the canvas
 * document: the view reports each accepted change to its parent through props.
 */

/** Shortest segment a split or a trim may produce, in seconds. */
export const CANVAS_VIDEO_TIMELINE_MIN_SEGMENT_SECONDS = 0.12;

const EPSILON = 1e-6;

/** One retained range of the source video, in source seconds. */
export type CanvasVideoTimelineSegment = {
    id: string;
    start: number;
    end: number;
};

/** Which edge of a segment a trim drag moves. */
export type CanvasVideoTimelineSegmentEdge = "start" | "end";

/** A segment placed on the retained timeline the user sees. */
export type CanvasVideoTimelineLayoutEntry = {
    index: number;
    segment: CanvasVideoTimelineSegment;
    outputStart: number;
    outputEnd: number;
    duration: number;
};

/** Frame source for the coalescer, injected so the helper stays testable. */
export type CanvasVideoTimelineFrameScheduler = {
    request: (callback: () => void) => number;
    cancel: (handle: number) => void;
};

/** Merges high-frequency pointer samples into one call per animation frame. */
export type CanvasVideoTimelineFrameCoalescer<T> = {
    /** Keep only the newest value and hand it to the frame callback once. */
    push: (value: T) => void;
    /** Whether a frame is queued right now. */
    isPending: () => boolean;
    /** Drop the queued frame and its value. */
    cancel: () => void;
};

/**
 * The initial timeline for a source video: one segment keeping all of it.
 * A missing or non-positive duration yields the single empty segment `[0, 0]`
 * so every consumer can rely on "at least one segment".
 */
export function createCanvasVideoTimelineSegments(durationSeconds: number): CanvasVideoTimelineSegment[] {
    return normalizeSegments([], durationSeconds).segments;
}

/**
 * Sort, clamp and repair a segment list. Invalid entries are dropped, overlaps
 * are trimmed against the previous segment, duplicate ids are renamed, and an
 * empty result becomes one full-length segment. Repeated calls are stable.
 */
export function normalizeCanvasVideoTimelineSegments(segments: readonly CanvasVideoTimelineSegment[] | null | undefined, durationSeconds: number): CanvasVideoTimelineSegment[] {
    return normalizeSegments(segments, durationSeconds).segments;
}

/** Total retained length of the retained timeline, in seconds. */
export function canvasVideoTimelineTotalSeconds(segments: readonly CanvasVideoTimelineSegment[] | null | undefined): number {
    const layout = layoutCanvasVideoTimelineSegments(segments);
    return layout.length ? layout[layout.length - 1].outputEnd : 0;
}

/** Whether the timeline still keeps the whole source video in one segment. */
export function canvasVideoTimelineHasEdits(segments: readonly CanvasVideoTimelineSegment[] | null | undefined, durationSeconds: number): boolean {
    const normalized = normalizeSegments(segments, durationSeconds);
    if (normalized.segments.length !== 1) return true;
    const [only] = normalized.segments;
    return only.start > EPSILON || normalized.duration - only.end > EPSILON;
}

/** Place every segment on the retained timeline, in output seconds. */
export function layoutCanvasVideoTimelineSegments(segments: readonly CanvasVideoTimelineSegment[] | null | undefined): CanvasVideoTimelineLayoutEntry[] {
    return layoutEntries(normalizeSegments(segments, undefined).segments);
}

/**
 * Seek on the source-position editor axis. Gaps resolve to the adjoining cut
 * in compact playback time; no black frames or export padding are introduced.
 */
export function canvasVideoTimelineSeekOutputSeconds(segments: readonly CanvasVideoTimelineSegment[], sourceSeconds: number): number {
    if (!Number.isFinite(sourceSeconds)) return 0;
    return roundSeconds(layoutCanvasVideoTimelineSegments(segments).reduce((sum, entry) => sum + clampSeconds(sourceSeconds - entry.segment.start, 0, entry.duration), 0));
}

/** Output time (retained timeline) to the matching time inside the source video. */
export function canvasVideoTimelineSourceSeconds(segments: readonly CanvasVideoTimelineSegment[] | null | undefined, outputSeconds: number): number {
    const layout = layoutCanvasVideoTimelineSegments(segments);
    if (!layout.length || !Number.isFinite(outputSeconds)) return 0;
    const total = layout[layout.length - 1].outputEnd;
    const clamped = clampSeconds(outputSeconds, 0, total);
    const entry = layout.find((candidate) => clamped < candidate.outputEnd - EPSILON) ?? layout[layout.length - 1];
    return roundSeconds(entry.segment.start + clampSeconds(clamped - entry.outputStart, 0, entry.duration));
}

/**
 * Source time to output time. Returns `null` when that source time is no longer
 * retained, so callers never have to guess a deleted range's position. A source
 * time shared by two segments resolves to the earlier one.
 */
export function canvasVideoTimelineOutputSeconds(segments: readonly CanvasVideoTimelineSegment[] | null | undefined, sourceSeconds: number): number | null {
    if (!Number.isFinite(sourceSeconds)) return null;
    for (const entry of layoutCanvasVideoTimelineSegments(segments)) {
        if (sourceSeconds < entry.segment.start - EPSILON || sourceSeconds > entry.segment.end + EPSILON) continue;
        return roundSeconds(entry.outputStart + clampSeconds(sourceSeconds - entry.segment.start, 0, entry.duration));
    }
    return null;
}

/** Whether splitting at this output time would produce two valid segments. */
export function canvasVideoTimelineCanSplitSegment(segments: readonly CanvasVideoTimelineSegment[] | null | undefined, outputSeconds: number, durationSeconds: number): boolean {
    return resolveSplitTarget(layoutEntries(normalizeSegments(segments, durationSeconds).segments), outputSeconds) !== null;
}

/**
 * Split the segment under the playhead into two segments. Idempotent inputs
 * give identical output; a playhead on a boundary, inside a slice shorter than
 * the minimum, outside the timeline or not finite leaves the segments alone.
 */
export function splitCanvasVideoTimelineSegment(segments: readonly CanvasVideoTimelineSegment[] | null | undefined, outputSeconds: number, durationSeconds: number): CanvasVideoTimelineSegment[] {
    const normalized = normalizeSegments(segments, durationSeconds);
    const target = resolveSplitTarget(layoutEntries(normalized.segments), outputSeconds);
    if (!target) return normalized.segments;
    const cut = roundSeconds(target.sourceSeconds);
    const createdId = nextSegmentId(normalized.segments);
    return normalized.segments.flatMap((segment) => {
        if (segment.id !== target.segmentId) return [segment];
        return [
            { ...segment, end: cut },
            { id: createdId, start: cut, end: segment.end },
        ];
    });
}

/** Remove one segment. The last remaining segment is never removed. */
export function deleteCanvasVideoTimelineSegment(segments: readonly CanvasVideoTimelineSegment[] | null | undefined, segmentId: string, durationSeconds: number): CanvasVideoTimelineSegment[] {
    const normalized = normalizeSegments(segments, durationSeconds).segments;
    if (normalized.length <= 1 || !normalized.some((segment) => segment.id === segmentId)) return normalized;
    return normalized.filter((segment) => segment.id !== segmentId);
}

/**
 * Move one edge of a segment by `deltaSeconds` (positive grows the output side
 * being dragged right). A trim never overlaps its neighbours, never leaves the
 * source video, and never produces a segment shorter than the minimum.
 */
export function trimCanvasVideoTimelineSegment(segments: readonly CanvasVideoTimelineSegment[] | null | undefined, segmentId: string, edge: CanvasVideoTimelineSegmentEdge, deltaSeconds: number, durationSeconds: number): CanvasVideoTimelineSegment[] {
    const normalized = normalizeSegments(segments, durationSeconds);
    if (edge !== "start" && edge !== "end") return normalized.segments;
    if (!Number.isFinite(deltaSeconds) || deltaSeconds === 0) return normalized.segments;
    const index = normalized.segments.findIndex((segment) => segment.id === segmentId);
    if (index < 0) return normalized.segments;

    const segment = normalized.segments[index];
    if (edge === "start") {
        const lower = Math.max(0, index > 0 ? normalized.segments[index - 1].end : 0);
        const upper = segment.end - CANVAS_VIDEO_TIMELINE_MIN_SEGMENT_SECONDS;
        if (upper < lower) return normalized.segments;
        const start = roundSeconds(clampSeconds(segment.start + deltaSeconds, lower, upper));
        if (start === segment.start) return normalized.segments;
        return normalized.segments.map((candidate, position) => (position === index ? { ...candidate, start } : candidate));
    }

    const lower = segment.start + CANVAS_VIDEO_TIMELINE_MIN_SEGMENT_SECONDS;
    const upper = Math.min(index < normalized.segments.length - 1 ? normalized.segments[index + 1].start : normalized.duration, normalized.duration);
    if (upper < lower) return normalized.segments;
    const end = roundSeconds(clampSeconds(segment.end + deltaSeconds, lower, upper));
    if (end === segment.end) return normalized.segments;
    return normalized.segments.map((candidate, position) => (position === index ? { ...candidate, end } : candidate));
}

/** Frame index inside a storyboard sheet for one source time. */
export function canvasVideoTimelineSpriteFrame(sourceSeconds: number, durationSeconds: number, frameCount: number): number {
    const frames = Math.max(1, Math.floor(finiteSeconds(frameCount) ?? 1));
    const duration = finiteSeconds(durationSeconds);
    if (duration === null || duration <= 0) return 0;
    const ratio = clampSeconds((finiteSeconds(sourceSeconds) ?? 0) / duration, 0, 1);
    return Math.min(frames - 1, Math.max(0, Math.floor(ratio * frames)));
}

/** Grid cell of a storyboard frame index, clamped into the sheet. */
export function canvasVideoTimelineSpriteCell(frameIndex: number, columns: number, rows: number): { column: number; row: number } {
    const safeColumns = Math.max(1, Math.floor(finiteSeconds(columns) ?? 1));
    const safeRows = Math.max(1, Math.floor(finiteSeconds(rows) ?? 1));
    const index = Math.min(safeColumns * safeRows - 1, Math.max(0, Math.floor(finiteSeconds(frameIndex) ?? 0)));
    return { column: index % safeColumns, row: Math.min(safeRows - 1, Math.floor(index / safeColumns)) };
}

/**
 * Merge high-frequency pushes into one animation-frame callback. Injected
 * scheduler keeps it pure and testable; the default uses the browser frames
 * when they exist and falls back to a timer elsewhere.
 */
export function createCanvasVideoTimelineFrameCoalescer<T>(onFrame: (value: T) => void, scheduler: CanvasVideoTimelineFrameScheduler = defaultFrameScheduler): CanvasVideoTimelineFrameCoalescer<T> {
    let handle: number | null = null;
    let pending = false;
    let latest: T;
    const run = () => {
        handle = null;
        if (!pending) return;
        pending = false;
        onFrame(latest);
    };
    return {
        push: (value) => {
            latest = value;
            pending = true;
            if (handle === null) handle = scheduler.request(run);
        },
        isPending: () => pending,
        cancel: () => {
            if (handle !== null) scheduler.cancel(handle);
            handle = null;
            pending = false;
        },
    };
}

const defaultFrameScheduler: CanvasVideoTimelineFrameScheduler = {
    request: (callback) => (typeof globalThis.requestAnimationFrame === "function" ? globalThis.requestAnimationFrame(callback) : (setTimeout(callback, 16) as unknown as number)),
    cancel: (handle) => {
        if (typeof globalThis.cancelAnimationFrame === "function") globalThis.cancelAnimationFrame(handle);
        else clearTimeout(handle as unknown as ReturnType<typeof setTimeout>);
    },
};

function layoutEntries(segments: readonly CanvasVideoTimelineSegment[]): CanvasVideoTimelineLayoutEntry[] {
    let cursor = 0;
    return segments.map((segment, index) => {
        const duration = segment.end - segment.start;
        const entry = { index, segment, outputStart: cursor, outputEnd: cursor + duration, duration };
        cursor += duration;
        return entry;
    });
}

function resolveSplitTarget(layout: readonly CanvasVideoTimelineLayoutEntry[], outputSeconds: number): { segmentId: string; sourceSeconds: number } | null {
    if (!layout.length || !Number.isFinite(outputSeconds)) return null;
    const total = layout[layout.length - 1].outputEnd;
    if (outputSeconds <= EPSILON || outputSeconds >= total - EPSILON) return null;
    const clamped = clampSeconds(outputSeconds, 0, total);
    const entry = layout.find((candidate) => clamped < candidate.outputEnd - EPSILON) ?? layout[layout.length - 1];
    const offset = clamped - entry.outputStart;
    if (offset < CANVAS_VIDEO_TIMELINE_MIN_SEGMENT_SECONDS) return null;
    if (entry.duration - offset < CANVAS_VIDEO_TIMELINE_MIN_SEGMENT_SECONDS) return null;
    return { segmentId: entry.segment.id, sourceSeconds: entry.segment.start + offset };
}

function normalizeSegments(rawSegments: unknown, durationSeconds: unknown): { segments: CanvasVideoTimelineSegment[]; duration: number } {
    const list = Array.isArray(rawSegments) ? rawSegments : [];
    const candidates = list.flatMap((raw, order) => {
        const start = finiteSeconds(readField(raw, "start"));
        const end = finiteSeconds(readField(raw, "end"));
        if (start === null || end === null) return [];
        return [{ order, id: readId(raw), start, end }];
    });

    const declared = finiteSeconds(durationSeconds);
    const extent = candidates.reduce((longest, candidate) => Math.max(longest, candidate.end), 0);
    const duration = declared !== null && declared > 0 ? declared : extent;

    candidates.sort((a, b) => a.start - b.start || a.order - b.order);
    const used = new Set<string>();
    const segments: CanvasVideoTimelineSegment[] = [];
    for (const candidate of candidates) {
        const start = clampSeconds(candidate.start, 0, duration);
        const previous = segments[segments.length - 1];
        const effectiveStart = previous ? Math.max(start, previous.end) : start;
        const end = clampSeconds(candidate.end, 0, duration);
        if (end - effectiveStart <= EPSILON) continue;
        segments.push({ id: uniqueSegmentId(candidate.id, used, segments.length), start: roundSeconds(effectiveStart), end: roundSeconds(end) });
    }
    if (!segments.length) segments.push({ id: "segment-1", start: 0, end: roundSeconds(duration) });
    return { segments, duration: roundSeconds(duration) };
}

function nextSegmentId(segments: readonly CanvasVideoTimelineSegment[]): string {
    const used = new Set(segments.map((segment) => segment.id));
    let index = segments.length + 1;
    while (used.has(`segment-${index}`)) index += 1;
    return `segment-${index}`;
}

function uniqueSegmentId(candidate: string | null, used: Set<string>, index: number): string {
    const base = candidate ?? `segment-${index + 1}`;
    let id = base;
    let suffix = 2;
    while (used.has(id)) id = `${base}-${suffix++}`;
    used.add(id);
    return id;
}

function readField(raw: unknown, key: string): unknown {
    return raw && typeof raw === "object" ? (raw as Record<string, unknown>)[key] : undefined;
}

function readId(raw: unknown): string | null {
    const value = readField(raw, "id");
    return typeof value === "string" && value.trim() ? value.trim() : null;
}

function finiteSeconds(value: unknown): number | null {
    return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function clampSeconds(value: number, minimum: number, maximum: number): number {
    if (!Number.isFinite(value)) return minimum;
    return Math.min(Math.max(value, minimum), maximum);
}

function roundSeconds(value: number): number {
    return Math.round(value * 1000) / 1000;
}
