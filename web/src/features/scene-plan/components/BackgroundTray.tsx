import { useEffect, useRef, useState } from "react";
import { useCanvasMediaPreview } from "@/components/canvas/use-canvas-media-preview";
import { imageToDataUrl } from "@/services/image-storage";
import { createBackgroundView, switchSceneView, sceneView } from "../core/backgrounds";
import type { SceneDocument, SceneEditor, SceneView } from "../core/types";

export type BackgroundCandidate = { id: string; name: string; scope?: string; storageKey?: string; url?: string; previewKey?: string };
function CandidateImage({ candidate }: { candidate: BackgroundCandidate }) {
    const ref = useRef<HTMLDivElement>(null);
    const [visible, setVisible] = useState(false);
    useEffect(() => {
        const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), { rootMargin: "100px" });
        if (ref.current) observer.observe(ref.current);
        return () => observer.disconnect();
    }, []);
    const inline = candidate.url?.startsWith("data:image/") ? candidate.url : undefined;
    const preview = useCanvasMediaPreview({ kind: "image", scope: candidate.scope ?? "scene-plan-local", storageKey: candidate.storageKey, previewKey: candidate.previewKey, fallback: candidate.url }, visible && !inline);
    const url = inline || preview.url;
    return (
        <div ref={ref} style={{ minHeight: 106 }}>
            {url ? <img loading="lazy" src={url} alt={candidate.name} /> : preview.status === "error" ? <button onClick={preview.retry}>预览失败，点击重试</button> : <span>图片预览加载中</span>}
        </div>
    );
}
export function BackgroundTray({
    candidates,
    document: doc,
    editor,
    onSwitch,
    onImage,
    onBeforeSwitch,
    images,
    onBusyChange,
    disabled,
}: {
    disabled: boolean;
    onBusyChange: (busy: boolean) => void;
    images?: ReadonlyMap<string, string>;
    candidates: BackgroundCandidate[];
    document: SceneDocument;
    editor: SceneEditor;
    onBeforeSwitch: () => void;
    onSwitch: () => void;
    onImage?: (source: string, key: string) => void;
}) {
    const [busy, setBusy] = useState(false),
        [error, setError] = useState("");
    const pending = useRef<AbortController | null>(null);
    useEffect(() => () => pending.current?.abort(), []);
    const saved = [sceneView(doc), ...(doc.inactiveViews ?? [])].filter((v) => v.id !== "original");
    const apply = (id: string, initial?: SceneView) => {
        onBeforeSwitch();
        const result = editor.replace(switchSceneView(editor.getSnapshot().document, id, initial), "切换底图");
        if (!result.ok) throw new Error(result.error);
        onSwitch();
    };
    const useImage = async (candidate: BackgroundCandidate) => {
        if (pending.current || disabled) return;
        const controller = new AbortController();
        pending.current = controller;
        setBusy(true);
        onBusyChange(true);
        setError("");
        try {
            const identity = candidate.storageKey || candidate.url || candidate.id;
            const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(identity));
            const id = "background:" + Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
            controller.signal.throwIfAborted();
            const latest = editor.getSnapshot().document;
            if (latest.activeViewId === id) return;
            if (latest.inactiveViews?.some((v) => v.id === id)) {
                apply(id);
                return;
            }
            const source = await imageToDataUrl(candidate, { signal: controller.signal });
            const image = new Image();
            image.src = source;
            await image.decode();
            controller.signal.throwIfAborted();
            const view = createBackgroundView(id, candidate.name, source, image.naturalWidth, image.naturalHeight);
            apply(id, view);
            if (candidate.storageKey) onImage?.(source, candidate.storageKey);
        } catch (e) {
            if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "底图读取失败，请重试");
        } finally {
            if (!controller.signal.aborted) {
                setBusy(false);
                onBusyChange(false);
            }
            if (pending.current === controller) pending.current = null;
        }
    };
    if (!candidates.length && !saved.length) return null;
    const linked = (view: SceneView) => {
        const source = view.elements.find((e) => e.kind === "image")?.imageSrc;
        return candidates.find((c) => source && (c.url === source || (c.storageKey && images?.get(source) === c.storageKey)));
    };
    return (
        <aside className="background-tray" aria-label="场景底图" onPointerDown={(e) => e.stopPropagation()}>
            <header>
                场景底图<small>切换底图，分别保留调度</small>
            </header>
            <div className="background-cards">
                {candidates.map((c) => (
                    <article key={c.id} className="background-card">
                        <CandidateImage candidate={c} />
                        <footer>
                            <span>{c.name}</span>
                            <button disabled={disabled || busy || saved.some((v) => v.id === doc.activeViewId && linked(v)?.id === c.id)} onClick={() => void useImage(c)}>
                                {saved.some((v) => v.id === doc.activeViewId && linked(v)?.id === c.id) ? "正在使用" : busy ? "读取中…" : "使用底图"}
                            </button>
                        </footer>
                    </article>
                ))}
                {saved
                    .filter((view) => !linked(view))
                    .map((view) => {
                        const image = view.elements.find((e) => e.kind === "image");
                        return (
                            <article key={view.id} className="background-card">
                                {image?.imageSrc && <img src={image.imageSrc} alt={image.name} />}
                                <footer>
                                    <span>{image?.name || "已保存底图"}</span>
                                    <button
                                        disabled={disabled || busy || doc.activeViewId === view.id}
                                        onClick={() => {
                                            try {
                                                apply(view.id);
                                            } catch (e) {
                                                setError(String(e));
                                            }
                                        }}
                                    >
                                        {doc.activeViewId === view.id ? "正在使用" : "继续使用"}
                                    </button>
                                </footer>
                            </article>
                        );
                    })}
            </div>
            {error && <p role="alert">{error}</p>}
        </aside>
    );
}
