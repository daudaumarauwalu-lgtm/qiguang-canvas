import { isCanvasPageDocumentConfirmed, subscribeCanvasPageReceipt } from "@/services/canvas-page-persistence";
import { canvasSaveDiagnosticKey, useCanvasSaveDiagnostics } from "@/services/canvas-save-diagnostics";
import { canvasSaveFailureMessage } from "@/lib/canvas/canvas-save-diagnostic";
import { APP_LAYERS } from "@/lib/app-layers";
import { memo, useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useShallow } from "zustand/react/shallow";
import { Download, FileClock, History, Home, Images, Menu, PanelLeftClose, PanelLeftOpen, Plus, Redo2, Save, Settings, Trash2, Undo2, Upload } from "lucide-react";
import { Dropdown, Tooltip } from "antd";
import { useTranslation } from "react-i18next";

import { PlatformUserStatusActions } from "@/components/layout/platform-user-status-actions";
import { canvasThemes } from "@/lib/canvas-theme";
import { useCanvasLocalSaveStatus, useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { useCanvasSidePanelStore } from "@/stores/use-canvas-side-panel-store";
import { useSettingsDialogStore } from "@/stores/use-settings-dialog-store";
import { useThemeStore } from "@/stores/use-theme-store";
import type { CanvasCloudSyncBlockedReason, CanvasCloudSyncState } from "@/types/canvas-cloud-sync";
import { useCanvasCompactLayout } from "./use-canvas-compact-layout";
import { CanvasSyncStatus } from "./canvas-sync-status";
import { useCanvasLayout } from "./canvas-layout-context";
export function CanvasTopBar({
    projectId,
    title,
    titleDraft,
    isTitleEditing,
    onTitleDraftChange,
    onStartTitleEditing,
    onFinishTitleEditing,
    onCancelTitleEditing,
    canUndo,
    canRedo,
    onHome,
    onProjects,
    onCreateProject,
    onDeleteProject,
    onExportProject,
    onShowSnapshots,
    onShowChangeRecords,
    onImportImage,
    onUndo,
    onRedo,
    cloudState,
    cloudBlockedReason,
    isManualSaving,
    onRetrySave,
    mobileOpen,
    onMobileOpenChange,
}: {
    projectId: string;
    title: string;
    titleDraft: string;
    isTitleEditing: boolean;
    onTitleDraftChange: (value: string) => void;
    onStartTitleEditing: () => void;
    onFinishTitleEditing: () => void;
    onCancelTitleEditing: () => void;
    canUndo: boolean;
    canRedo: boolean;
    onHome: () => void;
    onProjects: () => void;
    onCreateProject: () => void;
    onDeleteProject: () => void;
    onExportProject: () => void;
    onShowSnapshots?: () => void;
    onShowChangeRecords?: () => void;
    onImportImage: () => void;
    onUndo: () => void;
    onRedo: () => void;
    cloudState: CanvasCloudSyncState;
    cloudBlockedReason?: CanvasCloudSyncBlockedReason;
    isManualSaving?: boolean;
    onRetrySave: () => Promise<void>;
    mobileOpen?: boolean;
    onMobileOpenChange?: (open: boolean) => void;
}) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const titleRef = useRef<HTMLDivElement>(null);
    const menuTriggerRef = useRef<HTMLDivElement>(null);
    const [menuOpen, setMenuOpen] = useState(false);
    const sidePanelOpen = useCanvasSidePanelStore((state) => state.panelOpen);
    const toggleSidePanel = useCanvasSidePanelStore((state) => state.togglePanel);
    const compactLayout = useCanvasCompactLayout();
    const { touch, portrait } = useCanvasLayout();
    const scrollableOperationStrip = touch && portrait;
    const overlaySidePanel = compactLayout || touch;
    const shownSidePanelOpen = overlaySidePanel ? mobileOpen : sidePanelOpen;
    const toggleShownSidePanel = () => {
        if (overlaySidePanel) onMobileOpenChange?.(!mobileOpen);
        else toggleSidePanel();
    };

    useEffect(() => {
        if (!isTitleEditing) return;
        const close = (event: PointerEvent) => {
            if (!titleRef.current?.contains(event.target as Node)) onFinishTitleEditing();
        };
        document.addEventListener("pointerdown", close, true);
        return () => document.removeEventListener("pointerdown", close, true);
    }, [isTitleEditing, onFinishTitleEditing]);

    useEffect(() => {
        if (!menuOpen) return;
        const closeOnCanvasBlank = (event: PointerEvent) => {
            const target = event.target;
            if (!(target instanceof Element)) return;
            if (menuTriggerRef.current?.contains(target) || target.closest(".ant-dropdown")) return;
            setMenuOpen(false);
        };
        document.addEventListener("pointerdown", closeOnCanvasBlank, true);
        return () => document.removeEventListener("pointerdown", closeOnCanvasBlank, true);
    }, [menuOpen]);

    return (
        <>
            <div data-canvas-top-bar style={{ zIndex: APP_LAYERS.chrome }} className="@container pointer-events-none absolute left-0 right-0 top-0 flex h-16 items-center justify-between gap-2 pl-1 pr-1 @min-[440px]:pr-4">
                <div className="pointer-events-auto flex min-w-0 flex-1 items-center gap-2">
                    <Tooltip title={shownSidePanelOpen ? t("canvas.collapsePanel") : t("canvas.expandPanel")}>
                        <button
                            type="button"
                            onClick={toggleShownSidePanel}
                            aria-label={shownSidePanelOpen ? t("canvas.collapsePanel") : t("canvas.expandPanel")}
                            className="grid size-7 place-items-center rounded-full transition hover:bg-black/5 dark:hover:bg-white/10"
                            style={{ color: theme.node.text }}
                        >
                            {shownSidePanelOpen ? <PanelLeftClose className="size-4" /> : <PanelLeftOpen className="size-4" />}
                        </button>
                    </Tooltip>
                    <div ref={menuTriggerRef}>
                        <Dropdown
                            open={menuOpen}
                            onOpenChange={setMenuOpen}
                            trigger={["click"]}
                            menu={{
                                items: [
                                    { key: "home", icon: <Home className="size-4" />, label: t("canvas.home"), onClick: onHome },
                                    { key: "projects", icon: <Images className="size-4" />, label: t("canvas.projects"), onClick: onProjects },
                                    { type: "divider" },
                                    { key: "new", icon: <Plus className="size-4" />, label: t("canvas.create"), onClick: onCreateProject },
                                    { key: "delete", danger: true, icon: <Trash2 className="size-4" />, label: t("canvas.deleteCurrent"), onClick: onDeleteProject },
                                    { type: "divider" },
                                    { key: "save", icon: <Save className="size-4" />, label: <MenuLabel text="立即保存" shortcut="⌘ S" />, onClick: () => void onRetrySave() },
                                    { key: "import", icon: <Upload className="size-4" />, label: t("canvas.importAsset"), onClick: onImportImage },
                                    { key: "export", icon: <Download className="size-4" />, label: t("canvas.exportCurrent"), onClick: onExportProject },
                                    { key: "settings", icon: <Settings className="size-4" />, label: "模型与软件设置", onClick: () => useSettingsDialogStore.getState().open({ category: "models", projectId }) },
                                    ...(onShowSnapshots ? [{ key: "snapshots", icon: <History className="size-4" />, label: "历史版本", onClick: onShowSnapshots }] : []),
                                    ...(onShowChangeRecords ? [{ key: "changeRecords", icon: <FileClock className="size-4" />, label: "节点变更记录", onClick: onShowChangeRecords }] : []),
                                    { type: "divider" },
                                    { key: "undo", disabled: !canUndo, icon: <Undo2 className="size-4" />, label: <MenuLabel text={t("canvas.undo")} shortcut="⌘ Z" />, onClick: onUndo },
                                    { key: "redo", disabled: !canRedo, icon: <Redo2 className="size-4" />, label: <MenuLabel text={t("canvas.redo")} shortcut="⌘ ⇧ Z / ⌘ Y" />, onClick: onRedo },
                                ],
                            }}
                        >
                            <button type="button" className="grid size-7 place-items-center rounded-full transition hover:bg-black/5 dark:hover:bg-white/10" style={{ color: theme.node.text }} aria-label={t("canvas.openMenu")}>
                                <Menu className="size-4" />
                            </button>
                        </Dropdown>
                    </div>
                    {/* The title box shrinks to its text so the save status stays right beside
                        the name; it grows rightward with the name up to the original 280px cap. */}
                    <div ref={titleRef} className="flex min-w-0 shrink items-center gap-2">
                        {isTitleEditing ? (
                            <input
                                autoFocus
                                value={titleDraft}
                                onChange={(event) => onTitleDraftChange(event.target.value)}
                                onBlur={onFinishTitleEditing}
                                onKeyDown={(event) => {
                                    if (event.key === "Enter") onFinishTitleEditing();
                                    if (event.key === "Escape") onCancelTitleEditing();
                                }}
                                className="min-w-8 max-w-[280px] bg-transparent p-0 text-left text-lg font-semibold tracking-normal outline-none"
                                style={{ color: theme.node.text, fieldSizing: "content" }}
                            />
                        ) : (
                            <button
                                type="button"
                                className="min-w-0 max-w-[280px] truncate !overflow-hidden border-b border-dashed border-transparent text-left text-lg font-semibold tracking-normal transition hover:border-current"
                                onDoubleClick={onStartTitleEditing}
                                title={t("canvas.renameHint")}
                            >
                                {title}
                            </button>
                        )}
                        <CanvasSaveStatus key={projectId} projectId={projectId} cloudState={cloudState} blockedReason={cloudBlockedReason} isManualSaving={isManualSaving} onRetrySave={onRetrySave} />
                    </div>
                </div>
                <div
                    className={`pointer-events-auto min-w-0 ${scrollableOperationStrip ? "mr-2" : "mr-7 shrink-0"}`}
                    style={scrollableOperationStrip ? { width: "min(54vw, 212px)" } : undefined}
                >
                    <PlatformUserStatusActions compact={compactLayout} scrollable={scrollableOperationStrip} />
                </div>
            </div>
        </>
    );
}

// Subscribe only to save identity/status. Moving a node must not rerender this
// panel. Services still own all writes and retry internals.
const CanvasSaveStatus = memo(function CanvasSaveStatus({ projectId, cloudState, blockedReason, isManualSaving, onRetrySave }: {
    projectId: string; cloudState: CanvasCloudSyncState; blockedReason?: CanvasCloudSyncBlockedReason;
    isManualSaving?: boolean;
    onRetrySave: () => Promise<void>;
}) {
    const localSaveError = useCanvasLocalSaveStatus((state) => state.error);
    const conflict = useCanvasLocalSaveStatus((state) => state.conflicts[projectId]);
    const localSavePending = useCanvasLocalSaveStatus((state) => Boolean(state.pendingProjects[projectId] || state.savingProjects[projectId]));
    const lastSavedAt = useCanvasLocalSaveStatus((state) => state.lastSavedAt[projectId]);
    const isSaving = Boolean(localSavePending || isManualSaving);
    const label = localSaveError ? "本地保存异常" : isSaving ? "正在保存…" : "已自动保存";
    return (
        <>
            <CanvasSyncStatus
                label={label}
                cloudState={localSaveError ? "blocked" : isSaving ? "syncing" : "synced"}
                localSaveError={localSaveError}
                documentConfirmed={!localSaveError && !isSaving}
                activeConflict={Boolean(conflict)}
                lastSavedAt={lastSavedAt}
                onRetrySave={onRetrySave}
            />
            <Tooltip title="立即保存到本地 (Ctrl+S)">
                <button
                    type="button"
                    disabled={isManualSaving}
                    onClick={() => void onRetrySave()}
                    aria-label="立即保存到本地"
                    className="grid size-6 shrink-0 place-items-center rounded-full opacity-70 transition hover:bg-black/5 hover:opacity-100 disabled:opacity-40 dark:hover:bg-white/10"
                >
                    <Save className="size-3.5" />
                </button>
            </Tooltip>
        </>
    );
});

function MenuLabel({ text, shortcut }: { text: string; shortcut: string }) {
    return (
        <span className="flex min-w-36 items-center justify-between gap-8">
            <span>{text}</span>
            <span className="text-xs opacity-45">{shortcut}</span>
        </span>
    );
}
