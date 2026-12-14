import { useCallback, useEffect, useRef, type RefObject } from "react";
import { ignoresCanvasShortcutTarget } from "@/lib/canvas/canvas-shortcut-target";
import { readCanvasPaste, encodeCanvasClipboard, canvasClipboardError } from "../canvas-clipboard";
import { reportCanvasDiagnostic, canvasDiagnosticErrorCode, type CanvasDiagnosticInput } from "@/services/canvas-change-diagnostics";
import { useCanvasUiStore, type CanvasClipboard } from "@/stores/canvas/use-canvas-ui-store";
import { createCanvasCloudSyncLedgerRepository } from "@/services/canvas-cloud-sync-ledger";
import { canvasCloudMediaStorageKey, canvasCloudMediaContentPathForStorageKey } from "@/services/canvas-cloud-media-identity";
import { issueCanvasMediaTransferTokens } from "@/services/api/canvas-project-media";
import { applyCrossAccountClipboardTransfers, clipboardTransferSources, mapClipboardTransferTokens } from "../canvas-cross-account-clipboard";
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

// Copy and paste are native clipboard events: no read permission or keydown interception is needed.
// The system clipboard owns the packet, so another tab needs no source-page memory.
export function useCanvasClipboard(options: Options) {
    const latest = useRef(options);
    latest.current = options;
    const pointer = useRef<{ x: number; y: number } | null>(null);
    const authorizedPacket = async (clipboard: CanvasClipboard, current: Options) => {
        const ledger = await createCanvasCloudSyncLedgerRepository().get(current.ownerId, current.projectId);
        const sources = clipboardTransferSources(clipboard, ledger);
        const issued: Record<string, string> = {};
        if (ledger?.cloudProjectId) {
            const ids = [...new Set(sources.map(source => source.mediaId))];
            for (let index = 0; index < ids.length; index += 32)
                Object.assign(issued, await issueCanvasMediaTransferTokens(ledger.cloudProjectId, ids.slice(index, index + 32)));
        }
        return encodeCanvasClipboard(clipboard, current.ownerId, current.projectId,
            mapClipboardTransferTokens(sources, issued));
    };
    const writeAuthorizedPacket = (packet: Promise<string>) => {
        if (navigator.clipboard?.write && typeof ClipboardItem !== "undefined")
            return navigator.clipboard.write([new ClipboardItem({
                "text/plain": packet.then(text => new Blob([text], { type: "text/plain" })),
            })]);
        return packet.then(text => navigator.clipboard.writeText(text));
    };
    const writeNodeClipboard = useCallback(async (clipboard: CanvasClipboard) => {
        const current = latest.current;
        await writeAuthorizedPacket(authorizedPacket(clipboard, current));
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
        // Observe only clipboard shortcuts. Native events still own the operation;
        // no permission-based second reader or competing paste fallback is added.
        const onKeyDown = (event: KeyboardEvent) => {
            if (!(event.ctrlKey || event.metaKey) || event.altKey || event.repeat || event.isComposing) return;
            const key = event.key.toLowerCase();
            if (key !== "c" && key !== "v") return;
            report("clipboard_shortcut", { stage: key === "c" ? "copy" : "paste", code: blocked(event) ? "TARGET_OWNS_CLIPBOARD" : "CANVAS_TARGET", outcome: "started" });
        };
        const onPointer = (event: PointerEvent) => {
            const rect = latest.current.containerRef.current?.getBoundingClientRect();
            if (rect && event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom) pointer.current = { x: event.clientX, y: event.clientY };
        };
        const onCopy = (event: ClipboardEvent) => {
            if (blocked(event) || window.getSelection()?.toString()) {
                report("clipboard_ignored", { stage: "copy", code: "TARGET_OWNS_CLIPBOARD" }); return;
            }
            try {
                if (!event.clipboardData) { report("clipboard_ignored", { stage: "copy", code: "NO_EVENT_DATA" }); return; }
                if (!latest.current.copyNodes()) { report("clipboard_ignored", { stage: "copy", code: "NO_SELECTED_NODES" }); return; }
                const clipboard = useCanvasUiStore.getState().canvasClipboard;
                if (!clipboard) return;
                event.clipboardData.setData("text/plain", encodeCanvasClipboard(clipboard, latest.current.ownerId, latest.current.projectId));
                event.preventDefault();
                void writeAuthorizedPacket(authorizedPacket(clipboard, latest.current))
                    .catch(error => failure(error, "copy_authorization"));
                report("clipboard_completed", { stage: "copy", sourceKind: "nodes", count: clipboard.nodes.length });
            } catch (error) { failure(error, "copy"); }
        };
        const onPaste = (event: ClipboardEvent) => {
            if (blocked(event)) { report("clipboard_ignored", { stage: "paste", code: "TARGET_OWNS_CLIPBOARD" }); return; }
            if (!event.clipboardData) { failure(canvasClipboardError("CLIPBOARD_EMPTY"), "read"); return; }
            let content: ReturnType<typeof readCanvasPaste>;
            try { content = readCanvasPaste(event.clipboardData, latest.current.ownerId); }
            catch (error) { failure(error, "read"); return; }
            event.preventDefault();
            if (content.kind === "text" && !content.text.trim()) { failure(canvasClipboardError("CLIPBOARD_EMPTY"), "read"); return; }
            if (content.kind === "invalid") { failure(canvasClipboardError("CLIPBOARD_INVALID"), "decode"); return; }
            const current = latest.current;
            const queueId = `clipboard-${Date.now()}-${++sequence}`;
            report("clipboard_started", { stage: "paste", sourceKind: content.kind, queueId, outcome: "started" }, current);
            const position = pointer.current ? current.screenToCanvas(pointer.current.x, pointer.current.y) : current.getCanvasCenter();
            const run = async () => {
                if (content.kind === "nodes") {
                    const clipboard = content.clipboard.crossAccount
                        ? applyCrossAccountClipboardTransfers(content.clipboard, content.clipboard.transfers)
                        : content.clipboard;
                    if (!content.clipboard.crossAccount && content.clipboard.sourceProjectId) {
                        const ledger = await createCanvasCloudSyncLedgerRepository().get(current.ownerId, content.clipboard.sourceProjectId);
                        // Only immutable local bytes with an exact confirmed receipt
                        // may become a cloud identity. Unuploaded originals stay local.
                        if (ledger?.cloudProjectId) for (const node of clipboard.nodes) {
                            const metadata = node.metadata;
                            const key = metadata?.storageKey;
                            const binding = key ? ledger.mediaBindings[key] : undefined;
                            const confirmedLocalWrite = binding && Object.values(ledger.mediaTransfers || {}).some(transfer =>
                                transfer.plan.localKey === key && transfer.plan.storageKey === key && !transfer.plan.requiresVerification
                                && transfer.fingerprint === binding.fingerprint && Boolean(transfer.physicalMediaId)
                                && (transfer.physicalMediaId === binding.mediaId || binding.mediaId === `upload:${transfer.plan.uploadId}`));
                            if (!metadata || !binding?.mediaId || !binding.sourceIdentityComplete
                                || (key !== `${binding.mediaKind}:cloud:${binding.fingerprint}` && !confirmedLocalWrite)
                                || (metadata.content && !metadata.content.startsWith("blob:"))) continue;
                            metadata.storageKey = canvasCloudMediaStorageKey(binding.mediaKind, ledger.cloudProjectId, binding.mediaId);
                            metadata.content = canvasCloudMediaContentPathForStorageKey(metadata.storageKey) || undefined;
                        }
                    }
                    await current.waitForPaste?.(lifecycle.signal);
                    if (lifecycle.signal.aborted || latest.current.ownerId !== current.ownerId || latest.current.projectId !== current.projectId) {
                        report("clipboard_cancelled", { stage: "paste", code: "PAGE_CHANGED", queueId, outcome: "failed" }, current); return;
                    }
                    useCanvasUiStore.getState().setCanvasClipboard(clipboard);
                    if (!current.pasteNodes(position)) throw canvasClipboardError("CLIPBOARD_NOT_APPLIED");
                } else if (content.kind === "images") {
                    for (const [index, file] of content.files.entries()) {
                        if (lifecycle.signal.aborted) throw new DOMException("Page closed", "AbortError");
                        if (!await current.importImage(file, { x: position.x + index * 24, y: position.y + index * 24 }, lifecycle.signal)) throw canvasClipboardError("CLIPBOARD_NOT_APPLIED");
                    }
                } else if (!await current.importText(content.text, position, lifecycle.signal)) throw canvasClipboardError("CLIPBOARD_NOT_APPLIED");
                report("clipboard_completed", { stage: "paste", sourceKind: content.kind, queueId }, current);
            };
            void run().catch(error => failure(error, "paste", current, queueId));
        };
        window.addEventListener("keydown", onKeyDown, true);
        window.addEventListener("pointermove", onPointer);
        window.addEventListener("copy", onCopy);
        window.addEventListener("paste", onPaste);
        return () => {
            lifecycle.abort();
            window.removeEventListener("keydown", onKeyDown, true);
            window.removeEventListener("pointermove", onPointer);
            window.removeEventListener("copy", onCopy);
            window.removeEventListener("paste", onPaste);
        };
    }, []);
    return { writeNodeClipboard };
}
