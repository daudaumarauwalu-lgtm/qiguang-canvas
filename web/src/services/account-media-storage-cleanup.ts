import { canvasCloudMediaRetentionIdentities } from "@/services/canvas-cloud-media-identity";
import type { CanvasCloudMediaRetentionManifest } from "@/services/canvas-cloud-media-retention";
import type { AccountMediaStorageObject } from "@/types/account-media-storage";

export type AccountMediaStorageCleanupDecision =
    | { allowed: true; identity: string }
    | { allowed: false; reason: "local-roots-incomplete" | "source-identity-unknown" | "locally-referenced" };

export function evaluateAccountMediaStorageObjectCleanup(
    item: AccountMediaStorageObject,
    manifest: CanvasCloudMediaRetentionManifest,
): AccountMediaStorageCleanupDecision {
    if (!manifest.completeLocalRoots) return { allowed: false, reason: "local-roots-incomplete" };
    const identities = [...canvasCloudMediaRetentionIdentities(item.publicUrl), `lightTask:${item.sourceId}`];
    if (identities.length === 1) return { allowed: false, reason: "source-identity-unknown" };
    if (identities.some((identity) => manifest.protectedIdentities.includes(identity))) return { allowed: false, reason: "locally-referenced" };
    return { allowed: true, identity: identities[0] };
}
