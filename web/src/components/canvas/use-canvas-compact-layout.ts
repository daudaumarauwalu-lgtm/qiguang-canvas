import { useCanvasLayout } from "./canvas-layout-context";

export function useCanvasCompactLayout() {
    return useCanvasLayout().compact;
}
