type DragStep = (x: number, y: number, elapsedMs: number) => boolean;

// Keep the latest pointer and one pending frame. Only edge travel requests a
// further frame when the mouse itself is stationary.
export function createCanvasDragFrame(request: (callback: FrameRequestCallback) => number, cancelFrame: (id: number) => void) {
    type Frame = { id: number; x: number; y: number; step: DragStep; time?: number };
    let active: Frame | undefined;
    return {
        move(x: number, y: number, step: DragStep) {
            if (active) {
                Object.assign(active, { x, y, step });
                return;
            }
            const frame: Frame = { id: 0, x, y, step };
            active = frame;
            const tick = (now: number) => {
                if (active !== frame) return;
                const elapsed = frame.time === undefined ? 0 : now - frame.time;
                frame.time = now;
                const repeat = frame.step(frame.x, frame.y, elapsed);
                if (active !== frame) return;
                if (repeat) frame.id = request(tick);
                else active = undefined;
            };
            frame.id = request(tick);
        },
        cancel() {
            if (active) cancelFrame(active.id);
            active = undefined;
        },
    };
}
