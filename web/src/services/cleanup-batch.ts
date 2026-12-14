export type CleanupResult = { id: string; status: "completed" | "skipped" | "failed"; reason?: string };

// Reuse each domain's authenticated operation, without competing account locks
// or automatically replaying a request whose result is unknown.
export async function runCleanupBatch(ids: readonly string[], options: {
    current: () => boolean;
    remove: (id: string) => Promise<void>;
    onProgress?: (done: number, total: number) => void;
}): Promise<CleanupResult[]> {
    const unique = [...new Set(ids)];
    const results: CleanupResult[] = [];
    for (const id of unique) {
        if (!options.current()) break;
        try {
            await options.remove(id);
            results.push({ id, status: "completed" });
        } catch (error) {
            const code = error && typeof error === "object" ? (error as { code?: string }).code : undefined;
            const skipped = ["ACCOUNT_MEDIA_OBJECT_REFERENCED", "ACCOUNT_MEDIA_OBJECT_CLEANUP_IN_PROGRESS", "LOCAL_MEDIA_PROTECTED"].includes(code || "");
            results.push({ id, status: skipped ? "skipped" : "failed", reason: code === "ACCOUNT_MEDIA_OBJECT_REFERENCED" ? "素材已有引用，已保留"
                : code === "ACCOUNT_MEDIA_OBJECT_CLEANUP_IN_PROGRESS" ? "素材正在清理，已跳过"
                : error instanceof Error ? error.message : "处理结果未确认，请刷新后核对" });
        }
        if (!options.current()) break;
        options.onProgress?.(results.length, unique.length);
    }
    return results;
}
