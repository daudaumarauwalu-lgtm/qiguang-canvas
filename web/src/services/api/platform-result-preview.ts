import type { PlatformGenerationResponse } from "./platform";

export type PlatformResultPreview = { url: string; resultOrdinal: number };

/** Same owned content route before and after archival; provider URLs never enter canvas state. */
export function platformResultPreviews(task: PlatformGenerationResponse, taskId: string, kind: "image" | "video" | "audio"): PlatformResultPreview[] {
    if (task.id !== taskId) return [];
    // Keep the existing video response readable during the staged backend rollout.
    const candidates = task.previews || (kind === "video" && task.preview?.url ? [{ resultOrdinal: 0 }] : []);
    const ordinals = new Set<number>();
    return candidates.flatMap(item => {
        const resultOrdinal = item.resultOrdinal;
        if (!Number.isSafeInteger(resultOrdinal) || resultOrdinal < 0 || (kind !== "image" && resultOrdinal !== 0) || ordinals.has(resultOrdinal)) return [];
        ordinals.add(resultOrdinal);
        const revision = "contentRevision" in item && typeof item.contentRevision === "string" && /^[a-f0-9]{64}$/.test(item.contentRevision) ? item.contentRevision : undefined;
        const query = kind === "image" ? `?index=${resultOrdinal}` : "";
        return [{ resultOrdinal, url: `/api/v1/${kind}s/${encodeURIComponent(taskId)}/content${query}${revision ? `${query ? "&" : "?"}revision=${revision}` : ""}` }];
    });
}
