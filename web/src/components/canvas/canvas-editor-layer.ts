import { createContext } from "react";

// InfiniteCanvas owns this world-coordinate host. Portals preserve the node's
// React context/events while escaping its lower DOM stacking context.
export const CanvasEditorLayerContext = createContext<HTMLDivElement | null>(null);

// Prompt panels use a sibling screen-space layer. They still stay in the same
// React tree as their node, while their pixels and input controls do not grow
// or shrink with the canvas camera.
type PromptLayer = { host: HTMLDivElement | null };
export const CanvasPromptLayerContext = createContext<PromptLayer | null>(null);
