import { restoreCanvasCloudDocument } from "@/lib/canvas/canvas-cloud-document";
import { getCanvasProjectMediaMetadata } from "@/services/api/canvas-project-media";
import type { CanvasProjectSnapshot } from "@/services/api/canvas-project-snapshots";
import { applyMediaBindings, type StoredMedia } from "@/services/canvas-cloud-restore";
import { canvasCloudMediaStorageKey } from "@/services/canvas-cloud-media-identity";
import { readCanvasOriginal } from "@/services/canvas-original-read";
import { deleteStoredMedia, storeMediaBlob } from "@/services/file-storage";
import { deleteStoredImages, storeImageBlob } from "@/services/image-storage";
import type { CanvasProject } from "@/stores/canvas/use-canvas-store";
import type { CanvasCloudLocalDocument, CanvasCloudMediaKind } from "@/types/canvas-cloud";
import type { CanvasNodeData, CanvasNodeMetadata } from "@/types/canvas";

export type PreparedCanvasSnapshotRestore = {
    snapshot: CanvasProjectSnapshot;
    document: CanvasCloudLocalDocument;
};

export type PrepareCanvasSnapshotRestoreOptions = {
    /** Omit for a complete project copy. Selection restore prepares only these nodes. */
    selectedNodeIds?: readonly string[];
    /** Selected nodes already present in the current canvas are skipped before media reads. */
    existingNodeIds?: readonly string[];
};

export async function prepareCanvasSnapshotRestore(snapshot: CanvasProjectSnapshot, cloudProjectId: string, signal?: AbortSignal, options: PrepareCanvasSnapshotRestoreOptions = {}): Promise<PreparedCanvasSnapshotRestore> {
    signal?.throwIfAborted();
    const document = restoreCanvasCloudDocument(snapshot.document);
    if (options.selectedNodeIds) {
        const selected = new Set(options.selectedNodeIds);
        const existing = new Set(options.existingNodeIds || []);
        // Nodes skipped before media loading must not become unprepared restore
        // candidates if they are deleted while another descriptor is in flight.
        document.nodes = document.nodes.filter((node) => selected.has(node.id) && !existing.has(node.id));
        document.mediaBindings = document.mediaBindings.filter((binding) => selected.has(binding.nodeId) && !existing.has(binding.nodeId));
    }
    const requests = collectMediaRequests(document);
    const stored = new Map<string, StoredMedia>();
    for (let cursor = 0; cursor < requests.length; cursor += 3) {
        const batch = await Promise.all(requests.slice(cursor, cursor + 3).map(async ({ mediaId, expectedKinds }) => {
            signal?.throwIfAborted();
            if (expectedKinds.size > 1) throw new Error("保存版本中的同一素材被记录为多种类型，未恢复");
            const media = await getCanvasProjectMediaMetadata(cloudProjectId, mediaId, { signal });
            signal?.throwIfAborted();
            if (expectedKinds.size && !expectedKinds.has(media.mediaKind)) throw new Error("保存版本中的素材类型不一致，未恢复");
            return { ...media, storageKey: canvasCloudMediaStorageKey(media.mediaKind, cloudProjectId, media.id) };
        }));
        for (const media of batch) stored.set(media.id, media);
    }
    applyMediaBindings(document.nodes, document.mediaBindings, stored, new Map(), cloudProjectId);
    document.nodes = document.nodes.map(stripSnapshotTaskState);
    return { snapshot, document };
}

export async function createCanvasSnapshotProjectCopy(prepared: PreparedCanvasSnapshotRestore, input: {
    expectedUserId: string;
    getCurrentUserId: () => string | undefined;
    importProject: (project: Partial<CanvasProject>) => string;
    confirmProject: (projectId: string) => Promise<void>;
    readProjects: () => readonly CanvasProject[] | null;
    signal?: AbortSignal;
}): Promise<string> {
    const storageKeys = collectStorageKeys(prepared.document.nodes);
    const staged = new Set<string>();
    const replacements = new Map<string, string>();
    const ensureActive = () => {
        input.signal?.throwIfAborted();
        if (input.getCurrentUserId() !== input.expectedUserId) throw new Error("登录账号已变化，请重新打开保存版本后再创建副本");
    };
    try {
        ensureActive();
        for (let cursor = 0; cursor < storageKeys.length; cursor += 3) {
            const copied = await Promise.allSettled(storageKeys.slice(cursor, cursor + 3).map(async (storageKey) => {
                ensureActive();
                const kind = mediaKindFromStorageKey(storageKey);
                const blob = await readCanvasOriginal(storageKey, { kind, signal: input.signal });
                ensureActive();
                if (!blob?.size) throw new Error("保存版本的素材原件缺失，未创建副本");
                const stored = kind === "image"
                    ? await storeImageBlob(blob, { signal: input.signal })
                    : await storeMediaBlob(blob, { prefix: kind, kind, signal: input.signal });
                staged.add(stored.storageKey);
                return [storageKey, stored.storageKey] as const;
            }));
            const failed = copied.find((result): result is PromiseRejectedResult => result.status === "rejected");
            if (failed) throw failed.reason;
            copied.forEach((result) => {
                if (result.status === "fulfilled") replacements.set(result.value[0], result.value[1]);
            });
        }
        ensureActive();
        const nodes = remapCopyMedia(structuredClone(prepared.document.nodes), replacements);
        const publishedId = input.importProject({
            title: `${prepared.snapshot.name}（版本副本）`,
            backgroundMode: prepared.document.backgroundMode,
            showImageInfo: prepared.document.showImageInfo,
            viewport: { ...prepared.document.viewport },
            nodes,
            connections: prepared.document.connections.map((edge) => ({ ...edge })),
            chatSessions: [],
            activeChatId: null,
        });
        await input.confirmProject(publishedId);
        ensureActive();
        return publishedId;
    } catch (error) {
        const projects = input.readProjects();
        const referenced = projects === null ? null : new Set(projects.flatMap((project) => collectStorageKeys(project.nodes)));
        if (referenced !== null) {
            const unbound = [...staged].filter((key) => !referenced.has(key));
            await Promise.allSettled([
                deleteStoredImages(unbound.filter((key) => key.startsWith("image:"))),
                deleteStoredMedia(unbound.filter((key) => !key.startsWith("image:"))),
            ]);
        }
        throw error;
    }
}

type MediaRequest = { mediaId: string; expectedKinds: Set<CanvasCloudMediaKind> };

function collectMediaRequests(document: CanvasCloudLocalDocument) {
    const requests = new Map<string, MediaRequest>();
    const nodes = new Map(document.nodes.map((node) => [node.id, node]));
    const add = (mediaId: string, expectedKind?: CanvasCloudMediaKind) => {
        const request = requests.get(mediaId) || { mediaId, expectedKinds: new Set<CanvasCloudMediaKind>() };
        if (expectedKind) request.expectedKinds.add(expectedKind);
        requests.set(mediaId, request);
    };
    for (const binding of document.mediaBindings) {
        const primaryKind = expectedPrimaryMediaKind(nodes.get(binding.nodeId)?.type);
        if (binding.mediaId) add(binding.mediaId, primaryKind);
        if (binding.sourceMediaId) add(binding.sourceMediaId, "video");
        binding.imageMediaIds?.forEach((slot) => add(slot.mediaId, "image"));
        binding.retainedMediaIds?.forEach(slot => add(slot.mediaId, primaryKind));
        binding.referenceMediaIds?.forEach((mediaId) => add(mediaId));
    }
    return [...requests.values()];
}

function expectedPrimaryMediaKind(type: CanvasNodeData["type"] | undefined): CanvasCloudMediaKind | undefined {
    if (type === "image" || type === "scene-plan" || type === "panorama:viewer") return "image";
    if (type === "video") return "video";
    if (type === "audio") return "audio";
    return undefined;
}

function stripSnapshotTaskState(node: CanvasNodeData): CanvasNodeData {
    if (!node.metadata) return node;
    const metadata: CanvasNodeMetadata = { ...node.metadata };
    delete metadata.generationCards;
    delete metadata.selectedGenerationCardId;
    delete metadata.deletedGenerationCardIds;
    delete metadata.generationRunId;
    delete metadata.imageTaskId;
    delete metadata.videoTaskId;
    delete metadata.taskReviewRequired;
    delete metadata.latestGeneratedPrimaryTaskId;
    delete metadata.imageTaskRecoveryBlocked;
    return { ...node, metadata };
}

function collectStorageKeys(value: unknown, keys = new Set<string>()): string[] {
    if (!value || typeof value !== "object") return [...keys];
    const record = value as Record<string, unknown>;
    if (typeof record.storageKey === "string" && /^(image|video|audio):/.test(record.storageKey)) keys.add(record.storageKey);
    if (typeof record.sourceVideoStorageKey === "string" && record.sourceVideoStorageKey.startsWith("video:")) keys.add(record.sourceVideoStorageKey);
    if (Array.isArray(record.references)) record.references.forEach((reference) => {
        if (typeof reference === "string" && /^(image|video|audio):/.test(reference)) keys.add(reference);
    });
    Object.values(record).forEach((child) => {
        if (Array.isArray(child)) child.forEach((item) => collectStorageKeys(item, keys));
        else collectStorageKeys(child, keys);
    });
    return [...keys];
}

function remapCopyMedia<T>(value: T, replacements: Map<string, string>): T {
    if (Array.isArray(value)) return value.map((item) => remapCopyMedia(item, replacements)) as T;
    if (!value || typeof value !== "object") return value;
    const record = value as Record<string, unknown>;
    const oldStorageKey = typeof record.storageKey === "string" ? record.storageKey : undefined;
    if (oldStorageKey && replacements.has(oldStorageKey)) {
        record.storageKey = replacements.get(oldStorageKey)!;
        if (typeof record.content === "string" && record.content.startsWith("/api/v1/canvas-projects/")) delete record.content;
    }
    const oldSourceVideoStorageKey = typeof record.sourceVideoStorageKey === "string" ? record.sourceVideoStorageKey : undefined;
    if (oldSourceVideoStorageKey && replacements.has(oldSourceVideoStorageKey)) {
        record.sourceVideoStorageKey = replacements.get(oldSourceVideoStorageKey)!;
    }
    if (Array.isArray(record.references)) record.references = record.references.map((item) => typeof item === "string" ? replacements.get(item) || item : remapCopyMedia(item, replacements));
    delete record.generationHistoryRecordId;
    Object.entries(record).forEach(([key, child]) => {
        if (key !== "references") record[key] = remapCopyMedia(child, replacements);
    });
    return value;
}

function mediaKindFromStorageKey(storageKey: string): CanvasCloudMediaKind {
    if (storageKey.startsWith("image:")) return "image";
    if (storageKey.startsWith("audio:")) return "audio";
    return "video";
}
