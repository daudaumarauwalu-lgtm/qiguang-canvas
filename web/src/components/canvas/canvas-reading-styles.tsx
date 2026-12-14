import { useCanvasPreferencesStore } from "@/stores/canvas/use-canvas-preferences-store";

// Keep the preference subscription here, out of the page and node components.
// Text previews are portalled, so give them the same scoped variables.
export function CanvasReadingStyles() {
    const prompt = useCanvasPreferencesStore(state => state.promptFontSize);
    const body = useCanvasPreferencesStore(state => state.bodyFontSize);
    return <style>{`.hanako-canvas-host, [data-canvas-reference-text-preview] {
        --canvas-prompt-font-size: ${prompt}px;
        --canvas-body-font-size: ${body}px;
        --canvas-body-font-scale: ${body / 14};
    }`}</style>;
}
