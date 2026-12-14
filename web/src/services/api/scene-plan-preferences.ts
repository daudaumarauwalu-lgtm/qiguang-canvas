const STORAGE_KEY = "infinite-canvas:scene-cone-opacity";

export async function requestScenePlanOpacity(_accountId: string, opacity?: number): Promise<number> {
    if (typeof window === "undefined") return 0.1;
    if (opacity !== undefined) {
        const clamped = Math.max(0, Math.min(1, opacity));
        try {
            window.localStorage.setItem(STORAGE_KEY, String(clamped));
        } catch {
            // Ignore localStorage quota failures
        }
        return clamped;
    }
    try {
        const raw = Number(window.localStorage.getItem(STORAGE_KEY));
        return Number.isFinite(raw) && raw >= 0 && raw <= 1 ? raw : 0.1;
    } catch {
        return 0.1;
    }
}
