import { readPlatformJson } from "@/services/api/platform-http-error";
import { useUserStore } from "@/stores/use-user-store";

export type AgentSettings = { budget: number; improve: boolean; improvements: number; imageImprovements?: number; videoImprovements?: number; dismissIntro: boolean };
export type AgentSettingsResponse = { accountId: string; settings: AgentSettings; revision: number; needsIntroduction?: boolean; inspectionCapabilities?: { image: boolean; video: boolean } };
export type AgentUsage = { accountId: string; start: string; end: string; timezone: string; generatedAt: string; days: { day: string; total: number; agent: number }[] };
export type GenerationPreference = { modelId: string; parameters: Record<string, string | number | boolean> };
export type GenerationPreferences = { mode: "manual" | "auto"; image?: GenerationPreference; video?: GenerationPreference };

function requireAccount(accountId: string) {
    const session = useUserStore.getState();
    if (session.sessionStatus !== "authenticated" || session.user?.id !== accountId) throw new Error("登录账号已改变，请重新打开面板");
}
async function request<T extends { accountId: string }>(accountId: string, path: string, body?: unknown): Promise<T> {
    requireAccount(accountId);
    const response = await fetch(`/api/canvas-assistant/${path}`, { credentials: "include", ...(body ? { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}) });
    const result = await readPlatformJson<T>(response);
    requireAccount(accountId);
    if (result.accountId !== accountId) throw new Error("账号响应不一致，请重新打开面板");
    return result;
}
export function readAgentSettings(accountId: string, projectId?: string) {
    return request<AgentSettingsResponse>(accountId, `settings${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ""}`);
}
export function saveAgentSettings(accountId: string, settings: AgentSettings, revision: number, acknowledgeProject?: string) {
    return request<AgentSettingsResponse>(accountId, "settings", { accountId, settings, revision, acknowledgeProject });
}

// One small account cache, no background timer or subscription to canvas state.
let usageCache: { accountId: string; value?: AgentUsage; at: number; pending?: Promise<AgentUsage> } | undefined;
export function invalidateAgentUsage() {
    if (usageCache) usageCache.at = 0;
}
export function readAgentUsage(accountId: string, fresh = false): Promise<AgentUsage> {
    requireAccount(accountId);
    if (usageCache?.accountId !== accountId) usageCache = { accountId, at: 0 };
    const cache = usageCache;
    if (cache.pending) return cache.pending;
    if (!fresh && cache.value && Date.now() - cache.at < 60_000) return Promise.resolve(cache.value);
    cache.pending = request<AgentUsage>(accountId, "usage")
        .then((value) => {
            cache.value = value;
            cache.at = Date.now();
            return value;
        })
        .finally(() => {
            cache.pending = undefined;
        });
    return cache.pending;
}

export async function readGenerationTaskList<T>(url: string, threadId: string, signal?: AbortSignal) {
    return readPlatformJson<{ tasks: T[] }>(await fetch(`${url}?threadId=${encodeURIComponent(threadId)}`, { credentials: "include", signal }));
}
export async function updateGenerationTask(url: string, body: Record<string, unknown>, signal?: AbortSignal) {
    try {
        return await readPlatformJson(await fetch(url, { method: "POST", credentials: "include", signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
    } catch (error) {
        if (body.action === 'adopt' && signal?.aborted) throw new Error('采用请求等待超时，结果尚未确认，请重试采用。');
        throw error;
    }
}
