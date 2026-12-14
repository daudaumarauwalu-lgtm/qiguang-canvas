import { collectCanvasReferenceKeys } from "@/services/generation-retention";
import type { GenerationHistoryInput, GenerationHistoryKind } from "@/types/generation-history";

type MigrationSource = {
    imageLogs?: unknown[];
    videoLogs?: unknown[];
    projects?: unknown[];
    assets?: unknown[];
    now: number;
};

export function collectLegacyHistoryInputs({ imageLogs = [], videoLogs = [], projects = [], assets = [], now }: MigrationSource) {
    const inputs: GenerationHistoryInput[] = [];
    const detachedAt = new Date(now).toISOString();
    const canvasReferences = collectCanvasReferenceKeys(projects, []);

    for (const [logIndex, raw] of imageLogs.entries()) {
        const log = object(raw);
        if (log.status !== "success") continue;
        for (const [imageIndex, item] of array(log.images).entries()) {
            const image = object(item);
            pushMedia(inputs, "image", image, {
                migrationIdentity: `legacy-image:${text(log.id) || logIndex}:${text(image.id) || imageIndex}`,
                origin: "ai",
                source: "image-studio",
                title: text(log.title) || text(log.prompt) || "生成图片",
                prompt: text(log.prompt),
                model: text(log.model),
                createdAt: date(log.createdAt),
                detachedAt: referenced(image, canvasReferences) ? null : detachedAt,
            });
        }
    }

    for (const [logIndex, raw] of videoLogs.entries()) {
        const log = object(raw);
        if (log.status !== "success") continue;
        const video = object(log.video);
        pushMedia(inputs, "video", video, {
            migrationIdentity: `legacy-video:${text(log.id) || logIndex}`,
            origin: "ai",
            source: "video-studio",
            title: text(log.title) || text(log.prompt) || "生成视频",
            prompt: text(log.prompt),
            model: text(log.model),
            createdAt: date(log.createdAt),
            detachedAt: referenced(video, canvasReferences) ? null : detachedAt,
        });
    }

    for (const [projectIndex, rawProject] of projects.entries()) {
        const project = object(rawProject);
        for (const [nodeIndex, rawNode] of array(project.nodes).entries()) {
            const node = object(rawNode);
            collectCanvasNode(inputs, node, text(project.title), canvasReferences, `legacy-canvas:${text(project.id) || projectIndex}:${text(node.id) || nodeIndex}`);
        }
    }

    for (const [assetIndex, rawAsset] of assets.entries()) {
        const asset = object(rawAsset);
        const migrationId = `legacy-asset:${text(asset.id) || assetIndex}`;
        const kind = historyKind(asset.kind);
        if (!kind) continue;
        const data = object(asset.data);
        if (kind === "text") {
            const content = text(data.content);
            if (content)
                inputs.push({
                    migrationIdentity: migrationId,
                    status: "success",
                    kind,
                    origin: "upload",
                    source: "assets",
                    title: text(asset.title) || "文字",
                    createdAt: date(asset.createdAt),
                    detachedAt: canvasReferences.has(content) ? null : detachedAt,
                    text: content,
                });
            continue;
        }
        pushMedia(inputs, kind, { ...data, fallbackUrl: kind === "image" ? text(data.dataUrl) || text(asset.coverUrl) : text(data.url) || text(asset.coverUrl) }, {
            migrationIdentity: migrationId,
            origin: "upload",
            source: "assets",
            title: text(asset.title) || kind,
            createdAt: date(asset.createdAt),
            detachedAt: referenced(data, canvasReferences) ? null : detachedAt,
        });
    }

    return dedupeMigrationInputs(inputs);
}

function collectCanvasNode(inputs: GenerationHistoryInput[], node: Record<string, unknown>, projectTitle: string, references: ReadonlySet<string>, migrationId: string) {
    const kind = historyKind(node.type);
    if (!kind) return;
    const metadata = object(node.metadata);
    if (metadata.status && metadata.status !== "success") return;
    const hasSuccessfulTextItem = array(metadata.texts).some((raw) => {
        const item = object(raw);
        return item.status === "success" && Boolean(text(item.content));
    });
    const hasLegacyGenerationEvidence = Boolean(text(metadata.model) || text(metadata.generationType) || text(metadata.reasoningEffort));
    if (kind === "text" && metadata.status !== "success" && !hasSuccessfulTextItem && !hasLegacyGenerationEvidence) return;
    const origin = metadata.model || metadata.generationType || metadata.reasoningEffort ? "ai" : "upload";
    const context = {
        migrationIdentity: migrationId,
        origin: origin as GenerationHistoryInput["origin"],
        source: "canvas",
        title: text(node.title) || projectTitle || kind,
        prompt: text(metadata.prompt),
        model: text(metadata.model),
        detachedAt: null,
    };
    if (kind === "text") {
        const items = array(metadata.texts);
        if (items.length) {
            for (const [index, raw] of items.entries()) {
                const item = object(raw);
                if (item.status === "success" && text(item.content)) inputs.push({ status: "success", kind, ...context, migrationIdentity: `${migrationId}:text:${text(item.id) || index}`, text: text(item.content) });
            }
        } else if (text(metadata.content)) inputs.push({ status: "success", kind, ...context, text: text(metadata.content) });
        return;
    }
    if (kind === "image" && array(metadata.images).length) {
        for (const [index, raw] of array(metadata.images).entries()) {
            const image = object(raw);
            if (image.status === "success") pushMedia(inputs, kind, image, { ...context, migrationIdentity: `${migrationId}:image:${text(image.id) || index}` });
        }
        return;
    }
    pushMedia(inputs, kind, { ...metadata, width: metadata.naturalWidth || node.width, height: metadata.naturalHeight || node.height }, context);
}

function pushMedia(inputs: GenerationHistoryInput[], kind: Exclude<GenerationHistoryKind, "text">, media: Record<string, unknown>, context: Omit<GenerationHistoryInput, "status" | "kind">) {
    const storageKey = text(media.storageKey);
    const fallbackUrl = persistentUrl(media.fallbackUrl) || persistentUrl(media.url) || persistentUrl(media.dataUrl) || persistentUrl(media.content);
    if (!storageKey && !fallbackUrl) return;
    inputs.push({
        status: "success",
        kind,
        ...context,
        storageKey,
        fallbackUrl,
        width: number(media.naturalWidth) || number(media.width),
        height: number(media.naturalHeight) || number(media.height),
        bytes: number(media.bytes),
        mimeType: text(media.mimeType),
        durationMs: number(media.durationMs),
    });
}

function dedupeMigrationInputs(inputs: GenerationHistoryInput[]) {
    const seen = new Set<string>();
    return inputs.filter((input, index) => {
        const identity = input.storageKey || input.fallbackUrl || input.migrationIdentity || `legacy-input:${index}`;
        if (seen.has(identity)) return false;
        seen.add(identity);
        return true;
    });
}

function referenced(value: Record<string, unknown>, references: ReadonlySet<string>) {
    return [value.storageKey, value.fallbackUrl, value.url, value.dataUrl, value.content].some((item) => typeof item === "string" && references.has(item));
}

function historyKind(value: unknown): GenerationHistoryKind | null {
    return value === "image" || value === "video" || value === "audio" || value === "text" ? value : null;
}

function persistentUrl(value: unknown) {
    const valueText = text(value);
    return /^https?:\/\//i.test(valueText) ? valueText : "";
}

function object(value: unknown): Record<string, unknown> {
    return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function array(value: unknown) {
    return Array.isArray(value) ? value : [];
}

function text(value: unknown) {
    return typeof value === "string" ? value.trim() : "";
}

function number(value: unknown) {
    return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function date(value: unknown) {
    const timestamp = typeof value === "number" ? value : typeof value === "string" ? Date.parse(value) : Number.NaN;
    return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : undefined;
}
