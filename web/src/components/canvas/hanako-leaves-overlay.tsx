import { APP_LAYERS } from "@/lib/app-layers";
import { useEffect, useRef } from "react";

type Props = {
    enabled: boolean;
    layer: "below" | "above";
};

export function HanakoLeavesOverlay({ enabled, layer }: Props) {
    const videoRef = useRef<HTMLVideoElement>(null);

    useEffect(() => {
        const video = videoRef.current;
        if (!enabled || !video) return;
        const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
        const syncPlayback = () => {
            if (!video) return;
            if (document.visibilityState === "hidden" || reducedMotion.matches) {
                video.pause();
                return;
            }
            void video.play().catch(() => undefined);
        };
        syncPlayback();
        document.addEventListener("visibilitychange", syncPlayback);
        reducedMotion.addEventListener("change", syncPlayback);
        return () => {
            document.removeEventListener("visibilitychange", syncPlayback);
            reducedMotion.removeEventListener("change", syncPlayback);
            video.pause();
        };
    }, [enabled, layer]);

    if (!enabled) return null;

    return (
        <div className={`hanako-leaves-overlay is-${layer}-nodes`} style={{ zIndex: layer === "below" ? APP_LAYERS.decorationBelow : APP_LAYERS.decorationAbove }} aria-hidden="true">
            <video ref={videoRef} data-hanako-leaves-video autoPlay loop muted playsInline preload="metadata">
                <source src="/assets/skins/hanako/warm-paper/leaves-overlay-clean.mp4" type="video/mp4" />
            </video>
        </div>
    );
}
