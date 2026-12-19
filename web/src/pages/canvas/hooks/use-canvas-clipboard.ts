import { useCallback, useEffect, useRef, type RefObject } from "react";
import { ignoresCanvasShortcutTarget } from "@/lib/canvas/canvas-shortcut-target";
import { readCanvasPaste, encodeCanvasClipboard, canvasClipboardError, isCanvasClipboardNodePacket } from "../canvas-clipboard";
import { reportCanvasDiagnostic, canvasDiagnosticErrorCode, type CanvasDiagnosticInput } from "@/services/canvas-change-diagnostics";
import { useCanvasUiStore, type CanvasClipboard } from "@/stores/canvas/use-canvas-ui-store";
import { markClipboardImageOrigin } from "@/services/clipboard-image-origin";
import { isImportableCanvasMediaFile } from "@/lib/canvas/canvas-generation-helpers";
import type { Position } from "@/types/canvas";

type Options = {
    ownerId: string;
    projectId: string;
    containerRef: RefObject<HTMLDivElement | null>;
    screenToCanvas: (x: number, y: number) => Position;
    getCanvasCenter: () => Position;
    copyNodes: () => boolean;
    pasteNodes: (position: Position) => boolean;
    waitForPaste?: (signal: AbortSignal) => Promise<void>;
    importImage: (file: File, position: Position, signal: AbortSignal) => Promise<boolean>;
    importText: (text: string, position: Position, signal: AbortSignal) => Promise<boolean>;
    onError: (error: unknown) => void;
};

async function readDesktopClipboardMediaFiles(): Promise<File[]> {
    const readFiles = typeof window !== "undefined" ? window.desktopApi?.readClipboardFiles : undefined;
    if (typeof readFiles !== "function") return [];
    try {
        const entries = await readFiles();
        if (!Array.isArray(entries) || !entries.length) return [];
        return entries
            .map((entry) => {
                const bytes = entry.bytes instanceof Uint8Array ? entry.bytes : new Uint8Array(entry.bytes || []);
                const buffer = new Uint8Array(bytes.byteLength);
                buffer.set(bytes);
                return new File([buffer], entry.fileName || "clipboard-file", { type: entry.mimeType || "application/octet-stream" });
            })
            .filter((file) => isImportableCanvasMediaFile(file));
    } catch {
        return [];
    }
}

export function useCanvasClipboard(options: Options) {
    const latest = useRef(options);
    latest.current = options;
    const pointer = useRef<{ x: number; y: number } | null>(null);

    const writeNodeClipboard = useCallback(async (clipboard: CanvasClipboard) => {
        const current = latest.current;
        const packet = encodeCanvasClipboard(clipboard, current.ownerId, current.projectId);
        if (typeof window !== "undefined" && typeof window.desktopApi?.writeClipboardText === "function") {
            await window.desktopApi.writeClipboardText(packet);
            return;
        }
        if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(packet);
        }
    }, []);

    useEffect(() => {
        const lifecycle = new AbortController();
        let sequence = 0;
        const report = (event: string, details: Partial<CanvasDiagnosticInput> = {}, current = latest.current) => {
            reportCanvasDiagnostic({ localProjectId: current.projectId, ownerId: current.ownerId, category: "operation", event, ...details });
        };
        const failure = (error: unknown, stage: string, current = latest.current, queueId?: string) => {
            const rawCode = error && typeof error === "object" ? (error as { code?: string }).code : undefined;
            const code = ["CLIPBOARD_TOO_LARGE", "CLIPBOARD_INVALID", "CLIPBOARD_EMPTY", "CLIPBOARD_NOT_APPLIED"].includes(rawCode || "") ? rawCode : canvasDiagnosticErrorCode(error);
            report("clipboard_failed", { stage, code, queueId, outcome: "failed" }, current);
            if (!lifecycle.signal.aborted && latest.current.projectId === current.projectId && latest.current.ownerId === current.ownerId) current.onError(error);
        };
        const blocked = (event: Event) => ignoresCanvasShortcutTarget(event.target) || ignoresCanvasShortcutTarget(document.activeElement);
        const onPointer = (event: PointerEvent) => {
            pointer.current = { x: event.clientX, y: event.clientY };
        };
        const onCopy = (event: ClipboardEvent) => {
            if (blocked(event) || window.getSelection()?.toString()) return;
            try {
                if (!event.clipboardData) return;
                if (!latest.current.copyNodes()) return;
                const clipboard = useCanvasUiStore.getState().canvasClipboard;
                if (!clipboard) return;
                const packet = encodeCanvasClipboard(clipboard, latest.current.ownerId, latest.current.projectId);
                event.clipboardData.setData("text/plain", packet);
                event.preventDefault();
                void window.desktopApi?.writeClipboardText?.(packet).catch(() => undefined);
            } catch (error) {
                failure(error, "copy");
            }
        };
        const onPaste = (event: ClipboardEvent) => {
            const rawPlainText = event.clipboardData?.getData("text/plain") || "";
            const isNodePacketPaste = isCanvasClipboardNodePacket(rawPlainText);
            if (!isNodePacketPaste && blocked(event)) return;
            if (!event.clipboardData) { failure(canvasClipboardError("CLIPBOARD_EMPTY"), "read"); return; }
            let content: ReturnType<typeof readCanvasPaste>;
            try { content = readCanvasPaste(event.clipboardData, latest.current.ownerId); }
            catch (error) { failure(error, "read"); return; }
            event.preventDefault();
            const hasDesktopFileFallback = typeof window !== "undefined" && typeof window.desktopApi?.readClipboardFiles === "function";
            if (content.kind === "text" && !content.text.trim() && !hasDesktopFileFallback) { failure(canvasClipboardError("CLIPBOARD_EMPTY"), "read"); return; }
            if (content.kind === "invalid") { failure(canvasClipboardError("CLIPBOARD_INVALID"), "decode"); return; }
            const current = latest.current;
            const queueId = `clipboard-${Date.now()}-${++sequence}`;
            const rect = current.containerRef.current?.getBoundingClientRect();
            const pointerInCanvas = Boolean(
                pointer.current && rect
                && pointer.current.x >= rect.left && pointer.current.x <= rect.right
                && pointer.current.y >= rect.top && pointer.current.y <= rect.bottom,
            );
            const position = pointerInCanvas && pointer.current ? current.screenToCanvas(pointer.current.x, pointer.current.y) : current.getCanvasCenter();
            const run = async () => {
                if (content.kind === "nodes") {
                    await current.waitForPaste?.(lifecycle.signal);
                    if (lifecycle.signal.aborted || latest.current.ownerId !== current.ownerId || latest.current.projectId !== current.projectId) return;
                    useCanvasUiStore.getState().setCanvasClipboard(content.clipboard);
                    if (!current.pasteNodes(position)) throw canvasClipboardError("CLIPBOARD_NOT_APPLIED");
                } else if (content.kind === "images") {
                    if (content.files.length === 1 && content.files[0].type.startsWith("image/")) {
                        const matchedOrigin = await window.desktopApi?.matchClipboardImageOrigin?.().catch(() => null);
                        if (matchedOrigin?.matched) {
                            markClipboardImageOrigin(content.files[0], matchedOrigin);
                        }
                    }
                    for (const [index, file] of content.files.entries()) {
                        if (lifecycle.signal.aborted) throw new DOMException("Page closed", "AbortError");
                        if (!await current.importImage(file, { x: position.x + index * 24, y: position.y + index * 24 }, lifecycle.signal)) throw canvasClipboardError("CLIPBOARD_NOT_APPLIED");
                    }
                } else if (!content.text.trim()) {
                    const desktopFiles = await readDesktopClipboardMediaFiles();
                    if (!desktopFiles.length) throw canvasClipboardError("CLIPBOARD_EMPTY");
                    if (desktopFiles.length === 1 && desktopFiles[0].type.startsWith("image/")) {
                        const matchedOrigin = await window.desktopApi?.matchClipboardImageOrigin?.().catch(() => null);
                        if (matchedOrigin?.matched) {
                            markClipboardImageOrigin(desktopFiles[0], matchedOrigin);
                        }
                    }
                    for (const [index, file] of desktopFiles.entries()) {
                        if (lifecycle.signal.aborted) throw new DOMException("Page closed", "AbortError");
                        if (!await current.importImage(file, { x: position.x + index * 24, y: position.y + index * 24 }, lifecycle.signal)) throw canvasClipboardError("CLIPBOARD_NOT_APPLIED");
                    }
                } else if (!await current.importText(content.text, position, lifecycle.signal)) throw canvasClipboardError("CLIPBOARD_NOT_APPLIED");
            };
            void run().catch((error) => failure(error, "paste", current, queueId));
        };
        window.addEventListener("pointermove", onPointer, { passive: true });
        window.addEventListener("copy", onCopy);
        window.addEventListener("paste", onPaste);
        return () => {
            lifecycle.abort();
            window.removeEventListener("pointermove", onPointer);
            window.removeEventListener("copy", onCopy);
            window.removeEventListener("paste", onPaste);
        };
    }, []);
    return { writeNodeClipboard };
}
