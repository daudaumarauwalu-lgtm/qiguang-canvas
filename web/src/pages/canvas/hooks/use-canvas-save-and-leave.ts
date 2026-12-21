import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import type { MessageInstance } from "antd/es/message/interface";
import type { HookAPI as ModalHookAPI } from "antd/es/modal/useModal";
import type { TFunction } from "i18next";
import { useBlocker, type BlockerFunction, type NavigateFunction } from "react-router-dom";

import type { useCanvasEditorAccess } from "@/components/canvas/canvas-editor-access";
import type { CanvasNodeEditSession } from "@/components/canvas/canvas-node-edit-session";
import type { createCanvasDocumentEditor } from "@/lib/canvas/canvas-document-editor";
import { exportCanvasProjects } from "@/lib/canvas/canvas-export";
import { abortGenerationRequests } from "@/lib/canvas/canvas-generation-helpers";
import { blocksCanvasSaveTarget } from "@/lib/canvas/canvas-shortcut-target";
import { createCanvasSaveShortcutHandler } from "@/pages/canvas/canvas-save-shortcut";
import { useCanvasProjectPersistence } from "@/pages/canvas/hooks/use-canvas-project-persistence";
import { prepareCanvasProjectLeave } from "@/services/canvas-project-persistence";
import { scheduleGenerationRetention } from "@/services/generation-history-runtime";
import {
    flushCanvasLocalSave,
    isCanvasLocalSaveConflictError,
    useCanvasLocalSaveStatus,
    useCanvasStore,
    type CanvasProject,
} from "@/stores/canvas/use-canvas-store";
import type { CanvasNodeData, ViewportTransform } from "@/types/canvas";
import type { CanvasGenerationRequest } from "./canvas-project-types";

export type UseCanvasSaveAndLeaveParams = {
    projectId: string;
    loadedProjectId: string | null;
    currentProject: CanvasProject | undefined;
    pageSignal: AbortSignal;
    editorAccess: ReturnType<typeof useCanvasEditorAccess>;
    documentEditor: ReturnType<typeof createCanvasDocumentEditor>;
    setNodes: (next: CanvasNodeData[] | ((prev: CanvasNodeData[]) => CanvasNodeData[])) => void;
    viewportRef: MutableRefObject<ViewportTransform>;
    viewportSaveTimerRef: MutableRefObject<ReturnType<typeof setTimeout> | null>;
    promptCommitRef: MutableRefObject<((finishEditing?: boolean) => void) | null>;
    editSession: CanvasNodeEditSession;
    interactionRevisionRef: MutableRefObject<number>;
    projectActiveRef: MutableRefObject<boolean>;
    generationRequestsRef: MutableRefObject<Map<string, CanvasGenerationRequest>>;
    videoPollIdsRef: MutableRefObject<Set<string>>;
    createProject: (title?: string) => string;
    renameProject: (id: string, title: string) => void;
    updateProject: (id: string, patch: Partial<CanvasProject>) => void;
    deleteProjects: (ids: string[]) => void;
    navigate: NavigateFunction;
    message: MessageInstance;
    modal: ModalHookAPI;
    t: TFunction;
};

export function useCanvasSaveAndLeave({
    projectId,
    loadedProjectId,
    currentProject,
    pageSignal,
    editorAccess,
    documentEditor,
    setNodes,
    viewportRef,
    viewportSaveTimerRef,
    promptCommitRef,
    editSession,
    interactionRevisionRef,
    projectActiveRef,
    generationRequestsRef,
    videoPollIdsRef,
    createProject,
    renameProject,
    updateProject,
    deleteProjects,
    navigate,
    message,
    modal,
    t,
}: UseCanvasSaveAndLeaveParams) {
    const [titleEditing, setTitleEditing] = useState(false);
    const [titleDraft, setTitleDraft] = useState("");
    const [isManualSaving, setIsManualSaving] = useState(false);
    const [leavingCanvas, setLeavingCanvas] = useState(false);

    const commitCanvasSaveRef = useRef<() => boolean>(() => false);
    const saveInFlightRef = useRef(false);
    const leaveInFlightRef = useRef(false);
    const navigationResolutionInFlightRef = useRef(false);
    const saveQueuedRef = useRef(false);
    const composingControlRef = useRef<EventTarget | null>(null);
    const saveAfterCompositionRef = useRef(false);
    const saveCurrentCanvasRef = useRef<() => Promise<void>>(async () => {});

    const { cloudState, cloudBlockedReason, saveCloudProjectNow } = useCanvasProjectPersistence({
        signal: pageSignal,
        canEdit: editorAccess.canEdit,
        project: currentProject,
        loadedProjectId,
        commitBeforeUnload: commitCanvasSaveRef,
    });
    const saveCloudProjectNowRef = useRef(saveCloudProjectNow);
    saveCloudProjectNowRef.current = saveCloudProjectNow;

    const commitCanvasSave = useCallback(() => {
        if (loadedProjectId !== projectId) return false;
        if (viewportSaveTimerRef.current) {
            clearTimeout(viewportSaveTimerRef.current);
            viewportSaveTimerRef.current = null;
        }
        promptCommitRef.current?.(false);
        if (titleEditing) {
            const nextTitle = (document.activeElement instanceof HTMLInputElement ? document.activeElement.value : titleDraft).trim();
            if (nextTitle) renameProject(projectId, nextTitle);
        }
        const editing = editSession.current;
        if (editing?.field === "title" && !editing.composing) {
            const title = editing.draft.trim();
            if (title) setNodes((prev) => prev.map((node) => (node.id === editing.nodeId && node.title !== title ? { ...node, title } : node)));
        }
        const snapshot = documentEditor.read();
        updateProject(projectId, {
            nodes: snapshot.nodes,
            connections: snapshot.connections,
            chatSessions: snapshot.chatSessions,
            activeChatId: snapshot.activeChatId,
            backgroundMode: snapshot.backgroundMode,
            showImageInfo: snapshot.showImageInfo,
            viewport: viewportRef.current,
        });
        return true;
    }, [documentEditor, editSession, loadedProjectId, projectId, promptCommitRef, renameProject, setNodes, titleDraft, titleEditing, updateProject, viewportRef, viewportSaveTimerRef]);
    commitCanvasSaveRef.current = commitCanvasSave;

    const saveCurrentCanvas = useCallback(async () => {
        if (!editorAccess.canEdit()) {
            message.warning("当前页面没有编辑权");
            return;
        }
        if (composingControlRef.current) {
            saveAfterCompositionRef.current = true;
            message.info("完成当前文字输入后将自动保存到本地");
            return;
        }
        if (!commitCanvasSaveRef.current()) {
            message.warning("画布尚未就绪，请稍后重试保存");
            return;
        }
        if (saveInFlightRef.current) {
            saveQueuedRef.current = true;
            return;
        }
        saveInFlightRef.current = true;
        setIsManualSaving(true);
        const saveMessageKey = `canvas-save:${projectId}`;
        message.loading({ key: saveMessageKey, content: "正在保存到本地…", duration: 0 });
        try {
            do {
                saveQueuedRef.current = false;
                commitCanvasSaveRef.current();
                const hadPendingLocalSave = Boolean(useCanvasLocalSaveStatus.getState().pendingProjects[projectId]);
                await flushCanvasLocalSave(projectId);
                const latest = useCanvasStore.getState().projects.find((project) => project.id === projectId);
                if (!hadPendingLocalSave && latest && window.desktopApi?.isDesktop) {
                    const res = await window.desktopApi.saveProjectBackupJson(latest);
                    if (!res?.ok) throw new Error("本地备份文件写入失败");
                }
            } while (saveQueuedRef.current && !pageSignal.aborted);
            if (!pageSignal.aborted) {
                message.success({ key: saveMessageKey, content: "已保存到本地" });
            }
        } catch {
            if (!pageSignal.aborted) {
                message.error({ key: saveMessageKey, content: "保存未完成，请重试" });
            }
        } finally {
            if (pageSignal.aborted) message.destroy(saveMessageKey);
            saveInFlightRef.current = false;
            saveQueuedRef.current = false;
            setIsManualSaving(false);
        }
    }, [editorAccess, projectId, message, pageSignal]);
    saveCurrentCanvasRef.current = saveCurrentCanvas;

    const saveShortcutHandler = useMemo(() => createCanvasSaveShortcutHandler(saveCurrentCanvas), [saveCurrentCanvas]);

    useEffect(() => {
        const save = (event: KeyboardEvent) => saveShortcutHandler(event, { allowSave: !blocksCanvasSaveTarget(event.target) });
        window.addEventListener("keydown", save, true);
        return () => window.removeEventListener("keydown", save, true);
    }, [saveShortcutHandler]);

    const leaveCanvas = useCallback(async (action: () => void) => {
        if (leaveInFlightRef.current || pageSignal.aborted) return false;
        leaveInFlightRef.current = true;
        setLeavingCanvas(true);
        try {
            for (;;) {
                if (composingControlRef.current) {
                    message.info("请先完成当前文字输入，再离开画布");
                    return false;
                }
                if (editorAccess.canEditLocally() && !commitCanvasSaveRef.current()) return false;
                const interaction = interactionRevisionRef.current;
                await prepareCanvasProjectLeave(projectId, () => saveCloudProjectNowRef.current(projectId, flushCanvasLocalSave));
                if (pageSignal.aborted) return false;
                if (interaction !== interactionRevisionRef.current) continue;
                action();
                return true;
            }
        } catch {
            if (!pageSignal.aborted) message.error("尚未安全保存，已留在当前画布。请重试保存，或先导出备份。");
            return false;
        } finally {
            setLeavingCanvas(false);
            leaveInFlightRef.current = false;
        }
    }, [editorAccess, interactionRevisionRef, message, pageSignal, projectId]);

    const navigationBlocker = useBlocker(
        useCallback<BlockerFunction>(
            ({ currentLocation, nextLocation }) =>
                loadedProjectId === projectId
                && currentLocation.pathname !== nextLocation.pathname
                && Boolean(useCanvasStore.getState().openProject(projectId)),
            [loadedProjectId, projectId],
        ),
    );
    const navigationBlockerRef = useRef(navigationBlocker);
    navigationBlockerRef.current = navigationBlocker;
    useEffect(() => {
        if (navigationBlocker.state !== "blocked" || leaveInFlightRef.current || navigationResolutionInFlightRef.current) return;
        navigationResolutionInFlightRef.current = true;
        void leaveCanvas(() => {
            const latest = navigationBlockerRef.current;
            if (latest.state === "blocked") latest.proceed();
        })
            .then((left) => {
                const latest = navigationBlockerRef.current;
                if (!left && latest.state === "blocked") latest.reset();
            })
            .finally(() => {
                navigationResolutionInFlightRef.current = false;
            });
    }, [leaveCanvas, navigationBlocker]);

    const createAndOpenProject = useCallback(() => {
        void leaveCanvas(() => {
            const id = createProject(t("canvas.defaultTitle", { count: useCanvasStore.getState().projects.length + 1 }));
            navigate(`/canvas/${id}`);
        });
    }, [createProject, leaveCanvas, navigate, t]);

    const deleteCurrentProject = useCallback(() => {
        modal.confirm({
            title: t("canvas.project.deleteTitle"),
            content: "删除后将从本地移除当前画布工程，此操作不可撤销。如有需要，建议先通过左上角菜单“导出备份 (.zip)”保存。",
            okText: t("common.delete"),
            cancelText: t("common.cancel"),
            okButtonProps: { danger: true },
            onOk: async () => {
                try {
                    deleteProjects([projectId]);
                    await flushCanvasLocalSave(projectId);
                    await window.desktopApi?.deleteProjectBackupJson(projectId).catch(() => {});
                } catch (error) {
                    message.error(t(isCanvasLocalSaveConflictError(error) ? "canvas.localConflict.deleteBlocked" : "canvas.localSave.error"));
                    return;
                }
                projectActiveRef.current = false;
                abortGenerationRequests(generationRequestsRef.current, () => true);
                videoPollIdsRef.current.clear();
                scheduleGenerationRetention();
                navigate("/canvas");
            },
        });
    }, [deleteProjects, generationRequestsRef, message, modal, navigate, projectActiveRef, projectId, t, videoPollIdsRef]);

    const exportCurrentProject = useCallback(async () => {
        const project = useCanvasStore.getState().projects.find((item) => item.id === projectId);
        if (!project) return message.error(t("canvas.projectPage.notFound"));
        const hide = message.loading(t("canvas.projectPage.exporting"), 0);
        try {
            await exportCanvasProjects([project], project.title || t("canvas.title"));
            message.success("备份已打包，已发起下载");
        } catch (error) {
            console.error(error);
            message.error(error instanceof Error ? error.message : t("canvas.sidePanel.exportFailed"));
        } finally {
            hide();
        }
    }, [message, projectId, t]);

    const startTitleEditing = useCallback(() => {
        setTitleDraft(currentProject?.title || t("canvas.projectPage.untitledCanvas"));
        setTitleEditing(true);
    }, [currentProject?.title, t]);

    const finishTitleEditing = useCallback(() => {
        const nextTitle = titleDraft.trim();
        if (nextTitle) renameProject(projectId, nextTitle);
        setTitleEditing(false);
    }, [projectId, renameProject, titleDraft]);

    return {
        cloudState,
        cloudBlockedReason,
        isManualSaving,
        leavingCanvas,
        titleEditing,
        titleDraft,
        setTitleEditing,
        setTitleDraft,
        startTitleEditing,
        finishTitleEditing,
        saveCurrentCanvas,
        saveCurrentCanvasRef,
        composingControlRef,
        saveAfterCompositionRef,
        createAndOpenProject,
        deleteCurrentProject,
        exportCurrentProject,
    };
}
