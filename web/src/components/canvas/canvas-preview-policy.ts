// Two display tiers. The gap prevents repeated downloads near a zoom boundary.
export function canvasPreviewTier(pixels: number, previous: 320 | 1600 = 320): 320 | 1600 {
    return previous === 1600 ? pixels < 288 ? 320 : 1600 : pixels > 384 ? 1600 : 320;
}

export function pauseOtherCanvasMedia(current?: HTMLMediaElement) {
    document.querySelectorAll('[data-canvas-gif]').forEach(element => element.dispatchEvent(new Event('canvas-media-pause')));
    document.querySelectorAll<HTMLMediaElement>("[data-canvas-video], [data-canvas-audio], [data-media-detail-player]").forEach(player => {
        if (player !== current) player.pause();
    });
}
