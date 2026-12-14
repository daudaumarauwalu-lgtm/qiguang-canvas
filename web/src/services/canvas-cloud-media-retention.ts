import { cloudWorkspaceOwner, hasCloudWorkspace } from "#canvas-database-scope";
import { collectCanvasReferenceKeys } from "@/services/generation-retention";
import { canvasCloudMediaRetentionIdentities, canvasCloudMediaRetentionIdentity } from "@/services/canvas-cloud-media-identity";
import { readCanonicalGenerationHistoryIndex, readCurrentCanvasCloudReferences } from "@/services/generation-history-runtime";
import { useCanvasLocalReadStatus } from "@/stores/canvas/use-canvas-store";
import { readAssetCanonicalState, useAssetLocalReadStatus } from "@/stores/use-asset-store";
import type { GenerationHistoryIndex } from "@/types/generation-history";

type LocalReadStatus = "pending" | "ready" | "error";

export type CanvasCloudMediaRetentionManifest = {
    completeLocalRoots: boolean;
    incompleteReasons: string[];
    protectedIdentities: string[];
};

export type CanvasCloudMediaRetentionDependencies = {
    getHydration: () => { canvas: LocalReadStatus; assets: LocalReadStatus };
    readCanvasReferences: () => Promise<ReadonlySet<string>>;
    readHistoryIndex: () => Promise<GenerationHistoryIndex>;
    readAssets: () => unknown[] | Promise<unknown[]>;
};

const defaultDependencies: CanvasCloudMediaRetentionDependencies = {
    getHydration: () => ({ canvas: useCanvasLocalReadStatus.getState().status, assets: useAssetLocalReadStatus.getState().status }),
    readCanvasReferences: readCurrentCanvasCloudReferences,
    readHistoryIndex: readCanonicalGenerationHistoryIndex,
    // Protect every local account scope. Switching accounts must not collect
    // another account's media while its background upload is still pending.
    readAssets: async () => (await readAssetCanonicalState({ allScopes: true })).assets,
};

export async function collectCanvasCloudMediaRetentionManifest(dependencies: CanvasCloudMediaRetentionDependencies = defaultDependencies, userId?: string): Promise<CanvasCloudMediaRetentionManifest> {
    const identities = new Set<string>();
    const incompleteReasons: string[] = [];
    if (cloudWorkspaceOwner() || (userId && hasCloudWorkspace(userId))) incompleteReasons.push("other-workspace-roots-unavailable");
    const hydration = dependencies.getHydration();

    recordUnavailableHydration(hydration, incompleteReasons);

    if (hydration.canvas === "ready" && hydration.assets === "ready") {
        try {
            (await dependencies.readCanvasReferences()).forEach((reference) => addIdentity(reference, identities));
        } catch {
            incompleteReasons.push("canvas-roots-unavailable");
        }
    }

    if (hydration.assets === "ready") {
        try {
            collectCanvasReferenceKeys([], await dependencies.readAssets()).forEach((reference) => addIdentity(reference, identities));
        } catch {
            incompleteReasons.push("assets-unavailable");
        }
    }

    try {
        const history = await dependencies.readHistoryIndex();
        if (!Array.isArray(history.records) || !Array.isArray(history.pendingDeletions)) throw new Error("invalid generation history index");
        history.records.forEach((entry) => addHistoryIdentities(entry, identities));
    } catch {
        incompleteReasons.push("history-unavailable");
    }

    recordUnavailableHydration(dependencies.getHydration(), incompleteReasons);

    return { completeLocalRoots: incompleteReasons.length === 0, incompleteReasons, protectedIdentities: Array.from(identities).sort() };
}

export { canvasCloudMediaRetentionIdentity } from "@/services/canvas-cloud-media-identity";

function addIdentity(value: unknown, identities: Set<string>) {
    canvasCloudMediaRetentionIdentities(value).forEach((identity) => identities.add(identity));
}

function addHistoryIdentities(entry: unknown, identities: Set<string>) {
    if (!entry || typeof entry !== "object") return;
    const value = entry as Record<string, unknown>;
    addIdentity(value.storageKey, identities);
    addIdentity(value.fallbackUrl, identities);
    addIdentity(value.contentIdentity, identities);
}

function recordUnavailableHydration(hydration: { canvas: LocalReadStatus; assets: LocalReadStatus }, reasons: string[]) {
    if (hydration.canvas !== "ready" && !reasons.includes(`canvas-${hydration.canvas}`)) reasons.push(`canvas-${hydration.canvas}`);
    if (hydration.assets !== "ready" && !reasons.includes(`assets-${hydration.assets}`)) reasons.push(`assets-${hydration.assets}`);
}
