export type CanvasPreviewOrigin = { left: number; top: number; width: number; height: number; poster?: string };

export function captureCanvasMediaOrigin(nodeId: string): CanvasPreviewOrigin | undefined {
    const node = document.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(nodeId)}"]`);
    const image = node?.querySelector<HTMLImageElement>('img');
    const rect = (image || node)?.getBoundingClientRect();
    return rect ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height, poster: image?.currentSrc } : undefined;
}

/** Geometry/timing shared by large preview and image tools. Loading stays in the media readers. */
export function animateCanvasMediaEnter(element: HTMLElement, origin?: CanvasPreviewOrigin) {
    const target = element.getBoundingClientRect();
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const from = origin && target.width && target.height ? `translate(${origin.left - target.left}px, ${origin.top - target.top}px) scale(${origin.width / target.width}, ${origin.height / target.height})` : 'none';
    return element.animate(reduced ? [{ opacity: 0 }, { opacity: 1 }] : [
        { transform: from, filter: 'blur(3px)', offset: 0 },
        { transform: 'none', filter: 'blur(3px)', offset: 1 },
    ], { duration: reduced ? 120 : 320, easing: 'ease-in-out', fill: 'both' });
}

export function animateCanvasMediaExit(element: HTMLElement, nodeId?: string) {
    const from = element.getBoundingClientRect();
    const target = nodeId ? captureCanvasMediaOrigin(nodeId) : undefined;
    const visible = target && target.width > 0;
    const canReturn = visible && target!.top + target!.height > 0 && target!.top < innerHeight && target!.left + target!.width > 0 && target!.left < innerWidth && from.width > 0 && from.height > 0;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    return element.animate(!reduced && canReturn ? [
        { transform: 'none', opacity: 1 },
        { transform: `translate(${target!.left - from.left}px, ${target!.top - from.top}px) scale(${target!.width / from.width}, ${target!.height / from.height})`, opacity: .6 },
    ] : [{ opacity: 1 }, { opacity: 0 }], { duration: reduced ? 120 : 240, easing: 'ease-in-out', fill: 'both' });
}
