import type { AudioPublicCard } from "@/lib/platform-model-parameters";
import type { Asset, AudioAsset } from "@/stores/use-asset-store";
import type { ReferenceAudio } from "@/types/media";

export type AudioSampleCompatibility = { selectable: true; reason?: undefined } | { selectable: false; reason: string };

export function audioAssetReference(asset: AudioAsset): ReferenceAudio {
    return {
        id: asset.id,
        name: audioAssetFileName(asset),
        type: asset.data.mimeType || "audio/mpeg",
        url: asset.data.url || "",
        storageKey: asset.data.storageKey,
        durationMs: asset.data.durationMs,
    };
}

export function audioSampleCompatibility(asset: AudioAsset, card: AudioPublicCard | undefined, resolvedDurationMs?: number): AudioSampleCompatibility {
    if (!asset.data.url && !asset.data.storageKey) return { selectable: false, reason: "音频文件已不可用" };
    const policy = card?.speech?.voiceCloneUpload;
    const allowed = (policy?.allowedFormats || []).map((value) => value.trim().toLowerCase().replace(/^\./, "")).filter(Boolean);
    const format = audioAssetFormat(asset);
    if (allowed.length && (!format || !allowed.includes(format))) {
        return { selectable: false, reason: `该模型仅支持 ${allowed.map((value) => value.toUpperCase()).join("、")} 格式` };
    }
    if (policy?.durationLimitEnabled === true) {
        const durationSeconds = Number(resolvedDurationMs ?? asset.data.durationMs) / 1000;
        const min = Number(policy.minDurationSeconds);
        const max = Number(policy.maxDurationSeconds);
        if (Number.isFinite(durationSeconds) && durationSeconds > 0) {
            if (Number.isFinite(min) && min > 0 && durationSeconds < min) return { selectable: false, reason: `该模型支持至少 ${trimNumber(min)} 秒的音频样本` };
            if (Number.isFinite(max) && max > 0 && durationSeconds > max) return { selectable: false, reason: `该模型支持最长 ${trimNumber(max)} 秒的音频样本` };
        }
    }
    return { selectable: true };
}

export function selectedAudioSampleReference(assetId: string | undefined, assets: Asset[]): ReferenceAudio | null {
    const id = assetId?.trim();
    if (!id) return null;
    const asset = assets.find((item): item is AudioAsset => item.id === id && item.kind === "audio");
    if (!asset) throw new Error("所选音频已不存在，请重新从音频库选择");
    if (!asset.data.url && !asset.data.storageKey) throw new Error("所选音频文件不可用，请重新选择");
    return audioAssetReference(asset);
}

export function appendSelectedAudioSample(existing: ReferenceAudio[], assetId: string | undefined, assets: Asset[]): ReferenceAudio[] {
    const sample = selectedAudioSampleReference(assetId, assets);
    if (!sample) return existing;
    if (existing.length) throw new Error("已从音频库选择声音样本，请先断开节点上连接的音频，或清除音频库选择");
    return [sample];
}

function audioAssetFileName(asset: AudioAsset) {
    const extension = audioAssetFormat(asset) || "mp3";
    return `${asset.title || asset.id}.${extension}`;
}

function audioAssetFormat(asset: AudioAsset) {
    const mime = asset.data.mimeType.toLowerCase();
    if (mime.includes("wav")) return "wav";
    if (mime.includes("mpeg") || mime.includes("mp3")) return "mp3";
    if (mime.includes("mp4") || mime.includes("m4a") || mime.includes("aac")) return "m4a";
    const source = `${asset.data.url || ""} ${asset.data.storageKey || ""}`.toLowerCase();
    return source.match(/\.(wav|mp3|m4a)(?:[?#\s]|$)/)?.[1] || "";
}

function trimNumber(value: number) {
    return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(2)));
}
