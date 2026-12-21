import { readCachedCanvasOriginal, readCanvasOriginal, retainCanvasOriginalDisplay } from "@/services/canvas-original-read";
import { useEffect, useMemo, useRef, useState } from "react";
import { acquireImageDisplayUrl } from "@/services/image-storage";
import { acquireMediaDisplayUrl } from "@/services/file-storage";
import { restoreCanvasMissingImage } from "@/services/canvas-cloud-missing-media";
import { resolveCanvasPreviewContent } from "@/services/canvas-media-preview-source";
import { withLocalProxy } from "@/stores/use-config-store";
import type { CanvasNodeData } from "@/types/canvas";

// Explicit tools own their original URL independently of the node's thumbnail.
export function useCanvasOriginalNode(node: CanvasNodeData | null, scope: string) {
    const key = node?.metadata?.storageKey;
    const fallback = node?.metadata?.content || "";
    const historyId = node?.metadata?.generationHistoryRecordId || "";
    const kind = node?.type;
    const rawIdentity = `${scope}\n${node?.id}\n${historyId || `${key}\n${fallback}`}`;
    const stableIdentityRef = useRef({ nodeId: node?.id, key, fallback, historyId, identity: rawIdentity });
    if (
        node?.id
        && stableIdentityRef.current.nodeId === node.id
        && !stableIdentityRef.current.key
        && Boolean(stableIdentityRef.current.fallback)
        && Boolean(key)
        && !fallback
    ) {
        stableIdentityRef.current = { nodeId: node.id, key, fallback, historyId, identity: stableIdentityRef.current.identity };
    } else if (
        stableIdentityRef.current.nodeId !== node?.id
        || stableIdentityRef.current.historyId !== historyId
        || (!historyId && (stableIdentityRef.current.key !== key || stableIdentityRef.current.fallback !== fallback))
    ) {
        stableIdentityRef.current = { nodeId: node?.id, key, fallback, historyId, identity: rawIdentity };
    }
    const identity = stableIdentityRef.current.identity;
    const sourceRef = useRef({ key, fallback });
    sourceRef.current = { key, fallback };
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
        const activeKey = sourceRef.current.key;
        const activeFallback = sourceRef.current.fallback;
        const proxiedFallback = !activeKey && activeFallback && /^https?:\/\//i.test(activeFallback)
            ? withLocalProxy(activeFallback)
            : activeFallback;
        const acquire = kind === "video" || kind === "audio" ? acquireMediaDisplayUrl : acquireImageDisplayUrl;
        void (async () => {
            let handle = await acquire(activeKey, proxiedFallback);
            release = handle.release;
            const staleLocalUrl = Boolean(activeKey && handle.url === activeFallback && (activeFallback.startsWith("blob:") || activeFallback.startsWith("qiguang:")));
            if (activeKey && (staleLocalUrl || (!handle.url.startsWith("blob:") && !handle.url.startsWith("data:") && !handle.url.startsWith("qiguang:"))) && (kind === "image" || kind === "video" || kind === "audio")) {
                const content = await resolveCanvasPreviewContent({ scope, storageKey: activeKey, fallback: activeFallback, kind: kind as "image" | "video" | "audio" }, controller.signal);
                if (content) {
                    handle.release();
                    handle = { url: content, release() {} };
                    release = handle.release;
                }
            }
            const missing = !handle.url || Boolean(activeKey && handle.url === activeFallback && (activeFallback.startsWith("blob:") || activeFallback.startsWith("qiguang:")));
            if (missing && activeKey && (kind === "image" || kind === "panorama:viewer") && (await restoreCanvasMissingImage({ scope, storageKey: activeKey, signal: controller.signal }))) {
                handle.release();
                release = undefined;
                handle = await acquireImageDisplayUrl(activeKey, proxiedFallback);
                release = handle.release;
            }
            if (kind === "image" && handle.url && !/^(blob:|data:|qiguang:)/i.test(handle.url)) {
                releaseDisplay = retainCanvasOriginalDisplay(activeKey, { content: handle.url, scope });
                const blob = await readCanvasOriginal(activeKey, { kind: "image", content: handle.url, scope, signal: controller.signal });
                handle.release();
                const url = blob ? URL.createObjectURL(blob) : "";
                handle = { url, release: () => { if (url) URL.revokeObjectURL(url); } };
                release = handle.release;
            }
            if ((kind === "video" || kind === "audio") && handle.url && !/^(blob:|data:|qiguang:)/i.test(handle.url)) {
                // A miss preserves direct streaming and seeking. Never swap the
                // player's source later when a background download finishes.
                const blob = await readCachedCanvasOriginal(activeKey, { kind: kind as "video" | "audio", scope, signal: controller.signal });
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
            const unresolved = !handle.url || Boolean(activeKey && handle.url === activeFallback && (activeFallback.startsWith("blob:") || activeFallback.startsWith("qiguang:")));
            setValue({ request, url: unresolved ? "" : handle.url, error: unresolved });
        })().catch(() => {
            releaseDisplay?.();
            release?.();
            release = undefined;
            if (active) { setValue({ request, url: "", error: true }); }
        });
        return () => {
            active = false;
            controller.abort();
            releaseDisplay?.();
            release?.();
            release = undefined;
        };
    }, [request, kind, Boolean(node)]);
    return {
        node: node ? { ...node, metadata: { ...node.metadata, content: value.request === request ? value.url : "" } } : null,
        error: Boolean(node && value.request === request && value.error),
        retry: () => {
            setValue({ request: null, url: "", error: false });
            setAttempt((value) => value + 1);
        },
    };
}
