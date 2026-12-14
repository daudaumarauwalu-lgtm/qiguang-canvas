import { useCallback, useEffect, useRef, useState } from "react";
import { ImagePlus, Keyboard, Loader2, Pause, Play, Redo2, RotateCcw, Undo2, X } from "lucide-react";
import { APP_LAYERS } from "@/lib/app-layers";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import { canvasVideoTimelineOutputSeconds, canvasVideoTimelineSourceSeconds, canvasVideoTimelineTotalSeconds, createCanvasVideoTimelineSegments, type CanvasVideoTimelineSegment } from "@/lib/canvas/canvas-video-editor-timeline";
import { canvasVideoAudioAt, detachCanvasVideoAudio, type CanvasVideoAudioSegment, type CanvasVideoEditInput } from "@/lib/canvas/canvas-video-editor-audio";
import { type CanvasProjectVideoEditorInfo } from "@/services/api/canvas-project-media";
import { readCanvasVideoEditorInfo, canvasVideoEditorReadError } from "@/services/canvas-video-editor-opening";
import { CanvasVideoEditorTimeline } from "./canvas-video-editor-timeline";
import { CanvasShortcutsDialog } from "./canvas-shortcuts-dialog";

type Props = {
    open: boolean;
    projectId?: string;
    nodeId: string;
    mediaId?: string;
    initialPreviewUrl?: string;
    preparationError?: string;
    title: string;
    canRestoreOriginal: boolean;
    initialDraft?: CanvasVideoEditInput;
    onClose: () => void;
    onApply: (input: CanvasVideoEditInput, mediaId: string) => Promise<void>;
    onRestoreOriginal: () => Promise<void>;
    onCaptureFrame: (seconds: number, mediaId: string, signal: AbortSignal) => Promise<void>;
};
type Draft = { segments: CanvasVideoTimelineSegment[]; audio: CanvasVideoAudioSegment[]; detached: boolean };
const EMPTY: Draft = { segments: [], audio: [], detached: false };
const CONTROL = "inline-flex h-9 items-center justify-center gap-1.5 rounded-lg px-3 text-xs hover:bg-accent disabled:opacity-40";

export function CanvasVideoEditorDialog({ open, projectId, nodeId, mediaId, initialPreviewUrl, initialDraft, preparationError, title, canRestoreOriginal, onClose, onApply, onRestoreOriginal, onCaptureFrame }: Props) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const videoRef = useRef<HTMLVideoElement>(null);
    const audioRef = useRef<HTMLVideoElement>(null);
    const [info, setInfo] = useState<CanvasProjectVideoEditorInfo | null>(null);
    const [draft, setDraft] = useState<Draft>(EMPTY);
    const [currentTime, setCurrentTime] = useState(0);
    const currentRef = useRef(0);
    const hoverRef = useRef(false);
    const seekingRef = useRef(false);
    const playingRef = useRef(false);
    const [playing, setPlaying] = useState(false);
    const [ready, setReady] = useState(false);
    const [busy, setBusy] = useState(false);
    const frameRequest = useRef<AbortController | null>(null);
    const [extracting, setExtracting] = useState(false);
    const [frameStatus, setFrameStatus] = useState<string>();
    useEffect(() => () => frameRequest.current?.abort(), []);
    const [error, setError] = useState<string>();
    const [shortcutsOpen, setShortcutsOpen] = useState(false);
    const history = useRef<{ past: Draft[]; future: Draft[] }>({ past: [], future: [] });
    const { segments, audio, detached } = draft;
    const total = canvasVideoTimelineTotalSeconds(segments);
    const previewUrl = initialPreviewUrl || info?.previewPath;
    const hasChanges = history.current.past.length > 0;

    useEffect(() => {
        const video = videoRef.current;
        if (!open || !video) return;
        // Cached media or a missed loadeddata event must not leave decoded video locked.
        const syncReady = () => setReady(video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA);
        const events = ["loadeddata", "loadedmetadata", "canplay", "seeked", "emptied"] as const;
        for (const event of events) video.addEventListener(event, syncReady);
        syncReady();
        return () => {
            for (const event of events) video.removeEventListener(event, syncReady);
        };
    }, [open, previewUrl]);

    useEffect(() => {
        if (!open || !projectId || !mediaId) return;
        const controller = new AbortController();
        readCanvasVideoEditorInfo({ projectId, nodeId, mediaId, signal: controller.signal })
            .then((value) => {
                if (controller.signal.aborted) return;
                setInfo(value);
                const original = { segments: createCanvasVideoTimelineSegments(value.durationSeconds), audio: [], detached: false };
                if (initialDraft) {
                    history.current.past = [original];
                    setDraft({
                        segments: initialDraft.segments.map((part, index) => ({ ...part, id: `segment-${index}` })),
                        audio: (initialDraft.audioSegments || []).map((part, index) => ({ ...part, id: `audio-${index}` })),
                        detached: initialDraft.audioSegments !== undefined,
                    });
                } else setDraft(original);
            })
            .catch((reason) => {
                if (!controller.signal.aborted) setError(canvasVideoEditorReadError(reason));
            });
        return () => controller.abort();
    }, [mediaId, nodeId, open, projectId, initialDraft]);

    const setPosition = useCallback((at: number) => {
        currentRef.current = at;
        setCurrentTime(at);
    }, []);
    const seek = useCallback(
        (at: number) => {
            const video = videoRef.current;
            if (!video) return;
            hoverRef.current = false;
            const output = Math.max(0, Math.min(at, total));
            setPosition(output);
            const source = canvasVideoTimelineSourceSeconds(segments, output);
            seekingRef.current = Math.abs(video.currentTime - source) > 0.001;
            video.currentTime = source;
        },
        [segments, total, setPosition],
    );
    const previewTime = useCallback(
        (at: number | null) => {
            const video = videoRef.current;
            if (!video || playingRef.current) return;
            if (at === null) {
                if (!hoverRef.current) return;
                hoverRef.current = false;
                video.currentTime = canvasVideoTimelineSourceSeconds(segments, currentRef.current);
            } else {
                hoverRef.current = true;
                video.currentTime = canvasVideoTimelineSourceSeconds(segments, Math.max(0, Math.min(at, total)));
            }
        },
        [segments, total],
    );
    const pause = () => {
        playingRef.current = false;
        videoRef.current?.pause();
        audioRef.current?.pause();
        setPlaying(false);
    };
    const togglePlayback = useCallback(async () => {
        const video = videoRef.current;
        if (!video || !info || total <= 0) return;
        if (playingRef.current) {
            playingRef.current = false;
            setPlaying(false);
            video.pause();
            audioRef.current?.pause();
            return;
        }
        hoverRef.current = false;
        video.currentTime = canvasVideoTimelineSourceSeconds(segments, currentRef.current >= total - 0.02 ? 0 : currentRef.current);
        if (currentRef.current >= total - 0.02) setPosition(0);
        playingRef.current = true;
        try {
            await video.play();
        } catch {
            playingRef.current = false;
            setError("预览暂时无法播放，请稍后重试");
        }
    }, [info, segments, total, setPosition]);

    const syncPlayback = useCallback(() => {
        const video = videoRef.current;
        if (!video || hoverRef.current || seekingRef.current || !playingRef.current) return;
        const mapped = canvasVideoTimelineOutputSeconds(segments, video.currentTime);
        // Browser timeupdate is sparse; jump removed source ranges at the next frame.
        const next = segments.find((part) => video.currentTime < part.end - 0.015);
        if (!next) {
            video.pause();
            setPosition(total);
            return;
        }
        if (video.currentTime < next.start) {
            video.currentTime = next.start;
            return;
        }
        if (mapped !== null) setPosition(mapped);
    }, [segments, total, setPosition]);
    useEffect(() => {
        if (!playing) return;
        let frame = 0;
        const tick = () => {
            syncPlayback();
            frame = requestAnimationFrame(tick);
        };
        frame = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(frame);
    }, [playing, syncPlayback]);

    const applyDraft = (next: Draft, at = currentRef.current) => {
        pause();
        hoverRef.current = false;
        setDraft(next);
        const position = Math.min(at, canvasVideoTimelineTotalSeconds(next.segments));
        setPosition(position);
        if (videoRef.current) videoRef.current.currentTime = canvasVideoTimelineSourceSeconds(next.segments, position);
    };
    const edit = (next: Draft, at = currentRef.current) => {
        if (JSON.stringify(next) === JSON.stringify(draft)) return;
        history.current.past.push(draft);
        history.current.future = [];
        applyDraft(next, at);
    };
    const undo = (redo = false) => {
        const from = redo ? history.current.future : history.current.past;
        const to = redo ? history.current.past : history.current.future;
        const next = from.pop();
        if (!next) return;
        to.push(draft);
        applyDraft(next);
    };

    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            if (!open || shortcutsOpen || event.isComposing || event.altKey || (event.target instanceof Element && event.target.closest("input,textarea,select,[contenteditable='true']"))) return;
            const key = event.key.toLowerCase();
            const command = event.ctrlKey || event.metaKey;
            if (command && key !== "z" && key !== "y") return;
            if (!command && event.code !== "Space" && !["escape", "arrowleft", "arrowright"].includes(key)) return;
            event.preventDefault();
            event.stopPropagation();
            event.stopImmediatePropagation();
            if (command) undo(event.shiftKey || key === "y");
            else if (key === "escape") {
                if (!busy) onClose();
            } else if (key.startsWith("arrow")) {
                pause();
                seek(currentRef.current + ((key === "arrowright" ? 1 : -1) * (event.shiftKey ? 10 : 1)) / 30);
            } else if (!event.repeat) void togglePlayback();
        };
        window.addEventListener("keydown", onKey, true);
        return () => window.removeEventListener("keydown", onKey, true);
    });

    // Independent sound uses the SAME 480p resource. Only one decoder is added,
    // and only while the user actually separates sound.
    useEffect(() => {
        if (!detached) return;
        const sound = audioRef.current;
        if (!sound) return;
        let frame = 0;
        let rejected = false;
        const tick = () => {
            const video = videoRef.current;
            const at = video && !hoverRef.current ? canvasVideoTimelineOutputSeconds(segments, video.currentTime) : null;
            const source = at === null ? null : canvasVideoAudioAt(audio, at);
            if (!video || video.paused || source === null) sound.pause();
            else if (!rejected) {
                if (Math.abs(sound.currentTime - source) > 0.1) sound.currentTime = source;
                if (sound.paused)
                    void sound.play().catch(() => {
                        rejected = true;
                        setError("音频预览未能播放，请重新点击播放");
                    });
            }
            if (playing) frame = requestAnimationFrame(tick);
        };
        tick();
        return () => {
            cancelAnimationFrame(frame);
            sound.pause();
        };
    }, [audio, detached, playing, segments]);

    const exportFrame = async () => {
        const video = videoRef.current;
        if (!video || !info || frameRequest.current) return;
        if (video.seeking) { setError("请等待当前帧定位完成后再提取"); return; }
        const seconds = video.currentTime;
        pause();
        const controller = new AbortController();
        frameRequest.current = controller;
        setExtracting(true);
        setError(undefined);
        setFrameStatus(undefined);
        try {
            await onCaptureFrame(seconds, info.mediaId, controller.signal);
            if (!controller.signal.aborted) setFrameStatus("清晰帧已加入画布，并连接到当前视频");
        } catch (reason) {
            if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "视频帧提取失败");
        } finally {
            if (frameRequest.current === controller) frameRequest.current = null;
            if (!controller.signal.aborted) setExtracting(false);
        }
    };
    const save = async () => {
        if (!info || busy || total <= 0) return;
        pause();
        setBusy(true);
        setError(undefined);
        try {
            await onApply({
                segments: segments.map(({ start, end }) => ({ start, end })),
                includeAudio: info.hasAudio && (!detached || audio.length > 0),
                ...(detached ? { audioSegments: audio.map(({ start, end, offset }) => ({ start, end, offset })) } : {}),
            }, info.mediaId);
        } catch (reason) {
            setError(reason instanceof Error ? reason.message : "剪辑提交失败");
            setBusy(false);
        }
    };
    if (!open) return null;
    return (
        <div
            data-canvas-shortcuts-ignore
            data-canvas-video-editor-dialog
            className="fixed inset-0 flex items-center justify-center bg-black/60 p-3 sm:p-6"
            style={
                {
                    zIndex: APP_LAYERS.modal,
                    "--background": theme.node.panel,
                    "--card": theme.node.panel,
                    "--foreground": theme.node.text,
                    "--muted": theme.node.fill,
                    "--muted-foreground": theme.node.muted,
                    "--border": theme.node.stroke,
                    "--primary": theme.toolbar.accent,
                    "--primary-foreground": theme.node.panel,
                    "--accent": theme.toolbar.itemHover,
                    "--popover": theme.node.panel,
                    "--popover-foreground": theme.node.text,
                } as React.CSSProperties
            }
            onPointerDown={(e) => e.stopPropagation()}
            onWheel={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
        >
            <section role="dialog" aria-modal="true" aria-label={`剪辑 ${title}`} className="flex max-h-[94dvh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-border bg-card text-foreground shadow-2xl">
                <header className="flex shrink-0 items-center gap-3 border-b border-border px-5 py-4">
                    <div className="min-w-0">
                        <h2 className="text-base font-semibold">视频剪辑</h2>
                        <p className="mt-1 truncate text-xs text-muted-foreground">{title} · 480p 流畅预览 / 原尺寸保存</p>
                    </div>
                    <div className="ml-auto flex shrink-0 items-center gap-1">
                        {canRestoreOriginal ? (
                            <button
                                type="button"
                                className={CONTROL}
                                disabled={busy}
                                onClick={() => {
                                    setBusy(true);
                                    void onRestoreOriginal().catch((reason) => {
                                        setError(reason instanceof Error ? reason.message : "恢复失败");
                                        setBusy(false);
                                    });
                                }}
                            >
                                <RotateCcw className="size-4" />
                                恢复原视频
                            </button>
                        ) : null}
                        <button type="button" className={CONTROL} aria-label="剪辑快捷键" onClick={() => setShortcutsOpen(true)}>
                            <Keyboard className="size-4" />
                        </button>
                        <button type="button" className={CONTROL} aria-label="关闭剪辑" disabled={busy} onClick={onClose}>
                            <X className="size-5" />
                        </button>
                    </div>
                </header>
                <main className="video-editor-scroll min-h-0 overflow-y-auto p-4 sm:p-5">
                    <div className="relative flex h-[min(43dvh,420px)] min-h-40 items-center justify-center overflow-hidden rounded-xl bg-black">
                        <video
                            ref={videoRef}
                            src={previewUrl}
                            preload="auto"
                            playsInline
                            className="h-full w-full object-contain"
                            muted={!info?.hasAudio || detached}
                            onError={() => setError("480p 预览暂时不可用，请稍后重新打开")}
                            onSeeked={() => {
                                seekingRef.current = false;
                            }}
                            onPlay={() => {
                                playingRef.current = true;
                                setPlaying(true);
                            }}
                            onPause={() => {
                                playingRef.current = false;
                                setPlaying(false);
                                audioRef.current?.pause();
                            }}
                            onEnded={() => {
                                playingRef.current = false;
                                setPlaying(false);
                                setPosition(total);
                            }}
                        />
                        {!ready ? (
                            <span className="absolute inline-flex items-center gap-2 text-xs text-white">
                                <Loader2 className="size-4 animate-spin" />
                                {previewUrl ? "正在读取 480p 预览…" : "正在准备 480p 预览…"}
                            </span>
                        ) : null}
                    </div>
                    {detached ? <video ref={audioRef} src={previewUrl} preload="auto" className="hidden" /> : null}
                    <div className="my-3 flex flex-wrap items-center gap-2">
                        <button
                            type="button"
                            aria-label={playing ? "暂停" : "播放"}
                            disabled={!info || !ready || total <= 0}
                            className="grid size-9 place-items-center rounded-full disabled:opacity-40"
                            style={{ background: theme.toolbar.accent, color: theme.node.panel }}
                            onClick={() => void togglePlayback()}
                        >
                            {playing ? <Pause className="size-4 fill-current" /> : <Play className="size-4 fill-current" />}
                        </button>
                        <span className="text-xs tabular-nums text-muted-foreground">
                            {formatTime(currentTime)} / {formatTime(total)}
                        </span>
                        <span className="ml-auto flex flex-wrap items-center">
                            <button type="button" className={CONTROL} aria-label="撤销剪辑" disabled={!history.current.past.length} onClick={() => undo()}>
                                <Undo2 className="size-4" />
                            </button>
                            <button type="button" className={CONTROL} aria-label="重做剪辑" disabled={!history.current.future.length} onClick={() => undo(true)}>
                                <Redo2 className="size-4" />
                            </button>
                            <button type="button" className={CONTROL} disabled={!ready || !info || extracting} onClick={() => void exportFrame()}>
                                <ImagePlus className="size-4" />
                                {extracting ? "正在提取原视频帧…" : "当前帧加入画布"}
                            </button>
                            <button type="button" className={CONTROL} disabled={!info || !hasChanges} onClick={() => info && edit({ segments: createCanvasVideoTimelineSegments(info.durationSeconds), audio: [], detached: false }, 0)}>
                                <RotateCcw className="size-4" />
                                重置剪辑
                            </button>
                        </span>
                    </div>
                    {info ? (
                        <CanvasVideoEditorTimeline
                            durationSeconds={info.durationSeconds}
                            storyboard={{ url: info.storyboard.path, frameCount: info.storyboard.frameCount, columns: info.storyboard.columns, rows: info.storyboard.rows, cellWidth: info.storyboard.cellWidth, cellHeight: info.storyboard.cellHeight }}
                            currentTime={currentTime}
                            playing={playing}
                            shortcutsEnabled={!shortcutsOpen}
                            segments={segments}
                            audioAvailable={info.hasAudio}
                            audioDetached={detached}
                            audioSegments={audio}
                            onSeek={seek}
                            onPreviewTimeChange={previewTime}
                            onSegmentsChange={(next) => edit({ ...draft, segments: next })}
                            onDetachAudio={() => edit({ ...draft, detached: true, audio: detachCanvasVideoAudio(segments) })}
                            onAudioSegmentsChange={(next) => edit({ ...draft, audio: next })}
                        />
                    ) : error || preparationError ? null : (
                        <p role="status" className="text-xs text-muted-foreground">
                            预览优先显示，正在准备剪辑信息…
                        </p>
                    )}
                    {frameStatus && <p role="status" className="mt-3 text-xs text-muted-foreground">{frameStatus}</p>}
                    {error || preparationError ? (
                        <p role="alert" className="mt-3 text-sm text-destructive">
                            {error || preparationError}
                        </p>
                    ) : null}
                    <p className="mt-3 text-[11px] text-muted-foreground">实线：播放位置 · 虚线：暂停时悬停预览 · 点击片段选中，拖动两端裁剪 · Ctrl+B 分割 · 空白不计入成片</p>
                </main>
                <footer className="flex shrink-0 items-center justify-end gap-3 border-t border-border px-5 py-3">
                    <button type="button" className={CONTROL} disabled={busy} onClick={onClose}>
                        取消
                    </button>
                    <button
                        type="button"
                        disabled={!info || !hasChanges || busy || total <= 0}
                        className="inline-flex h-9 items-center gap-2 rounded-lg px-5 text-sm font-medium disabled:opacity-40"
                        style={{ background: theme.toolbar.accent, color: theme.node.panel }}
                        onClick={() => void save()}
                    >
                        {busy ? <Loader2 className="size-4 animate-spin" /> : null}保存剪辑
                    </button>
                </footer>
            </section>
            <CanvasShortcutsDialog open={shortcutsOpen} scope="video-editor" onClose={() => setShortcutsOpen(false)} />
        </div>
    );
}
function formatTime(seconds: number) {
    const safe = Math.max(0, seconds);
    return `${Math.floor(safe / 60)}:${(safe % 60).toFixed(1).padStart(4, "0")}`;
}
