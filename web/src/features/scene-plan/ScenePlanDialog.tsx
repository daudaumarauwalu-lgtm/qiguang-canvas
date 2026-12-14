import type { BackgroundCandidate } from "./components/BackgroundTray";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ScenePlanApp } from "./ScenePlanApp";
import { createSceneEditor } from "./core/editor";
import type { SceneEditor, SceneDocument } from "./core/types";
import type { CanvasNodeData } from "@/types/canvas";
import { sameSceneContent } from "./save-result";
import { openScenePlan } from "./host-document";
import { APP_LAYERS } from "@/lib/app-layers";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";

export default function ScenePlanDialog({ node, onSave, onClose, invalid, backgroundCandidates }: { backgroundCandidates?: BackgroundCandidate[]; node: CanvasNodeData; onSave: (document: SceneDocument, signal: AbortSignal, images: ReadonlyMap<string, string>) => Promise<void>; onClose: () => void; invalid: boolean }) {
    const [editor, setEditor] = useState<SceneEditor>();
    const [error, setError] = useState(""),
        [saving, setSaving] = useState(false),
        [confirmClose, setConfirmClose] = useState(false),
        [attempt, setAttempt] = useState(0);
    const lifetime = useRef<AbortController | null>(null),
        root = useRef<HTMLDivElement>(null),
        baseline = useRef<SceneDocument | undefined>(undefined);
    const images = useRef(new Map<string, string>());
    const dirty = useRef(false),
        saveRef = useRef(false);
    const colorTheme = useThemeStore((s) => s.theme),
        theme = canvasThemes[colorTheme];
    useEffect(() => {
        const controller = new AbortController();
        lifetime.current = controller;
        const previous = document.activeElement as HTMLElement | null;
        root.current?.focus();
        setError("");
        void openScenePlan(node.metadata, controller.signal, (source, key) => images.current.set(source, key))
            .then((document) => {
                if (controller.signal.aborted) return;
                baseline.current = document;
                setEditor(createSceneEditor(document));
            })
            .catch((e) => {
                if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "读取调度图失败");
            });
        const warn = (e: BeforeUnloadEvent) => {
            if (dirty.current || saveRef.current) {
                e.preventDefault();
                e.returnValue = "";
            }
        };
        window.addEventListener("beforeunload", warn);
        return () => {
            controller.abort();
            window.removeEventListener("beforeunload", warn);
            if (previous?.isConnected) previous.focus({ preventScroll: true });
        };
    }, [node.id, attempt]);
    const close = () => {
        if (saving) return;
        if (editor && !sameSceneContent(editor.getSnapshot().document, baseline.current)) setConfirmClose(true);
        else onClose();
    };
    const confirmRoot = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (!confirmClose) return;
        const previous = document.activeElement as HTMLElement | null;
        confirmRoot.current?.querySelector<HTMLButtonElement>('button')?.focus();
        return () => { if (previous?.isConnected) previous.focus({ preventScroll: true }); };
    }, [confirmClose]);
    const save = async () => {
        if (!editor || saveRef.current || invalid) return;
        if (sameSceneContent(editor.getSnapshot().document, baseline.current)) { onClose(); return; }
        saveRef.current = true;
        setSaving(true);
        setError("");
        try {
            await onSave(editor.getSnapshot().document, lifetime.current!.signal, images.current);
            dirty.current = false;
            onClose();
        } catch (e) {
            if (!lifetime.current?.signal.aborted) setError(e instanceof Error ? e.message : "保存失败，编辑稿仍保留");
        } finally {
            saveRef.current = false;
            setSaving(false);
        }
    };
    return createPortal(
        <>
            <div data-canvas-wheel-capture className="fixed inset-0 bg-black/40" style={{ zIndex: APP_LAYERS.modal }} onPointerDown={(e) => e.stopPropagation()} onWheel={(e) => e.stopPropagation()} />
            <div
                ref={root}
                role="dialog"
                aria-modal="true"
                aria-label="编辑二维调度图"
                tabIndex={-1}
                data-canvas-wheel-capture
                data-canvas-shortcuts-ignore
                data-scene-plan-editor
                data-scene-theme={colorTheme}
                className="fixed inset-2 flex flex-col overflow-hidden rounded-xl outline-none md:inset-5"
                style={{ zIndex: APP_LAYERS.modal, background: theme.node.panel, color: theme.node.text, boxShadow: "0 0 0 100vmax #0006" }}
                onPointerDown={(e) => e.stopPropagation()}
                onMouseDown={(e) => e.stopPropagation()}
                onWheel={(e) => e.stopPropagation()}
                onKeyDown={(e) => {
                    if (confirmClose && e.key === "Escape") {
                        e.preventDefault();
                        e.stopPropagation();
                        setConfirmClose(false);
                        return;
                    }
                    if (e.key === "Tab") {
                        const scope = confirmClose ? confirmRoot.current : root.current;
                        const items = Array.from(scope?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),textarea:not(:disabled),[tabindex="0"]') ?? []).filter((el) => el.getClientRects().length);
                        const first = items[0],
                            last = items.at(-1);
                        if (e.shiftKey && document.activeElement === first) {
                            e.preventDefault();
                            last?.focus();
                        } else if (!e.shiftKey && document.activeElement === last) {
                            e.preventDefault();
                            first?.focus();
                        }
                    }
                }}
            >
                {(error || invalid) && (
                    <div role="alert" className="flex shrink-0 items-center justify-between gap-3 px-4 py-2 text-sm" style={{ background: theme.toolbar.panel }}>
                        <span>{invalid ? "原调度图或编辑权限已变化，当前草稿仍保留，请关闭后重新打开" : error}</span>
                        {!editor && <button onClick={() => setAttempt((a) => a + 1)}>重试读取</button>}
                        <button onClick={close}>关闭</button>
                    </div>
                )}
                {confirmClose && (
                    <div className="absolute inset-0 z-20 flex items-center justify-center bg-black/45 p-6 backdrop-blur-sm">
                      <div ref={confirmRoot} role="alertdialog" aria-modal="true" aria-labelledby="scene-close-title" aria-describedby="scene-close-description" className="w-full max-w-sm rounded-2xl border p-7 shadow-2xl" style={{ background: theme.node.panel, color: theme.node.text, borderColor: theme.node.stroke }}>
                        <h2 id="scene-close-title" className="text-xl font-semibold">退出调度图编辑？</h2>
                        <p id="scene-close-description" className="mb-7 mt-3 text-sm leading-6">调度图还有未保存的修改。继续编辑可保留当前内容，放弃后将无法恢复这次编辑。</p>
                        <div className="flex flex-wrap justify-end gap-3 text-sm">
                          <button className="rounded-lg border px-4 py-2.5 font-medium" style={{ borderColor: theme.node.stroke }} onClick={() => setConfirmClose(false)}>继续编辑</button>
                          <button className="rounded-lg px-4 py-2.5" onClick={onClose}>放弃修改并关闭</button>
                        </div>
                      </div>
                    </div>
                )}
                {editor ? (
                    <div className="min-h-0 flex-1" inert={saving || confirmClose || undefined}>
                        <ScenePlanApp
                            backgroundImages={images.current}
                            backgroundCandidates={backgroundCandidates}
                            onBackgroundImage={(source, key) => images.current.set(source, key)}
                            editor={editor}
                            localPersistence={false}
                            onDocumentChange={(document) => {
                                dirty.current = document !== baseline.current && document.revision !== baseline.current?.revision;
                            }}
                            hostActions={{ save, close, saving, label: node.metadata?.scenePlan ? "保存修改" : "保存到画布" }}
                        />
                    </div>
                ) : (
                    <div className="flex flex-1 items-center justify-center gap-4">
                        <span>正在读取调度图…</span>
                        <button onClick={onClose}>关闭</button>
                    </div>
                )}
                {saving && (
                    <div role="status" className="absolute inset-0 flex items-center justify-center bg-black/20">
                        <span className="rounded-lg px-6 py-3" style={{ background: theme.node.panel }}>
                            正在保存调度图，请稍候…
                        </span>
                    </div>
                )}
            </div>
        </>,
        document.body,
    );
}
