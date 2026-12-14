import { createContext, useContext } from "react";

export type CanvasEditorAccess = {
    editable: boolean;
    cloudEditable: boolean;
    canEdit: () => boolean;
    canUpdate: () => boolean;
    canEditLocally: () => boolean;
    canUpdateLocally: () => boolean;
    subscribeInvalidation: (listener: () => void) => () => void;
};

export type CanvasEditorAccessRuntime = {
    isCurrent: () => boolean;
    isActive: () => boolean;
    hasInput: () => boolean;
    hasLocalInput: () => boolean;
    isAcceptingBoundaryUpdate: () => boolean;
    subscribeInvalidation?: (listener: () => void) => () => void;
};

export function createCanvasEditorAccess(runtime: CanvasEditorAccessRuntime): Pick<CanvasEditorAccess, "canEdit" | "canUpdate" | "canEditLocally" | "canUpdateLocally" | "subscribeInvalidation"> {
    const canEdit = () => runtime.isCurrent() && runtime.isActive() && runtime.hasInput();
    const canEditLocally = () => runtime.isCurrent() && runtime.isActive() && runtime.hasLocalInput();
    return {
        canEdit,
        canUpdate: () => runtime.isCurrent() && (runtime.isAcceptingBoundaryUpdate() || (runtime.isActive() && runtime.hasInput())),
        canEditLocally,
        canUpdateLocally: () => runtime.isCurrent() && (runtime.isAcceptingBoundaryUpdate() || (runtime.isActive() && runtime.hasLocalInput())),
        subscribeInvalidation: runtime.subscribeInvalidation || (() => () => undefined),
    };
}

const localCanvasEditorAccess: CanvasEditorAccess = {
    editable: true,
    cloudEditable: true,
    canEdit: () => true,
    canUpdate: () => true,
    canEditLocally: () => true,
    canUpdateLocally: () => true,
    subscribeInvalidation: () => () => undefined,
};

// Browser-local canvases do not have a server editor lease, so consumers
// outside CloudEditor keep their existing editable behavior.
export const CanvasEditorAccessContext = createContext<CanvasEditorAccess>(localCanvasEditorAccess);

export function useCanvasEditorAccess() {
    return useContext(CanvasEditorAccessContext);
}
