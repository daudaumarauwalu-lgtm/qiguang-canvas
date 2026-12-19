import { APP_LAYERS } from "@/lib/app-layers";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { canvasSyncStatusModel, type CanvasSyncStatusInput } from "@/lib/canvas/canvas-sync-status";
import { useThemeStore } from "@/stores/use-theme-store";
import { useUserStore } from "@/stores/use-user-store";
import { CanvasSaveTimingDiagnostics } from "./canvas-save-timing-diagnostics";
import { canvasPopoverLayout } from "./canvas-popover-layout";

export function CanvasSyncStatus({ label = "本地自动保存", onRetrySave, lastSavedAt, ...input }: CanvasSyncStatusInput & { historyDiagnosticScope?: { accountId: string; projectId: string }; label?: string; lastSavedAt?: number; onRetrySave?: () => Promise<void> }) {
    const { t } = useTranslation();
    const timingAccountId = useUserStore(state => state.user?.id);
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [open, setOpen] = useState(false);
    const [retrying, setRetrying] = useState(false);
    const retryingRef = useRef(false);
    const model = canvasSyncStatusModel(input);
    const retrySave = async () => {
        if (!onRetrySave || retryingRef.current) return;
        retryingRef.current = true;
        setRetrying(true);
        try {
            await onRetrySave();
        } catch {
            // The existing save command publishes the durable failure state.
        } finally {
            retryingRef.current = false;
            setRetrying(false);
        }
    };
    const detailsRef = useRef<HTMLDetailsElement>(null);
    const panelRef = useRef<HTMLElement>(null);
    const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
        // Saving remains the page's existing command, including after the user
        // closes this disclosure and focus stays on its summary.
        if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "s") return;
        event.stopPropagation();
        if (event.key === "Escape" && detailsRef.current) {
            detailsRef.current.open = false;
            detailsRef.current.querySelector("summary")?.focus();
        }
    };
    const [anchorRect, setAnchorRect] = useState<DOMRect | null>(null);
    useEffect(() => {
        if (!open) return;
        const update = () => setAnchorRect(detailsRef.current?.getBoundingClientRect() || null);
        const outside = (event: PointerEvent) => {
            if (detailsRef.current?.contains(event.target as Node) || panelRef.current?.contains(event.target as Node)) return;
            if (detailsRef.current) detailsRef.current.open = false;
        };
        update();
        window.addEventListener("resize", update);
        window.addEventListener("scroll", update, true);
        window.visualViewport?.addEventListener("resize", update);
        document.addEventListener("pointerdown", outside, true);
        return () => {
            window.removeEventListener("resize", update);
            window.removeEventListener("scroll", update, true);
            window.visualViewport?.removeEventListener("resize", update);
            document.removeEventListener("pointerdown", outside, true);
        };
    }, [open]);
    const panelLayout = open && anchorRect ? canvasPopoverLayout(anchorRect, "bottomLeft", 356, detailsRef.current) : null;
    return (
        <details
            ref={detailsRef}
            onToggle={(event) => setOpen(event.currentTarget.open)}
            className="relative shrink-0 text-xs"
            data-canvas-sync-status
            data-sync-state={model.state}
            data-canvas-no-zoom
            onPointerDown={(event) => event.stopPropagation()}
            onKeyDown={handleKeyDown}
        >
            <summary className="cursor-pointer whitespace-nowrap font-medium underline decoration-dotted underline-offset-4" aria-label={label} title={model.message}>
                {label}{model.count > 0 ? `（${model.count}）` : model.state === "attention" ? " · 待处理" : ""}
            </summary>
            {panelLayout
                ? createPortal(
                      <section
                          ref={panelRef}
                          data-canvas-no-zoom
                          className="overflow-y-auto overscroll-contain rounded-lg border p-3 text-xs"
                          style={{ ...panelLayout, maxHeight: Math.min(420, panelLayout.maxHeight), zIndex: APP_LAYERS.popup, background: theme.toolbar.panel, color: theme.node.text, borderColor: theme.node.stroke }}
                          aria-label="本地保存详情"
                          onPointerDown={event => event.stopPropagation()}
                          onWheel={event => event.stopPropagation()}
                          onKeyDown={handleKeyDown}
                      >
                          <p role={input.localSaveError ? "alert" : "status"} className="leading-5">
                              {input.localSaveError
                                  ? `本地保存遇到异常：${input.localSaveError}`
                                  : "画布内容与生成的图片、视频均自动保存在你的电脑本地数据目录中，断网也能随时打开查看和编辑。"}
                          </p>
                          {typeof lastSavedAt === "number" && lastSavedAt > 0 && (
                              <p className="mt-1 opacity-70">
                                  最近保存：{new Date(lastSavedAt).toLocaleTimeString("zh-CN", { hour12: false })}
                              </p>
                          )}
                          {onRetrySave && (
                              <button
                                  type="button"
                                  disabled={retrying}
                                  aria-busy={retrying}
                                  className="mt-2 rounded px-1.5 py-1 font-medium underline decoration-dotted underline-offset-4 transition hover:bg-black/5 disabled:cursor-wait disabled:opacity-55 dark:hover:bg-white/10"
                                  onClick={() => void retrySave()}
                              >
                                  {model.recoveryAction === "retry-save"
                                      ? t(retrying ? "canvas.localSave.retrying" : "canvas.localSave.retry")
                                      : retrying ? "正在保存…" : "立即手动保存 (Ctrl+S)"}
                              </button>
                          )}
                          <CanvasSaveTimingDiagnostics key={timingAccountId || "anonymous"} />
                      </section>,
                      document.body,
                  )
                : null}
        </details>
    );
}
