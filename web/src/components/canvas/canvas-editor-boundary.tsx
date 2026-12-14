import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Button, Card, Modal, Spin } from "antd";
import { useNavigate } from "react-router-dom";
import { canvasEditorSession, type EditorFailureReason, type EditorStatus } from "@/services/canvas-editor-session";
import { CanvasEditorAccessContext, createCanvasEditorAccess } from "@/components/canvas/canvas-editor-access";
import { canReuseConfirmedCanvasProject, resumeCanvasCloudSave } from "@/services/canvas-project-persistence";
import { openCanvasCloudProject } from "@/services/canvas-cloud-restore";
import { getCanvasProjectSummary } from "@/services/api/canvas-projects";
import { flushCanvasLocalSave, useCanvasLocalReadStatus, useCanvasLocalSaveStatus, useCanvasStore, type CanvasProject } from "@/stores/canvas/use-canvas-store";
import { useUserStore } from "@/stores/use-user-store";
import { exportCanvasProjects } from "@/lib/canvas/canvas-export";
import { canResumeMountedCanvas, decideOwnedCanvasOpen, hasQueuedCanvasDocumentReceipt, loadLatestCanvasForEditor } from "@/lib/canvas/canvas-editor-open-decision";
import { flushSync } from "react-dom";
import { CanvasBackupProgress } from "./canvas-backup-progress";
import { useCanvasBackupOperation } from "./use-canvas-backup-operation";
import { useCanvasOpenMilestone } from "./canvas-open-timing";
import { reportCanvasDiagnostic, canvasDiagnosticErrorCode } from "@/services/canvas-change-diagnostics";

const HandoverContext = createContext<((callback: () => Promise<void>) => () => void) | undefined>(undefined);
const loadingStyles = { root: { background: "var(--background)" }, section: { color: "var(--foreground)" }, description: { color: "inherit", textShadow: "none" } };
export function useCanvasEditorHandover(callback: () => Promise<void>) {
    const register = useContext(HandoverContext);
    const latest = useRef(callback);
    latest.current = callback;
    useEffect(() => register?.(() => latest.current()), [register]);
}

export function CanvasEditorBoundary({ projectId, children }: { projectId: string; children: ReactNode }) {
    // Retain the last confirmed owner's view during a connection failure.
    // CloudEditor independently requires authenticated status before any input.
    const userId = useUserStore((state) => state.user?.id);
    const sessionStatus = useUserStore((state) => state.sessionStatus);
    const hydrated = useCanvasStore((state) => state.hydrated);
    const localReadStatus = useCanvasLocalReadStatus((state) => state.status);
    const project = useCanvasStore((state) => state.projects.find((candidate) => candidate.id === projectId));
    const boundUserId = project?.cloud?.userId;
    const cloudId = project?.cloud?.cloudProjectId;
    const navigate = useNavigate();
    // An anonymous browser-local canvas has no cross-device identity. Platform
    // cloud canvases wait for their initial durable cloud identity before editing.
    if (!boundUserId && sessionStatus === "anonymous") return children;
    if (sessionStatus === "loading" || localReadStatus === "pending")
        return (
            <div role="status">
                <Spin fullscreen description="加载中…" styles={loadingStyles} />
            </div>
        );
    if (userId && !cloudId && (!boundUserId || boundUserId === userId)) return <InitialCloudEditor projectId={projectId} project={project} />;
    if (!hydrated)
        return (
            <div className="grid h-full place-content-center gap-4 text-sm" role="status">
                <p>本机内容暂时无法读取，请返回项目列表后重试。</p>
                <Button onClick={() => navigate("/canvas")}>返回项目列表</Button>
            </div>
        );
    if (!userId || !cloudId || (boundUserId && boundUserId !== userId))
        return (
            <div className="grid h-full place-content-center gap-4 text-sm" role="status">
                <p>{boundUserId && boundUserId !== userId ? "请登录这个画布所属的账号后继续。" : "暂时无法加载画布，请检查网络连接。"}</p>
                <Button onClick={() => navigate("/canvas")}>返回项目列表</Button>
            </div>
        );
    return (
        <CloudEditor key={`${userId}:${cloudId}`} projectId={projectId} cloudId={cloudId} userId={userId}>
            {children}
        </CloudEditor>
    );
}

function InitialCloudEditor({ projectId, project }: { projectId: string; project?: CanvasProject }) {
    const navigate = useNavigate();
    const authenticated = useUserStore((state) => state.sessionStatus === "authenticated");
    const localReadStatus = useCanvasLocalReadStatus((state) => state.status);
    const localSaveError = useCanvasLocalSaveStatus((state) => state.error);
    const [online, setOnline] = useState(() => typeof navigator === "undefined" || navigator.onLine);
    const [retrying, setRetrying] = useState(false);
    const [failed, setFailed] = useState(false);
    const [backupError, setBackupError] = useState("");
    const backup = useCanvasBackupOperation();
    useEffect(() => {
        const update = () => setOnline(navigator.onLine);
        window.addEventListener("online", update);
        window.addEventListener("offline", update);
        return () => {
            window.removeEventListener("online", update);
            window.removeEventListener("offline", update);
        };
    }, []);
    const blocked = project?.cloud?.state === "blocked";
    if (authenticated && initialCloudEditorIsLoading({ online, blocked, hasProject: Boolean(project), localReadStatus, localSaveError }))
        return (
            <div role="status">
                <Spin fullscreen description="正在保存新画布并确认云端同步，请保留本页…" styles={loadingStyles} />
            </div>
        );
    const canDownload = localReadStatus === "ready" && Boolean(project);
    const retry = async () => {
        if (!project) return;
        setRetrying(true);
        setFailed(false);
        try {
            if (!authenticated && await useUserStore.getState().hydrateSession() !== "authenticated") return;
            await retryInitialCloudEditor(projectId, flushCanvasLocalSave, resumeCanvasCloudSave);
        } catch {
            setFailed(true);
        } finally {
            setRetrying(false);
        }
    };
    const download = async () => {
        if (!canDownload || !project) return;
        setBackupError("");
        try {
            await backup.run((options) => exportCanvasProjects([project], `${project.title}-未同步内容`, options));
        } catch (error) {
            setBackupError(error instanceof Error ? error.message : "备份未完成，画布内容仍保留");
        }
    };
    const title = !authenticated ? "账号连接暂时中断" : !online ? "连接已中断" : project ? "画布暂时无法同步" : "暂时无法加载画布";
    const hint =
        localReadStatus === "error"
            ? "本机内容暂时无法读取。可以返回项目列表，恢复后再重试同步。"
            : localSaveError
              ? "本机内容暂时未能保存。可以先下载保留，再重试同步。"
              : !online
                ? "请恢复网络后重试。同步会继续使用当前画布原来的请求，不会重复创建项目。"
                : "可以重试同步或返回项目列表；本机内容仍会保留。";
    return (
        <Modal open title={title} closable={false} maskClosable={false} centered footer={null}>
            <div data-canvas-editor-controls>
                <p className="leading-6">{hint}</p>
                {failed ? (
                    <p role="alert" className="mt-2">
                        暂时无法完成，请稍后重试。
                    </p>
                ) : null}
                {backup.active ? <CanvasBackupProgress progress={backup.progress} onCancel={backup.cancel} /> : null}
                {backupError ? <p role="alert" className="mt-2">{backupError}</p> : null}
                <div className="mt-5 flex flex-wrap justify-end gap-2">
                    <Button onClick={() => navigate("/canvas")}>返回项目列表</Button>
                    {canDownload ? <Button disabled={backup.active} onClick={() => void download()}>下载本页内容</Button> : null}
                    {project ? (
                        <Button type="primary" loading={retrying} onClick={() => void retry()}>
                            重试同步
                        </Button>
                    ) : null}
                </div>
            </div>
        </Modal>
    );
}

export function initialCloudEditorIsLoading(input: { online: boolean; blocked: boolean; hasProject: boolean; localReadStatus: "pending" | "ready" | "error"; localSaveError: boolean }) {
    return input.online && !input.blocked && input.hasProject && input.localReadStatus !== "error" && !input.localSaveError;
}

export async function retryInitialCloudEditor(projectId: string, flushLocal: (projectId: string) => Promise<unknown>, resumeCloud: (projectId: string) => Promise<unknown>) {
    await flushLocal(projectId);
    await resumeCloud(projectId);
}

export function canvasEditorRecoveryCopy(input: { authenticated: boolean; state: EditorStatus; reason?: EditorFailureReason; held: boolean; needsLatest: boolean; localEditing?: boolean }) {
    if (input.localEditing) return {
        title: "连接已中断，本机可继续编辑",
        hint: "当前画布可继续修改节点和文字，修改会先尝试保存在本机，请留意保存状态。恢复连接后会先核对编辑权和云端版本，再继续同步。生成和云端保存暂不可用。",
    };
    if (!input.authenticated) return {
        title: "连接暂时中断",
        hint: "暂时无法确认账号连接，已保留当前画布并暂停编辑。连接恢复后可以在这里继续。",
    };
    if (input.reason === "account") return {
        title: "账号登录已失效",
        hint: "当前画布和输入已保留。重新登录后会先确认编辑权和云端版本。",
    };
    if (input.reason === "access") return {
        title: "画布编辑权限已失效",
        hint: "服务器已拒绝当前编辑权限，已暂停写入。请重新确认账号或画布编辑位置。",
    };
    if (input.reason === "expired") return {
        title: "画布编辑授权已到期",
        hint: "当前画布和输入已保留。重新连接会先确认编辑权和云端版本，再恢复编辑。",
    };
    if (input.reason === "server") return {
        title: "服务器暂时无法确认编辑权限",
        hint: "当前画布和输入已保留。重新连接会先确认编辑权和云端版本，再恢复编辑。",
    };
    if (input.state === "offline" || input.reason === "network") return {
        title: "连接暂时中断",
        hint: "请检查网络连接后重试，当前画布和输入仍然保留。",
    };
    if (input.needsLatest) return {
        title: "有此前未同步的内容",
        hint: "当前设备保留了未同步内容。可以先下载保留，再加载这个画布的最新内容继续；不会另外创建项目。",
    };
    if (input.state === "lost") return {
        title: "画布连接需要重新确认",
        hint: "当前画布和输入已保留。重新连接后会核对云端内容，再继续同步。",
    };
    if (input.held) return {
        title: "画布仍由旧版页面编辑",
        hint: "新版支持多页面共同编辑，但这个画布仍有旧版页面占用。确认接管后，旧版页面停止编辑，本页核对最新内容后继续。",
    };
    return { title: "加载失败", hint: "请稍后重试，已有内容仍保留。" };
}

export function canvasOpenFailureMessage(stage: string, error: unknown) {
    const code = canvasDiagnosticErrorCode(error);
    if (code === "HTTP_401") return "登录已失效，请重新登录后继续。";
    if (code === "HTTP_403" || code === "CANVAS_EDITOR_LOST") return "当前编辑权限已变化，请重新确认编辑位置。";
    if (code === "HTTP_404") return "暂时找不到这个云端画布，请返回项目列表核对。";
    if (code === "PLATFORM_RESPONSE_INVALID") return "画布返回内容暂时无法识别，请稍后重试。";
    if (code === "PLATFORM_RESPONSE_TIMEOUT") return "读取画布回应超时，请重试连接；已有内容仍保留。";
    if (code === "PLATFORM_RESPONSE_ABORTED" || code === "PLATFORM_RESPONSE_INTERRUPTED") return "读取画布回应时连接中断，请重试连接；已有内容仍保留。";
    if (code === "LOCAL_STORAGE_QUOTA") return "本机存储空间不足，请释放空间后重试；不要清除画布数据。";
    if (stage === "local_read" || stage === "local_save" || stage === "local_adoption") return "本机内容暂时无法读取或保存，请稍后重试；已有内容没有删除。";
    if (stage === "save_recovery") return "未能完成原有内容的同步核对，请稍后重试；已有内容没有删除。";
    return "暂时无法读取云端画布，请检查连接后重试；已有内容没有删除。";
}

function CloudEditor({ projectId, cloudId, userId, children }: { projectId: string; cloudId: string; userId: string; children: ReactNode }) {
    const navigate = useNavigate();
    const recoveryTitleId = useId();
    const authenticated = useUserStore((state) => state.sessionStatus === "authenticated" && state.user?.id === userId);
    const localAccount = useUserStore((state) => (state.sessionStatus === "authenticated" || state.sessionStatus === "unavailable") && state.user?.id === userId);
    const previouslyAuthenticated = useRef(authenticated);
    const client = useMemo(() => canvasEditorSession(cloudId, userId), [cloudId, userId]);
    const session = useSyncExternalStore(client.subscribe, client.getSnapshot);
    useCanvasOpenMilestone("editor_owned", session.state === "owned");
    const cloudState = useCanvasStore((state) => state.projects.find((project) => project.id === projectId)?.cloud?.state);
    const localConflict = useCanvasLocalSaveStatus((state) => state.conflicts[projectId]);
    const localSaveError = useCanvasLocalSaveStatus((state) => state.error);
    const [mounted, setMounted] = useState(false);
    const [ready, setReady] = useState(false);
    const [needsLatest, setNeedsLatest] = useState(false);
    const [failed, setFailed] = useState<string | false>(false);
    const [retryableReadFailure, setRetryableReadFailure] = useState(false);
    const [loading, setLoading] = useState(false);
    const [edition, setEdition] = useState(0);
    const [retryVersion, setRetryVersion] = useState(0);
    const backup = useCanvasBackupOperation();
    const [backupError, setBackupError] = useState("");
    const preparing = useRef(false);
    const readController = useRef<AbortController | null>(null);
    const reconnectPending = useRef(false);
    const [reconnectStage, setReconnectStage] = useState<"local_save" | "account_check" | "editor_check" | null>(null);
    const wasOwned = useRef(false);
    const mustRefresh = useRef(false);
    const live = useRef(false);
    const activeRef = useRef(false);
    const editorElement = useRef<HTMLDivElement>(null);
    const dialogControls = useRef<HTMLDivElement>(null);
    const interruptedFocus = useRef<HTMLElement | null>(null);
    const acceptingBoundaryUpdate = useRef(false);
    const inputPaused = useRef(false);
    const invalidationListeners = useMemo(() => new Set<() => void>(), []);
    const invalidateOperations = useCallback(() => invalidationListeners.forEach(listener => listener()), [invalidationListeners]);
    const subscribeInvalidation = useCallback((listener: () => void) => {
        invalidationListeners.add(listener);
        return () => { invalidationListeners.delete(listener); };
    }, [invalidationListeners]);
    useEffect(() => {
        live.current = true;
        return () => {
            live.current = false;
            readController.current?.abort();
            invalidateOperations();
        };
    }, [invalidateOperations]);
    // Claim the retained session before the browser paints. Otherwise a cached
    // normal `released` snapshot can briefly render as a takeover prompt while
    // the new open request is still in flight.
    useLayoutEffect(() => {
        const unsubscribe = client.subscribeDiagnostics(entry => {
            reportCanvasDiagnostic({ localProjectId: projectId, ownerId: userId, category: "sync",
                event: entry.outcome === "failed" ? "editor_check_failed" : entry.slow ? "editor_check_slow" : "editor_check_recovered",
                stage: entry.action, code: entry.code, status: entry.status, readStage: entry.readStage,
                durationMs: Math.max(0, Math.round(entry.durationMs)), scope: entry.after, outcome: entry.outcome, editorTiming: entry.editorTiming });
        });
        const release = client.retain();
        return () => { unsubscribe(); release(); };
    }, [client, projectId, userId]);
    useEffect(() => {
        if (authenticated && !previouslyAuthenticated.current) void client.retry();
        previouslyAuthenticated.current = authenticated;
    }, [authenticated, client]);
    useEffect(() => {
        const offline = () => client.interruptOffline();
        const online = () => {
            void client.retry();
        };
        const visible = () => {
            if (document.visibilityState === "visible" && !["held", "lost"].includes(client.getSnapshot().state)) online();
        };
        window.addEventListener("offline", offline);
        window.addEventListener("online", online);
        document.addEventListener("visibilitychange", visible);
        return () => {
            window.removeEventListener("offline", offline);
            window.removeEventListener("online", online);
            document.removeEventListener("visibilitychange", visible);
        };
    }, [client]);
    const beginRead = () => {
        readController.current?.abort();
        const controller = new AbortController();
        readController.current = controller;
        return controller;
    };
    const readIsCurrent = (controller: AbortController) => {
        const account = useUserStore.getState();
        const project = useCanvasStore.getState().openProject(projectId);
        return live.current && !controller.signal.aborted && readController.current === controller
            && account.sessionStatus === "authenticated" && account.user?.id === userId
            && project?.cloud?.userId === userId && project.cloud.cloudProjectId === cloudId && client.checkInput();
    };
    const reportOpenFailure = (stage: string, error: unknown) => {
        const details = error && typeof error === "object" ? error as { status?: number; requestId?: string; code?: string; name?: string } : {};
        setRetryableReadFailure(["summary_read", "document_read"].includes(stage) && (
            [408, 425, 500, 502, 503, 504].includes(details.status || 0)
            || details.status === undefined && ["TypeError", "TimeoutError", "AbortError"].includes(details.name || "")
            || ["PLATFORM_RESPONSE_TIMEOUT", "PLATFORM_RESPONSE_ABORTED", "PLATFORM_RESPONSE_INTERRUPTED"].includes(details.code || "")
        ));
        if (details.status === 401 || details.status === 403 || details.status === 404) client.denyAccess(details.status);
        reportCanvasDiagnostic({ localProjectId: projectId, ownerId: userId, category: "display", event: "editor_prepare", stage, outcome: "failed", code: canvasDiagnosticErrorCode(error), status: details.status, errorId: details.requestId });
        setFailed(canvasOpenFailureMessage(stage, error));
    };
    const readOptions = (controller: AbortController, stage: string) => ({
        retryRead: true,
        onReadRetry: (error: unknown) => {
            if (readIsCurrent(controller)) reportCanvasDiagnostic({ localProjectId: projectId, ownerId: userId, category: "display", event: "editor_read_retry", stage, outcome: "started", code: canvasDiagnosticErrorCode(error) });
        },
    });
    const reloadLatest = async (confirmedContent?: import("@/types/canvas-cloud").CanvasCloudLocalSnapshot, reason = "editor_recovery", controller = beginRead()) => {
        if (!readIsCurrent(controller)) return;
        let stage = "document_read";
        const before = useCanvasStore.getState().openProject(projectId);
        reportCanvasDiagnostic({ localProjectId: projectId, category: "display", event: "editor_reload", stage: reason, outcome: "started", revision: before?.cloud?.revision });
        setLoading(true);
        setFailed(false);
        setReady(false);
        try {
            const outcome = await loadLatestCanvasForEditor({
                loadLatest: () => openCanvasCloudProject(cloudId, useCanvasStore.getState().importProject, undefined, {
                    confirmedContent, reuseLocal: false, signal: controller.signal, ...readOptions(controller, stage),
                    onCommitStarted: () => {
                        if (!readIsCurrent(controller)) throw new DOMException("已停止读取画布", "AbortError");
                        stage = "local_adoption";
                    },
                }),
                hasInput: () => readIsCurrent(controller),
                acceptContent: () => client.setContentReady(),
            });
            if (outcome === "interrupted") {
                reportCanvasDiagnostic({ localProjectId: projectId, category: "display", event: "editor_reload", stage: reason, outcome: "failed", code: "EDITOR_INTERRUPTED" });
                return;
            }
            mustRefresh.current = false;
            setNeedsLatest(false);
            reportCanvasDiagnostic({ localProjectId: projectId, category: "display", event: "editor_reload", stage: reason, revision: useCanvasStore.getState().openProject(projectId)?.cloud?.revision });
            setEdition((value) => value + 1);
            setMounted(true);
            setReady(true);
        } catch (error) {
            if (!readIsCurrent(controller)) return;
            reportCanvasDiagnostic({ localProjectId: projectId, category: "display", event: "editor_reload", stage: reason, outcome: "failed", code: canvasDiagnosticErrorCode(error) });
            reportOpenFailure(stage, error);
        } finally {
            if (live.current && readController.current === controller) setLoading(false);
        }
    };
    const syncInputBoundary = useCallback(() => {
        // Session subscription, React effect and handover can observe the same
        // loss of access. Finish once per editable period, not per observer;
        // no new gesture is accepted until active resets this flag.
        if (inputPaused.current) return;
        inputPaused.current = true;
        const focused = document.activeElement;
        if (focused instanceof HTMLElement && editorElement.current?.contains(focused)) {
            interruptedFocus.current = focused;
        }
        invalidateOperations();
        acceptingBoundaryUpdate.current = true;
        try {
            flushSync(() => {
                // Only commit the canvas draft. Independent app dialogs retain
                // their own input focus while document access is paused.
                if (focused instanceof HTMLElement && editorElement.current?.contains(focused)) focused.blur();
                window.dispatchEvent(new Event("blur"));
            });
        } finally {
            acceptingBoundaryUpdate.current = false;
        }
    }, [invalidateOperations]);
    useEffect(() => {
        // Finish the focused draft before React makes the canvas inert and the
        // dialog moves focus. A passive render effect runs too late for onBlur.
        const unsubscribeUser = useUserStore.subscribe((current, previous) => {
            if (current.sessionStatus !== "authenticated" || current.user?.id !== userId) { readController.current?.abort(); invalidateOperations(); }
            if (previous.sessionStatus === "authenticated" && previous.user?.id === userId
                && current.sessionStatus === "unavailable" && current.user?.id === userId && !client.hasLocalInput()) syncInputBoundary();
        });
        let previousState = client.getSnapshot().state;
        const unsubscribeEditor = client.subscribe(() => {
            const next = client.getSnapshot().state;
            if (next !== "owned") readController.current?.abort();
            if (next !== previousState && next !== "owned" && !client.hasLocalInput()) syncInputBoundary();
            previousState = next;
        });
        const unsubscribeProject = useCanvasStore.subscribe((state, previous) => {
            const project = state.projects.find(item => item.id === projectId);
            const before = project?.cloud?.state === "conflict" ? previous.projects.find(item => item.id === projectId) : undefined;
            // Explicit recovery starts while a conflict already exists. Only a
            // new conflict/version invalidates that read; unrelated canvas
            // publications must not repeatedly cancel the requested recovery.
            const newConflict = project?.cloud?.state === "conflict" && (
                before?.cloud?.state !== "conflict"
                || before.cloud.revision !== project.cloud.revision
                || before.cloud.remoteRevision !== project.cloud.remoteRevision
            );
            if (project?.cloud?.cloudProjectId !== cloudId || project.cloud.userId !== userId || newConflict) { readController.current?.abort(); invalidateOperations(); }
        });
        const unsubscribeConflict = useCanvasLocalSaveStatus.subscribe((state, previous) => {
            if (state.conflicts[projectId] && state.conflicts[projectId] !== previous.conflicts[projectId]) { readController.current?.abort(); invalidateOperations(); }
            if (state.error && !previous.error) syncInputBoundary();
        });
        return () => { unsubscribeUser(); unsubscribeEditor(); unsubscribeProject(); unsubscribeConflict(); };
    }, [client, syncInputBoundary, userId, projectId, cloudId, invalidateOperations]);
    useEffect(() => {
        if (!authenticated || session.state !== "owned") {
            const keepLocalInput = localAccount && mounted && ready && !needsLatest && !localConflict && cloudState !== "conflict" && client.hasLocalInput();
            if (!keepLocalInput) syncInputBoundary();
            if (session.state !== "owned") {
                if (!keepLocalInput) setReady(false);
                wasOwned.current = false;
            }
            return;
        }
        if (wasOwned.current || preparing.current) return;
        wasOwned.current = true;
        preparing.current = true;
        const controller = beginRead();
        let stage = "summary_read";
        let cancelled = false;
        const recoveryToken = client.getSnapshot().permissionRecoveryToken;
        const stillCurrent = () => !cancelled && client.getSnapshot().permissionRecoveryToken === recoveryToken && readIsCurrent(controller);
        void (async () => {
            setFailed(false);
            try {
                if (mounted && !mustRefresh.current) {
                    // Confirm the server's version while uploads remain paused.
                    // Read local state AFTER the GET: a previous in-flight save
                    // may have published a newer confirmed revision meanwhile.
                    const remote = await getCanvasProjectSummary(cloudId, controller.signal, readOptions(controller, "summary_read"));
                    if (!stillCurrent()) return;
                    const local = useCanvasStore.getState().openProject(projectId);
                    if (canResumeMountedCanvas({ mounted, mustRefresh: mustRefresh.current, remoteRevision: remote.revision,
                        localRevision: local?.cloud?.revision, localState: local?.cloud?.state,
                        localConflict: Boolean(useCanvasLocalSaveStatus.getState().conflicts[projectId]) })) {
                        client.setContentReady();
                        setNeedsLatest(false);
                        setReady(true);
                        // The existing queue owns retries, errors and CAS. Its
                        // upload completion is not an input-readiness condition.
                        void resumeCanvasCloudSave(projectId).catch((error) => {
                            // Network/CAS failures publish the queue's status.
                            // A thrown local persistence failure must stay visible.
                            if (stillCurrent()) { setReady(false); reportOpenFailure("save_recovery", error); }
                        });
                        return;
                    }
                    // A changed server version needs reconciliation. Finish the
                    // focused draft before pausing input, then use the original
                    // durable queue/conflict rules; never reload over local input.
                    syncInputBoundary();
                    setReady(false);
                }
                if (!mounted && !mustRefresh.current) {
                    const remote = await getCanvasProjectSummary(cloudId, controller.signal, readOptions(controller, "summary_read"));
                    if (!stillCurrent()) return;
                    const local = useCanvasStore.getState().openProject(projectId);
                    stage = "local_read";
                    if (local?.cloud?.revision && await canReuseConfirmedCanvasProject(local, local.cloud.revision) && stillCurrent()) {
                        if (remote.revision !== local.cloud.revision) {
                            await reloadLatest(undefined, "editor_recovery", controller);
                            return;
                        }
                        client.setContentReady();
                        setNeedsLatest(false);
                        setMounted(true);
                        setReady(true);
                        return;
                    }
                }
                if (!stillCurrent()) return;
                stage = "local_save";
                await flushCanvasLocalSave(projectId);
                if (!stillCurrent()) return;
                // Taking ownership does not mean the local draft is disposable.
                // Reconcile it through the same durable save queue used on open.
                if (!localConflict) {
                    client.setContentReady();
                    stage = "save_recovery";
                    const reconciliation = await resumeCanvasCloudSave(projectId);
                    // resumeCanvasCloudSave publishes the ledger's confirmed revision into
                    // the in-memory project. Make that summary durable before comparing it
                    // with the remote revision, otherwise a refresh can reopen an already
                    // current canvas as if it were stale.
                    if (!stillCurrent()) return;
                    stage = "local_save";
                    await flushCanvasLocalSave(projectId);
                    // A drained result with a confirmed revision is the server receipt
                    // for the exact queued reconciliation. Independent media work may
                    // keep the display summary at `syncing`. During the first mount the
                    // page-level receipt registry does not exist yet, so this receipt is
                    // the only safe gate for loading the server's merged document.
                    if (hasQueuedCanvasDocumentReceipt({
                        queued: reconciliation.queued,
                        state: reconciliation.summary?.state,
                        revision: reconciliation.summary?.revision,
                    })) {
                        if (!stillCurrent()) return;
                        await reloadLatest(undefined, "editor_recovery", controller);
                        return;
                    }
                }
                if (!stillCurrent()) return;
                const local = useCanvasStore.getState().openProject(projectId);
                stage = "summary_read";
                const remote = await getCanvasProjectSummary(cloudId, controller.signal, readOptions(controller, "summary_read"));
                if (!stillCurrent()) return;
                const decision = decideOwnedCanvasOpen({
                    mustRefresh: mustRefresh.current,
                    remoteRevision: remote.revision,
                    localRevision: local?.cloud?.revision,
                    localState: local?.cloud?.state,
                    localConflict: Boolean(localConflict),
                });
                if (decision === "reload_latest") await reloadLatest(undefined, "editor_recovery", controller);
                else if (decision === "needs_latest") setNeedsLatest(true);
                else {
                    mustRefresh.current = false;
                    setNeedsLatest(false);
                    setMounted(true);
                    setReady(true);
                }
            } catch (error) {
                if (stillCurrent()) reportOpenFailure(stage, error);
            } finally {
                preparing.current = false;
                if (cancelled && live.current) {
                    wasOwned.current = false;
                    setRetryVersion(value => value + 1);
                }
            }
        })();
        return () => { cancelled = true; controller.abort(); };
    }, [authenticated, localAccount, client, cloudId, projectId, session.state, retryVersion, syncInputBoundary]);
    useEffect(() => {
        if (!failed || !retryableReadFailure || !authenticated || session.state !== "owned" || needsLatest || localConflict || cloudState === "conflict" || localSaveError) return;
        // Permission recovery can succeed while the subsequent version read
        // still fails. Retry that existing read at the renewal cadence as well.
        const timer = window.setTimeout(() => { wasOwned.current = false; setRetryVersion(value => value + 1); }, 5000);
        return () => window.clearTimeout(timer);
    }, [failed, retryableReadFailure, authenticated, session.state, needsLatest, localConflict, cloudState, localSaveError]);
    useEffect(() => {
        if (cloudState === "conflict" || localConflict) {
            setReady(false);
            setNeedsLatest(true);
        }
    }, [cloudState, localConflict]);
    const active = localAccount && mounted && ready && !needsLatest && !localConflict && cloudState !== "conflict" && !localSaveError && client.hasLocalInput();
    activeRef.current = active;
    useLayoutEffect(() => { if (active) inputPaused.current = false; }, [active]);
    const accessChecks = useMemo(() => {
        const identityIsCurrent = () => {
            if (!live.current) return false;
            const currentUser = useUserStore.getState();
            const currentProject = useCanvasStore.getState().projects.find((candidate) => candidate.id === projectId);
            const canFinishInput = acceptingBoundaryUpdate.current && currentUser.sessionStatus === "unavailable";
            const canContinueLocally = currentUser.sessionStatus === "unavailable" && client.hasLocalInput();
            return (currentUser.sessionStatus === "authenticated" || canFinishInput || canContinueLocally) && currentUser.user?.id === userId && currentProject?.cloud?.userId === userId && currentProject.cloud.cloudProjectId === cloudId;
        };
        return createCanvasEditorAccess({
            isCurrent: identityIsCurrent,
            // Finishing an already focused draft is the only exception during
            // the synchronous boundary update; it must never authorize a new action.
            isActive: () => activeRef.current && ["authenticated", "unavailable"].includes(useUserStore.getState().sessionStatus),
            hasInput: () => useUserStore.getState().sessionStatus === "authenticated" && client.hasInput(),
            hasLocalInput: client.hasLocalInput,
            isAcceptingBoundaryUpdate: () => acceptingBoundaryUpdate.current,
            subscribeInvalidation,
        });
    }, [client, cloudId, projectId, userId, subscribeInvalidation]);
    const cloudEditable = authenticated && active && client.hasInput();
    const access = useMemo(() => ({ editable: active, cloudEditable, ...accessChecks }), [accessChecks, active, cloudEditable]);
    useEffect(() => {
        const guard = (event: Event) => {
            const target = event.target as Element | null;
            if (target?.closest?.("[data-canvas-editor-controls]")) return;
            // Independent app dialogs remain usable while the canvas itself is
            // inert. This does not release canvas input or global shortcuts.
            if (target?.closest?.('[role="dialog"]') && !editorElement.current?.contains(target)) return;
            if (!active || !client.hasLocalInput()) {
                const key = event as KeyboardEvent;
                if (event.type === "paste" || (event.type === "keydown" && !key.repeat && (key.ctrlKey || key.metaKey) && ["c", "v"].includes(key.key.toLowerCase()))) {
                    reportCanvasDiagnostic({ localProjectId: projectId, ownerId: userId, category: "operation", event: "clipboard_blocked", stage: "editor_boundary", code: !active ? "EDITOR_INACTIVE" : "EDITOR_INPUT_LOST", outcome: "failed" });
                }
                event.preventDefault();
                event.stopImmediatePropagation();
            }
        };
        const events = ["pointerdown", "keydown", "paste", "drop"];
        events.forEach((name) => window.addEventListener(name, guard, true));
        return () => events.forEach((name) => window.removeEventListener(name, guard, true));
    }, [active, client, projectId, userId]);
    const register = useMemo(
        () => (callback: () => Promise<void>) =>
            client.registerHandover(async () => {
                syncInputBoundary();
                await callback();
            }),
        [client, syncInputBoundary],
    );
    const takeOver = async () => {
        mustRefresh.current = true;
        setNeedsLatest(false);
        setFailed(false);
        await client.takeover();
    };
    const download = async () => {
        setBackupError("");
        try {
            const project = useCanvasStore.getState().openProject(projectId);
            if (project) await backup.run((options) => exportCanvasProjects([project], `${project.title}-未同步内容`, options));
        } catch (error) {
            setBackupError(error instanceof Error ? error.message : "备份未完成，画布内容仍保留");
        }
    };
    const held = session.state === "held";
    // A cached release receipt is normal between mounts. It is not a failed
    // load; retain() will claim the session before exposing document input.
    const busy = !localSaveError && authenticated && (["checking", "waiting", "yielding", "released"].includes(session.state) || loading || (session.state === "owned" && !failed && !needsLatest && !ready));
    const localEditing = active && (!authenticated || !client.hasInput());
    const retainedEditorStatus = localEditing
        ? "连接恢复中，可继续本机编辑；云端保存和生成已暂停"
        : authenticated && mounted && session.state === "checking"
        ? "正在确认画布编辑权…"
        : authenticated && mounted && session.state === "owned" && !ready && !loading && !failed && !needsLatest && !mustRefresh.current
            ? "正在核对云端版本…"
            : null;
    const disconnected = !authenticated || ["offline", "error", "lost"].includes(session.state);
    const recoveryCopy = canvasEditorRecoveryCopy({ authenticated, state: session.state, reason: session.reason, held, needsLatest, localEditing });
    const title = localSaveError ? "本机保存失败，已暂停编辑" : recoveryCopy.title;
    const showLocalRecovery = (disconnected || localSaveError) && mounted && !busy && !localEditing;
    const restoreEditorFocus = (open: boolean) => {
        if (open || !activeRef.current) return;
        const focused = document.activeElement;
        const closingDialog = dialogControls.current?.closest('[role="dialog"]');
        // Respect any focus the user has already placed outside this dialog.
        if (focused && focused !== document.body && !closingDialog?.contains(focused)) return;
        const previous = interruptedFocus.current;
        interruptedFocus.current = null;
        const target = previous?.isConnected && editorElement.current?.contains(previous)
            && !previous.closest('[inert]') && !previous.matches(':disabled')
            ? previous : editorElement.current;
        target?.focus({ preventScroll: true });
    };
    const hint = localSaveError ? "当前内容仍在此页，请勿刷新或关闭。可先下载本页内容保留，再重试保存。" : recoveryCopy.hint;
    const reconnect = async () => {
        if (reconnectPending.current || preparing.current || loading) return;
        reconnectPending.current = true;
        setFailed(false);
        const started = performance.now();
        let stage = "account_check";
        try {
            if (useCanvasLocalSaveStatus.getState().error) {
                stage = "local_save";
                setReconnectStage("local_save");
                await flushCanvasLocalSave(projectId);
            }
            stage = "account_check";
            setReconnectStage("account_check");
            const status = await useUserStore.getState().hydrateSession();
            if (!live.current || useUserStore.getState().user?.id !== userId) return;
            if (status !== "authenticated") {
                const timedOut = useUserStore.getState().sessionFailure === "timeout";
                setFailed(timedOut ? "登录状态检查超时，请重试连接；当前画布和输入仍保留。" : "暂时无法确认登录状态，请恢复连接后重试。");
                reportCanvasDiagnostic({ localProjectId: projectId, ownerId: userId, category: "sync", event: "reconnect_failed", stage,
                    code: timedOut ? "SESSION_CHECK_TIMEOUT" : "SESSION_UNAVAILABLE", durationMs: Math.round(performance.now() - started), outcome: "failed" });
                return;
            }
            stage = "editor_check";
            setReconnectStage("editor_check");
            await client.retry();
            if (!live.current || useUserStore.getState().user?.id !== userId || client.getSnapshot().state !== "owned" || preparing.current) return;
            wasOwned.current = false;
            setRetryVersion((value) => value + 1);
        } catch (error) {
            if (live.current && useUserStore.getState().user?.id === userId) {
                setFailed(canvasOpenFailureMessage(stage, error));
                reportCanvasDiagnostic({ localProjectId: projectId, ownerId: userId, category: "sync", event: "reconnect_failed", stage,
                    code: canvasDiagnosticErrorCode(error), durationMs: Math.round(performance.now() - started), outcome: "failed" });
            }
        } finally {
            reconnectPending.current = false;
            if (live.current) setReconnectStage(null);
        }
    };
    const reconnectProgress = reconnectStage === "local_save" ? "正在重试本机保存…"
        : reconnectStage === "account_check" ? "正在检查登录状态…"
        : reconnectStage === "editor_check" ? "正在确认画布编辑权…" : null;
    const recoveryControls = (
        <>
            <p className="leading-6">{hint}</p>
            {reconnectProgress ? <p role="status" className="mt-2">{reconnectProgress}</p> : null}
            {failed ? (
                <p role="alert" className="mt-2">
                    {failed}
                </p>
            ) : null}
            {backup.active ? <CanvasBackupProgress progress={backup.progress} onCancel={backup.cancel} /> : null}
            {backupError ? <p role="alert" className="mt-2">{backupError}</p> : null}
            <div className="mt-5 flex flex-wrap justify-end gap-2">
                <Button onClick={() => navigate("/canvas")}>返回项目列表</Button>
                {!needsLatest && mounted && cloudState !== "synced" && !busy ? <Button disabled={backup.active} onClick={() => void download()}>下载本页内容</Button> : null}
                {authenticated && needsLatest ? (
                    <>
                        <Button disabled={backup.active} onClick={() => void download()}>下载本页内容</Button>
                        <Button type="primary" loading={loading} onClick={() => void reloadLatest()}>
                            加载最新画布并继续
                        </Button>
                    </>
                ) : authenticated && held ? (
                    <Button type="primary" onClick={() => void takeOver()}>
                        确认接管画布
                    </Button>
                ) : (
                    <Button
                        loading={busy || reconnectStage !== null}
                        onClick={reconnect}
                    >
                        {localSaveError ? "重试保存" : "重新连接"}
                    </Button>
                )}
            </div>
        </>
    );
    return (
        <CanvasEditorAccessContext.Provider value={access}>
            <HandoverContext.Provider value={register}>
                {mounted ? (
                    <div key={edition} ref={editorElement} tabIndex={-1} className="h-full outline-none" inert={!active}>
                        {children}
                    </div>
                ) : null}
                {!active && busy && !retainedEditorStatus ? (
                    <div role="status">
                        <Spin fullscreen description={session.state === "waiting" || session.state === "yielding" || (!loading && mustRefresh.current) ? "正在接管画布…" : loading ? "正在读取最新画布…" : !mounted ? "加载中…" : "正在确认画布编辑权…"} styles={loadingStyles} />
                    </div>
                ) : null}
                {retainedEditorStatus ? (
                    <div className="pointer-events-none fixed inset-x-4 top-20 flex justify-center" style={{ zIndex: 900 }}>
                        <div data-canvas-editor-controls role="status" aria-label={retainedEditorStatus} className="pointer-events-auto rounded-md px-3 py-2 text-xs" style={{ background: "var(--background)", color: "var(--foreground)" }}>
                            {retainedEditorStatus}
                            {localEditing ? <button type="button" className="ml-3 underline underline-offset-4 disabled:opacity-50" disabled={reconnectStage !== null} onClick={reconnect}>{reconnectProgress ?? "重新连接"}</button> : null}
                            {localEditing && failed ? <p role="alert" className="mt-1">{failed}</p> : null}
                        </div>
                    </div>
                ) : null}
                {showLocalRecovery ? (
                    <div className="pointer-events-none fixed inset-x-4 top-20 flex justify-center" style={{ zIndex: 900 }}>
                        <div ref={dialogControls} data-canvas-editor-controls role="dialog" aria-modal="false" aria-labelledby={recoveryTitleId} className="pointer-events-auto w-full max-w-xl">
                            <Card size="small" title={<span id={recoveryTitleId}>{title}</span>} className="shadow-xl">
                                {recoveryControls}
                            </Card>
                        </div>
                    </div>
                ) : (
                    <Modal open={!active && !busy} afterOpenChange={restoreEditorFocus} focusable={{ focusTriggerAfterClose: false }} title={title} closable={false} maskClosable={false} centered footer={null}>
                        <div ref={dialogControls} data-canvas-editor-controls
                            data-canvas-recovery-source={localConflict ? `local:${localConflict.reason}` : cloudState === "conflict" ? "cloud" : "open-decision"}>
                            {recoveryControls}
                        </div>
                    </Modal>
                )}
            </HandoverContext.Provider>
        </CanvasEditorAccessContext.Provider>
    );
}
