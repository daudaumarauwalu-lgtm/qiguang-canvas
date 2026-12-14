import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Maximize2, Minus, Music2, Plus, Scissors, Trash2, VolumeX } from "lucide-react";

import {
    CANVAS_VIDEO_TIMELINE_MIN_SEGMENT_SECONDS,
    canvasVideoTimelineCanSplitSegment,
    canvasVideoTimelineHasEdits,
    canvasVideoTimelineOutputSeconds,
    canvasVideoTimelineSeekOutputSeconds,
    canvasVideoTimelineSourceSeconds,
    canvasVideoTimelineSpriteCell,
    canvasVideoTimelineSpriteFrame,
    canvasVideoTimelineTotalSeconds,
    createCanvasVideoTimelineFrameCoalescer,
    deleteCanvasVideoTimelineSegment,
    layoutCanvasVideoTimelineSegments,
    normalizeCanvasVideoTimelineSegments,
    splitCanvasVideoTimelineSegment,
    trimCanvasVideoTimelineSegment,
    type CanvasVideoTimelineLayoutEntry,
    type CanvasVideoTimelineSegment,
    type CanvasVideoTimelineSegmentEdge,
} from "@/lib/canvas/canvas-video-editor-timeline";

import { layoutCanvasVideoAudioOnSource, splitCanvasVideoAudio, trimCanvasVideoAudio, type CanvasVideoAudioSegment } from "@/lib/canvas/canvas-video-editor-audio";

/** One server-rendered storyboard sheet: frameCount cells in a columns × rows grid. */
export type CanvasVideoTimelineStoryboard = {
    url: string;
    frameCount: number;
    columns: number;
    rows: number;
    cellWidth?: number;
    cellHeight?: number;
};

export type CanvasVideoEditorTimelineProps = {
    /** Full source video length, in seconds. */
    durationSeconds: number;
    /** Server storyboard sheet sliced across the picture track. */
    storyboard?: CanvasVideoTimelineStoryboard;
    /** Playhead position on the retained timeline, in seconds. */
    currentTime: number;
    playing?: boolean;
    shortcutsEnabled?: boolean;
    audioSegments?: CanvasVideoAudioSegment[];
    onAudioSegmentsChange?: (segments: CanvasVideoAudioSegment[]) => void;
    /** Retained ranges of the source video. */
    segments: CanvasVideoTimelineSegment[];
    /** The source video carries an audio stream at all. */
    audioAvailable: boolean;
    /** The user separated the audio into its own track. */
    audioDetached: boolean;
    onSeek: (seconds: number) => void;
    /** Temporary 480p frame preview. Null restores the committed playhead. */
    onPreviewTimeChange: (seconds: number | null) => void;
    onSegmentsChange: (segments: CanvasVideoTimelineSegment[]) => void;
    onDetachAudio: () => void;
    className?: string;
};

type DragState =
    | { kind: "playhead"; pointerId: number }
    | { kind: "audioTrim"; pointerId: number; segmentId: string; edge: CanvasVideoTimelineSegmentEdge; originClientX: number; originAudio: CanvasVideoAudioSegment[] }
    | { kind: "trim"; pointerId: number; segmentId: string; edge: CanvasVideoTimelineSegmentEdge; originClientX: number; originSegments: CanvasVideoTimelineSegment[] };

type ContextMenu = { x: number; y: number };

const DEFAULT_PIXELS_PER_SECOND = 48;
// Preserve the existing half-size to four-times zoom range.
const MIN_ZOOM = 0.5;
const MAX_ZOOM = 4;
const TICK_STEPS = [0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300];
const MAX_TICKS = 12;
const CONTROL_CLASS = "inline-flex h-7 items-center gap-1 rounded-md border border-border/70 bg-transparent px-2 text-[11px] hover:bg-accent disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent";

/**
 * Picture and audio tracks of the canvas video editor.
 *
 * The component owns pointer interaction and painting only. Playback, saving,
 * cloud state and the canvas document stay with the parent: a running drag is
 * painted from local preview state and reported once through the callbacks on
 * pointer up, so no pointermove ever reaches the canvas or a network call.
 * The picture track slices one storyboard sheet through CSS backgrounds and
 * never creates a video element.
 */
export function CanvasVideoEditorTimeline({
    durationSeconds,
    storyboard,
    currentTime,
    playing = false,
    shortcutsEnabled = true,
    audioSegments = [],
    onAudioSegmentsChange,
    segments,
    audioAvailable,
    audioDetached,
    onSeek,
    onPreviewTimeChange,
    onSegmentsChange,
    onDetachAudio,
    className,
}: CanvasVideoEditorTimelineProps) {
    const rootRef = useRef<HTMLDivElement>(null);
    const trackRef = useRef<HTMLDivElement>(null);
    const viewportRef = useRef<HTMLDivElement>(null);
    const [viewportWidth, setViewportWidth] = useState(0);
    const [scrollLeft, setScrollLeft] = useState(0);
    const zoomAnchorRef = useRef<{ time: number; x: number } | null>(null);
    const [selectedTrack, setSelectedTrack] = useState<"video" | "audio">("video");
    const [previewAudio, setPreviewAudio] = useState<CanvasVideoAudioSegment[] | null>(null);
    const [previewSegments, setPreviewSegments] = useState<CanvasVideoTimelineSegment[] | null>(null);
    const [previewTime, setPreviewTime] = useState<number | null>(null);
    const [selectedSegmentId, setSelectedSegmentId] = useState<string | null>(null);
    const [menu, setMenu] = useState<ContextMenu | null>(null);
    const [zoom, setZoom] = useState(1);
    // Base the scale on the source, not the shrinking retained duration. Zoom is local
    // view state and never enters the edit history or canvas document.
    const sourceDuration = Math.max(CANVAS_VIDEO_TIMELINE_MIN_SEGMENT_SECONDS, finiteOr(durationSeconds, 0));
    const scale = Math.max(DEFAULT_PIXELS_PER_SECOND, viewportWidth / sourceDuration) * zoom;
    const axisDuration = Math.max(sourceDuration, viewportWidth / scale);
    const trackWidth = axisDuration * scale;
    useLayoutEffect(() => {
        const viewport = viewportRef.current;
        if (!viewport) return;
        const measure = () => setViewportWidth(viewport.clientWidth);
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(viewport);
        return () => observer.disconnect();
    }, []);
    useLayoutEffect(() => {
        const viewport = viewportRef.current;
        const anchor = zoomAnchorRef.current;
        if (viewport && anchor) {
            viewport.scrollLeft = Math.max(0, anchor.time * scale - anchor.x);
            setScrollLeft(viewport.scrollLeft);
        }
        zoomAnchorRef.current = null;
    }, [scale]);
    const dragRef = useRef<DragState | null>(null);
    const dragFrameRef = useRef<ReturnType<typeof createCanvasVideoTimelineFrameCoalescer<number>> | null>(null);
    const hoverTimerRef = useRef<number | null>(null);
    const pendingHoverRef = useRef<number | null>(null);
    const hoverActiveRef = useRef(false);
    const lastHoverEmitRef = useRef(0);

    const normalizedSegments = useMemo(() => (segments.length ? normalizeCanvasVideoTimelineSegments(segments, durationSeconds) : []), [segments, durationSeconds]);
    const total = useMemo(() => canvasVideoTimelineTotalSeconds(normalizedSegments), [normalizedSegments]);
    const edited = useMemo(() => canvasVideoTimelineHasEdits(normalizedSegments, durationSeconds), [normalizedSegments, durationSeconds]);
    const shownSegments = previewSegments ?? normalizedSegments;
    const layout = useMemo(() => layoutCanvasVideoTimelineSegments(shownSegments), [shownSegments]);
    const audioLayout = useMemo(() => layoutCanvasVideoAudioOnSource(previewAudio ?? audioSegments, shownSegments), [previewAudio, audioSegments, shownSegments]);
    const shownTotal = useMemo(() => canvasVideoTimelineTotalSeconds(shownSegments), [shownSegments]);
    const selectedId = selectedSegmentId && (selectedTrack === "audio" ? audioSegments : normalizedSegments).some((segment) => segment.id === selectedSegmentId) ? selectedSegmentId : null;
    const playhead = clampSeconds(currentTime, 0, shownTotal);
    const sourceSeconds = canvasVideoTimelineSourceSeconds(shownSegments, playhead);
    const canSplit = useMemo(
        () =>
            selectedTrack === "audio"
                ? audioSegments.some((clip) => currentTime - clip.offset >= CANVAS_VIDEO_TIMELINE_MIN_SEGMENT_SECONDS && clip.offset + clip.end - clip.start - currentTime >= CANVAS_VIDEO_TIMELINE_MIN_SEGMENT_SECONDS)
                : canvasVideoTimelineCanSplitSegment(normalizedSegments, clampSeconds(currentTime, 0, total), durationSeconds),
        [selectedTrack, audioSegments, normalizedSegments, currentTime, total, durationSeconds],
    );
    const ticks = useMemo(() => buildTicks(axisDuration, scale, scrollLeft, viewportWidth), [axisDuration, scale, scrollLeft, viewportWidth]);
    const grid = useMemo(() => safeGrid(storyboard), [storyboard?.frameCount, storyboard?.columns, storyboard?.rows]);

    // Committed callbacks live in a ref so a drag never re-subscribes its window
    // listeners when the parent re-renders for an unrelated reason.
    const commitRef = useRef({ onSeek, onPreviewTimeChange, onSegmentsChange });
    useEffect(() => {
        commitRef.current = { onSeek, onPreviewTimeChange, onSegmentsChange };
    }, [onPreviewTimeChange, onSeek, onSegmentsChange]);

    useEffect(() => {
        return () => {
            dragFrameRef.current?.cancel();
            if (hoverTimerRef.current !== null) window.clearTimeout(hoverTimerRef.current);
            if (hoverActiveRef.current) commitRef.current.onPreviewTimeChange(null);
        };
    }, []);

    // Escape and any click outside the menu close it; clicks inside the menu are
    // stopped by the menu itself, and in-timeline clicks close it explicitly.
    useEffect(() => {
        if (!menu) return;
        const close = () => setMenu(null);
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key !== "Escape") return;
            event.stopPropagation();
            setMenu(null);
        };
        window.addEventListener("pointerdown", close);
        window.addEventListener("keydown", handleKeyDown);
        return () => {
            window.removeEventListener("pointerdown", close);
            window.removeEventListener("keydown", handleKeyDown);
        };
    }, [menu]);

    const resolveDrag = (activeDrag: DragState, clientX: number) => {
        const rect = trackRef.current?.getBoundingClientRect();
        if (!rect || rect.width <= 0) return null;
        if (activeDrag.kind === "playhead") return { time: canvasVideoTimelineSeekOutputSeconds(normalizedSegments, (clientX - rect.left) / scale), segments: null };
        const deltaSeconds = (clientX - activeDrag.originClientX) / scale;
        if (activeDrag.kind === "audioTrim") {
            const deltaOutput = canvasVideoTimelineSeekOutputSeconds(normalizedSegments, (clientX - rect.left) / scale) - canvasVideoTimelineSeekOutputSeconds(normalizedSegments, (activeDrag.originClientX - rect.left) / scale);
            return { time: null, segments: null, audio: trimCanvasVideoAudio(activeDrag.originAudio, activeDrag.segmentId, activeDrag.edge, deltaOutput, durationSeconds) };
        }
        return { time: null, segments: trimCanvasVideoTimelineSegment(activeDrag.originSegments, activeDrag.segmentId, activeDrag.edge, deltaSeconds, durationSeconds) };
    };

    const emitPreview = (seconds: number) => {
        pendingHoverRef.current = seconds;
        hoverActiveRef.current = true;
        const emit = () => {
            hoverTimerRef.current = null;
            const pending = pendingHoverRef.current;
            pendingHoverRef.current = null;
            if (pending === null) return;
            lastHoverEmitRef.current = performance.now();
            commitRef.current.onPreviewTimeChange(pending);
        };
        const wait = 80 - (performance.now() - lastHoverEmitRef.current);
        if (wait <= 0) emit();
        else if (hoverTimerRef.current === null) hoverTimerRef.current = window.setTimeout(emit, wait);
    };

    const endPreview = (restore = true) => {
        if (hoverTimerRef.current !== null) window.clearTimeout(hoverTimerRef.current);
        hoverTimerRef.current = null;
        pendingHoverRef.current = null;
        setPreviewTime(null);
        if (restore && hoverActiveRef.current) commitRef.current.onPreviewTimeChange(null);
        hoverActiveRef.current = false;
    };

    const zoomTo = (next: number, clientX?: number) => {
        const viewport = viewportRef.current;
        if (!viewport || dragRef.current) return;
        const value = clampNumber(next, MIN_ZOOM, MAX_ZOOM);
        if (value === zoom) return;
        const x = clientX === undefined ? viewport.clientWidth / 2 : clampNumber(clientX - viewport.getBoundingClientRect().left, 0, viewport.clientWidth);
        zoomAnchorRef.current = { time: (viewport.scrollLeft + x) / scale, x };
        endPreview(true);
        setZoom(value);
    };
    // React wheel listeners are passive; a native non-passive listener is
    // required to prevent browser zoom without intercepting the outer canvas.
    useEffect(() => {
        const root = rootRef.current;
        if (!root) return;
        const wheel = (event: WheelEvent) => {
            if (!event.ctrlKey && !event.metaKey) return;
            event.preventDefault();
            event.stopPropagation();
            if (!shortcutsEnabled) return;
            const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewportWidth : 1);
            zoomTo(zoom * Math.exp(-clampNumber(delta, -400, 400) / 400), event.clientX);
        };
        root.addEventListener("wheel", wheel, { passive: false });
        return () => root.removeEventListener("wheel", wheel);
    });

    const paintDrag = (clientX: number) => {
        const activeDrag = dragRef.current;
        if (!activeDrag) return;
        const value = resolveDrag(activeDrag, clientX);
        if (!value) return;
        if (value.time !== null) {
            setPreviewTime(value.time);
            emitPreview(value.time);
        } else if ("audio" in value && value.audio) setPreviewAudio(value.audio);
        else if (value.segments) setPreviewSegments(value.segments);
    };

    const beginDrag = (event: React.PointerEvent<HTMLDivElement>, next: DragState) => {
        rootRef.current?.focus({ preventScroll: true });
        if (hoverTimerRef.current !== null) window.clearTimeout(hoverTimerRef.current);
        hoverTimerRef.current = null;
        pendingHoverRef.current = null;
        dragRef.current = next;
        dragFrameRef.current?.cancel();
        dragFrameRef.current = createCanvasVideoTimelineFrameCoalescer(paintDrag);
        try {
            event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
            /* Pointer capture may be unavailable after a browser-level cancel. */
        }
        paintDrag(event.clientX);
    };

    const beginPlayheadDrag = (event: React.PointerEvent<HTMLDivElement>) => {
        rootRef.current?.focus({ preventScroll: true });
        beginDrag(event, { kind: "playhead", pointerId: event.pointerId });
    };

    const handleDragMove = (event: React.PointerEvent<HTMLDivElement>) => {
        const activeDrag = dragRef.current;
        if (!activeDrag || event.pointerId !== activeDrag.pointerId) return;
        dragFrameRef.current?.push(event.clientX);
    };

    const finishDrag = (event: React.PointerEvent<HTMLDivElement>, commit: boolean) => {
        const activeDrag = dragRef.current;
        if (!activeDrag || event.pointerId !== activeDrag.pointerId) return;
        dragFrameRef.current?.cancel();
        dragFrameRef.current = null;
        const value = resolveDrag(activeDrag, event.clientX);
        dragRef.current = null;
        setPreviewTime(null);
        setPreviewSegments(null);
        setPreviewAudio(null);
        try {
            event.currentTarget.releasePointerCapture(event.pointerId);
        } catch {
            /* Lost capture already ends the same local gesture. */
        }
        if (!commit || !value) {
            endPreview(true);
            return;
        }
        if (activeDrag.kind === "playhead") {
            // A throttled hover seek may still be waiting when a quick click
            // finishes. Cancel it before committing so it cannot overwrite the
            // clicked frame a few milliseconds later.
            endPreview(false);
            if (value.time !== null) commitRef.current.onSeek(value.time);
            return;
        }
        endPreview(true);
        if (activeDrag.kind === "audioTrim") {
            if ("audio" in value && value.audio) onAudioSegmentsChange?.(value.audio);
            return;
        }
        if (value.segments && segmentsDiffer(activeDrag.originSegments, value.segments)) commitRef.current.onSegmentsChange(value.segments);
    };

    const handleHoverMove = (event: React.PointerEvent<HTMLDivElement>) => {
        if (playing || dragRef.current || event.buttons !== 0) return;
        const rect = trackRef.current?.getBoundingClientRect();
        if (!rect || rect.width <= 0) return;
        const position = (event.clientX - rect.left) / scale;
        const time = canvasVideoTimelineOutputSeconds(normalizedSegments, position);
        if (time === null || total <= 0) { endPreview(true); return; }
        setPreviewTime(time);
        emitPreview(time);
    };

    const handleRulerPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
        if (event.button !== 0) return;
        event.preventDefault();
        setMenu(null);
        beginPlayheadDrag(event);
    };

    const handleTrackPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
        if (event.button !== 0) return;
        event.preventDefault();
        setMenu(null);
        const target = event.target instanceof Element ? event.target : null;
        const segmentId = target?.closest("[data-timeline-segment]")?.getAttribute("data-timeline-segment") ?? null;
        if (segmentId) {
            setSelectedSegmentId(segmentId);
            setSelectedTrack("video");
        }
        const edge = target?.closest("[data-timeline-trim]")?.getAttribute("data-timeline-trim");
        if (segmentId && (edge === "start" || edge === "end")) {
            rootRef.current?.focus({ preventScroll: true });
            beginDrag(event, { kind: "trim", pointerId: event.pointerId, segmentId, edge, originClientX: event.clientX, originSegments: normalizedSegments });
            return;
        }
        beginPlayheadDrag(event);
    };

    const openMenu = (event: React.MouseEvent<HTMLDivElement>) => {
        event.preventDefault();
        event.stopPropagation();
        const rect = rootRef.current?.getBoundingClientRect();
        if (!rect) return;
        setMenu({
            x: clampNumber(event.clientX - rect.left, 4, Math.max(4, rect.width - 160)),
            y: clampNumber(event.clientY - rect.top, 4, Math.max(4, rect.height - 44)),
        });
    };

    const splitAtPlayhead = () => {
        endPreview(true);
        if (selectedTrack === "audio") {
            onAudioSegmentsChange?.(splitCanvasVideoAudio(audioSegments, currentTime));
            return;
        }
        if (!normalizedSegments.length) return;
        const next = splitCanvasVideoTimelineSegment(normalizedSegments, clampSeconds(currentTime, 0, total), durationSeconds);
        if (next.length !== normalizedSegments.length) onSegmentsChange(next);
    };

    const deleteSelectedSegment = () => {
        if (!selectedId) return;
        endPreview(true);
        if (selectedTrack === "audio") {
            onAudioSegmentsChange?.(audioSegments.filter((clip) => clip.id !== selectedId));
            setSelectedSegmentId(null);
            return;
        }
        const next = normalizedSegments.length === 1 ? [] : deleteCanvasVideoTimelineSegment(normalizedSegments, selectedId, durationSeconds);
        if (next.length === normalizedSegments.length) return;
        onSegmentsChange(next);
        setSelectedSegmentId(null);
    };

    useEffect(() => {
        if (playing) endPreview(false);
    }, [playing]);
    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            if (!shortcutsEnabled) return;
            if (event.isComposing || event.altKey || (event.target instanceof Element && event.target.closest("input,textarea,select,[contenteditable='true']"))) return;
            const key = event.key.toLowerCase();
            const split = (event.ctrlKey || event.metaKey) && key === "b";
            const remove = !event.ctrlKey && !event.metaKey && ["backspace", "delete"].includes(key);
            const trim = !event.ctrlKey && !event.metaKey && ["q", "w"].includes(key);
            if (!split && !remove && !trim) return;
            event.preventDefault();
            event.stopPropagation();
            event.stopImmediatePropagation();
            if (split) splitAtPlayhead();
            else if (remove) deleteSelectedSegment();
            else {
                endPreview(true);
                const edge = key === "q" ? "start" : "end";
                if (selectedTrack === "audio") {
                    const clip = audioSegments.find((part) => currentTime >= part.offset && currentTime <= part.offset + part.end - part.start);
                    if (clip) onAudioSegmentsChange?.(trimCanvasVideoAudio(audioSegments, clip.id, edge, edge === "start" ? currentTime - clip.offset : currentTime - clip.offset - clip.end + clip.start, durationSeconds));
                } else {
                    const entry = layout.find((part) => currentTime >= part.outputStart && currentTime <= part.outputEnd);
                    if (entry) onSegmentsChange(trimCanvasVideoTimelineSegment(normalizedSegments, entry.segment.id, edge, edge === "start" ? currentTime - entry.outputStart : currentTime - entry.outputEnd, durationSeconds));
                }
            }
        };
        window.addEventListener("keydown", onKey, true);
        return () => window.removeEventListener("keydown", onKey, true);
    });

    const detachAudio = () => {
        setMenu(null);
        if (!audioAvailable || audioDetached) return;
        onDetachAudio();
    };

    const thumbnailWidth = 54 * (storyboard?.cellWidth ?? 16) / (storyboard?.cellHeight || 9);
    const spriteStyle = (entry: CanvasVideoTimelineLayoutEntry, index: number): React.CSSProperties => {
        const frame = canvasVideoTimelineSpriteFrame(entry.segment.start + Math.min(entry.duration, (index + 0.5) * thumbnailWidth / scale), durationSeconds, grid.frameCount);
        const cell = canvasVideoTimelineSpriteCell(frame, grid.columns, grid.rows);
        return {
            backgroundImage: storyboard?.url ? `url("${escapeCssUrl(storyboard.url)}")` : undefined,
            left: index * thumbnailWidth,
            width: thumbnailWidth,
            backgroundSize: `${grid.columns * thumbnailWidth}px ${grid.rows * 54}px`,
            backgroundPosition: `${-cell.column * thumbnailWidth}px ${-cell.row * 54}px`,
            backgroundRepeat: "no-repeat",
        };
    };

    // Playback/hover moves heads only; unchanged storyboard cells reuse their
    // elements instead of recreating all thumbnail spans on every frame.
    const pictureClips = useMemo(
        () =>
            layout.map((entry) => {
                const selected = selectedTrack === "video" && entry.segment.id === selectedId;
                // Only paint visible fixed-aspect cells; zooming a long video
                // must not create thousands of offscreen thumbnails.
                const start = Math.max(0, Math.floor((scrollLeft - entry.segment.start * scale) / thumbnailWidth));
                const end = Math.min(Math.ceil(entry.duration * scale / thumbnailWidth), Math.ceil((scrollLeft + viewportWidth - entry.segment.start * scale) / thumbnailWidth));
                return (
                    <div
                        key={entry.segment.id}
                        data-timeline-segment={entry.segment.id}
                        data-selected={selected ? "true" : "false"}
                        className={`absolute inset-y-0 overflow-hidden rounded-[4px] border ${selected ? "z-10 border-primary ring-2 ring-primary/60" : "border-border/70"}`}
                        style={{ left: entry.segment.start * scale, width: entry.duration * scale }}
                    >
                        <div className="flex h-full w-full">
                            {Array.from({ length: Math.max(0, end - start) }, (_, offset) => (
                                <span key={start + offset} className="absolute inset-y-0 bg-muted" style={spriteStyle(entry, start + offset)} />
                            ))}
                        </div>
                        <span
                            data-timeline-trim="start"
                            title={`拖动修剪段首（最短 ${CANVAS_VIDEO_TIMELINE_MIN_SEGMENT_SECONDS} 秒）`}
                            className="absolute inset-y-0 left-0 flex w-3 cursor-ew-resize items-center justify-center bg-gradient-to-r from-black/45 to-transparent"
                        >
                            <span className="h-5 w-[2px] rounded bg-white/85" />
                        </span>
                        <span
                            data-timeline-trim="end"
                            title={`拖动修剪段尾（最短 ${CANVAS_VIDEO_TIMELINE_MIN_SEGMENT_SECONDS} 秒）`}
                            className="absolute inset-y-0 right-0 flex w-3 cursor-ew-resize items-center justify-center bg-gradient-to-l from-black/45 to-transparent"
                        >
                            <span className="h-5 w-[2px] rounded bg-white/85" />
                        </span>
                    </div>
                );
            }),
        [layout, selectedId, selectedTrack, durationSeconds, grid, storyboard?.url, scale, scrollLeft, viewportWidth, thumbnailWidth],
    );

    return (
        <div
            ref={rootRef}
            tabIndex={0}
            role="group"
            aria-label="视频时间线"
            data-canvas-video-editor-timeline
            data-canvas-shortcuts-ignore
            data-canvas-no-zoom
            className={`relative select-none rounded-lg border border-border/70 bg-card/95 p-2 text-xs text-foreground shadow-sm outline-none focus-visible:ring-2 focus-visible:ring-primary/40 ${className ?? ""}`}
            onPointerDown={(event) => {
                stopCanvasEvent(event);
                setMenu(null);
            }}
            onPointerMove={stopCanvasEvent}
            onPointerUp={stopCanvasEvent}
            onWheel={stopCanvasEvent}
            onKeyDown={(event) => {
                stopCanvasEvent(event);
                if (event.key === "Escape") setMenu(null);
            }}
            onContextMenu={(event) => {
                event.preventDefault();
                stopCanvasEvent(event);
            }}
        >
            <div className="flex items-center gap-2 px-1 pb-2">
                <span className="font-medium tabular-nums">{formatTime(playhead)}</span>
                <span className="text-muted-foreground">
                    保留 {total.toFixed(1)} 秒 / 原片 {Math.max(0, finiteOr(durationSeconds, 0)).toFixed(1)} 秒
                </span>
                {edited ? <span className="rounded-full border border-border/70 px-1.5 py-0.5 text-[10px] text-muted-foreground">已编辑</span> : null}
                <span className="ml-auto flex items-center gap-1">
                    <button
                        type="button"
                        className={CONTROL_CLASS}
                        disabled={selectedTrack === "video" ? !canSplit : !audioSegments.some((clip) => currentTime - clip.offset >= 0.12 && clip.offset + clip.end - clip.start - currentTime >= 0.12)}
                        onClick={splitAtPlayhead}
                    >
                        <Scissors className="size-3.5" />
                        分割
                    </button>
                    <button type="button" className={CONTROL_CLASS} disabled={!selectedId} onClick={deleteSelectedSegment}>
                        <Trash2 className="size-3.5" />
                        删除片段
                    </button>
                    <button type="button" aria-label="缩小时间轴" title="缩小时间轴（Ctrl / Cmd＋滚轮）" className={CONTROL_CLASS} disabled={zoom <= MIN_ZOOM} onClick={() => zoomTo(zoom / 2)}>
                        <Minus className="size-3.5" />
                    </button>
                    <button type="button" aria-label="放大时间轴" title="放大时间轴（Ctrl / Cmd＋滚轮）" className={CONTROL_CLASS} disabled={zoom >= MAX_ZOOM} onClick={() => zoomTo(zoom * 2)}>
                        <Plus className="size-3.5" />
                    </button>
                    <button type="button" aria-label="恢复时间轴缩放" title="恢复时间轴缩放" className={CONTROL_CLASS} disabled={zoom === 1} onClick={() => zoomTo(1)}>
                        <Maximize2 className="size-3.5" />
                    </button>
                </span>
            </div>

            <div ref={viewportRef} className="video-editor-scroll overflow-x-auto overscroll-x-contain" onScroll={(event) => { setMenu(null); setScrollLeft(event.currentTarget.scrollLeft); }}>
                <div ref={trackRef} data-canvas-video-editor-track className="relative" style={{ width: trackWidth }}>
                    <div
                        className="relative h-6 cursor-ew-resize touch-none border-b border-border/50"
                        onPointerDown={handleRulerPointerDown}
                        onPointerMove={(event) => {
                            handleDragMove(event);
                            handleHoverMove(event);
                        }}
                        onPointerUp={(event) => finishDrag(event, true)}
                        onPointerCancel={(event) => finishDrag(event, false)}
                        onPointerLeave={() => {
                            if (!dragRef.current) endPreview(true);
                        }}
                    >
                        {ticks.map((tick) => (
                            <span key={tick.seconds} className="absolute inset-y-0 border-l border-border/60" style={{ left: tick.seconds * scale }}>
                                {tick.label ? <span className="absolute left-0.5 top-0.5 whitespace-nowrap text-[10px] tabular-nums text-muted-foreground">{tick.label}</span> : null}
                            </span>
                        ))}
                    </div>

                    <div
                        data-canvas-video-editor-picture
                        className="relative mt-1 h-14 touch-none overflow-hidden rounded-md bg-muted/50 ring-1 ring-inset ring-border/60"
                        title={`播放头 ${formatTime(playhead)} · 源片 ${formatTime(sourceSeconds)}`}
                        onPointerDown={handleTrackPointerDown}
                        onPointerMove={(event) => {
                            handleDragMove(event);
                            handleHoverMove(event);
                        }}
                        onPointerUp={(event) => finishDrag(event, true)}
                        onPointerCancel={(event) => finishDrag(event, false)}
                        onPointerLeave={() => {
                            if (!dragRef.current) endPreview(true);
                        }}
                        onContextMenu={openMenu}
                    >
                        {pictureClips}
                    </div>

                    {audioDetached ? (
                        <div
                            data-canvas-video-editor-audio
                            className="relative mt-2 h-12 overflow-hidden rounded-md bg-muted/40"
                            onPointerMove={(event) => {
                                handleDragMove(event);
                                handleHoverMove(event);
                            }}
                            onPointerUp={(event) => finishDrag(event, true)}
                            onPointerCancel={(event) => finishDrag(event, false)}
                            onPointerLeave={() => {
                                if (!dragRef.current) endPreview(true);
                            }}
                        >
                            {audioLayout.map(({ clip, key, start, end, startHandle, endHandle }) => (
                                    <div
                                        key={key}
                                        data-audio-segment={clip.id}
                                        data-selected={selectedTrack === "audio" && clip.id === selectedId}
                                        className="absolute inset-y-0 flex items-center overflow-hidden rounded border border-primary/40 bg-primary/15 px-4 text-primary"
                                        style={{ left: start * scale, width: (end - start) * scale, outline: selectedTrack === "audio" && clip.id === selectedId ? "2px solid currentColor" : undefined }}
                                        onPointerDown={(event) => {
                                            if (event.button !== 0) return;
                                            event.preventDefault();
                                            event.stopPropagation();
                                            setSelectedTrack("audio");
                                            setSelectedSegmentId(clip.id);
                                            const edge = (event.target as Element).closest("[data-audio-trim]")?.getAttribute("data-audio-trim");
                                            if (edge === "start" || edge === "end") beginDrag(event, { kind: "audioTrim", pointerId: event.pointerId, segmentId: clip.id, edge, originClientX: event.clientX, originAudio: audioSegments });
                                            else beginPlayheadDrag(event);
                                        }}
                                    >
                                        <Music2 className="mr-2 size-3 shrink-0" />
                                        <span className="truncate text-[10px]">独立音频</span>
                                        {(["start", "end"] as const).filter((edge) => edge === "start" ? startHandle : endHandle).map((edge) => (
                                            <span key={edge} data-audio-trim={edge} className={`absolute inset-y-0 flex w-3 cursor-ew-resize items-center justify-center ${edge === "start" ? "left-0" : "right-0"}`}>
                                                <span className="h-5 w-0.5 bg-current" />
                                            </span>
                                        ))}
                                    </div>
                                ))}
                            {!audioSegments.length ? <span className="p-2 text-muted-foreground">音频已删除 · 可撤销或重置恢复</span> : null}
                        </div>
                    ) : null}
                    {!playing && previewTime !== null ? (
                        <span data-canvas-video-editor-preview-head className="pointer-events-none absolute inset-y-0 z-20 border-l border-dashed border-primary/70" style={{ left: canvasVideoTimelineSourceSeconds(shownSegments, previewTime) * scale }}>
                            <span className="absolute top-0 -translate-x-1/2 text-[9px] text-primary">▽</span>
                        </span>
                    ) : null}
                    <span className="pointer-events-none absolute inset-y-0 z-20 w-px -translate-x-1/2 bg-primary" style={{ left: sourceSeconds * scale }} data-canvas-video-editor-playhead>
                        <span className="absolute -left-[5px] top-0 size-[11px] rounded-full border border-background bg-primary" />
                    </span>
                </div>
            </div>

            {total <= 0 ? <p className="px-1 pt-2 text-muted-foreground">画面轨道已清空 · 可撤销或重置恢复</p> : null}

            {menu ? (
                <div
                    role="menu"
                    data-canvas-video-editor-menu
                    className="absolute z-30 min-w-36 rounded-md border border-border/70 bg-popover p-1 text-popover-foreground shadow-lg"
                    style={{ left: menu.x, top: menu.y }}
                    onPointerDown={stopCanvasEvent}
                    onContextMenu={(event) => {
                        event.preventDefault();
                        stopCanvasEvent(event);
                    }}
                >
                    <button
                        type="button"
                        role="menuitem"
                        className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[11px] hover:bg-accent disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent"
                        disabled={!audioAvailable || audioDetached}
                        title={!audioAvailable ? "该视频没有音轨" : audioDetached ? "音频已分离" : "把音频分离成独立轨道"}
                        onClick={detachAudio}
                    >
                        <VolumeX className="size-3.5" />
                        分离音频
                    </button>
                </div>
            ) : null}
        </div>
    );
}

function stopCanvasEvent(event: React.SyntheticEvent) {
    event.stopPropagation();
}

function segmentsDiffer(left: readonly CanvasVideoTimelineSegment[], right: readonly CanvasVideoTimelineSegment[]) {
    return left.length !== right.length || left.some((segment, index) => segment.id !== right[index].id || segment.start !== right[index].start || segment.end !== right[index].end);
}

function safeGrid(storyboard: CanvasVideoTimelineStoryboard | undefined) {
    return {
        frameCount: Math.max(1, Math.floor(finiteOr(storyboard?.frameCount, 1))),
        columns: Math.max(1, Math.floor(finiteOr(storyboard?.columns, 1))),
        rows: Math.max(1, Math.floor(finiteOr(storyboard?.rows, 1))),
    };
}

function buildTicks(total: number, scale: number, scroll: number, width: number): { seconds: number; label: string | null }[] {
    if (!Number.isFinite(total) || total <= 0) return [];
    const step = TICK_STEPS.find((candidate) => candidate * scale >= Math.max(64, width / MAX_TICKS)) ?? TICK_STEPS[TICK_STEPS.length - 1];
    const first = Math.floor(scroll / scale / step);
    const last = Math.min(Math.floor(total / step), Math.ceil((scroll + width) / scale / step));
    const count = Math.max(0, last - first + 1);
    return Array.from({ length: count }, (_, index) => {
        const seconds = (first + index) * step;
        return { seconds, label: `${Number(seconds.toFixed(2))}s` };
    });
}

function formatTime(seconds: number) {
    const safe = clampSeconds(finiteOr(seconds, 0), 0, Number.MAX_SAFE_INTEGER);
    const minutes = Math.floor(safe / 60);
    return `${minutes}:${(safe - minutes * 60).toFixed(1).padStart(4, "0")}`;
}

function clampSeconds(value: number, minimum: number, maximum: number) {
    if (!Number.isFinite(value)) return minimum;
    return Math.min(Math.max(value, minimum), Math.max(minimum, maximum));
}

function clampNumber(value: number, minimum: number, maximum: number) {
    return clampSeconds(value, minimum, maximum);
}

function finiteOr(value: number | undefined, fallback: number) {
    return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function escapeCssUrl(url: string) {
    return url.replace(/["\\\n\r]/g, (character) => (character === "\n" || character === "\r" ? "" : `\\${character}`));
}
