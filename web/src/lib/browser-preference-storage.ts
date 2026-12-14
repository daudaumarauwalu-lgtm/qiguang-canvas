// Only for small, optional interface preferences. Never use for works, media,
// credentials, or any operation that needs a confirmed persistence receipt.
export const browserPreferenceStorage = {
    getItem(key: string): string | null {
        try { return typeof window === "undefined" ? null : window.localStorage.getItem(key); }
        catch { return null; }
    },
    setItem(key: string, value: string): void {
        try { if (typeof window !== "undefined") window.localStorage.setItem(key, value); }
        catch { /* The current session remains usable when browser storage is unavailable. */ }
    },
    removeItem(key: string): void {
        try { if (typeof window !== "undefined") window.localStorage.removeItem(key); }
        catch { /* Optional browser preference; no work is deleted here. */ }
    },
};
