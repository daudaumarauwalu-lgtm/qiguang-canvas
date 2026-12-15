export type ApiCallFormat = "openai" | "gemini" | "custom";
export type ModelCapability = "image" | "video" | "text" | "audio";
export type ChannelModelProtocol = "openai" | "gemini" | "custom";
export type CustomRequestMode = "sync" | "async";

export type CustomModelTemplate = {
    mode: CustomRequestMode;
    submit: {
        method?: "POST" | "GET";
        url: string;
        headers?: Record<string, string>;
        body?: unknown;
        omitEmptyFields?: string[];
    };
    extract: {
        resultUrlsPath?: string | string[];
        base64Path?: string | string[];
        textPath?: string | string[];
        taskIdPath?: string | string[];
        errorPath?: string | string[];
    };
    poll?: {
        method?: "GET" | "POST";
        url: string;
        headers?: Record<string, string>;
        body?: unknown;
        intervalMs?: number;
        timeoutMs?: number;
        statusPath: string | string[];
        successValues?: string[];
        failedValues?: string[];
        resultUrlPath: string | string[];
        errorPath?: string | string[];
    };
};

export type ChannelModel = {
    id?: string;
    name: string;
    displayName?: string;
    capability: ModelCapability;
    protocol?: ChannelModelProtocol;
    group?: string;
    groupTag?: string;
    modelFamily?: string;
    ownerBy?: string;
    description?: string;
    selected?: boolean;
    template?: CustomModelTemplate;
    script?: string;
};

export type ModelChannel = {
    id: string;
    name: string;
    description?: string;
    builtIn?: boolean;
    enabled?: boolean;
    baseUrl: string;
    apiKey: string;
    apiFormat: ApiCallFormat;
    headers?: Record<string, string>;
    timeoutMs?: number;
    testEndpoint?: string;
    models: ChannelModel[];
};

export type UpdateSettings = {
    githubRepo?: string;
    fallbackDownloadUrl?: string;
    fallbackNotice?: string;
};

export type ChannelConfigManifest = {
    schemaVersion: 1;
    name?: string;
    exportedAt?: string;
    updateSettings?: UpdateSettings;
    defaultModels?: {
        imageModel?: string;
        videoModel?: string;
        textModel?: string;
        audioModel?: string;
    };
    channels: ModelChannel[];
};

export type ManifestImportStats = {
    addedChannels: number;
    updatedChannels: number;
    addedModels: number;
    updatedModels: number;
    preservedApiKeys: number;
    preservedPrivateChannels: number;
};

const SENSITIVE_HEADER_RE = /^(authorization|x-api-key|api-key|token|x-auth-token|x-secret-key)$/i;

// Strip JSONC comments (line and block comments) and trailing commas outside string literals.
export function stripJsonCommentsAndTrailingCommas(input: string): string {
    let out = "";
    let inString = false;
    let escaped = false;
    let inLineComment = false;
    let inBlockComment = false;

    for (let i = 0; i < input.length; i += 1) {
        const ch = input[i];
        const next = input[i + 1];

        if (inLineComment) {
            if (ch === "\n" || ch === "\r") {
                inLineComment = false;
                out += ch;
            }
            continue;
        }
        if (inBlockComment) {
            if (ch === "*" && next === "/") {
                inBlockComment = false;
                i += 1;
            }
            continue;
        }
        if (inString) {
            out += ch;
            if (escaped) {
                escaped = false;
            } else if (ch === "\\") {
                escaped = true;
            } else if (ch === '"') {
                inString = false;
            }
            continue;
        }
        if (ch === '"') {
            inString = true;
            out += ch;
            continue;
        }
        if (ch === "/" && next === "/") {
            inLineComment = true;
            i += 1;
            continue;
        }
        if (ch === "/" && next === "*") {
            inBlockComment = true;
            i += 1;
            continue;
        }
        out += ch;
    }

    // Remove trailing commas before } or ] outside strings
    let cleaned = "";
    inString = false;
    escaped = false;
    for (let i = 0; i < out.length; i += 1) {
        const ch = out[i];
        if (inString) {
            cleaned += ch;
            if (escaped) escaped = false;
            else if (ch === "\\") escaped = true;
            else if (ch === '"') inString = false;
            continue;
        }
        if (ch === '"') {
            inString = true;
            cleaned += ch;
            continue;
        }
        if (ch === ",") {
            let j = i + 1;
            while (j < out.length && /\s/.test(out[j])) j += 1;
            if (out[j] === "}" || out[j] === "]") continue;
        }
        cleaned += ch;
    }
    return cleaned.trim();
}

export function parseChannelManifestText(rawText: string): ChannelConfigManifest {
    const cleanText = stripJsonCommentsAndTrailingCommas(rawText);
    let parsed: unknown;
    try {
        parsed = JSON.parse(cleanText);
    } catch {
        throw new Error("配置单格式有误：不是合法的 JSON 文件，请检查括号或引号是否完整。");
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("配置单格式有误：最外层必须是一个 JSON 对象。");
    }
    const obj = parsed as Partial<ChannelConfigManifest>;
    if (!Array.isArray(obj.channels)) {
        throw new Error("配置单缺少 channels（渠道列表）字段，无法导入。");
    }
    return {
        schemaVersion: 1,
        name: typeof obj.name === "string" ? obj.name : undefined,
        exportedAt: typeof obj.exportedAt === "string" ? obj.exportedAt : undefined,
        updateSettings: obj.updateSettings && typeof obj.updateSettings === "object" ? obj.updateSettings : undefined,
        defaultModels: obj.defaultModels && typeof obj.defaultModels === "object" ? obj.defaultModels : undefined,
        channels: obj.channels,
    };
}

function sanitizeHeadersForExport(headers?: Record<string, string>): Record<string, string> | undefined {
    if (!headers || typeof headers !== "object") return undefined;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(headers)) {
        if (!k.trim()) continue;
        const val = String(v ?? "");
        if (SENSITIVE_HEADER_RE.test(k.trim()) && !val.includes("{{apiKey}}")) {
            out[k] = "";
        } else {
            out[k] = val;
        }
    }
    return Object.keys(out).length ? out : undefined;
}

function cloneModelForExport(model: ChannelModel): ChannelModel {
    const copy: ChannelModel = {
        ...(model.id ? { id: model.id } : {}),
        name: model.name,
        ...(model.displayName ? { displayName: model.displayName } : {}),
        capability: model.capability,
        ...(model.protocol ? { protocol: model.protocol } : {}),
        ...(model.group ? { group: model.group } : {}),
        ...(model.groupTag ? { groupTag: model.groupTag } : {}),
        ...(model.modelFamily ? { modelFamily: model.modelFamily } : {}),
        ...(model.ownerBy ? { ownerBy: model.ownerBy } : {}),
        ...(model.description ? { description: model.description } : {}),
        ...(model.selected !== undefined ? { selected: model.selected } : {}),
        ...(model.script ? { script: model.script } : {}),
    };
    if (model.template) {
        copy.template = {
            mode: model.template.mode,
            submit: {
                ...model.template.submit,
                ...(model.template.submit.headers ? { headers: sanitizeHeadersForExport(model.template.submit.headers) } : {}),
            },
            extract: { ...model.template.extract },
            ...(model.template.poll
                ? {
                      poll: {
                          ...model.template.poll,
                          ...(model.template.poll.headers ? { headers: sanitizeHeadersForExport(model.template.poll.headers) } : {}),
                      },
                  }
                : {}),
        };
    }
    return copy;
}

/** Export manifest with all API keys and raw secret headers stripped by default. */
export function exportDesensitizedManifest(
    channels: ModelChannel[],
    options?: {
        name?: string;
        updateSettings?: UpdateSettings;
        defaultModels?: ChannelConfigManifest["defaultModels"];
    },
): ChannelConfigManifest {
    return {
        schemaVersion: 1,
        name: options?.name || "栖光画境模型与渠道配置单",
        exportedAt: new Date().toISOString(),
        ...(options?.updateSettings ? { updateSettings: { ...options.updateSettings } } : {}),
        ...(options?.defaultModels ? { defaultModels: { ...options.defaultModels } } : {}),
        channels: channels.map((channel) => {
            const headers = sanitizeHeadersForExport(channel.headers);
            return {
                id: channel.id,
                name: channel.name,
                ...(channel.description ? { description: channel.description } : {}),
                ...(channel.builtIn ? { builtIn: true } : {}),
                enabled: channel.enabled !== false,
                baseUrl: channel.baseUrl,
                apiKey: "",
                apiFormat: channel.apiFormat,
                ...(headers ? { headers } : {}),
                ...(channel.timeoutMs ? { timeoutMs: channel.timeoutMs } : {}),
                ...(channel.testEndpoint ? { testEndpoint: channel.testEndpoint } : {}),
                models: (channel.models || []).map(cloneModelForExport),
            };
        }),
    };
}

function normalizeUrlKey(url: string): string {
    return String(url || "").trim().replace(/\/+$/, "").toLowerCase();
}

function mergeHeadersPreservingSecrets(
    existing: Record<string, string> | undefined,
    incoming: Record<string, string> | undefined,
): Record<string, string> | undefined {
    const merged: Record<string, string> = { ...(existing || {}) };
    if (incoming && typeof incoming === "object") {
        for (const [key, value] of Object.entries(incoming)) {
            const cleanKey = key.trim();
            if (!cleanKey) continue;
            const incomingVal = String(value ?? "");
            const existingVal = merged[cleanKey];
            if (SENSITIVE_HEADER_RE.test(cleanKey) && existingVal && existingVal.trim() && (!incomingVal.trim() || incomingVal.includes("{{apiKey}}"))) {
                continue;
            }
            merged[cleanKey] = incomingVal;
        }
    }
    return Object.keys(merged).length ? merged : undefined;
}

function normalizeCapability(value: unknown, name: string): ModelCapability {
    if (value === "image" || value === "video" || value === "text" || value === "audio") return value;
    const lower = name.toLowerCase();
    if (/(video|sora|veo|kling|wan|hailuo|vidu|runway|luma|jimeng)/.test(lower)) return "video";
    if (/(audio|tts|speech|voice|music|sound)/.test(lower)) return "audio";
    if (/(image|seedream|flux|dall-e|dalle|imagen|sdxl|midjourney|kolors|wanx)/.test(lower)) return "image";
    return "text";
}

function channelModelIdentity(model: Pick<ChannelModel, "id" | "name">): string {
    return model.id?.trim() || model.name.trim();
}

function normalizeModel(raw: Partial<ChannelModel>): ChannelModel | null {
    const name = String(raw?.name || "").trim();
    if (!name) return null;
    const protocol: ChannelModelProtocol | undefined =
        raw.protocol === "openai" || raw.protocol === "gemini" || raw.protocol === "custom"
            ? raw.protocol
            : raw.template
              ? "custom"
              : undefined;
    return {
        ...(typeof raw.id === "string" && raw.id.trim() ? { id: raw.id.trim() } : {}),
        name,
        ...(typeof raw.displayName === "string" && raw.displayName.trim() ? { displayName: raw.displayName.trim() } : {}),
        capability: normalizeCapability(raw.capability, name),
        ...(protocol ? { protocol } : {}),
        ...(typeof raw.group === "string" && raw.group.trim() ? { group: raw.group.trim() } : {}),
        ...(typeof raw.groupTag === "string" && raw.groupTag.trim() ? { groupTag: raw.groupTag.trim() } : {}),
        ...(typeof raw.modelFamily === "string" && raw.modelFamily.trim() ? { modelFamily: raw.modelFamily.trim() } : {}),
        ...(typeof raw.ownerBy === "string" && raw.ownerBy.trim() ? { ownerBy: raw.ownerBy.trim() } : {}),
        ...(typeof raw.description === "string" && raw.description.trim() ? { description: raw.description.trim() } : {}),
        ...(typeof raw.selected === "boolean" ? { selected: raw.selected } : {}),
        ...(raw.template && typeof raw.template === "object" ? { template: raw.template } : {}),
        ...(typeof raw.script === "string" && raw.script.trim() ? { script: raw.script.trim() } : {}),
    };
}

function mergeChannelModels(
    existingModels: ChannelModel[],
    incomingModels: ChannelModel[],
): { models: ChannelModel[]; addedModels: number; updatedModels: number } {
    const result = existingModels.map((item) => ({ ...item }));
    const indexByIdentity = new Map<string, number>();
    result.forEach((m, idx) => indexByIdentity.set(channelModelIdentity(m), idx));

    let addedModels = 0;
    let updatedModels = 0;

    for (const rawIncoming of incomingModels) {
        const normalized = normalizeModel(rawIncoming);
        if (!normalized) continue;
        const identity = channelModelIdentity(normalized);
        const existingIndex = indexByIdentity.get(identity);
        if (existingIndex === undefined) {
            indexByIdentity.set(identity, result.length);
            result.push(normalized);
            addedModels += 1;
        } else {
            const prev = result[existingIndex];
            result[existingIndex] = {
                ...prev,
                ...normalized,
                displayName: normalized.displayName || prev.displayName,
                group: normalized.group || prev.group,
                groupTag: normalized.groupTag || prev.groupTag,
                modelFamily: normalized.modelFamily || prev.modelFamily,
                ownerBy: normalized.ownerBy || prev.ownerBy,
                description: normalized.description || prev.description,
                selected: prev.selected !== undefined ? prev.selected : normalized.selected,
                template: normalized.template || prev.template,
                script: normalized.script || prev.script,
            };
            updatedModels += 1;
        }
    }

    return { models: result, addedModels, updatedModels };
}

/**
 * Non-destructive upgrade merge:
 * - Preserves existing user API keys whenever already set
 * - Preserves user's own private channels not present in the imported manifest
 * - Merges/updates channel endpoints and model templates cleanly
 */
export function mergeImportedManifest(
    current: {
        channels: ModelChannel[];
        updateSettings?: UpdateSettings;
        defaultModels?: ChannelConfigManifest["defaultModels"];
    },
    rawInput: string | ChannelConfigManifest,
): {
    manifest: ChannelConfigManifest;
    stats: ManifestImportStats;
} {
    const incoming = typeof rawInput === "string" ? parseChannelManifestText(rawInput) : rawInput;
    const nextChannels = current.channels.map((ch) => ({
        ...ch,
        models: (ch.models || []).map((m) => ({ ...m })),
        ...(ch.headers ? { headers: { ...ch.headers } } : {}),
    }));

    const matchedIndices = new Set<number>();
    const stats: ManifestImportStats = {
        addedChannels: 0,
        updatedChannels: 0,
        addedModels: 0,
        updatedModels: 0,
        preservedApiKeys: 0,
        preservedPrivateChannels: 0,
    };

    for (const rawChannel of incoming.channels || []) {
        if (!rawChannel || typeof rawChannel !== "object") continue;
        const incomingId = String(rawChannel.id || "").trim();
        const incomingName = String(rawChannel.name || "").trim();
        const incomingBaseUrl = String(rawChannel.baseUrl || "").trim();
        if (!incomingName && !incomingId) continue;

        let matchIdx = incomingId ? nextChannels.findIndex((c) => c.id === incomingId) : -1;
        if (matchIdx < 0 && incomingName) {
            const targetKey = `${incomingName.toLowerCase()}|${normalizeUrlKey(incomingBaseUrl)}`;
            matchIdx = nextChannels.findIndex(
                (c) => `${c.name.trim().toLowerCase()}|${normalizeUrlKey(c.baseUrl)}` === targetKey,
            );
        }

        const incomingModels = Array.isArray(rawChannel.models)
            ? rawChannel.models.map(normalizeModel).filter((m): m is ChannelModel => Boolean(m))
            : [];

        if (matchIdx >= 0) {
            matchedIndices.add(matchIdx);
            const existing = nextChannels[matchIdx];
            const existingHasKey = Boolean(existing.apiKey && existing.apiKey.trim());
            if (existingHasKey) stats.preservedApiKeys += 1;

            const mergedModels = mergeChannelModels(existing.models || [], incomingModels);
            stats.addedModels += mergedModels.addedModels;
            stats.updatedModels += mergedModels.updatedModels;
            stats.updatedChannels += 1;

            nextChannels[matchIdx] = {
                ...existing,
                name: incomingName || existing.name,
                description: rawChannel.description ?? existing.description,
                builtIn: rawChannel.builtIn ?? existing.builtIn,
                enabled: rawChannel.enabled ?? existing.enabled ?? true,
                baseUrl: incomingBaseUrl || existing.baseUrl,
                // Critical safety rule: NEVER overwrite a user's existing API key with empty or template key
                apiKey: existingHasKey ? existing.apiKey : String(rawChannel.apiKey || "").trim(),
                apiFormat: rawChannel.apiFormat === "gemini" || rawChannel.apiFormat === "custom" ? rawChannel.apiFormat : rawChannel.apiFormat === "openai" ? "openai" : existing.apiFormat,
                headers: mergeHeadersPreservingSecrets(existing.headers, rawChannel.headers),
                timeoutMs: typeof rawChannel.timeoutMs === "number" && rawChannel.timeoutMs > 0 ? rawChannel.timeoutMs : existing.timeoutMs,
                testEndpoint: rawChannel.testEndpoint ?? existing.testEndpoint,
                models: mergedModels.models,
            };
        } else {
            const newChannel: ModelChannel = {
                id: incomingId || `channel-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
                name: incomingName || incomingId,
                ...(rawChannel.description ? { description: rawChannel.description } : {}),
                ...(rawChannel.builtIn ? { builtIn: true } : {}),
                enabled: rawChannel.enabled !== false,
                baseUrl: incomingBaseUrl || "https://api.openai.com",
                apiKey: String(rawChannel.apiKey || "").trim(),
                apiFormat: rawChannel.apiFormat === "gemini" || rawChannel.apiFormat === "custom" ? rawChannel.apiFormat : "openai",
                ...(rawChannel.headers && typeof rawChannel.headers === "object" ? { headers: { ...rawChannel.headers } } : {}),
                timeoutMs: typeof rawChannel.timeoutMs === "number" && rawChannel.timeoutMs > 0 ? rawChannel.timeoutMs : 120000,
                ...(rawChannel.testEndpoint ? { testEndpoint: rawChannel.testEndpoint } : {}),
                models: incomingModels,
            };
            nextChannels.push(newChannel);
            matchedIndices.add(nextChannels.length - 1);
            stats.addedChannels += 1;
            stats.addedModels += incomingModels.length;
        }
    }

    stats.preservedPrivateChannels = nextChannels.filter((_, idx) => !matchedIndices.has(idx)).length;

    const mergedUpdateSettings: UpdateSettings | undefined =
        current.updateSettings || incoming.updateSettings
            ? {
                  ...(current.updateSettings || {}),
                  ...(incoming.updateSettings || {}),
                  githubRepo: incoming.updateSettings?.githubRepo?.trim() || current.updateSettings?.githubRepo || "",
                  fallbackDownloadUrl: incoming.updateSettings?.fallbackDownloadUrl?.trim() || current.updateSettings?.fallbackDownloadUrl || "",
                  fallbackNotice: incoming.updateSettings?.fallbackNotice?.trim() || current.updateSettings?.fallbackNotice || "",
              }
            : undefined;

    const mergedDefaults = {
        imageModel: current.defaultModels?.imageModel || incoming.defaultModels?.imageModel || "",
        videoModel: current.defaultModels?.videoModel || incoming.defaultModels?.videoModel || "",
        textModel: current.defaultModels?.textModel || incoming.defaultModels?.textModel || "",
        audioModel: current.defaultModels?.audioModel || incoming.defaultModels?.audioModel || "",
    };

    return {
        manifest: {
            schemaVersion: 1,
            name: incoming.name || "栖光画境本地渠道配置单",
            ...(mergedUpdateSettings ? { updateSettings: mergedUpdateSettings } : {}),
            defaultModels: mergedDefaults,
            channels: nextChannels,
        },
        stats,
    };
}
