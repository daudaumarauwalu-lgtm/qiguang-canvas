import { useEffect, useRef } from "react";
import { X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { canvasThemes } from "@/lib/canvas-theme";
import { APP_LAYERS } from "@/lib/app-layers";
import { useThemeStore } from "@/stores/use-theme-store";

export function CanvasShortcutsDialog({ open, onClose, scope = "all" }: { open: boolean; onClose: () => void; scope?: "all" | "video-editor" }) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const root = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (!open) return;
        const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        root.current?.focus();
        const onKey = (event: KeyboardEvent) => {
            // This help layer owns keys while open, including editor shortcuts.
            event.stopImmediatePropagation();
            if (event.key === "Escape") {
                event.preventDefault();
                onClose();
            }
            if (event.key === "Tab") {
                event.preventDefault();
                root.current?.querySelector<HTMLButtonElement>("button")?.focus();
            }
        };
        window.addEventListener("keydown", onKey, true);
        return () => {
            window.removeEventListener("keydown", onKey, true);
            previous?.focus();
        };
    }, [open, onClose]);
    if (!open) return null;
    const groups: { id: string; title: string; rows: [string, string[]][] }[] = [
        {
            id: "creation",
            title: "创作与选择",
            rows: [
                [t("canvas.shortcut.group"), ["Ctrl / Cmd", "G"]],
                [t("canvas.shortcut.ungroup"), ["Ctrl / Cmd", "Shift", "G"]],
                ["复制 / 粘贴", ["Ctrl / Cmd", "C / V"]],
                ["拖动复制节点", ["Alt", "拖动"]],
                [t("canvas.shortcut.selectAll"), ["Ctrl / Cmd", "A"]],
                [t("canvas.shortcut.addSelection"), ["Shift / Cmd", "点击"]],
                [t("canvas.shortcut.boxSelect"), ["拖动空白处"]],
            ],
        },
        {
            id: "navigation",
            title: "移动与缩放",
            rows: [
                [t("canvas.shortcut.toggleTool"), ["Ctrl / Space", "拖动"]],
                [t("canvas.shortcut.wheelPan"), ["滚轮"]],
                [t("canvas.shortcut.zoom"), ["Ctrl", "滚轮"]],
                [t("canvas.shortcut.preciseZoom"), ["缩放滑块"]],
                ["快捷提示词", ["Ctrl / Cmd", "Space"]],
                [t("canvas.shortcut.upload"), ["拖入素材"]],
            ],
        },
        {
            id: "editing",
            title: "保存与编辑",
            rows: [
                [t("canvas.shortcut.save"), ["Ctrl / Cmd", "S"]],
                [t("canvas.undo"), ["Ctrl / Cmd", "Z"]],
                [t("canvas.redo"), ["Ctrl / Cmd", "Shift", "Z"]],
                ["重做（另一组合）", ["Ctrl / Cmd", "Y"]],
                [t("canvas.shortcut.delete"), ["⌫ / Delete"]],
                [t("canvas.shortcut.escape"), ["Esc"]],
            ],
        },
        {
            id: "video-editor",
            title: "视频剪辑",
            rows: [
                ["播放 / 暂停", ["Space"]],
                ["分割当前轨道", ["Ctrl / Cmd", "B"]],
                ["缩放时间线", ["Ctrl / Cmd", "滚轮"]],
                ["裁掉播放头前部分", ["Q"]],
                ["裁掉播放头后部分", ["W"]],
                ["上一帧 / 下一帧", ["← / →"]],
                ["前后移动十帧", ["Shift", "← / →"]],
                ["删除选中片段", ["⌫ / Delete"]],
                ["撤销 / 重做剪辑", ["Ctrl / Cmd", "Z / Shift+Z"]],
                ["关闭剪辑", ["Esc"]],
            ],
        },
    ];
    return (
        <div
            className="pointer-events-auto fixed inset-0 flex items-center justify-center bg-black/40 p-4"
            style={{ zIndex: APP_LAYERS.modal + 10 }}
            data-canvas-shortcuts-ignore
            onPointerDown={(event) => {
                event.stopPropagation();
                if (event.target === event.currentTarget) onClose();
            }}
            onWheel={(event) => event.stopPropagation()}
        >
            <div
                ref={root}
                tabIndex={-1}
                role="dialog"
                aria-modal="true"
                aria-label="快捷键"
                data-shortcuts-help
                className={`relative max-h-[88dvh] w-full ${scope === "video-editor" ? "max-w-[520px]" : "max-w-[1440px]"} overflow-y-auto rounded-2xl border p-6 outline-none sm:p-8`}
                style={{ background: theme.node.panel, color: theme.node.text, borderColor: theme.node.stroke, boxShadow: "0 16px 64px #0003" }}
            >
                <button type="button" aria-label="关闭快捷键" className="absolute right-3 top-3 grid size-9 place-items-center rounded-lg opacity-60 hover:opacity-100" onClick={onClose}>
                    <X className="size-5" />
                </button>
                <div className={scope === "video-editor" ? "grid grid-cols-1" : "grid grid-cols-1 gap-8 sm:grid-cols-2 xl:grid-cols-4"}>
                    {groups.filter((group) => scope === "all" || group.id === scope).map((group) => (
                        <section key={group.title} className="min-w-0 xl:border-l xl:pl-6 xl:first:border-l-0 xl:first:pl-0" style={{ borderColor: theme.node.stroke }}>
                            <h2 className="mb-5 text-base font-semibold" style={{ color: theme.toolbar.accent }}>
                                {group.title}
                            </h2>
                            <div className="space-y-3">
                                {group.rows.map(([label, keys]) => (
                                    <div key={label} className="flex min-h-9 items-center justify-between gap-2 text-sm">
                                        <span style={{ color: theme.node.muted }}>{label}</span>
                                        <span className="flex shrink-0 items-center gap-1">
                                            {keys.map((key, index) => (
                                                <span key={key} className="flex items-center gap-1">
                                                    {index ? <span className="opacity-40">+</span> : null}
                                                    <kbd className="rounded-md border px-1.5 py-1.5 font-sans text-[11px]" style={{ borderColor: theme.node.stroke }}>
                                                        {key}
                                                    </kbd>
                                                </span>
                                            ))}
                                        </span>
                                    </div>
                                ))}
                            </div>
                        </section>
                    ))}
                </div>
                <p className="mt-6 text-[11px]" style={{ color: theme.node.faint }}>
                    视频剪辑快捷键仅在剪辑窗口内生效；输入文字时不会触发剪辑操作。Mac 使用 Cmd。
                </p>
            </div>
        </div>
    );
}
