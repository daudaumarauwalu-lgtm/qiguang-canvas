import { createContext, useContext } from "react";

export type CanvasLayout = {
    compact: boolean;
    touch: boolean;
    portrait: boolean;
    workspaceWidth: number;
};

export const CanvasLayoutContext = createContext<CanvasLayout>({
    compact: false,
    touch: false,
    portrait: false,
    workspaceWidth: 0,
});

export function useCanvasLayout() {
    return useContext(CanvasLayoutContext);
}
