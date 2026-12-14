import type { AgentCanvas } from './agent-canvas-versions';
import { lazy, Suspense, useEffect, useImperativeHandle, useState, type CSSProperties, type Ref } from "react";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import { useCanvasPreferencesStore } from "@/stores/canvas/use-canvas-preferences-store";
import type { CanvasNodeData } from "@/types/canvas";
import { useCanvasEditorAccess } from "@/components/canvas/canvas-editor-access";
import { useCanvasEditorHandover } from "@/components/canvas/canvas-editor-boundary";
import { useCanvasLayout } from "@/components/canvas/canvas-layout-context";
import { CANVAS_CHAT_ENTRY_SIZE } from "@/lib/canvas/canvas-overlay-geometry";
import { MessageSquare } from "lucide-react";
import { APP_LAYERS } from "@/lib/app-layers";
import "./assistant-legacy.css";
import styles from "./assistant.module.css";

import { useCanvasAssistant } from "./use-canvas-assistant";
import { readAssistantPanelWidth } from "./use-assistant-layout";

const loadAssistantView = () => import("./assistant-view").then(module => ({ default: module.CanvasAssistantView }));
const CanvasAssistantView = lazy(loadAssistantView);

export type CanvasAssistantHandle = { selectNodes: (ids: string[], nodes: CanvasNodeData[], mode?: "replace" | "toggle") => void };

export function CanvasAssistant({ accountId, projectId, cloudProjectId, ref, readNodes, beforeSend, canvas, picking, onPickingChange, onFocusNode }: { accountId: string; projectId: string; cloudProjectId?: string; ref?: Ref<CanvasAssistantHandle>; readNodes: () => CanvasNodeData[]; beforeSend?: () => Promise<void>; canvas?: AgentCanvas; picking: boolean; onPickingChange: (active: boolean) => void; onFocusNode: (id: string, panelWidth?: number) => void }) {
    const access = useCanvasEditorAccess();
    const { touch, portrait } = useCanvasLayout();
    const compactEntry = touch && portrait;
    const assistant = useCanvasAssistant(accountId, projectId, !!cloudProjectId || access.editable, cloudProjectId, readNodes, beforeSend);
    useCanvasEditorHandover(assistant.prepareHandover);
    const [opened, setOpened] = useState(false);
    useEffect(() => {
        // Warm code after the canvas can paint; do not fetch conversations or models here.
        if ("requestIdleCallback" in window) {
            const id = window.requestIdleCallback(() => { void loadAssistantView().catch(() => undefined); });
            return () => window.cancelIdleCallback(id);
        }
        const id = globalThis.setTimeout(() => { void loadAssistantView().catch(() => undefined); }, 0);
        return () => globalThis.clearTimeout(id);
    }, []);
    useEffect(() => { if (assistant.open) setOpened(true); }, [assistant.open]);
    const { modelDirectory: directory, models } = assistant;
    const theme = canvasThemes[useThemeStore(state => state.theme)];
    const transparency = useCanvasPreferencesStore(state => state.assistantPanelTransparency);
    const firstModel = models.find(item => !item.disabled)?.id || "";
    const validModel = models.some(item => item.id === assistant.model);
    useEffect(() => {
        if (firstModel && !validModel && !assistant.busy) assistant.setModel(firstModel);
    }, [firstModel, validModel, assistant.busy, assistant.active?.id, assistant.setModel]);
    useImperativeHandle(ref, () => ({ selectNodes: assistant.selectCanvasNodes }), [assistant.selectCanvasNodes]);
    useEffect(() => { onPickingChange(false); }, [assistant.active?.id, assistant.open, assistant.readOnly, onPickingChange]);
    const variables = {
        "--agent-opacity": 1 - transparency / 100,
        "--agent-bg": theme.toolbar.panel, "--agent-solid": theme.node.panel,
        "--agent-card": theme.canvas.background,
        "--agent-border": theme.toolbar.border, "--agent-text": theme.node.text,
        "--agent-muted": theme.node.muted, "--agent-faint": theme.node.faint,
        "--agent-hover": theme.toolbar.itemHover, "--agent-selected": theme.toolbar.activeBg,
        "--agent-accent": theme.toolbar.accent, "--agent-link": theme.toolbar.link, zIndex: APP_LAYERS.popup,
    } as CSSProperties;
    return <div className={`canvas-assistant-root ${styles.root}`} data-skin={theme.canvas.background === canvasThemes.dark.canvas.background ? "dark" : "light"} style={variables}>
        {!assistant.open && <button type="button" aria-label="打开图片智能体" data-canvas-shortcuts-ignore
            onPointerEnter={() => { void loadAssistantView().catch(() => undefined); }} onFocus={() => { void loadAssistantView().catch(() => undefined); }}
            onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()}
            onDoubleClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}
            onKeyUp={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}
            onTouchStart={event => event.stopPropagation()} onTouchMove={event => event.stopPropagation()}
            onContextMenu={event => event.stopPropagation()} onClick={() => assistant.setOpen(true)}
            style={{ zIndex: APP_LAYERS.popup, ...(compactEntry ? { width: CANVAS_CHAT_ENTRY_SIZE, height: CANVAS_CHAT_ENTRY_SIZE } : {}) }}
            className={`llm-chat-open-button absolute flex items-center justify-center rounded-lg transition-colors ${compactEntry ? "bottom-[calc(12px+env(safe-area-inset-bottom))] right-[calc(12px+env(safe-area-inset-right))] gap-0.5" : "bottom-4 right-4 gap-2 px-4 py-2.5 text-sm font-medium"}`}>
            <MessageSquare size={compactEntry ? 16 : 18} /><span className={compactEntry ? "text-[11px] font-medium leading-none" : "text-sm font-medium"}>对话</span>
        </button>}
        {(opened || assistant.open) && <div hidden={!assistant.open}>
            <Suspense fallback={<div role="dialog" aria-label="图片智能体" aria-busy="true" data-canvas-shortcuts-ignore
                onPointerDown={event => event.stopPropagation()} onWheel={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()} onKeyUp={event => event.stopPropagation()}
                className="llm-chat-shell absolute inset-y-0 right-0 flex max-w-full flex-col border-l p-4" style={{ width: readAssistantPanelWidth() + 6, background: theme.toolbar.panel, borderColor: theme.toolbar.border }}>
                <div className="flex items-center justify-between"><span>对话</span><button onClick={() => assistant.setOpen(false)} aria-label="关闭对话">关闭</button></div>
                <div className="mt-auto h-24 animate-pulse rounded-lg" style={{ background: theme.toolbar.itemHover }} />
            </div>}>
                <CanvasAssistantView refreshModels={directory.refreshIfStale} canvas={canvas} assistant={assistant} models={models} picking={picking} onPickingChange={onPickingChange} onFocusNode={onFocusNode}
                    error={assistant.error || directory.error || (directory.status === "ready" && !models.length ? "暂无可用对话模型，请联系管理员" : "")} />
            </Suspense>
        </div>}
    </div>;
}
