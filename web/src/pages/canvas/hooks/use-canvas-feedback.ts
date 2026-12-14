import { useCallback, useEffect, useRef } from "react";
import type { CanvasNodeData } from "@/types/canvas";
import { createCanvasSoundPlayer, generationFeedback, type CanvasFeedback } from "@/lib/canvas/canvas-feedback";
import { useCanvasPreferencesStore } from "@/stores/canvas/use-canvas-preferences-store";

export function useCanvasFeedback(projectId: string, nodes: CanvasNodeData[]) {
    const player = useRef<ReturnType<typeof createCanvasSoundPlayer> | null>(null);
    const previous = useRef({ projectId, nodes });
    useEffect(() => {
        const sound = createCanvasSoundPlayer(useCanvasPreferencesStore.getState);
        player.current = sound;
        document.addEventListener("pointerdown", sound.unlock, true);
        document.addEventListener("keydown", sound.unlock, true);
        return () => {
            document.removeEventListener("pointerdown", sound.unlock, true);
            document.removeEventListener("keydown", sound.unlock, true);
            sound.dispose(); player.current = null;
        };
    }, []);
    useEffect(() => {
        const feedback = previous.current.projectId === projectId ? generationFeedback(previous.current.nodes, nodes) : null;
        previous.current = { projectId, nodes };
        if (feedback) player.current?.play(feedback);
    }, [projectId, nodes]);
    return useCallback((kind: CanvasFeedback) => player.current?.play(kind), []);
}
