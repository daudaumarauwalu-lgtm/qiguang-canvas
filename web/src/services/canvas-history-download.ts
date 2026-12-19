import { saveAs } from "file-saver";
import { withLocalProxy } from "@/stores/use-config-store";

import { getMediaBlob } from "@/services/file-storage";
import { getImageBlob } from "@/services/image-storage";
import { resolveCanvasPreviewContent } from "@/services/canvas-media-preview-source";
import type { GenerationHistoryRecord } from "@/types/generation-history";

const MAX_BUFFERED_BYTES = 64 * 1024 * 1024;
type DownloadOptions = { signal?: AbortSignal; directory?: FileSystemDirectoryHandle; index?: number; interactive?: boolean };
type PickerWindow = Window & { showDirectoryPicker?: (options: { mode: "readwrite" }) => Promise<FileSystemDirectoryHandle>; showSaveFilePicker?: (options: { suggestedName: string }) => Promise<FileSystemFileHandle> };

// Must be called directly in the click handler, before network/storage work consumes user activation.
export async function chooseCanvasHistoryDownloadDirectory() {
    const picker = (window as PickerWindow).showDirectoryPicker;
    if (!picker) return undefined;
    const directory = await picker.call(window, { mode: "readwrite" });
    return directory.getDirectoryHandle(`画布历史-${new Date().toISOString().replace(/[:.]/g, "-")}-${crypto.randomUUID().slice(0, 8)}`, { create: true });
}

export async function downloadCanvasHistoryResult(record: GenerationHistoryRecord, scope: string, options: DownloadOptions = {}): Promise<"saved" | "browser"> {
    const signal = options.signal ?? new AbortController().signal;
    signal.throwIfAborted();
    const extension = record.kind === "text" ? "txt" : record.mimeType?.split("/")[1]?.split(";")[0]?.replace("jpeg", "jpg") || (record.kind === "image" ? "png" : record.kind === "video" ? "mp4" : "mp3");
    const filename = `${options.index === undefined ? "" : `${options.index + 1}-`}${record.title.slice(0, 48).replace(/[\\/:*?"<>|]/g, "_") || "画布素材"}.${extension}`;
    const picker = (window as PickerWindow).showSaveFilePicker;
    const file = options.directory ? await options.directory.getFileHandle(filename, { create: true })
        : options.interactive !== false && picker && (record.kind === "video" || record.kind === "audio") ? await picker.call(window, { suggestedName: filename }) : undefined;
    signal.throwIfAborted();
    if (record.kind === "text") {
        if (!record.text) throw new Error("文本结果暂时无法读取");
        return saveOriginal(new Blob([record.text], { type: "text/plain;charset=utf-8" }), filename, file, signal);
    }
    const blob = record.storageKey ? await (record.kind === "image" ? getImageBlob(record.storageKey) : getMediaBlob(record.storageKey)) : null;
    const cloudOriginal = !blob && (record.kind === "image" || record.kind === "video")
        ? await resolveCanvasPreviewContent({ scope, storageKey: record.storageKey, fallback: record.fallbackUrl, kind: record.kind }, signal) : undefined;
    const original = blob || cloudOriginal || record.fallbackUrl;
    if (!original) throw new Error("素材暂时无法读取");
    signal.throwIfAborted();
    if (original instanceof Blob) return saveOriginal(original, filename, file, signal);
    const response = await fetch(withLocalProxy(original), { signal });
    if (!response.ok || !response.body) throw new Error(`原件下载失败（HTTP ${response.status}）`);
    if (file) {
        try {
            const writable = await file.createWritable();
            await response.body!.pipeTo(writable, { signal });
        } catch (error) {
            if (!response.body!.locked) await response.body!.cancel().catch(() => undefined);
            throw error;
        }
        return "saved";
    }
    // Compatibility browsers get bounded buffering, never an unbounded video allocation.
    if (Number(response.headers.get("Content-Length")) > MAX_BUFFERED_BYTES) {
        await response.body!.cancel();
        throw largeFileError();
    }
    const reader = response.body!.getReader();
    const parts: BlobPart[] = [];
    let bytes = 0;
    try {
        while (true) {
            signal.throwIfAborted();
            const { done, value } = await reader.read();
            if (done) break;
            bytes += value.byteLength;
            if (bytes > MAX_BUFFERED_BYTES) throw largeFileError();
            parts.push(value as Uint8Array<ArrayBuffer>);
        }
    } catch (error) {
        await reader.cancel().catch(() => undefined);
        throw error;
    } finally {
        reader.releaseLock();
    }
    return saveOriginal(new Blob(parts, { type: response.headers.get("Content-Type") || record.mimeType || "application/octet-stream" }), filename, undefined, signal);
}

async function saveOriginal(blob: Blob, filename: string, file: FileSystemFileHandle | undefined, signal: AbortSignal): Promise<"saved" | "browser"> {
    signal.throwIfAborted();
    if (file) {
        const writable = await file.createWritable();
        await blob.stream().pipeTo(writable, { signal });
        return "saved";
    }
    saveAs(blob, filename);
    return "browser"; // Browser save completion is not observable; do not call it saved.
}

function largeFileError() {
    return new Error("大文件请使用 Chrome 或 Edge 的批量下载，选择保存目录后可直接写入硬盘");
}
