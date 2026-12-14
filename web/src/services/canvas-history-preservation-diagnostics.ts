import { canvasHistoryRecoveryStorage } from "@/services/canvas-cloud-recovery-storage";

type Diagnostic = {
    observedAt: string; policy: string; nodeId: string; cloudProjectId?: string; code: string;
    stage: string;
    recordId?: string; existingIdentity?: string; incomingIdentity?: string; verifiedMediaKeys: string[];
};
const key = (accountId: string, projectId: string) => JSON.stringify([accountId, projectId, "preservation-diagnostics"]);
// Only the last 20 safe facts across this page, scoped to their original owner.
// This is a diagnostic fallback, never a second history index or save queue.
const recent: Array<{ key: string; diagnostic: Diagnostic }> = [];
const safeCode = (value: unknown) => typeof value === "string" && /^[A-Z][A-Z0-9_]{0,63}$/.test(value) ? value : undefined;
const safeId = (value: unknown) => typeof value === "string" ? value.slice(0, 256) : undefined;
const safeMedia = (value: unknown) => typeof value === "string" && /^(image|video|audio):/.test(value) && !value.includes("://")
    ? value.split(/[?#]/, 1)[0].slice(0, 512) : "[media-address]";

// Bounded troubleshooting facts share the recovery database, never document or
// undo data. No prompts, URLs, credentials, media bytes or automatic upload.
export async function recordHistoryPreservationDiagnostic(input: { accountId: string; projectId: string; cloudProjectId?: string; nodeId: string; error: unknown; conflict: unknown; code?: string }) {
    const error = input.error as { code?: unknown; localStoreStage?: unknown } | null;
    const conflict = input.conflict as { diagnostic?: Record<string, unknown> } | null;
    const pair = conflict?.diagnostic;
    const diagnostic: Diagnostic = {
        observedAt: new Date().toISOString(), policy: "node-history-preflight-v1", nodeId: input.nodeId,
        cloudProjectId: input.cloudProjectId, code: safeCode(input.code) || safeCode(error?.code) || "UNKNOWN_ERROR",
        stage: typeof error?.localStoreStage === "string" && ["initialize", "open", "transaction", "read", "validate", "write", "commit"].includes(error.localStoreStage) ? error.localStoreStage : "history_preflight",
        recordId: safeId(pair?.recordId), existingIdentity: pair ? safeMedia(pair.existingIdentity) : undefined,
        incomingIdentity: pair ? safeMedia(pair.incomingIdentity) : undefined,
        verifiedMediaKeys: Array.isArray(pair?.verifiedMediaKeys) ? pair.verifiedMediaKeys.slice(0, 16).map(safeMedia) : [],
    };
    const scope = key(input.accountId, input.projectId);
    recent.push({ key: scope, diagnostic });
    if (recent.length > 20) recent.shift();
    try {
        await canvasHistoryRecoveryStorage.updateItem<Diagnostic[]>(scope, previous => [...(previous || []).slice(-19), diagnostic]);
    } catch { /* The current page still exposes the bounded diagnostic below. */ }
    return diagnostic;
}

export async function readHistoryPreservationDiagnostics(accountId: string, projectId: string) {
    const scope = key(accountId, projectId);
    const memory = recent.filter(item => item.key === scope).map(item => item.diagnostic);
    let stored: Diagnostic[];
    try { stored = await canvasHistoryRecoveryStorage.getItem<Diagnostic[]>(scope) || []; }
    catch (error) { if (memory.length) return memory; throw error; }
    const merged = new Map([...stored, ...memory].map(item => [JSON.stringify(item), item]));
    return [...merged.values()].sort((a, b) => a.observedAt.localeCompare(b.observedAt)).slice(-20);
}
