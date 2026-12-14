import { Button, Popover } from "antd";
import { Volume2, VolumeX } from "lucide-react";
import { useEffect, useState } from "react";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import { useCanvasPreferencesStore } from "@/stores/canvas/use-canvas-preferences-store";
import sliderStyles from "./canvas-slider-panel.module.css";

export function CanvasVolumeControl({ touch }: { touch: boolean }) {
    const [open, setOpen] = useState(false);
    const theme = canvasThemes[useThemeStore(state => state.theme)];
    const volume = useCanvasPreferencesStore(state => state.mediaVolume);
    const setVolume = useCanvasPreferencesStore(state => state.setMediaVolume);
    const [panel, setPanel] = useState<HTMLDivElement | null>(null);
    const [trigger, setTrigger] = useState<HTMLSpanElement | null>(null);
    useEffect(() => {
        if (!open) return;
        const wheel = (event: WheelEvent) => {
            event.preventDefault(); event.stopPropagation();
            if (event.deltaY) setVolume(Math.round((useCanvasPreferencesStore.getState().mediaVolume + (event.deltaY < 0 ? 0.05 : -0.05)) * 100) / 100);
        };
        panel?.addEventListener("wheel", wheel, { passive: false });
        trigger?.addEventListener("wheel", wheel, { passive: false });
        return () => { panel?.removeEventListener("wheel", wheel); trigger?.removeEventListener("wheel", wheel); };
    }, [open, panel, trigger, setVolume]);
    return <Popover trigger="click" placement="top" arrow={false} open={open} onOpenChange={setOpen} styles={{ container: { background: theme.toolbar.panel, color: theme.toolbar.item } }} content={
        <div ref={setPanel} data-canvas-no-zoom data-canvas-volume-popover className={touch ? "flex w-16 flex-col items-center gap-3 py-2" : sliderStyles.panel} onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()}>
            <span className="text-xs">音量</span>
            <input aria-label="画布播放音量" type="range" min={0} max={100} step={1} value={Math.round(volume * 100)} onChange={event => setVolume(Number(event.target.value) / 100)} className={touch ? "h-32 w-5" : "h-28 w-5"} style={{ writingMode: "vertical-lr", direction: "rtl", accentColor: theme.node.activeStroke }} />
            <span className="text-xs tabular-nums">{Math.round(volume * 100)}%</span>
        </div>
    }><span ref={setTrigger}><Button type="text" className="!h-8 !w-8 !min-w-8 !p-0" style={{ color: theme.toolbar.item }} icon={volume === 0 ? <VolumeX className="size-4" /> : <Volume2 className="size-4" />} aria-label="画布音量" title="画布音量" /></span></Popover>;
}
