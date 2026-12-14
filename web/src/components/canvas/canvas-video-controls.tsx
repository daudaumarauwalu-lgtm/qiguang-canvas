import { useEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { Expand, Maximize, Minimize, Pause, Play, Volume1, Volume2, VolumeX } from "lucide-react";
import styles from "./canvas-video-controls.module.css";

type Props = {
    videoRef: RefObject<HTMLVideoElement | null>;
    frameRef: RefObject<HTMLDivElement | null>;
    variant?: "node" | "preview";
    touch?: boolean;
    onExpand?: () => void;
};
const clock = (seconds: number) => {
    const whole = Math.max(0, Math.floor(seconds));
    const hours = Math.floor(whole / 3600);
    return `${hours ? `${hours}:` : ""}${String(Math.floor(whole / 60) % 60).padStart(2, "0")}:${String(whole % 60).padStart(2, "0")}`;
};

// Media events update only this control layer. The existing video remains the
// playback authority; seeking and volume never enter canvas history or saves.
export function CanvasVideoControls({ videoRef, frameRef, variant = "node", touch = false, onExpand }: Props) {
    const [media, setMedia] = useState({ paused: true, muted: true, volume: 1, time: 0, duration: 0 });
    const [visible, setVisible] = useState(true);
    const [interacting, setInteracting] = useState(false);
    const [fullscreen, setFullscreen] = useState(false);
    const [error, setError] = useState("");
    const lastVolume = useRef(1);
    const alive = useRef(false);
    const playAttempt = useRef(0);
    const expanded = variant === "preview" || fullscreen;

    useEffect(() => {
        const video = videoRef.current;
        if (!video) return;
        alive.current = true;
        const read = () => {
            if (video.volume > 0) lastVolume.current = video.volume;
            setMedia({ paused: video.paused, muted: video.muted || video.volume === 0, volume: video.volume,
                time: Number.isFinite(video.currentTime) ? video.currentTime : 0, duration: Number.isFinite(video.duration) ? video.duration : 0 });
        };
        const playing = () => setError("");
        const events = ["loadedmetadata", "durationchange", "timeupdate", "play", "pause", "ended", "volumechange", "emptied"];
        events.forEach(event => video.addEventListener(event, read));
        video.addEventListener("playing", playing);
        read();
        return () => {
            alive.current = false;
            ++playAttempt.current;
            events.forEach(event => video.removeEventListener(event, read));
            video.removeEventListener("playing", playing);
        };
    }, [videoRef]);
    useEffect(() => {
        const change = () => setFullscreen(document.fullscreenElement === frameRef.current);
        const release = () => setInteracting(false);
        document.addEventListener("fullscreenchange", change);
        document.addEventListener("pointerup", release);
        document.addEventListener("pointercancel", release);
        window.addEventListener("blur", release);
        return () => {
            document.removeEventListener("fullscreenchange", change);
            document.removeEventListener("pointerup", release);
            document.removeEventListener("pointercancel", release);
            window.removeEventListener("blur", release);
        };
    }, [frameRef]);
    useEffect(() => {
        if (!touch || !visible || media.paused || interacting || error) return;
        const timer = window.setTimeout(() => setVisible(false), 2500);
        return () => window.clearTimeout(timer);
    }, [touch, visible, media.paused, interacting, error]);
    const togglePlay = () => {
        const video = videoRef.current;
        if (!video) return;
        const attempt = ++playAttempt.current;
        setError("");
        if (!video.paused) { video.pause(); return; }
        void video.play().catch((reason: unknown) => {
            if (alive.current && playAttempt.current === attempt && video.isConnected && video.paused && !(reason instanceof DOMException && reason.name === "AbortError")) {
                setError("暂时无法播放，请再点播放重试");
            }
        });
    };
    const toggleMuted = () => {
        const video = videoRef.current;
        if (!video) return;
        if (video.muted || video.volume === 0) {
            if (video.volume === 0) video.volume = lastVolume.current;
            video.muted = false;
        } else video.muted = true;
    };
    const toggleFullscreen = async () => {
        const frame = frameRef.current;
        const video = videoRef.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
        if (!frame || !video) return;
        setError("");
        try {
            if (document.fullscreenElement === frame) await document.exitFullscreen();
            else if (frame.requestFullscreen) await frame.requestFullscreen();
            else if (video.webkitEnterFullscreen) video.webkitEnterFullscreen();
            else setError("当前浏览器暂不支持视频全屏");
        } catch { if (alive.current) setError("未能进入或退出全屏，请重试"); }
    };
    const expand = () => { if (!expanded && onExpand) onExpand(); else void toggleFullscreen(); };
    const shown = !touch || visible || media.paused || Boolean(error);
    const volume = media.muted ? 0 : Math.round(media.volume * 100);
    const sound = <button type="button" aria-label={media.muted ? "开启视频声音" : "关闭视频声音"} aria-pressed={media.muted} className={styles.button} onClick={toggleMuted}>
        {media.muted ? <VolumeX /> : media.volume < .5 ? <Volume1 /> : <Volume2 />}
    </button>;
    return <div data-canvas-video-controls={expanded ? "preview" : "node"} data-canvas-touch-video-controls={touch || undefined} data-canvas-media-control data-canvas-no-zoom
        className={`${styles.controls} ${expanded ? styles.preview : styles.node}`} data-shown={shown} data-interacting={interacting}
        onPointerDown={event => { event.stopPropagation(); setInteracting(true); }}
        onMouseDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
        {touch ? <button type="button" aria-label={shown ? "隐藏视频控件" : "显示视频控件"} className={styles.reveal} onClick={() => setVisible(value => !value)} onDoubleClick={expand} /> : null}
        <div className={styles.layer}>
            {!expanded ? <div className={styles.topSound}>{sound}</div> : null}
            <div className={styles.shade} />
            <div data-video-control-bar className={styles.bar}>
                <button type="button" aria-label={media.paused ? "播放视频" : "暂停视频"} className={`${styles.button} ${styles.play}`} onClick={togglePlay}>
                    {media.paused ? <Play fill="currentColor" /> : <Pause fill="currentColor" />}
                </button>
                {!expanded ? <span className={styles.time}>{media.time.toFixed(1)}s</span> : null}
                <input aria-label="视频播放进度" type="range" min="0" max={media.duration || 1} step="0.01" value={Math.min(media.time, media.duration)} disabled={!media.duration}
                    className={styles.seek} style={{ "--progress": `${media.duration ? Math.min(100, media.time / media.duration * 100) : 0}%` } as CSSProperties}
                    onInput={event => {
                        const video = videoRef.current;
                        if (video && media.duration) {
                            video.currentTime = Number(event.currentTarget.value);
                            setMedia(current => ({ ...current, time: video.currentTime }));
                        }
                    }} />
                <span className={styles.time}>{expanded ? `${clock(media.time)} / ${clock(media.duration)}` : `${media.duration.toFixed(1)}s`}</span>
                {expanded ? <div className={styles.volume}>
                    <div className={styles.volumePanel} aria-label="音量控制">
                        <output className={styles.volumeValue}>{volume}</output>
                        <input aria-label="视频音量" aria-valuetext={`${volume}%`} type="range" min="0" max="100" step="1" value={volume} className={styles.volumeSlider}
                            style={{ "--volume": `${volume}%` } as CSSProperties} onInput={event => {
                                const video = videoRef.current;
                                if (!video) return;
                                video.volume = Number(event.currentTarget.value) / 100;
                                video.muted = video.volume === 0;
                            }} />
                    </div>
                    {sound}
                </div> : null}
                <button type="button" aria-label={!expanded && onExpand ? "放大视频预览" : fullscreen ? "退出视频全屏" : "视频全屏"} className={styles.button} onClick={expand}>
                    {!expanded && onExpand ? <Expand /> : fullscreen ? <Minimize /> : <Maximize />}
                </button>
            </div>
        </div>
        {error ? <span role="status" className={styles.error}>{error}</span> : null}
    </div>;
}
