import { forwardRef, memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef } from "react";
import { canvasThemes } from "@/lib/canvas-theme";
import { CANVAS_SCALE_MAX } from "@/lib/canvas/canvas-viewport";
import { APP_LAYERS } from "@/lib/app-layers";
import { useThemeStore } from "@/stores/use-theme-store";
import "./canvas-zoom-ruler.css";

export type CanvasZoomRulerHandle = { show: () => void };
type Props = { scale: number; minScale: number; compact: boolean };

const ticks = Array.from({ length: 61 }, (_, index) => index);
const percent = (scale: number) => `${Number((scale * 100).toFixed(1))}%`;

// Display only: consumes the real viewport scale and never drives the camera.
// Its short-lived visibility stays local, so fading does not rerender nodes.
export const CanvasZoomRuler = memo(forwardRef<CanvasZoomRulerHandle, Props>(function CanvasZoomRuler({ scale, minScale, compact }, ref) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const root = useRef<HTMLDivElement>(null);
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const previousScale = useRef(scale);
    const show = useCallback(() => {
        if (root.current) root.current.dataset.visible = "true";
        if (timer.current !== null) clearTimeout(timer.current);
        // Reference clip: brief hold after input, then the whole ruler fades.
        timer.current = setTimeout(() => { if (root.current) root.current.dataset.visible = "false"; }, 450);
    }, []);
    useImperativeHandle(ref, () => ({ show }), [show]);
    useLayoutEffect(() => {
        if (previousScale.current !== scale) show();
        previousScale.current = scale;
    }, [scale, show]);
    useEffect(() => () => { if (timer.current !== null) clearTimeout(timer.current); }, []);
    // Reserve the left 28% for the colored, unavailable range. Log mapping
    // gives useful pointer travel to small zoom values as in the reference.
    const position = 28 + 72 * Math.max(0, Math.min(1, Math.log(scale / minScale) / Math.log(CANVAS_SCALE_MAX / minScale)));
    const atMin = scale <= minScale + 0.00001;
    const marks = useMemo(() => (<svg width="100%" height="20" viewBox="0 0 360 20" preserveAspectRatio="none" className="canvas-zoom-ruler__ticks">
                <path d="M0 19 H360" stroke={theme.node.faint} strokeWidth="0.7" />
                <path d="M0 19 H100.8" stroke={theme.ruler.limit} strokeWidth="1" />
                {ticks.map((index) => compact && index % 2 ? null : <path key={index} d={`M${index * 6} 19 v-${index % 5 === 0 ? 12 : index % 2 === 0 ? 8 : 5}`}
                    stroke={index * 6 < 100.8 ? theme.ruler.limit : theme.node.faint} strokeWidth="0.8" />)}
            </svg>), [theme, compact]);
    return <div ref={root} data-canvas-zoom-ruler data-visible="false" data-compact={compact} data-min-scale={minScale} data-scale={scale}
        aria-hidden="true" className="canvas-zoom-ruler" style={{ zIndex: APP_LAYERS.chrome, color: theme.node.muted }}>
        <div className="canvas-zoom-ruler__track">
            {marks}
            <div className="canvas-zoom-ruler__limit" data-at-limit={atMin} style={{ color: theme.ruler.limit }}>
                <span>极简 {percent(minScale)}</span><i />
            </div>
            <div className="canvas-zoom-ruler__pointer" style={{ left: `${position}%`, color: atMin ? theme.ruler.limit : theme.ruler.pointer }}>
                <span style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}>{percent(scale)}</span><i />
            </div>
        </div>
    </div>;
}));
