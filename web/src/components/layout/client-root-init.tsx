import type { ReactNode } from "react";
import { useEffect } from "react";

import { useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { useAssetStore } from "@/stores/use-asset-store";
import { initializeGenerationHistory, scheduleGenerationRetention } from "@/services/generation-history-runtime";
import { setMediaPreviewAccount } from "@/services/media-preview-cache";
import { setCanvasOriginalAccount } from "@/services/canvas-original-read";

export function ClientRootInit({ children }: { children: ReactNode }) {
    const canvasHydrated = useCanvasStore((state) => state.hydrated);
    const assetsHydrated = useAssetStore((state) => state.hydrated);

    useEffect(() => {
        setMediaPreviewAccount("local");
        setCanvasOriginalAccount("local");
    }, []);

    useEffect(() => {
        window.addEventListener("focus", scheduleGenerationRetention);
        return () => window.removeEventListener("focus", scheduleGenerationRetention);
    }, []);

    useEffect(() => {
        void initializeGenerationHistory(canvasHydrated, assetsHydrated).catch((error) =>
            console.error("Generation history initialization failed", error),
        );
    }, [assetsHydrated, canvasHydrated]);

    return <>{children}</>;
}
