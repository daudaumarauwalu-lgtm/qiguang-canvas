import { saveAs } from "file-saver";

import { createZip, readZip } from "@/lib/zip";
import { getMediaBlob, resolveMediaUrl, setMediaBlob } from "@/services/file-storage";
import { getImageBlob, resolveImageUrl, setImageBlob } from "@/services/image-storage";
import type { Asset } from "@/stores/use-asset-store";

type AssetExportFile = {
    app: "infinite-canvas";
    version: 1;
    exportedAt: string;
    assets: Asset[];
    files: AssetExportItem[];
};

type AssetExportItem = {
    storageKey: string;
    path: string;
    mimeType: string;
    bytes: number;
};

export async function exportAssets(assets: Asset[], filename: string) {
    const files: AssetExportItem[] = [];
    const zipFiles: { name: string; data: BlobPart }[] = [];

    await Promise.all(
        assets.map(async (asset) => {
            if (asset.kind === "text") return;
            const storageKey = asset.data.storageKey;
            if (!storageKey) return;
            const blob = asset.kind === "image" ? await getImageBlob(storageKey) : await getMediaBlob(storageKey);
            if (!blob) return;
            const path = `files/${safeFileName(storageKey)}.${assetMediaFileExtension(blob.type, asset.kind)}`;
            files.push({ storageKey, path, mimeType: blob.type || asset.data.mimeType, bytes: blob.size });
            zipFiles.push({ name: path, data: blob });
        }),
    );

    const data: AssetExportFile = { app: "infinite-canvas", version: 1, exportedAt: new Date().toISOString(), assets, files };
    const zip = await createZip([{ name: "assets.json", data: JSON.stringify(data, null, 2) }, ...zipFiles]);
    saveAs(zip, filename);
}

export async function readAssetPackage(file: File) {
    const zip = await readZip(file);
    const assetFile = zip.get("assets.json");
    if (!assetFile) throw new Error("missing assets.json");
    const data = JSON.parse(await assetFile.text()) as AssetExportFile;
    const importedKeys = new Map<string, string>();
    await Promise.all(
        data.files.map(async (item) => {
            const blob = zip.get(item.path);
            if (!blob) return;
            const typedBlob = blob.type ? blob : blob.slice(0, blob.size, item.mimeType);
            const stored = await (item.storageKey.startsWith("image:") ? setImageBlob(item.storageKey, typedBlob) : setMediaBlob(item.storageKey, typedBlob));
            importedKeys.set(item.storageKey, stored.storageKey);
        }),
    );
    for (const asset of data.assets) {
        if (asset.kind === "text" || !asset.data.storageKey) continue;
        const nextKey = importedKeys.get(asset.data.storageKey) || asset.data.storageKey;
        asset.data.storageKey = nextKey;
        if (asset.kind === "image") {
            const freshUrl = await resolveImageUrl(nextKey).catch(() => "");
            if (freshUrl) {
                asset.data.dataUrl = freshUrl;
                if (!asset.coverUrl || /^(?:qiguang:|blob:|\/api\/)/i.test(asset.coverUrl)) {
                    asset.coverUrl = freshUrl;
                }
            }
        } else {
            const freshUrl = await resolveMediaUrl(nextKey).catch(() => "");
            if (freshUrl && (!asset.data.url || /^(?:qiguang:|blob:|\/api\/)/i.test(asset.data.url))) {
                asset.data.url = freshUrl;
            }
        }
    }
    return data.assets;
}

function safeFileName(value: string) {
    return value.replace(/[\\/:*?"<>|]/g, "_");
}

export function assetMediaFileExtension(mimeType: string, kind: Asset["kind"]) {
    if (kind === "audio") {
        if (mimeType.includes("mpeg")) return "mp3";
        if (mimeType.includes("wav")) return "wav";
        if (mimeType.includes("mp4")) return "m4a";
        if (mimeType.includes("aac")) return "aac";
        if (mimeType.includes("ogg")) return "ogg";
        if (mimeType.includes("webm")) return "webm";
        return "bin";
    }
    if (mimeType.includes("png")) return "png";
    if (mimeType.includes("jpeg")) return "jpg";
    if (mimeType.includes("webp")) return "webp";
    if (mimeType.includes("gif")) return "gif";
    if (mimeType.includes("mp4")) return "mp4";
    if (mimeType.includes("webm")) return "webm";
    return kind === "image" ? "png" : "bin";
}
