import { useEffect, type RefObject } from "react";
import { sameCanvasSharedTextReceipt } from "@/services/canvas-save-content";
import { App } from "antd";
import { createCanvasCloudReceiptReconciler, createCanvasMediaRecoveryReconciler, planCanvasCloudReceiptPatch } from "@/lib/canvas/canvas-cloud-receipt-patch";
import type { createCanvasDocumentEditor } from "@/lib/canvas/canvas-document-editor";
import type { CanvasEditStamp } from "@/lib/canvas/canvas-edit-order";
import { prepareCanvasCloudReceiptDocument, prepareCanvasMediaRecovery } from "@/services/canvas-cloud-restore";
import type { CanvasCloudSaveReceiptDetail } from "@/services/canvas-cloud-save-receipt";
import { canvasDiagnosticErrorCode, reportCanvasDiagnostic } from "@/services/canvas-change-diagnostics";
import { useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { useUserStore } from "@/stores/use-user-store";
import { canvasSaveDiagnosticKey, recordCanvasSaveDiagnostic, useCanvasSaveDiagnostics } from "@/services/canvas-save-diagnostics";
import { watchCanvasProject } from "@/services/canvas-project-watch";
import { createCanvasInputPointers } from "@/lib/canvas/canvas-input-pointers";
import { getCanvasProject, getCanvasProjectSummary } from "@/services/api/canvas-projects";
import { mergeCanvasSharedTextStates } from '@/lib/canvas/canvas-shared-text-document';

/** UI lifecycle only; document/history, storage, and networking keep their
 * existing owners. Receipt processing never blurs or invalidates operations. */
export function useCanvasCloudReceipt(projectId: string, editor: ReturnType<typeof createCanvasDocumentEditor>, canEdit: () => boolean,
    pendingStamps: RefObject<Record<string, CanvasEditStamp>>, titleStamp: RefObject<CanvasEditStamp | undefined>, ready = false) {
    const { message } = App.useApp();
    useEffect(() => {
        if (!ready || !canEdit()) return;
        const project = useCanvasStore.getState().openProject(projectId);
        const userId = useUserStore.getState().user?.id;
        if (!project?.cloud || project.cloud.userId !== userId) return;
        const cloudId = project.cloud.cloudProjectId;
        if (!cloudId) return;
        const controller = new AbortController();
        void prepareCanvasMediaRecovery({ ...project, ...editor.read() }, cloudId, controller.signal).then(recovered => {
            const user = useUserStore.getState();
            const live = useCanvasStore.getState().openProject(projectId);
            if (controller.signal.aborted || !canEdit() || user.sessionStatus !== "authenticated" || user.user?.id !== userId
                || live?.cloud?.userId !== userId || live.cloud.cloudProjectId !== cloudId || !recovered.size) return;
            const reconcile = createCanvasMediaRecoveryReconciler(recovered);
            const next = reconcile(editor.read());
            if (next === editor.read()) return;
            useCanvasStore.getState().acceptProjectCloudFields(projectId, next, {});
            editor.reconcileRemote(reconcile);
        }).catch(error => {
            if (!controller.signal.aborted) reportCanvasDiagnostic({ localProjectId: projectId, category: "display", event: "cloud_receipt_applied", stage: "cloud_merge", outcome: "failed", code: canvasDiagnosticErrorCode(error) });
        });
        return () => controller.abort();
    }, [projectId, editor, canEdit, ready]);
    useEffect(() => {
        const controller = new AbortController();
        let composing: EventTarget | null = null;
        const pointers = createCanvasInputPointers();
        const compositionWaiters = new Set<() => void>();
        const resume = () => {
            if (!composing && !pointers.size) { compositionWaiters.forEach(resolve => resolve()); compositionWaiters.clear(); }
        };
        const pointerDown = (event: PointerEvent) => { pointers.down(event); };
        const pointerUp = (event: PointerEvent) => { pointers.up(event); queueMicrotask(resume); };
        const touchEnd = (event: TouchEvent) => { pointers.touchEnd(event); queueMicrotask(resume); };
        const blur = () => { pointers.clear(); queueMicrotask(resume); };
        const compositionStart = (event: Event) => { composing = event.target; };
        const compositionEnd = (event: Event) => {
            if (composing !== event.target) return;
            composing = null;
            // React's final composition/input handlers must publish the local
            // draft before merging remote text into that same Yjs document.
            queueMicrotask(resume);
        };
        // Reconcile between pointer gestures, not while dragging/resizing or
        // drawing a selection box. The saved result is retained until release.
        const afterInputGesture = () => composing || pointers.size ? new Promise<void>(resolve => compositionWaiters.add(resolve)) : Promise.resolve();
        document.addEventListener('compositionstart', compositionStart, true);
        document.addEventListener('compositionend', compositionEnd, true);
        // Some keyboards omit compositionend. A real control blur commits its
        // draft; window blur alone must not end an input still holding focus.
        document.addEventListener('focusout', compositionEnd, true);
        document.addEventListener('pointerdown', pointerDown, true);
        window.addEventListener('pointerup', pointerUp, true);
        window.addEventListener('pointercancel', pointerUp, true);
        window.addEventListener('touchend', touchEnd, true);
        window.addEventListener('touchcancel', touchEnd, true);
        window.addEventListener('blur', blur);
        const apply = (detail: CanvasCloudSaveReceiptDetail) => {
            if (!detail?.saved || detail.localProjectId !== projectId) return;
            const current = () => {
                const user = useUserStore.getState();
                const project = useCanvasStore.getState().openProject(projectId);
                return !controller.signal.aborted && canEdit() && user.sessionStatus === "authenticated" && user.user?.id === detail.userId
                    && project?.cloud?.userId === detail.userId && project.cloud.cloudProjectId === detail.cloudProjectId ? project : null;
            };
            const select = () => {
                const project = current();
                if (!project) return [];
                // Include mutations already visible in the editor but not yet
                // delivered by React's persistence effect, and unblurred input.
                useCanvasStore.getState().updateProject(projectId, editor.read(), pendingStamps.current);
                const live = useCanvasStore.getState().openProject(projectId)!;
                return planCanvasCloudReceiptPatch({ version: 1, fields: { ...live.editOrder?.fields, ...pendingStamps.current,
                    ...(titleStamp.current ? { name: titleStamp.current } : {}) } }, detail.saved.document);
            };
            return (async () => {
                await afterInputGesture();
                const paths = select();
                const incomingText = detail.saved.document.sharedText;
                // Our own acknowledged save has no new fields or text. Do not
                // hydrate/project the entire document again during a gesture.
                if (!paths.length && (!incomingText || (sameCanvasSharedTextReceipt(incomingText, editor.read().sharedText)
                    && sameCanvasSharedTextReceipt(incomingText, current()?.sharedText)))) return;
                const mediaNodes = new Set<string>();
                for (const path of paths) {
                    const match = /^document\.nodes\{id=("(?:[^"\\]|\\.)*")\}(?:\.data\.(mediaId|referenceMediaIds))?$/u.exec(path);
                    if (match) mediaNodes.add(JSON.parse(match[1]));
                }
                const restored = await prepareCanvasCloudReceiptDocument(detail.saved, mediaNodes, controller.signal);
                await afterInputGesture();
                if (!current()) return;
                const accepted = select().filter(path => paths.includes(path)); // Typing/dragging continued during descriptor reads.
                const reconcile = createCanvasCloudReceiptReconciler(accepted, detail.saved.document, restored);
                const stamps = Object.fromEntries(accepted.map(path => [path, detail.saved.document.editOrder!.fields[path]]));
                const localText = current()?.sharedText, remoteText = detail.saved.document.sharedText;
                editor.reconcileRemote(reconcile, localText && remoteText ? mergeCanvasSharedTextStates(localText, remoteText) : remoteText, detail.source);
                const next = editor.read();
                const sharedTitle = editor.sharedTitle();
                useCanvasStore.getState().acceptProjectCloudFields(projectId, { ...next, ...(sharedTitle ? { title: sharedTitle } : accepted.includes("name") ? { title: detail.saved.name } : {}) }, stamps);
                reportCanvasDiagnostic({ localProjectId: projectId, category: "display", event: "cloud_receipt_applied", stage: "cloud_merge", revision: detail.saved.revision });
            })().catch(error => {
                if (!current()) return;
                reportCanvasDiagnostic({ localProjectId: projectId, category: "display", event: "cloud_receipt_applied", stage: "cloud_merge", outcome: "failed", code: canvasDiagnosticErrorCode(error) });
                void message.warning({ key: "canvas-cloud-receipt", content: "部分云端更新暂未显示，当前编辑已保留。请稍后重新打开画布核对。" });
                throw error; // The watcher must not acknowledge failed delivery.
            });
        };
        const receive = (event: Event) => { void apply((event as CustomEvent<CanvasCloudSaveReceiptDetail>).detail)?.catch(() => {}); };
        window.addEventListener("canvas-cloud-merged", receive);
        const project = useCanvasStore.getState().openProject(projectId);
        const cloudProjectId = project?.cloud?.cloudProjectId;
        const userId = project?.cloud?.userId;
        const watcher = ready && project && cloudProjectId && userId ? watchCanvasProject({
            summary: () => getCanvasProjectSummary(cloudProjectId, controller.signal),
            read: async () => {
                // A full changed-document read includes decoding/validation.
                // Defer that work too when a pointer/IME gesture is active.
                await afterInputGesture();
                return getCanvasProject(cloudProjectId, controller.signal);
            },
            apply: async saved => {
                await apply({ localProjectId: projectId, cloudProjectId, userId, saved, source: project, mediaComplete: true });
                const previous = useCanvasSaveDiagnostics.getState().entries[canvasSaveDiagnosticKey(userId, projectId)];
                if (!controller.signal.aborted && previous?.stage === "request" && previous.code === "CANVAS_FIELD_UNSUPPORTED")
                    recordCanvasSaveDiagnostic(userId, projectId);
            },
            active: () => !controller.signal.aborted && navigator.onLine && document.visibilityState === "visible" && canEdit()
                && useUserStore.getState().sessionStatus === "authenticated" && useUserStore.getState().user?.id === userId
                && useCanvasStore.getState().openProject(projectId)?.cloud?.cloudProjectId === cloudProjectId,
            later: (fn, ms) => setTimeout(fn, ms), cancel: timer => clearTimeout(timer),
            onError: error => {
                const code = canvasDiagnosticErrorCode(error);
                if (!controller.signal.aborted && code === "CANVAS_FIELD_UNSUPPORTED" && useUserStore.getState().user?.id === userId) {
                    recordCanvasSaveDiagnostic(userId, projectId, { stage: "request", code });
                }
                reportCanvasDiagnostic({ localProjectId: projectId, category: "display", event: "cloud_receipt_applied", stage: "cloud_merge", outcome: "failed", code });
            },
        }) : undefined;
        const wake = () => watcher?.wake();
        window.addEventListener("online", wake);
        document.addEventListener("visibilitychange", wake);
        return () => {
            controller.abort(); composing = null; pointers.clear(); resume();
            document.removeEventListener('compositionstart', compositionStart, true); document.removeEventListener('compositionend', compositionEnd, true);
            document.removeEventListener('focusout', compositionEnd, true);
            document.removeEventListener('pointerdown', pointerDown, true); window.removeEventListener('pointerup', pointerUp, true); window.removeEventListener('pointercancel', pointerUp, true); window.removeEventListener('blur', blur);
            window.removeEventListener('touchend', touchEnd, true); window.removeEventListener('touchcancel', touchEnd, true);
            watcher?.stop(); window.removeEventListener("canvas-cloud-merged", receive); window.removeEventListener("online", wake); document.removeEventListener("visibilitychange", wake);
        };
    }, [projectId, editor, canEdit, pendingStamps, titleStamp, message, ready]);
}
