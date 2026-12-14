import type { ModelCapability } from "@/stores/use-config-store";
import type { PlatformModel } from "@/services/api/platform";

export type RemoteModelDirectorySnapshot = {
    status: "idle" | "loading" | "ready" | "error";
    models: PlatformModel[];
    error: string;
};

type DirectoryDependencies = {
    readModels: () => Promise<PlatformModel[]>;
    invalidateModels: () => void;
    scheduleRetry?: (callback: () => void, delayMs: number) => unknown;
    clearRetry?: (handle: unknown) => void;
    random?: () => number;
    now?: () => number;
};

const initialSnapshot: RemoteModelDirectorySnapshot = { status: "idle", models: [], error: "" };
let activeSnapshot = initialSnapshot;
let activeSnapshotAccountId: string | null = null;
let activeViewerAccountId: string | null = null;

export function normalizeRemoteModelValue(value: string | undefined) {
    const normalized = (value || "").trim();
    const separator = normalized.indexOf("::");
    return (separator >= 0 ? normalized.slice(separator + 2) : normalized).trim();
}

export function filterRemoteModels(models: PlatformModel[], capability?: ModelCapability) {
    return models.filter((model) => {
        if (!capability) return true;
        if (capability === "image") return model.type === "image" || model.capabilities?.image === true;
        if (capability === "video") return model.type === "video" || model.capabilities?.video === true;
        if (capability === "text") return model.type === "text" || model.capabilities?.text === true;
        return model.type === capability;
    });
}

export function matchRemoteModel(models: PlatformModel[], value: string | undefined, capability?: ModelCapability) {
    const normalized = normalizeRemoteModelValue(value);
    if (!normalized) return undefined;
    return filterRemoteModels(models, capability).find((model) =>
        [model.id, model.model, model.displayName].some((candidate) => normalizeRemoteModelValue(candidate) === normalized),
    );
}

export function remoteModelPickerState(snapshot: RemoteModelDirectorySnapshot, value: string | undefined, capability?: ModelCapability) {
    const options = filterRemoteModels(snapshot.models, capability);
    const matched = matchRemoteModel(options, value, capability);
    // A stale catalog can still identify a previously selected backend model, but it
    // must never choose a replacement while a refresh is incomplete or failed.
    const selected = snapshot.status === "ready" ? matched || options.find(model => !model.locked) : matched;
    return {
        selectedModel: selected?.id || "",
        label: selected?.displayName || selected?.model || (snapshot.status === "error" ? snapshot.error : snapshot.status === "loading" ? "模型列表加载中" : "请选择模型"),
        canGenerate: Boolean(selected && !selected.locked),
        options: options.map((model) => model.id),
    };
}

export function setActiveRemoteModelDirectorySnapshot(snapshot: RemoteModelDirectorySnapshot, accountId: string | null = null) {
    activeSnapshot = snapshot;
    activeSnapshotAccountId = accountId;
}

/** Called during render so a newly selected account cannot read the prior account's directory. */
export function setActiveRemoteModelDirectoryAccount(accountId: string | null) {
    activeViewerAccountId = accountId;
}

export function isAuthoritativeRemoteModel(value: string | undefined, capability?: ModelCapability) {
    const model = activeSnapshotAccountId === activeViewerAccountId ? matchRemoteModel(activeSnapshot.models, value, capability) : undefined;
    return Boolean(model && !model.locked);
}

/** The same account-scoped directory drives admission, new defaults and plugin menus. */
export function activeRemoteModels(capability?: ModelCapability) {
    if (activeSnapshotAccountId !== activeViewerAccountId || activeSnapshot.status !== "ready") return [];
    return filterRemoteModels(activeSnapshot.models, capability).filter(model => !model.locked);
}

export function activeRemoteModelProblem(value: string | undefined, capability: ModelCapability) {
    if (activeSnapshotAccountId !== activeViewerAccountId || activeSnapshot.status === "idle" || activeSnapshot.status === "loading") return "模型列表加载中，请稍后再试";
    if (activeSnapshot.status === "error") return "模型列表加载失败，请在模型列表中点击重试";
    if (!activeRemoteModels(capability).length) return "暂无可用的平台模型，请联系管理员";
    if (!value) return "请先选择模型";
    if (!isAuthoritativeRemoteModel(value, capability)) return "当前模型已不可用，请在节点或生成面板中重新选择模型";
    return "";
}

/** New operations can choose a default; existing explicit choices are never replaced. */
export function newRemoteModel(capability: ModelCapability, preferred?: string) {
    const models = activeRemoteModels(capability);
    return matchRemoteModel(models, preferred, capability)?.id || models[0]?.id || "";
}

/** Parameter defaults may only use a complete directory for the current account. */
export function activeRemoteModelForDefaults(value: string, capability: ModelCapability) {
    if (activeSnapshotAccountId !== activeViewerAccountId || activeSnapshot.status !== "ready") return undefined;
    const model = matchRemoteModel(activeSnapshot.models, value, capability);
    return model && !model.locked ? model : undefined;
}

/** Resolve the canvas's displayed/submitted default without persisting an edit.
 * Never borrow a catalog from a different signed-in account. */
export function resolveActiveRemoteModel(value: string | undefined, capability: ModelCapability) {
    const snapshot = activeSnapshotAccountId === activeViewerAccountId ? activeSnapshot : initialSnapshot;
    // An explicit choice (including a retired model on an accepted task) is
    // never silently replaced. Admission still checks current availability.
    return value || remoteModelPickerState(snapshot, value, capability).selectedModel;
}

function isTransientDirectoryReadError(error: unknown) {
    if (!error || typeof error !== "object" || !("status" in error)) return false;
    const status = (error as { status?: unknown }).status;
    return status === undefined || status === 408 || status === 425 || (typeof status === "number" && status >= 500 && status <= 599);
}

export function createRemoteModelDirectory({ readModels, invalidateModels, scheduleRetry = (callback, delayMs) => setTimeout(callback, delayMs), clearRetry = (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>), random = Math.random, now = Date.now }: DirectoryDependencies) {
    let snapshot = initialSnapshot;
    let request: Promise<void> | null = null;
    let accountId: string | null = null;
    let generation = 0;
    let lastReadAt: number | null = null;
    let retryAttempt = 0;
    let retryHandle: unknown = null;
    const listeners = new Set<() => void>();
    const publish = (next: RemoteModelDirectorySnapshot) => {
        snapshot = next;
        setActiveRemoteModelDirectorySnapshot(next, accountId);
        listeners.forEach((listener) => listener());
    };
    const clearPendingRetry = () => {
        if (retryHandle === null) return;
        clearRetry(retryHandle);
        retryHandle = null;
    };
    const scheduleNextRetry = (requestGeneration: number, error: unknown) => {
        if (listeners.size === 0 || !isTransientDirectoryReadError(error) || retryAttempt >= 2) return;
        const baseDelay = retryAttempt++ === 0 ? 1000 : 3000;
        const delay = Math.round(baseDelay * (0.9 + random() * 0.2));
        retryHandle = scheduleRetry(() => {
            retryHandle = null;
            if (generation === requestGeneration) void load();
        }, delay);
    };
    const load = async (background = false) => {
        if (request) return request;
        // A new immediate read replaces any delayed recovery from the same directory.
        clearPendingRetry();
        const requestGeneration = generation;
        if (!background) publish({ status: "loading", models: snapshot.models, error: "" });
        const pending = readModels()
            .then((models) => {
                if (generation === requestGeneration) {
                    clearPendingRetry();
                    retryAttempt = 0;
                    if (lastReadAt === null || background) lastReadAt = now();
                    if (snapshot.status !== "ready" || JSON.stringify(snapshot.models) !== JSON.stringify(models)) publish({ status: "ready", models, error: "" });
                }
            })
            .catch((error: unknown) => {
                if (generation !== requestGeneration) return;
                publish({ status: "error", models: snapshot.models, error: "模型列表加载失败" });
                scheduleNextRetry(requestGeneration, error);
            })
            .finally(() => {
                if (request === pending) request = null;
            });
        request = pending;
        return pending;
    };
    return {
        getSnapshot: () => snapshot,
        getSnapshotForAccount: (nextAccountId: string | null) => accountId === nextAccountId ? snapshot : initialSnapshot,
        matchesAccount: (nextAccountId: string | null) => accountId === nextAccountId,
        subscribe: (listener: () => void) => {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
                // The directory owns its retry timer, while fetchPlatformModels may
                // also serve non-picker callers. Never abort that shared request here.
                if (listeners.size === 0) clearPendingRetry();
            };
        },
        load,
        refreshIfStale: async () => {
            if (request) return request;
            if (lastReadAt !== null && now() - lastReadAt < 5000) return;
            invalidateModels();
            await load(snapshot.status === "ready");
        },
        setAccount: (nextAccountId: string | null) => {
            if (accountId === nextAccountId) return;
            accountId = nextAccountId;
            generation += 1;
            lastReadAt = null;
            request = null;
            retryAttempt = 0;
            clearPendingRetry();
            publish(initialSnapshot);
        },
        retry: async () => {
            clearPendingRetry();
            if (request) return request;
            retryAttempt = 0;
            invalidateModels();
            lastReadAt = null;
            await load();
        },
    };
}
