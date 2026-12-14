import type { CanvasCloudSyncBlockedReason, CanvasCloudSyncState } from "@/types/canvas-cloud-sync";

export function canvasCloudStatus(state: CanvasCloudSyncState, t: (key: string) => string, blockedReason?: CanvasCloudSyncBlockedReason) {
    const reasonKey = state === "blocked" && blockedReason ? `canvas.cloudStatus.blockedReasons.${blockedReason}` : undefined;
    return {
        label: t(`canvas.cloudStatus.${state === "synced" ? "cloudSynced" : "cloudUnsynced"}`),
        hint: t(reasonKey ? `${reasonKey}.hint` : `canvas.cloudStatus.${state}.hint`),
    };
}
