import { useLayoutEffect, useRef, type RefObject } from "react";
import type { createCanvasDocumentEditor } from "@/lib/canvas/canvas-document-editor";
import { readCanvasUploadStatus } from "@/services/canvas-upload-status";

export const CANVAS_NODE_MOTION_MS = 240;
export type CanvasExitTiming = { firstFrameMs: number; maxGapMs: number; elapsedMs: number; frames: number; hidden: boolean; cancelled: boolean; nodeType: string };
const running = new WeakMap<HTMLElement, Animation>();
export function animateCanvasNode(element: HTMLElement, entering: boolean) {
    running.get(element)?.cancel();
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    // Node position lives in CSS translate; transform only animates scale. Both
    // directions can composite while persistence occupies the main thread, and
    // dragging an entering node still updates its live position independently.
    const animation = element.animate([{ transform: `scale(${entering ? 0 : 1})` }, { transform: `scale(${entering ? 1 : 0})` }], {
        duration: CANVAS_NODE_MOTION_MS, easing: "ease-in-out", fill: "forwards", composite: "replace",
    });
    running.set(element, animation);
    element.dataset.canvasMotion = entering ? "enter" : "exit";
    // Start the clock after the structural commit can paint, rather than spending
    // the short animation inside deletion/undo work and React's first render.
    animation.pause();
    animation.currentTime = 0;
    let startFrame: number | undefined = requestAnimationFrame(() => {
        // The first callback can still belong to the frame in which a long
        // structural edit began. Let that frame finish before playback.
        startFrame = requestAnimationFrame(() => {
            startFrame = undefined;
            if (running.get(element) === animation && element.isConnected) animation.play();
        });
    });
    const clear = () => {
        if (startFrame !== undefined) cancelAnimationFrame(startFrame);
        if (running.get(element) === animation) { running.delete(element); delete element.dataset.canvasMotion; }
    };
    animation.addEventListener("finish", () => { clear(); animation.cancel(); }, { once: true });
    animation.addEventListener("cancel", clear, { once: true });
    return animation;
}

/** Frozen DOM only: no React nodes, task subscriptions, playback or document ownership. */
function exitPicture(source: HTMLElement) {
    const picture = source.cloneNode(true) as HTMLElement;
    picture.removeAttribute("data-node-id");
    picture.dataset.canvasExit = source.dataset.nodeId;
    picture.setAttribute("aria-hidden", "true");
    picture.inert = true;
    picture.style.pointerEvents = "none";
    picture.querySelectorAll("[id], [data-node-id]").forEach(el => { el.removeAttribute("id"); el.removeAttribute("data-node-id"); });
    // Freeze expensive media; never clone a live player or a plugin frame.
    const originals = source.querySelectorAll("img, video, audio, canvas, iframe");
    picture.querySelectorAll("img, video, audio, canvas, iframe").forEach((el, i) => {
        const original = originals[i];
        if (original instanceof HTMLImageElement || original instanceof HTMLVideoElement || original instanceof HTMLCanvasElement) {
            const still = document.createElement("canvas");
            const width = original instanceof HTMLImageElement ? original.naturalWidth : original instanceof HTMLVideoElement ? original.videoWidth : original.width;
            const height = original instanceof HTMLImageElement ? original.naturalHeight : original instanceof HTMLVideoElement ? original.videoHeight : original.height;
            const ratio = Math.min(1, Math.max(1, original.clientWidth) * Math.min(window.devicePixelRatio || 1, 2) / Math.max(1, width));
            still.width = Math.max(1, Math.round(width * ratio));
            still.height = Math.max(1, Math.round(height * ratio));
            still.className = el.className;
            still.style.cssText = (el as HTMLElement).style.cssText;
            try { if (still.width && still.height) still.getContext("2d")?.drawImage(original, 0, 0, still.width, still.height); } catch { /* Unreadable video leaves its existing panel background. */ }
            el.replaceWith(still);
        } else el.remove();
    });
    picture.querySelectorAll("[data-canvas-node-prompt-panel], [role=dialog]").forEach(el => el.remove());
    return picture;
}

export function useCanvasNodeMotion(editor: ReturnType<typeof createCanvasDocumentEditor>, container: RefObject<HTMLDivElement | null>, scope: string, onExitTiming?: (timing: CanvasExitTiming) => void) {
    const pending = useRef(new Set<string>());
    const exits = useRef(new Map<string, { element: HTMLElement; animation?: Animation }>());
    useLayoutEffect(() => {
        let samples = 0;
        const clear = () => {
            container.current?.querySelectorAll<HTMLElement>("[data-node-id]").forEach(element => running.get(element)?.cancel());
            pending.current.clear();
            exits.current.forEach(({ element, animation }) => { animation?.cancel(); element.remove(); });
            exits.current.clear();
        };
        const stop = editor.subscribeStructure((before, after, reset) => {
            if (reset) { clear(); return; }
            const previous = new Set(before.nodes.map(node => node.id)), next = new Set(after.nodes.map(node => node.id));
            const visible = new Map(Array.from(container.current?.querySelectorAll<HTMLElement>("[data-node-id]") || []).map(el => [el.dataset.nodeId!, el]));
            for (const node of after.nodes) if (!previous.has(node.id)) {
                const exit = exits.current.get(node.id);
                if (exit) { exit.animation?.cancel(); exit.element.remove(); exits.current.delete(node.id); }
                if (!readCanvasUploadStatus(scope, node.metadata?.storageKey || "")) pending.current.add(node.id);
            }
            for (const node of before.nodes) if (!next.has(node.id)) {
                const id = node.id;
                pending.current.delete(id);
                const source = visible.get(id);
                if (!source || window.matchMedia("(prefers-reduced-motion: reduce)").matches) continue;
                const started = performance.now();
                const picture = exitPicture(source);
                source.parentElement?.append(picture);
                const animation = animateCanvasNode(picture, false);
                const exit = { element: picture, animation };
                exits.current.set(id, exit);
                const finish = () => { picture.remove(); if (exits.current.get(id) === exit) exits.current.delete(id); };
                if (animation) {
                    animation.addEventListener("finish", finish, { once: true });
                    animation.addEventListener("cancel", finish, { once: true });
                    // Bounded observation of main-thread frame gaps, not GPU FPS.
                    // No DOM reads, React updates or storage work while playing.
                    if (onExitTiming && samples++ < 3) {
                        let frame = 0, previousAt = 0, firstFrameMs = 0, maxGapMs = 0, frames = 0, done = false, hidden = document.hidden;
                        const tick = () => {
                            const at = performance.now();
                            hidden ||= document.hidden;
                            if (frames++ === 0) firstFrameMs = at - started;
                            else maxGapMs = Math.max(maxGapMs, at - previousAt);
                            previousAt = at;
                            frame = requestAnimationFrame(tick);
                        };
                        const complete = (event: Event) => {
                            if (done) return;
                            done = true;
                            cancelAnimationFrame(frame);
                            const timing = { firstFrameMs, maxGapMs, elapsedMs: performance.now() - started, frames, hidden: hidden || document.hidden, cancelled: event.type === "cancel", nodeType: node.type };
                            // Report after animation cleanup; cancellation and page
                            // changes keep the identity captured by the caller.
                            setTimeout(() => { try { onExitTiming(timing); } catch { /* Observation cannot affect deletion. */ } }, 0);
                        };
                        frame = requestAnimationFrame(tick);
                        animation.addEventListener("finish", complete, { once: true });
                        animation.addEventListener("cancel", complete, { once: true });
                    }
                } else finish();
            }
        });
        return () => { stop(); clear(); };
    }, [editor, container, scope, onExitTiming]);
    useLayoutEffect(() => {
        if (!pending.current.size) return;
        container.current?.querySelectorAll<HTMLElement>("[data-node-id]").forEach(element => {
            if (pending.current.has(element.dataset.nodeId!)) animateCanvasNode(element, true);
        });
        // Offscreen creations don't animate when they later enter the viewport.
        pending.current.clear();
    });
}
