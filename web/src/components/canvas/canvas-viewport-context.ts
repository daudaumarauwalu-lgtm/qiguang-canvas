import { createContext } from "react";

import type { ViewportTransform } from "@/types/canvas";

export const CanvasViewportContext = createContext<ViewportTransform>({ x: 0, y: 0, k: 1 });
export const CanvasViewportScaleContext = createContext<number>(1);

// InfiniteCanvas owns this gesture; overlays must not infer it from buttons or tools.
export const CanvasPanningContext = createContext(false);
