import { readCachedCanvasOriginal, readCanvasOriginal, retainCanvasOriginalDisplay } from "@/services/canvas-original-read";
import { useEffect, useMemo, useState } from "react";
import { acquireImageDisplayUrl } from "@/services/image-storage";
import { acquireMediaDisplayUrl } from "@/services/file-storage";
import { restoreCanvasMissingImage } from "@/services/canvas-cloud-missing-media";
import { resolveCanvasPreviewContent } from "@/services/canvas-media-preview-source";
import { canvasDiagnosticErrorCode, reportCanvasDiagnostic } from "@/services/canvas-change-diagnostics";
import type { CanvasNodeData } from "@/types/canvas";

// Explicit tools own their original URL independently of the node's thumbnail.
export function useCanvasOriginalNode(node: CanvasNodeData | null, scope: string) {
    const key = node?.metadata?.storageKey;
    const fallback = node?.metadata?.content || "";
    const kind = node?.type;
    const identity = `${scope}\n${node?.id}\n${key}\n${fallback}`;
    const [attempt, setAttempt] = useState(0);
    // A URL lease belongs to one opening, even when the same node is reopened.
    const request = useMemo(() => ({}), [identity, kind, Boolean(node), attempt]);
    const [value, setValue] = useState<{ request: object | null; url: string; error: boolean }>({ request: null, url: "", error: false });
    useEffect(() => {
        if (!node) return;
        let active = true;
        let release: (() => void) | undefined;
        let releaseDisplay: (() => void) | undefined;
        const controller = new AbortController();
        const reportFailure = (error: unknown) => {
            if (!active || controller.signal.aborted || kind !== "image") return;
            const separator = scope.indexOf(":");
            if (separator < 1) return;
            const detail = error as { readStage?: unknown; status?: unknown } | undefined;
            reportCanvasDiagnostic({ ownerId: scope.slice(0, separator), localProjectId: scope.slice(separator + 1),
                category: "display", event: "original_read_failed", nodeId: node.id,
                stage: detail?.readStage === "headers" || detail?.readStage === "body" ? detail.readStage : "resolve",
                code: canvasDiagnosticErrorCode(error), status: typeof detail?.status === "number" ? detail.status : undefined,
                outcome: "failed" });
        };
        const acquire = kind === "video" || kind === "audio" ? acquireMediaDisplayUrl : acquireImageDisplayUrl;
        void (async () => {
            let handle = await acquire(key, fallback);
            release = handle.release;
            const staleLocalUrl = Boolean(key && handle.url === fallback && (fallback.startsWith("blob:") || fallback.startsWith("qiguang:")));
            if (key && (staleLocalUrl || (!handle.url.startsWith("blob:") && !handle.url.startsWith("data:") && !handle.url.startsWith("qiguang:"))) && (kind === "image" || kind === "video" || kind === "audio")) {
                const content = await resolveCanvasPreviewContent({ scope, storageKey: key, fallback, kind: kind as "image" | "video" | "audio" }, controller.signal);
                if (content) {
                    handle.release();
                    handle = { url: content, release() {} };
                    release = handle.release;
                }
            }
            const missing = !handle.url || Boolean(key && handle.url === fallback && (fallback.startsWith("blob:") || fallback.startsWith("qiguang:")));
            if (missing && key && (kind === "image" || kind === "panorama:viewer") && (await restoreCanvasMissingImage({ scope, storageKey: key, signal: controller.signal }))) {
                handle.release();
                release = undefined;
                handle = await acquireImageDisplayUrl(key, fallback);
                release = handle.release;
            }
            if (kind === "image" && handle.url && !/^(blob:|data:|qiguang:)/i.test(handle.url)) {
                releaseDisplay = retainCanvasOriginalDisplay(key, { content: handle.url, scope });
                const blob = await readCanvasOriginal(key, { kind: "image", content: handle.url, scope, signal: controller.signal });
                handle.release();
                const url = blob ? URL.createObjectURL(blob) : "";
                handle = { url, release: () => { if (url) URL.revokeObjectURL(url); } };
                release = handle.release;
            }
            if ((kind === "video" || kind === "audio") && handle.url && !/^(blob:|data:|qiguang:)/i.test(handle.url)) {
                // A miss preserves direct streaming and seeking. Never swap the
                // player's source later when a background download finishes.
                const blob = await readCachedCanvasOriginal(key, { kind: kind as "video" | "audio", scope, signal: controller.signal });
                if (blob) {
                    handle.release();
                    const url = URL.createObjectURL(blob);
                    handle = { url, release: () => URL.revokeObjectURL(url) };
                    release = handle.release;
                }
            }
            if (!active) {
                releaseDisplay?.();
                handle.release();
                release = undefined;
                return;
            }
            const unresolved = !handle.url || Boolean(key && handle.url === fallback && (fallback.startsWith("blob:") || fallback.startsWith("qiguang:")));
            if (unresolved) reportFailure({ code: "CANVAS_ORIGINAL_MISSING" });
            setValue({ request, url: unresolved ? "" : handle.url, error: unresolved });
        })().catch(error => {
            releaseDisplay?.();
            release?.();
            release = undefined;
            if (active) { reportFailure(error); setValue({ request, url: "", error: true }); }
        });
        return () => {
            active = false;
            controller.abort();
            releaseDisplay?.();
            release?.();
            release = undefined;
        };
    }, [request, key, fallback, kind, Boolean(node)]);
    return {
        node: node ? { ...node, metadata: { ...node.metadata, content: value.request === request ? value.url : "" } } : null,
        error: Boolean(node && value.request === request && value.error),
        retry: () => {
            setValue({ request: null, url: "", error: false });
            setAttempt((value) => value + 1);
        },
    };
}
