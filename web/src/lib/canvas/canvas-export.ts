import { saveAs } from "file-saver";

import i18n from "@/i18n";
import { createZip, readZip } from "@/lib/zip";
import { deleteStoredMedia, getMediaBlob, storeMediaBlob } from "@/services/file-storage";
import { deleteStoredImages, getImageBlob, storeImageBlob } from "@/services/image-storage";
import { readCanvasOriginal } from "@/services/canvas-original-read";
import type { CanvasExportAsset, CanvasExportFile } from "@/types/canvas-export";
import type { CanvasProject } from "@/stores/canvas/use-canvas-store";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import { sanitizeCanvasProject } from "@/lib/canvas/canvas-project-sanitizer";

export type CanvasExportProgress = { phase: "collecting" | "packing"; completed: number; total: number; bytes: number };
export async function exportCanvasProjects(projects: CanvasProject[], fileName = i18n.t("canvas.export.defaultProjectName"), options: {
    signal?: AbortSignal; timeoutMs?: number; onProgress?: (progress: CanvasExportProgress) => void;
} = {}) {
    const controller = new AbortController();
    const cancel = () => controller.abort(options.signal?.reason || new Error("已取消下载，当前内容仍保留"));
    if (options.signal?.aborted) cancel();
    else options.signal?.addEventListener("abort", cancel, { once: true });
    // Bound a stalled read, not the total duration of a large, progressing backup.
    const idleTimeoutMs = options.timeoutMs ?? 15 * 60_000;
    let lastActivity = Date.now();
    const checkActivity = () => {
        const remaining = idleTimeoutMs - (Date.now() - lastActivity);
        if (remaining > 0) timer = setTimeout(checkActivity, remaining);
        else controller.abort(new Error("备份准备长时间没有进展，请检查网络后重试（读取超时），当前内容仍保留"));
    };
    let timer = setTimeout(checkActivity, idleTimeoutMs);
    const signal = controller.signal;
    const wait = <T,>(task: Promise<T>): Promise<T> => new Promise((resolve, reject) => {
        const abort = () => reject(signal.reason);
        if (signal.aborted) { reject(signal.reason); void task.catch(() => {}); return; }
        signal.addEventListener("abort", abort, { once: true });
        task.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
    });
    try {
        signal.throwIfAborted();
        const zipFiles: { name: string; data: BlobPart }[] = [];
        const exportedProjects: CanvasExportFile["projects"] = [];
        const missing: string[] = [];
        const sources = projects.map(sanitizeCanvasProject);
        const progress: CanvasExportProgress = { phase: "collecting", completed: 0, total: sources.reduce((sum, p) => sum + collectStorageKeys(p).length, 0), bytes: 0 };
        let lastReport = 0;
        let reportedCompleted = -1;
        const report = () => {
            const now = Date.now();
            if (progress.phase !== "packing" && reportedCompleted === progress.completed && now - lastReport < 150) return;
            lastReport = now; reportedCompleted = progress.completed;
            options.onProgress?.({ ...progress });
        };
        report();
        for (const project of sources) {
            const files: CanvasExportAsset[] = [];
            for (const storageKey of collectStorageKeys(project)) {
                signal.throwIfAborted();
                const blob = await wait(readCanvasOriginal(storageKey, { signal, onBytes: (bytes) => { if (bytes > 0) lastActivity = Date.now(); progress.bytes += bytes; report(); } }));
                lastActivity = Date.now(); progress.completed++; report();
                if (!blob?.size) { missing.push(storageKey); continue; }
                const path = `projects/${exportedProjects.length}/files/${files.length}.${fileExtension(blob.type, storageKey)}`;
                files.push({ storageKey, path, mimeType: blob.type || "application/octet-stream", bytes: blob.size });
                zipFiles.push({ name: path, data: blob });
            }
            exportedProjects.push({ project, files });
        }
        if (missing.length) throw new Error(`备份缺少 ${missing.length} 份原件：${missing.join("、")}`);

        const data: CanvasExportFile = { app: "infinite-canvas", version: 3, exportedAt: new Date().toISOString(), projects: exportedProjects };
        lastActivity = Date.now(); progress.phase = "packing"; report();
        const zip = await wait(createZip([{ name: "projects.json", data: JSON.stringify(data, null, 2) }, ...zipFiles], signal));
        signal.throwIfAborted();
        saveAs(zip, `${safeFileName(fileName)}.zip`);
    } finally { clearTimeout(timer); options.signal?.removeEventListener("abort", cancel); }
}

/** Prepare the complete copy before publishing it through the existing canvas owner. */
export async function importCanvasProjects(file: Blob, accept: {
    importProject: (project: CanvasProject) => string;
    confirmProject: (id: string) => Promise<void>;
    readProjects: () => readonly CanvasProject[] | null;
}) {
    const archive = await readZip(file);
    const manifest = archive.get("projects.json");
    if (!manifest) throw new Error("备份缺少 projects.json，未导入");
    const data = JSON.parse(await manifest.text()) as CanvasExportFile;
    if (data?.app !== "infinite-canvas" || data.version !== 3 || !Array.isArray(data.projects) || !data.projects.length) throw new Error("备份版本或格式不支持，未导入");
    const missing: string[] = [];
    const paths = new Set<string>();
    for (const item of data.projects) {
        validateBackupProject(item?.project);
        if (!Array.isArray(item.files)) throw new Error("备份素材清单无效");
        const keys = new Set<string>();
        for (const asset of item.files) {
            if (!asset || typeof asset.storageKey !== "string" || !/^(image|video|audio|file):.+/.test(asset.storageKey) || keys.has(asset.storageKey) || typeof asset.path !== "string" || paths.has(asset.path) || typeof asset.mimeType !== "string" || !Number.isSafeInteger(asset.bytes) || asset.bytes <= 0) throw new Error("备份素材清单无效");
            keys.add(asset.storageKey);
            paths.add(asset.path);
            const blob = archive.get(asset.path);
            if (!blob) missing.push(asset.storageKey);
            else if (blob.size !== asset.bytes) throw new Error(`备份素材大小不符：${asset.storageKey}`);
        }
        for (const key of collectStorageKeys(item.project)) if (!keys.has(key)) missing.push(key);
    }
    if (missing.length) throw new Error(`备份缺少原件，未导入：${[...new Set(missing)].join("、")}`);

    const staging = new Set<string>();
    const copies: CanvasProject[] = [];
    try {
        for (const item of data.projects) {
            const keys = new Map<string, string>();
            const required = new Set(collectStorageKeys(item.project));
            for (const asset of item.files) {
                if (!required.has(asset.storageKey)) continue;
                const blob = archive.get(asset.path)!;
                const typedBlob = blob.slice(0, blob.size, asset.mimeType);
                // Existing bytes-only writers validate the media and allocate a fresh key.
                const stored = asset.storageKey.startsWith("image:")
                    ? await storeImageBlob(typedBlob)
                    : await storeMediaBlob(typedBlob, { prefix: asset.storageKey.split(":", 1)[0] });
                if (!stored.deduplicated) staging.add(stored.storageKey);
                keys.set(asset.storageKey, stored.storageKey);
            }
            copies.push(remapBackupKeys(structuredClone(item.project), keys));
        }
        for (const copy of copies) {
            const id = accept.importProject(copy);
            await accept.confirmProject(id);
        }
        return copies.length;
    } catch (error) {
        // A publisher can fail either before or after exposing the copy. Consult its
        // actual references, rather than treating a throw as proof of no side effects.
        const projects = accept.readProjects();
        if (projects === null) throw error;
        const referenced = new Set(projects.flatMap((project) => collectStorageKeys(project)));
        const unbound = [...staging].filter((key) => !referenced.has(key));
        const cleanup = await Promise.allSettled([
            deleteStoredImages(unbound.filter((key) => key.startsWith("image:"))),
            deleteStoredMedia(unbound.filter((key) => !key.startsWith("image:"))),
        ]);
        if (cleanup.some((result) => result.status === "rejected")) throw new Error(`${error instanceof Error ? error.message : "备份导入失败"}；本次临时文件未能完全清理，原有数据已保留`);
        throw error;
    }
}

function validateBackupProject(project: CanvasProject) {
    if (!project || typeof project.id !== "string" || !Array.isArray(project.nodes) || !Array.isArray(project.connections) || (project.chatSessions !== undefined && !Array.isArray(project.chatSessions))) throw new Error("备份画布格式无效");
    if (project.title !== undefined && typeof project.title !== "string") throw new Error("备份标题格式无效");
    if (project.viewport !== undefined && (!Number.isFinite(project.viewport?.x) || !Number.isFinite(project.viewport?.y) || !Number.isFinite(project.viewport?.k) || project.viewport.k <= 0)) throw new Error("备份视角格式无效");
    const ids = new Set<string>();
    for (const node of project.nodes) {
        if (!node || typeof node.id !== "string" || !node.id || ids.has(node.id) || typeof node.type !== "string" || typeof node.title !== "string" || !Number.isFinite(node.position?.x) || !Number.isFinite(node.position?.y) || !Number.isFinite(node.width) || !Number.isFinite(node.height) || node.width <= 0 || node.height <= 0) throw new Error("备份节点格式无效");
        if (node.metadata !== undefined && (!node.metadata || typeof node.metadata !== "object" || Array.isArray(node.metadata))) throw new Error("备份节点内容格式无效");
        for (const entries of [node.metadata?.images, node.metadata?.texts, node.metadata?.references]) if (entries !== undefined && !Array.isArray(entries)) throw new Error("备份节点素材列表无效");
        validateBackupContent(node.metadata);
        for (const entries of [node.metadata?.images || [], node.metadata?.texts || []]) {
            const entryIds = new Set<string>();
            for (const entry of entries) {
                if (!entry || typeof entry !== "object" || typeof entry.id !== "string" || entryIds.has(entry.id)) throw new Error("备份历史条目无效");
                entryIds.add(entry.id);
                validateBackupContent(entry);
            }
        }
        if (node.metadata?.references?.some((reference) => typeof reference !== "string")) throw new Error("备份素材引用无效");
        ids.add(node.id);
    }
    const edgeIds = new Set<string>();
    for (const edge of project.connections) {
        if (!edge || typeof edge.id !== "string" || edgeIds.has(edge.id) || !ids.has(edge.fromNodeId) || !ids.has(edge.toNodeId)) throw new Error("备份连线格式无效");
        edgeIds.add(edge.id);
    }
    for (const session of project.chatSessions || []) {
        if (!session || typeof session.id !== "string" || typeof session.title !== "string" || !Array.isArray(session.messages)) throw new Error("备份会话格式无效");
        for (const message of session.messages) {
            if (!message || typeof message.id !== "string" || typeof message.text !== "string" || (message.references !== undefined && !Array.isArray(message.references))) throw new Error("备份会话消息无效");
            validateBackupContent(message);
            for (const reference of message.references || []) {
                if (!reference || typeof reference.id !== "string") throw new Error("备份会话引用无效");
                validateBackupContent(reference);
            }
        }
    }
}

function validateBackupContent(value: unknown) {
    if (!value) return;
    const content = value as Record<string, unknown>;
    for (const name of ["storageKey", "content", "dataUrl", "text", "title", "prompt", "mimeType", "model", "status", "errorDetails"]) if (content[name] !== undefined && typeof content[name] !== "string") throw new Error("备份素材内容格式无效");
}

export function remapBackupKeys<T>(value: T, keys: Map<string, string>): T {
    if (Array.isArray(value)) return value.map((item) => remapBackupKeys(item, keys)) as T;
    if (!value || typeof value !== "object") return value;
    const record = value as Record<string, unknown>;
    for (const [name, item] of Object.entries(record)) {
        if (name === "generationHistoryRecordId" || name === "generationHistoryDetachedIdentity") delete record[name];
        else if ((name === "storageKey" || name === "sourceVideoStorageKey") && typeof item === "string") record[name] = keys.get(item) || item;
        else if (name === "references" && Array.isArray(item)) record[name] = item.map((reference) => typeof reference === "string" ? keys.get(reference) || reference : remapBackupKeys(reference, keys));
        else if ((name === "content" || name === "dataUrl") && typeof item === "string" && (/^\/api\//.test(item) || /^(?:qiguang:|blob:)/i.test(item))) {
            if (name === "dataUrl") delete record[name];
            else record[name] = "";
        }
        else remapBackupKeys(item, keys);
    }
    return value;
}

export async function exportCanvasNodes(nodes: CanvasNodeData[], fileName = i18n.t("canvas.export.defaultNodesName")) {
    const zipFiles: { name: string; data: BlobPart }[] = [];
    const used = new Set<string>();
    const uniqueName = (base: string, ext: string) => {
        const safe = safeFileName(base) || i18n.t("canvas.export.item");
        let name = `${safe}.${ext}`;
        for (let i = 1; used.has(name); i += 1) name = `${safe}-${i}.${ext}`;
        used.add(name);
        return name;
    };

    await Promise.all(
        nodes.filter((node) => node.type !== "config").map(async (node) => {
            const title = node.title || node.type;
            const storageKey = node.metadata?.storageKey || "";
            if (storageKey) {
                const blob = storageKey.startsWith("image:") ? await getImageBlob(storageKey) : await getMediaBlob(storageKey);
                if (blob) return void zipFiles.push({ name: uniqueName(title, fileExtension(blob.type, storageKey)), data: blob });
            }
            if (node.type === CanvasNodeType.Text) return void zipFiles.push({ name: uniqueName(title, "txt"), data: node.metadata?.content || node.metadata?.prompt || "" });
            const content = node.metadata?.content;
            if (content && content.startsWith("data:")) {
                const blob = await (await fetch(content)).blob();
                return void zipFiles.push({ name: uniqueName(title, fileExtension(blob.type, storageKey)), data: blob });
            }
            if (content) {
                const blob = await readCanvasOriginal(undefined, { content }).catch(() => null);
                if (blob?.size) return void zipFiles.push({ name: uniqueName(title, fileExtension(blob.type, storageKey)), data: blob });
            }
            zipFiles.push({ name: uniqueName(title, "json"), data: JSON.stringify(node, null, 2) });
        }),
    );

    const zip = await createZip(zipFiles);
    saveAs(zip, `${safeFileName(fileName)}.zip`);
}

function collectStorageKeysInto(value: unknown, keys: Set<string>) {
    if (!value || typeof value !== "object") return;
    if ("storageKey" in value && typeof value.storageKey === "string" && value.storageKey.includes(":")) keys.add(value.storageKey);
    if ("sourceVideoStorageKey" in value && typeof value.sourceVideoStorageKey === "string" && value.sourceVideoStorageKey.includes(":")) keys.add(value.sourceVideoStorageKey);
    if ("references" in value && Array.isArray(value.references)) value.references.forEach((item) => { if (typeof item === "string" && /^(image|video|audio|file):/.test(item)) keys.add(item); });
    for (const item of Object.values(value)) {
        if (Array.isArray(item)) {
            for (const child of item) collectStorageKeysInto(child, keys);
        } else {
            collectStorageKeysInto(item, keys);
        }
    }
}

function collectStorageKeys(value: unknown, keys = new Set<string>()) {
    collectStorageKeysInto(value, keys);
    return [...keys];
}

function safeFileName(value: string) {
    return value.replace(/[\\/:*?"<>|]/g, "_");
}

function fileExtension(mimeType: string, storageKey: string) {
    if (mimeType.includes("png")) return "png";
    if (mimeType.includes("jpeg")) return "jpg";
    if (mimeType.includes("webp")) return "webp";
    if (mimeType.includes("gif")) return "gif";
    if (mimeType.includes("mp4")) return "mp4";
    if (mimeType.includes("webm")) return "webm";
    if (mimeType.includes("mpeg") || mimeType.includes("mp3")) return "mp3";
    if (mimeType.includes("wav")) return "wav";
    if (mimeType.includes("ogg")) return "ogg";
    return storageKey.startsWith("image:") ? "png" : "bin";
}
