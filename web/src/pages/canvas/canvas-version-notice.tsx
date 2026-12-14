import { useEffect, useRef, useState } from "react";
import { Button } from "antd";
import { frontendEntry, getDeployedFrontendEntry } from "@/services/api/deployed-frontend";
import { flushCanvasLocalSave, useCanvasLocalReadStatus, useCanvasLocalSaveStatus, useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { canvasSaveDiagnosticKey, useCanvasSaveDiagnostics } from "@/services/canvas-save-diagnostics";
import { hasUnsafeCanvasPagePersistence } from "@/services/canvas-page-persistence";

export async function ensureCanvasRefreshSafe() {
    if (!useCanvasStore.getState().hydrated || useCanvasLocalReadStatus.getState().status !== "ready") return false;
    try { await flushCanvasLocalSave(); } catch { return false; }
    const status = useCanvasLocalSaveStatus.getState();
    return !status.error && !Object.keys(status.conflicts).length && !hasUnsafeCanvasPagePersistence();
}

export function CanvasEditorVersionNotice({ userId, projectId }: { userId?: string | null; projectId: string }) {
    const unsupported = useCanvasSaveDiagnostics(state => !!userId && state.entries[canvasSaveDiagnosticKey(userId, projectId)]?.code === "CANVAS_FIELD_UNSUPPORTED");
    return <CanvasVersionNotice editor unsupported={unsupported} />;
}

export function CanvasVersionNotice({ editor = false, unsupported = false }: { editor?: boolean; unsupported?: boolean } = {}) {
    const [changed, setChanged] = useState(false);
    const [safe, setSafe] = useState(false);
    const [busy, setBusy] = useState(false);
    const mounted = useRef(false);
    useEffect(() => {
        mounted.current = true;
        const current = frontendEntry(document, location.origin);
        if (!current) return () => { mounted.current = false; };
        const controller = new AbortController();
        let checking = false, checkedAt = 0;
        const check = async () => {
            if (checking || document.visibilityState === "hidden" || !navigator.onLine || Date.now() - checkedAt < 60_000) return;
            checking = true; checkedAt = Date.now();
            try {
                const deployed = await getDeployedFrontendEntry(controller.signal);
                if (deployed && deployed !== current && !controller.signal.aborted) {
                    const ready = !editor && await ensureCanvasRefreshSafe();
                    if (!controller.signal.aborted) { setChanged(true); setSafe(ready); }
                }
            } catch { /* Offline or unrecognized HTML is not an update signal. */ }
            finally { checking = false; }
        };
        const wake = () => { void check(); };
        wake();
        window.addEventListener("focus", wake);
        window.addEventListener("online", wake);
        document.addEventListener("visibilitychange", wake);
        return () => {
            mounted.current = false; controller.abort();
            window.removeEventListener("focus", wake);
            window.removeEventListener("online", wake);
            document.removeEventListener("visibilitychange", wake);
        };
    }, [editor]);
    const confirm = async () => {
        if (busy) return;
        setBusy(true);
        const ready = await ensureCanvasRefreshSafe();
        if (!mounted.current) return;
        setSafe(ready); setBusy(false);
        // Recheck on click: edits or a failed write may have occurred since notice.
        if (ready && safe) window.location.reload();
    };
    if (!changed && !unsupported) return null;
    if (editor) return <div role="status" className="pointer-events-none w-max max-w-full text-center rounded-xl bg-white px-4 py-2 text-sm text-neutral-800 shadow">
        {unsupported ? "当前页面无法读取新版画布字段。请先保留本机编辑，返回项目列表后刷新使用新版。" : "画布页面已有更新。请刷新使用新版"}
    </div>;
    return <div role="status" className="flex flex-wrap items-center justify-between gap-3 text-sm">
        <span>{safe ? "页面已有更新，本机修改已妥善保存，可以刷新使用新版。" : "页面已有更新，但仍有内容尚未确认安全保存。请先处理保存提示，再刷新。"}</span>
        <Button type="text" loading={busy} onClick={() => void confirm()}>{safe ? "刷新使用新版" : "重新检查保存状态"}</Button>
    </div>;
}
