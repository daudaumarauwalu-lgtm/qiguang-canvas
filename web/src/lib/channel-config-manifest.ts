export type ApiCallFormat = "openai" | "gemini" | "midjourney" | "custom";
export type ModelCapability = "image" | "video" | "text" | "audio";
export type ChannelModelProtocol = "openai" | "gemini" | "midjourney" | "custom";
export type CustomRequestMode = "sync" | "async";
export type ChannelVideoMode = "frames" | "reference" | "video_edit";

export type ChannelVideoCapabilities = {
    modes?: ChannelVideoMode[];
    supportsVideoEdit?: boolean;
    resolutions?: string[];
    videoEditResolutions?: string[];
    aspectRatios?: string[];
    minSeconds?: number;
    maxSeconds?: number;
    supportsVideoReferences?: boolean;
    supportsAdaptiveRatio?: boolean;
    videoEditLocksAdaptiveRatio?: boolean;
    videoEditLocksAdaptiveResolution?: boolean;
    supportsAudio?: boolean;
    maxImages?: number;
};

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

export type ChannelModelPricing = {
    quotaType?: number;
    billingMode?: string;
    modelPrice?: number;
    resolutionPrices?: Record<string, number>;
    groupRatio?: number;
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
    vendorIcon?: string;
    description?: string;
    selected?: boolean;
    selectionOrder?: number;
    pricing?: ChannelModelPricing;
    videoCapabilities?: ChannelVideoCapabilities;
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
    strippedScripts?: number;
    renamedProtectedChannels?: number;
};

const SENSITIVE_HEADER_RE = /^(authorization|proxy-authorization|cookie|x-api-key|api-key|api_key|x-goog-api-key|mj-api-secret|token|access-token|x-auth-token|x-secret-key|x-api-secret|api-secret|secret-key)$/i;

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

function tryParseManifestObject(candidateText: string): Partial<ChannelConfigManifest> | null {
    const cleanText = stripJsonCommentsAndTrailingCommas(candidateText);
    if (!cleanText) return null;
    try {
        const parsed = JSON.parse(cleanText);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            return parsed as Partial<ChannelConfigManifest>;
        }
    } catch {
        // Ignore invalid JSON candidate
    }
    return null;
}

export function extractManifestJsonCandidates(rawText: string): string[] {
    const candidates: string[] = [];
    const fencedRegex = /```(?:jsonc?|javascript|js)?\s*\r?\n?([\s\S]*?)```/gi;
    let match: RegExpExecArray | null;
    while ((match = fencedRegex.exec(rawText)) !== null) {
        const content = match[1]?.trim();
        if (content) candidates.push(content);
    }

    // Fallback: scan for balanced top-level { ... } object slices in prose
    let scanAttempts = 0;
    for (let i = 0; i < rawText.length && scanAttempts < 500; i += 1) {
        if (rawText[i] !== "{") continue;
        scanAttempts += 1;
        let depth = 0;
        let inString = false;
        let escaped = false;
        let endIdx = -1;
        for (let j = i; j < rawText.length; j += 1) {
            const ch = rawText[j];
            if (inString) {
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
                continue;
            }
            if (ch === "{") {
                depth += 1;
            } else if (ch === "}") {
                depth -= 1;
                if (depth === 0) {
                    endIdx = j;
                    break;
                }
            }
        }
        if (endIdx > i) {
            const slice = rawText.slice(i, endIdx + 1).trim();
            if (slice) candidates.push(slice);
            if (tryParseManifestObject(slice)) {
                i = endIdx;
            }
        }
    }
    return candidates;
}

export function parseChannelManifestText(rawText: string): ChannelConfigManifest {
    const cleanText = stripJsonCommentsAndTrailingCommas(rawText);
    let parsed: unknown;
    let directParsedObject: Partial<ChannelConfigManifest> | null = null;
    try {
        parsed = JSON.parse(cleanText);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            throw new Error("配置单格式有误：最外层必须是一个 JSON 对象。");
        }
        directParsedObject = parsed as Partial<ChannelConfigManifest>;
    } catch (err) {
        if (err instanceof Error && err.message.startsWith("配置单格式有误：最外层")) {
            throw err;
        }
    }

    let selectedObj: Partial<ChannelConfigManifest> | null = directParsedObject;
    if (!selectedObj || !Array.isArray(selectedObj.channels)) {
        const candidates = extractManifestJsonCandidates(rawText);
        let fallbackObj: Partial<ChannelConfigManifest> | null = selectedObj;
        for (const candidate of candidates) {
            const obj = tryParseManifestObject(candidate);
            if (!obj) continue;
            if (Array.isArray(obj.channels)) {
                selectedObj = obj;
                break;
            }
            if (!fallbackObj) {
                fallbackObj = obj;
            }
        }
        if (!selectedObj) {
            selectedObj = fallbackObj;
        }
    }

    if (!selectedObj) {
        throw new Error("配置单格式有误：不是合法的 JSON 文件，请检查括号或引号是否完整。");
    }
    if (!Array.isArray(selectedObj.channels)) {
        throw new Error("配置单缺少 channels（渠道列表）字段，无法导入。");
    }
    return {
        schemaVersion: 1,
        name: typeof selectedObj.name === "string" ? selectedObj.name : undefined,
        exportedAt: typeof selectedObj.exportedAt === "string" ? selectedObj.exportedAt : undefined,
        updateSettings: selectedObj.updateSettings && typeof selectedObj.updateSettings === "object" ? selectedObj.updateSettings : undefined,
        defaultModels: selectedObj.defaultModels && typeof selectedObj.defaultModels === "object" ? selectedObj.defaultModels : undefined,
        channels: selectedObj.channels,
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

export function normalizeModelPricing(raw: unknown): ChannelModelPricing | undefined {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
    const obj = raw as Record<string, unknown>;
    const pricing: ChannelModelPricing = {};
    if (typeof obj.quotaType === "number" && Number.isFinite(obj.quotaType)) {
        pricing.quotaType = obj.quotaType;
    }
    if (typeof obj.billingMode === "string" && obj.billingMode.trim()) {
        pricing.billingMode = obj.billingMode.trim();
    }
    if (typeof obj.modelPrice === "number" && Number.isFinite(obj.modelPrice) && obj.modelPrice > 0) {
        pricing.modelPrice = obj.modelPrice;
    }
    if (obj.resolutionPrices && typeof obj.resolutionPrices === "object" && !Array.isArray(obj.resolutionPrices)) {
        const resPrices: Record<string, number> = {};
        for (const [k, v] of Object.entries(obj.resolutionPrices as Record<string, unknown>)) {
            const key = String(k || "").trim().toLowerCase();
            if (key && typeof v === "number" && Number.isFinite(v) && v > 0) {
                resPrices[key] = v;
            }
        }
        if (Object.keys(resPrices).length > 0) {
            pricing.resolutionPrices = resPrices;
        }
    }
    if (typeof obj.groupRatio === "number" && Number.isFinite(obj.groupRatio) && obj.groupRatio > 0) {
        pricing.groupRatio = obj.groupRatio;
    }
    return Object.keys(pricing).length > 0 ? pricing : undefined;
}

function normalizeVideoResolutionList(raw: unknown): string[] | undefined {
    if (!Array.isArray(raw)) return undefined;
    const out: string[] = [];
    const seen = new Set<string>();
    for (const item of raw) {
        const lower = String(item || "").trim().toLowerCase();
        if (!lower) continue;
        const normalized =
            lower === "4k" || lower === "2160" || lower === "2160p"
                ? "4k"
                : lower === "adaptive" || lower === "auto" || lower === "自适应"
                  ? "adaptive"
                  : lower.replace(/p$/i, "");
        if (!normalized || seen.has(normalized)) continue;
        seen.add(normalized);
        out.push(normalized);
    }
    return out.length > 0 ? out : undefined;
}

export function normalizeVideoCapabilities(raw: unknown): ChannelVideoCapabilities | undefined {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
    const obj = raw as Record<string, unknown>;
    const caps: ChannelVideoCapabilities = {};
    if (Array.isArray(obj.modes)) {
        const modes: ChannelVideoMode[] = [];
        for (const mode of obj.modes) {
            const val = String(mode || "").trim();
            if ((val === "frames" || val === "reference" || val === "video_edit") && !modes.includes(val)) {
                modes.push(val);
            }
        }
        if (modes.length > 0) caps.modes = modes;
    }
    if (typeof obj.supportsVideoEdit === "boolean") caps.supportsVideoEdit = obj.supportsVideoEdit;
    const resolutions = normalizeVideoResolutionList(obj.resolutions);
    if (resolutions) caps.resolutions = resolutions;
    const videoEditResolutions = normalizeVideoResolutionList(obj.videoEditResolutions);
    if (videoEditResolutions) caps.videoEditResolutions = videoEditResolutions;
    if (typeof obj.supportsAdaptiveRatio === "boolean") caps.supportsAdaptiveRatio = obj.supportsAdaptiveRatio;
    if (typeof obj.videoEditLocksAdaptiveRatio === "boolean") caps.videoEditLocksAdaptiveRatio = obj.videoEditLocksAdaptiveRatio;
    if (typeof obj.videoEditLocksAdaptiveResolution === "boolean") caps.videoEditLocksAdaptiveResolution = obj.videoEditLocksAdaptiveResolution;
    if (typeof obj.supportsAudio === "boolean") caps.supportsAudio = obj.supportsAudio;
    return Object.keys(caps).length > 0 ? caps : undefined;
}

function cloneModelForExport(model: ChannelModel): ChannelModel {
    const pricing = normalizeModelPricing(model.pricing);
    const videoCapabilities = normalizeVideoCapabilities(model.videoCapabilities);
    const selectionOrder =
        model.selected !== false && typeof model.selectionOrder === "number" && Number.isFinite(model.selectionOrder) && model.selectionOrder > 0
            ? Math.floor(model.selectionOrder)
            : undefined;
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
        ...(model.vendorIcon ? { vendorIcon: model.vendorIcon } : {}),
        ...(model.description ? { description: model.description } : {}),
        ...(model.selected !== undefined ? { selected: model.selected } : {}),
        ...(selectionOrder !== undefined ? { selectionOrder } : {}),
        ...(pricing ? { pricing } : {}),
        ...(videoCapabilities ? { videoCapabilities } : {}),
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
    if (/(video|sora|veo|kling|wan|seedance|hailuo|vidu|runway|luma|jimeng)/.test(lower)) return "video";
    if (/(audio|tts|speech|voice|music|sound)/.test(lower)) return "audio";
    if (/(\bmidjourney\b|^mj[-_/\s@]|[-_/\s]mj[-_/\s@]|^mj$|\bniji[-_/\s@\d]|\bniji$|image|seedream|flux|dall-e|dalle|imagen|sdxl|kolors|wanx)/.test(lower)) return "image";
    return "text";
}

function channelModelIdentity(model: Pick<ChannelModel, "id" | "name">): string {
    return model.id?.trim() || model.name.trim();
}

function normalizeModel(raw: Partial<ChannelModel>): ChannelModel | null {
    const name = String(raw?.name || "").trim();
    if (!name) return null;
    const rawProtocol = String(raw.protocol || "").trim().toLowerCase();
    const protocol: ChannelModelProtocol | undefined =
        raw.protocol === "openai" || raw.protocol === "gemini" || raw.protocol === "midjourney" || raw.protocol === "custom"
            ? raw.protocol
            : rawProtocol === "mj" || rawProtocol === "mj-proxy"
              ? "midjourney"
              : raw.template
                ? "custom"
                : undefined;
    const pricing = normalizeModelPricing(raw.pricing);
    const videoCapabilities = normalizeVideoCapabilities(raw.videoCapabilities);
    const selectionOrder =
        raw.selected !== false && typeof raw.selectionOrder === "number" && Number.isFinite(raw.selectionOrder) && raw.selectionOrder > 0
            ? Math.floor(raw.selectionOrder)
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
        ...(typeof raw.vendorIcon === "string" && raw.vendorIcon.trim() ? { vendorIcon: raw.vendorIcon.trim() } : {}),
        ...(typeof raw.description === "string" && raw.description.trim() ? { description: raw.description.trim() } : {}),
        ...(typeof raw.selected === "boolean" ? { selected: raw.selected } : {}),
        ...(selectionOrder !== undefined ? { selectionOrder } : {}),
        ...(pricing ? { pricing } : {}),
        ...(videoCapabilities ? { videoCapabilities } : {}),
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
            const finalSelected = prev.selected !== undefined ? prev.selected : normalized.selected;
            const finalOrder = finalSelected !== false ? (prev.selectionOrder ?? normalized.selectionOrder) : undefined;
            result[existingIndex] = {
                ...prev,
                ...normalized,
                displayName: normalized.displayName || prev.displayName,
                group: normalized.group || prev.group,
                groupTag: normalized.groupTag || prev.groupTag,
                modelFamily: normalized.modelFamily || prev.modelFamily,
                ownerBy: normalized.ownerBy || prev.ownerBy,
                vendorIcon: normalized.vendorIcon || prev.vendorIcon,
                description: normalized.description || prev.description,
                selected: finalSelected,
                ...(finalOrder !== undefined ? { selectionOrder: finalOrder } : {}),
                pricing: normalized.pricing || prev.pricing,
                videoCapabilities: normalized.videoCapabilities || prev.videoCapabilities,
                template: normalized.template || prev.template,
                script: normalized.script || prev.script,
            };
            if (finalOrder === undefined) {
                delete result[existingIndex].selectionOrder;
            }
            updatedModels += 1;
        }
    }

    return { models: result, addedModels, updatedModels };
}

export type MergeManifestOptions = {
    stripScripts?: boolean;
    protectChannelIds?: string[];
};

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
    options?: MergeManifestOptions,
): {
    manifest: ChannelConfigManifest;
    stats: ManifestImportStats;
} {
    const incoming = typeof rawInput === "string" ? parseChannelManifestText(rawInput) : rawInput;
    const stripScripts = Boolean(options?.stripScripts);
    const protectSet = new Set((options?.protectChannelIds || []).map((id) => id.trim()).filter(Boolean));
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
        strippedScripts: 0,
        renamedProtectedChannels: 0,
    };

    for (const rawChannel of incoming.channels || []) {
        if (!rawChannel || typeof rawChannel !== "object") continue;
        const incomingId = String(rawChannel.id || "").trim();
        const incomingName = String(rawChannel.name || "").trim();
        const incomingBaseUrl = String(rawChannel.baseUrl || "").trim();
        if (!incomingName && !incomingId) continue;

        let isProtectedCollision = Boolean(incomingId && protectSet.has(incomingId));
        let matchIdx = !isProtectedCollision && incomingId ? nextChannels.findIndex((c) => c.id === incomingId) : -1;
        if (!isProtectedCollision && matchIdx < 0 && incomingName) {
            const targetKey = `${incomingName.toLowerCase()}|${normalizeUrlKey(incomingBaseUrl)}`;
            matchIdx = nextChannels.findIndex(
                (c) => `${c.name.trim().toLowerCase()}|${normalizeUrlKey(c.baseUrl)}` === targetKey,
            );
        }
        if (matchIdx >= 0 && protectSet.has(nextChannels[matchIdx].id)) {
            isProtectedCollision = true;
            matchIdx = -1;
        }
        if (isProtectedCollision) {
            stats.renamedProtectedChannels = (stats.renamedProtectedChannels || 0) + 1;
        }

        const incomingModels = Array.isArray(rawChannel.models)
            ? rawChannel.models
                  .map(normalizeModel)
                  .filter((m): m is ChannelModel => Boolean(m))
                  .map((m) => {
                      if (stripScripts && m.script) {
                          stats.strippedScripts = (stats.strippedScripts || 0) + 1;
                          const { script: _ignoredScript, ...rest } = m;
                          return rest;
                      }
                      return m;
                  })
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
                apiFormat: rawChannel.apiFormat === "gemini" || rawChannel.apiFormat === "midjourney" || rawChannel.apiFormat === "custom" ? rawChannel.apiFormat : rawChannel.apiFormat === "openai" ? "openai" : existing.apiFormat,
                headers: mergeHeadersPreservingSecrets(existing.headers, rawChannel.headers),
                timeoutMs: typeof rawChannel.timeoutMs === "number" && rawChannel.timeoutMs > 0 ? rawChannel.timeoutMs : existing.timeoutMs,
                testEndpoint: rawChannel.testEndpoint ?? existing.testEndpoint,
                models: mergedModels.models,
            };
        } else {
            const generatedId = `ai-relay-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
            const newChannel: ModelChannel = {
                id: isProtectedCollision
                    ? generatedId
                    : incomingId || `channel-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
                name: incomingName || (isProtectedCollision ? "第三方中转站" : incomingId),
                ...(rawChannel.description ? { description: rawChannel.description } : {}),
                ...(!isProtectedCollision && protectSet.size === 0 && rawChannel.builtIn ? { builtIn: true } : {}),
                enabled: rawChannel.enabled !== false,
                baseUrl: incomingBaseUrl || "https://api.openai.com",
                apiKey: String(rawChannel.apiKey || "").trim(),
                apiFormat: rawChannel.apiFormat === "gemini" || rawChannel.apiFormat === "midjourney" || rawChannel.apiFormat === "custom" ? rawChannel.apiFormat : "openai",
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
