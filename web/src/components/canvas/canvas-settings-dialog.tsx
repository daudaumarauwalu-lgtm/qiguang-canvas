import { lazy, Suspense, useEffect, useRef } from "react";
import { Modal, Spin } from "antd";
import { useSettingsDialogStore } from "@/stores/use-settings-dialog-store";
import type { CanvasSettingsAppearance } from "./canvas-settings-panel";

const Panel = lazy(() => import("./canvas-settings-panel").then((module) => ({ default: module.CanvasSettingsPanel })));

export function CanvasSettingsDialog({
    appearance,
    onShortcuts,
    onClear,
}: {
    appearance?: CanvasSettingsAppearance;
    onShortcuts?: () => void;
    onClear?: () => void;
}) {
    const request = useSettingsDialogStore((state) => state.request);
    const close = useSettingsDialogStore((state) => state.close);
    const lastRequest = useRef(request);
    if (request) lastRequest.current = request;
    const current = request || lastRequest.current;
    useEffect(() => close, [close]);

    return (
        <Modal
            forceRender
            open={!!request}
            title="栖光画境 · 设置与模型配置"
            footer={null}
            centered
            width={1120}
            className="max-w-[calc(100vw-32px)]"
            onCancel={close}
            wrapProps={{ "data-canvas-wheel-capture": true, "data-canvas-shortcuts-ignore": true }}
        >
            {current && (
                <Suspense
                    fallback={
                        <div className="flex h-80 items-center justify-center">
                            <Spin />
                        </div>
                    }
                >
                    <Panel
                        open={!!request}
                        appearance={appearance}
                        category={current.category}
                        onCategoryChange={useSettingsDialogStore.getState().select}
                        projectId={current.projectId}
                        onClose={close}
                        onShortcuts={
                            onShortcuts
                                ? () => {
                                      close();
                                      onShortcuts();
                                  }
                                : undefined
                        }
                        onClear={
                            onClear
                                ? () => {
                                      close();
                                      onClear();
                                  }
                                : undefined
                        }
                    />
                </Suspense>
            )}
        </Modal>
    );
}
