import { useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import type { CanvasPromptSnippet } from "@/types/canvas-prompt";
import { canvasThemes } from "@/lib/canvas-theme";
import { appPopupLayer } from "@/lib/app-layers";
import { rebaseCanvasNodeTextSelection } from "./canvas-node-edit-session";

type Theme = (typeof canvasThemes)[keyof typeof canvasThemes];

export function updateSnippetNode(node: HTMLElement, snippet: CanvasPromptSnippet, mode: "chip" | "full") {
    node.dataset.promptSnippet = snippet.id;
    node.dataset.snippetValue = JSON.stringify(snippet);
    node.dataset.snippetModified = String(snippet.text !== snippet.originalText);
    node.textContent = mode === "full" ? snippet.text || "（内容为空）" : `${snippet.title || "未命名"}${snippet.text !== snippet.originalText ? " · 已修改" : ""}`;
    node.title = snippet.text || "内容为空";
    node.setAttribute("aria-label", `编辑${snippet.title || "未命名"}本次提示词`);
}

export function createSnippetNode(snippet: CanvasPromptSnippet, theme: Theme, mode: "chip" | "full") {
    const node = document.createElement("span");
    node.contentEditable = "false";
    node.setAttribute("role", "button");
    node.tabIndex = 0;
    node.className = "mx-0.5 inline-block max-w-full cursor-pointer whitespace-pre-wrap break-words rounded-md border px-1.5 align-middle text-xs";
    Object.assign(node.style, { background: theme.toolbar.panel, borderColor: theme.node.stroke, color: theme.node.text });
    updateSnippetNode(node, snippet, mode);
    return node;
}

export function CanvasPromptSnippetEditor({ snippet, anchor, theme, onChange, onClose }: { snippet: CanvasPromptSnippet; anchor: HTMLElement; theme: Theme; onChange: (text: string) => void; onClose: (restoreFocus: boolean) => void }) {
    const panel = useRef<HTMLDivElement>(null);
    const input = useRef<HTMLTextAreaElement>(null);
    const composing = useRef(false);
    const callbacks = useRef({ onChange, onClose });
    callbacks.current = { onChange, onClose };
    useLayoutEffect(() => {
        const editor = input.current;
        if (!editor || composing.current || editor.value === snippet.text) return;
        const mapped = rebaseCanvasNodeTextSelection(editor.value, snippet.text, {
            start: editor.selectionStart, end: editor.selectionEnd, direction: editor.selectionDirection,
        });
        editor.value = snippet.text;
        editor.setSelectionRange(mapped.start, mapped.end, mapped.direction);
    }, [snippet.text]);
    useLayoutEffect(() => {
        input.current?.focus({ preventScroll: true });
        const outside = (event: PointerEvent) => {
            if (panel.current?.contains(event.target as Node)) return;
            // Publish the last value before the very same pointer event selects another node.
            callbacks.current.onChange(input.current?.value ?? snippet.text);
            input.current?.blur();
            callbacks.current.onClose(false);
        };
        window.addEventListener("pointerdown", outside, true);
        return () => window.removeEventListener("pointerdown", outside, true);
    }, []);
    const rect = anchor.getBoundingClientRect();
    const width = Math.min(400, window.innerWidth - 24);
    const left = Math.max(12, Math.min(rect.left, window.innerWidth - width - 12));
    const top = Math.max(12, Math.min(rect.bottom + 8, window.innerHeight - 230));
    return createPortal(
        <div
            ref={panel}
            data-canvas-snippet-editor
            data-canvas-settings-popover
            className="fixed rounded-xl border p-3"
            style={{ left, top, width, zIndex: appPopupLayer(anchor), background: theme.toolbar.panel, color: theme.node.text, borderColor: theme.toolbar.border }}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
        >
            <div className="mb-2 text-xs">{snippet.title || "未命名"} · 仅修改本次内容</div>
            <textarea
                ref={input}
                defaultValue={snippet.text}
                aria-label="本次提示词正文"
                className="thin-scrollbar h-36 w-full resize-none rounded-lg border p-3 text-sm outline-none focus-visible:ring-1 focus-visible:ring-current"
                style={{ background: theme.canvas.background, borderColor: theme.node.stroke }}
                onInput={(event) => {
                    if (!composing.current) onChange(event.currentTarget.value);
                }}
                onCompositionStart={() => {
                    composing.current = true;
                }}
                onCompositionEnd={(event) => {
                    composing.current = false;
                    onChange(event.currentTarget.value);
                }}
                onBlur={(event) => onChange(event.currentTarget.value)}
                onKeyDown={(event) => {
                    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") return;
                    event.stopPropagation();
                    if (event.key === "Escape" && !event.nativeEvent.isComposing && !composing.current) {
                        event.preventDefault();
                        onChange(event.currentTarget.value);
                        event.currentTarget.blur();
                        onClose(true);
                    }
                }}
            />
            <div className="text-xs opacity-60">自动保存 · 点击外部或 Esc 收起</div>
        </div>,
        document.body,
    );
}
