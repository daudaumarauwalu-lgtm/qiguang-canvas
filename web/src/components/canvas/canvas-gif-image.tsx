import { useEffect, useRef, useState } from 'react';
import { Play, Pause } from 'lucide-react';
import type { CanvasNodeData } from '@/types/canvas';
import { canvasThemes } from '@/lib/canvas-theme';
import { useThemeStore } from '@/stores/use-theme-store';
import { useCanvasOriginalNode } from './use-canvas-original-url';
import { pauseOtherCanvasMedia } from './canvas-preview-policy';

type Props = {
    node: CanvasNodeData;
    cover?: string;
    scope: string;
    suspended?: boolean;
    mode?: 'hover' | 'controls';
    onStatus?: (status: 'ready' | 'loading' | 'error', dimensions?: { width: number; height: number }) => void;
    onPreviewReady?: () => void;
};

// Hover previews own an original lease only while playing. Details retain one
// lease and draw a still cover, because a GIF <img> has no native pause method.
export function CanvasGifImage({ node, cover, scope, suspended, mode = 'hover', onStatus, onPreviewReady }: Props) {
    const [playing, setPlaying] = useState(false);
    const [loaded, setLoaded] = useState('');
    const [decodeError, setDecodeError] = useState(false);
    const [touchMode, setTouchMode] = useState(false);
    const [stillSource, setStillSource] = useState('');
    const host = useRef<HTMLDivElement>(null);
    const still = useRef<HTMLCanvasElement>(null);
    const status = useRef(onStatus);
    status.current = onStatus;
    const previewReady = useRef(onPreviewReady);
    previewReady.current = onPreviewReady;
    const active = playing && !suspended;
    const original = useCanvasOriginalNode(active || mode === 'controls' ? node : null, scope);
    const source = original.node?.metadata?.content || '';
    const detailSource = mode === 'controls' ? source : '';
    const stillInput = detailSource || cover;
    const theme = canvasThemes[useThemeStore(state => state.theme)];
    useEffect(() => {
        const element = host.current;
        const pause = () => setPlaying(false);
        const visibility = () => { if (document.hidden) pause(); };
        element?.addEventListener('canvas-media-pause', pause);
        document.addEventListener('visibilitychange', visibility);
        return () => { element?.removeEventListener('canvas-media-pause', pause); document.removeEventListener('visibilitychange', visibility); };
    }, []);
    useEffect(() => { if (suspended) setPlaying(false); }, [suspended]);
    useEffect(() => {
        if (mode === 'controls') status.current?.(original.error ? 'error' : 'loading');
        if (!stillInput) return;
        let cancelled = false;
        const image = new Image();
        image.onload = () => {
            const canvas = still.current;
            if (cancelled || !canvas) return;
            canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
            const context = canvas.getContext('2d');
            if (!context) { if (detailSource) { setDecodeError(true); status.current?.('error'); } return; }
            context.drawImage(image, 0, 0);
            setStillSource(stillInput);
            if (detailSource) status.current?.('ready', { width: canvas.width, height: canvas.height });
            else previewReady.current?.();
            image.removeAttribute('src');
        };
        image.onerror = () => { if (!cancelled && detailSource) { setDecodeError(true); status.current?.('error'); } };
        image.src = stillInput;
        return () => { cancelled = true; image.onload = null; image.onerror = null; image.removeAttribute('src'); };
    }, [stillInput, detailSource, mode, original.error]);
    const failed = original.error || decodeError;
    const play = () => {
        if (suspended || document.hidden) return;
        pauseOtherCanvasMedia(); setDecodeError(false); setLoaded('');
        if (failed) original.retry();
        setPlaying(true);
    };
    const label = failed ? '重试 GIF' : active ? '停止 GIF' : '播放 GIF';
    return <div ref={host} data-canvas-gif data-gif-playing={active && !failed} data-gif-mode={mode} className="relative size-full overflow-hidden rounded-lg"
        onPointerEnter={event => { if (mode === 'hover' && event.pointerType !== 'touch' && event.buttons === 0) play(); }}
        onPointerLeave={() => { if (mode === 'hover') setPlaying(false); }}
        onPointerDown={event => { if (event.pointerType === 'touch') setTouchMode(true); }}>
        <canvas ref={still} role="img" aria-label={node.title} className="pointer-events-none absolute inset-0 size-full object-contain" style={{ opacity: stillSource === stillInput && stillInput ? 1 : 0 }} />
        {active && source && !failed && <img data-gif-animation src={source} alt={node.title} draggable={false} onLoad={() => setLoaded(source)} onError={() => { setDecodeError(true); status.current?.('error'); }} className="pointer-events-none absolute inset-0 size-full object-contain" style={{ opacity: loaded === source ? 1 : 0 }} />}
        <button type="button" data-canvas-media-control aria-label={label} title={label} disabled={suspended} className={`absolute bottom-2 flex items-center gap-1 rounded px-2 py-1 text-xs ${mode === 'controls' ? 'left-2' : 'right-2'} ${mode === 'hover' && !touchMode && !failed ? 'opacity-0 pointer-events-none focus-visible:opacity-100 focus-visible:pointer-events-auto' : ''}`} style={{ background: theme.toolbar.panel, color: theme.node.text }} onMouseDown={e => e.stopPropagation()} onPointerDown={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()} onClick={e => {
            e.stopPropagation();
            if (active && !failed) { setPlaying(false); return; }
            play();
        }}>{active && !failed ? <Pause size={mode === 'controls' ? 20 : 14} /> : <Play size={mode === 'controls' ? 20 : 14} />}{failed ? '重试' : active && (!source || loaded !== source) ? '读取中' : mode === 'hover' ? 'GIF' : null}</button>
        {mode === 'hover' && !touchMode && !failed && <span aria-hidden className="pointer-events-none absolute bottom-2 right-2 rounded px-2 py-1 text-xs" style={{ background: theme.toolbar.panel, color: theme.node.text }}>GIF</span>}
    </div>;
}
