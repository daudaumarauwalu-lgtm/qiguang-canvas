import { useEffect, useState } from "react";
import type { ComponentProps } from "react";
import type ScenePlanDialog from "@/features/scene-plan/ScenePlanDialog";
import { createPortal } from "react-dom";
import { APP_LAYERS } from "@/lib/app-layers";
/** The heavy editor and symbol catalog are fetched only after an explicit open. */
export function ScenePlanDialogLoader(props: ComponentProps<typeof ScenePlanDialog>) {
    const [Dialog, setDialog] = useState<typeof ScenePlanDialog>(),
        [failed, setFailed] = useState(false),
        [attempt, setAttempt] = useState(0);
    useEffect(() => {
        let active = true;
        setFailed(false);
        void import("@/features/scene-plan/ScenePlanDialog")
            .then((m) => {
                if (active) setDialog(() => m.default);
            })
            .catch(() => {
                if (active) setFailed(true);
            });
        return () => {
            active = false;
        };
    }, [attempt]);
    useEffect(() => {
        // The canvas document-level capture listener respects the modal marker.
        // Block browser zoom and editor zoom too, including loading/error states.
        const ignoreControlWheel = (event: WheelEvent) => {
            if (!event.ctrlKey) return;
            event.preventDefault();
            event.stopPropagation();
        };
        document.addEventListener("wheel", ignoreControlWheel, { capture: true, passive: false });
        return () => document.removeEventListener("wheel", ignoreControlWheel, true);
    }, []);
    if (Dialog) return <Dialog {...props} />;
    return createPortal(
        <div role="dialog" aria-modal="true" aria-label="正在打开调度图" data-canvas-wheel-capture data-canvas-shortcuts-ignore className="fixed inset-0 flex items-center justify-center gap-4 bg-background/95 text-foreground" style={{ zIndex: APP_LAYERS.modal }}>
            <span>{failed ? "编辑器加载失败，原调度图未改变" : "正在打开调度图…"}</span>
            {failed && <button onClick={() => setAttempt((a) => a + 1)}>重试</button>}
            <button onClick={props.onClose}>关闭</button>
        </div>,
        document.body,
    );
}
