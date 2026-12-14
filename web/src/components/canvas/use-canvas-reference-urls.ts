import { useEffect, useState } from "react";
import { acquireCanvasMediaPreview } from "@/services/canvas-media-preview";

type Source = { id: string; kind: string; storageKey?: string; previewKey?: string; previewUrl?: string };
type PreviewHandle = { url: string; release: () => void };

// Display leases belong to the open reference UI. Generation retains the
// original reference, never this derived Blob URL.
export async function loadCanvasReferencePreview(source: Source, scope: string, signal: AbortSignal): Promise<PreviewHandle | null> {
    if (source.kind !== "image" && source.kind !== "video") return null;
    return acquireCanvasMediaPreview({ scope, kind: source.kind, storageKey: source.storageKey, previewKey: source.previewKey, fallback: source.previewUrl }, signal);
}

export function useCanvasReferenceUrls(sources: Source[], scope: string) {
    const identity = JSON.stringify({ scope, sources: sources.map(({ id, kind, storageKey, previewKey, previewUrl }) => ({ id, kind, storageKey, previewKey, previewUrl })) });
    const [state, setState] = useState<{ identity: string; urls: Map<string, string> }>({ identity: "", urls: new Map() });
    useEffect(() => {
        const controller = new AbortController();
        const releases: (() => void)[] = [];
        const inputs: { scope: string; sources: Source[] } = JSON.parse(identity);
        setState({ identity, urls: new Map() });
        const pending = [...inputs.sources];
        const loadNext = async () => {
            while (!controller.signal.aborted && pending.length) {
                const source = pending.shift()!;
                try {
                    const handle = await loadCanvasReferencePreview(source, inputs.scope, controller.signal);
                    if (!handle) continue;
                    if (controller.signal.aborted) return handle.release();
                    releases.push(handle.release);
                    setState(current => {
                        if (current.identity !== identity) return current;
                        const urls = new Map(current.urls);
                        urls.set(source.id, handle.url);
                        return { identity, urls };
                    });
                } catch { /* One missing preview must not delay other references. */ }
            }
        };
        for (let index = 0; index < Math.min(4, pending.length); index += 1) void loadNext();
        return () => { controller.abort(); releases.forEach(release => release()); };
    }, [identity]);
    return state.identity === identity ? state.urls : new Map<string, string>();
}
