import { downloadCanvasProjectMedia } from "@/services/api/canvas-project-media";
import { createCanvasCloudSyncLedgerRepository } from "@/services/canvas-cloud-sync-ledger";
import { getImageBlob, storeImageBlob } from "@/services/image-storage";
import { readCanvasCanonicalState } from "@/stores/canvas/use-canvas-store";
import { useUserStore } from "@/stores/use-user-store";
import type { CanvasCloudSyncBlockedReason, CanvasCloudSyncLedger } from "@/types/canvas-cloud-sync";

type Scope = { userId: string; localProjectId: string };
type Candidate = { userId: string; localProjectId: string; cloudProjectId: string; revision: string; storageKey: string; mediaId: string; fingerprint: string };

/** Unfinished document/media work may recover confirmed bytes; revoked access may not. */
const PERMISSION_BLOCKED_REASONS = new Set<CanvasCloudSyncBlockedReason>([
    "EDITOR_REQUIRED",
    "AUTH_REQUIRED",
    "AUTH_BLOCKED",
    "SESSION_LOADING",
    "SESSION_UNAVAILABLE",
]);

export type CanvasMissingImageRestoreDependencies = {
    getCurrentUserId: () => string | undefined;
    readCanonicalState: typeof readCanvasCanonicalState;
    readLedger: (userId: string, localProjectId: string) => Promise<CanvasCloudSyncLedger | null>;
    getImageBlob: typeof getImageBlob;
    downloadCanvasProjectMedia: typeof downloadCanvasProjectMedia;
    storeImageBlob: typeof storeImageBlob;
};

export type CanvasMissingImageRestoreRequest = { scope: string; storageKey: string; signal?: AbortSignal };

const defaultDependencies: CanvasMissingImageRestoreDependencies = {
    getCurrentUserId: () => {
        const { sessionStatus, user } = useUserStore.getState();
        return sessionStatus === "authenticated" ? user?.id : undefined;
    },
    readCanonicalState: readCanvasCanonicalState,
    readLedger: (userId, localProjectId) => createCanvasCloudSyncLedgerRepository().get(userId, localProjectId),
    getImageBlob,
    downloadCanvasProjectMedia,
    storeImageBlob,
};

/** Restores one visible image only when its current cloud ledger proves the exact remote identity. */
export function createCanvasMissingImageRestorer(dependencies: CanvasMissingImageRestoreDependencies = defaultDependencies) {
    const inFlight = new Map<string, Promise<boolean>>();

    return async (request: CanvasMissingImageRestoreRequest): Promise<boolean> => {
        if (request.signal?.aborted) return false;
        const candidate = await resolveCandidate(request, dependencies);
        if (!candidate) return false;
        const identity = `${candidate.userId}\n${candidate.localProjectId}\n${candidate.cloudProjectId}\n${candidate.revision}\n${candidate.storageKey}\n${candidate.mediaId}`;
        let operation = inFlight.get(identity);
        if (!operation) {
            operation = restoreCandidate(candidate, dependencies);
            inFlight.set(identity, operation);
            const cleanup = () => {
                if (inFlight.get(identity) === operation) inFlight.delete(identity);
            };
            operation.then(cleanup, cleanup);
        }
        return await waitForOperation(operation, request.signal);
    };
}

export const restoreCanvasMissingImage = createCanvasMissingImageRestorer();

async function restoreCandidate(candidate: Candidate, dependencies: CanvasMissingImageRestoreDependencies) {
    const remote = await dependencies.downloadCanvasProjectMedia(candidate.cloudProjectId, candidate.mediaId);
    if (!remote.size || !remote.type.startsWith("image/")) return false;
    if (await dependencies.getImageBlob(candidate.storageKey)) return true;
    if (!(await isCurrentCandidate(candidate, dependencies))) return false;
    await dependencies.storeImageBlob(remote, { storageKey: candidate.storageKey, expectedFingerprint: candidate.fingerprint });
    return true;
}

async function resolveCandidate(request: CanvasMissingImageRestoreRequest, dependencies: CanvasMissingImageRestoreDependencies) {
    const userId = dependencies.getCurrentUserId();
    const scope = parseScope(request.scope, userId);
    if (!scope || !request.storageKey.startsWith("image:") || (await dependencies.getImageBlob(request.storageKey))) return null;
    return await readConfirmedBinding(scope, request.storageKey, dependencies);
}

async function isCurrentCandidate(candidate: Candidate, dependencies: CanvasMissingImageRestoreDependencies) {
    const current = await readConfirmedBinding(
        { userId: candidate.userId, localProjectId: candidate.localProjectId },
        candidate.storageKey,
        dependencies,
    );
    return Boolean(
        current &&
        current.cloudProjectId === candidate.cloudProjectId &&
        current.revision === candidate.revision &&
        current.fingerprint === candidate.fingerprint &&
        current.mediaId === candidate.mediaId,
    );
}

/** Check the exact saved identity before and after downloading, without changing the document. */
async function readConfirmedBinding(
    scope: Scope,
    storageKey: string,
    dependencies: CanvasMissingImageRestoreDependencies,
): Promise<Candidate | null> {
    if (dependencies.getCurrentUserId() !== scope.userId) return null;
    const state = await dependencies.readCanonicalState();
    const cloud = state.projects.find(item => item.id === scope.localProjectId)?.cloud;
    if (!cloud || cloud.userId !== scope.userId || cloud.state === "conflict") return null;
    if (cloud.blockedReason && PERMISSION_BLOCKED_REASONS.has(cloud.blockedReason)) return null;
    if (!cloud.cloudProjectId || !cloud.revision) return null;
    const ledger = await dependencies.readLedger(scope.userId, scope.localProjectId);
    if (!ledger || ledger.state === "conflict") return null;
    if (ledger.blockedReason && PERMISSION_BLOCKED_REASONS.has(ledger.blockedReason)) return null;
    if (dependencies.getCurrentUserId() !== scope.userId) return null;
    const binding = ledger?.mediaBindings[storageKey];
    if (
        !binding?.mediaId ||
        binding.localKey !== storageKey ||
        binding.mediaKind !== "image" ||
        !binding.sourceIdentityComplete ||
        !/^[a-f0-9]{64}$/u.test(binding.fingerprint || "") ||
        ledger.cloudProjectId !== cloud.cloudProjectId ||
        ledger.confirmedRevision !== cloud.revision
    )
        return null;
    return {
        userId: scope.userId,
        localProjectId: scope.localProjectId,
        cloudProjectId: cloud.cloudProjectId,
        revision: cloud.revision,
        storageKey,
        mediaId: binding.mediaId,
        fingerprint: binding.fingerprint,
    };
}

function parseScope(scope: string, userId: string | undefined): Scope | null {
    if (!userId) return null;
    const prefix = `${userId}:`;
    if (!scope.startsWith(prefix)) return null;
    const localProjectId = scope.slice(prefix.length);
    return localProjectId ? { userId, localProjectId } : null;
}

function waitForOperation(operation: Promise<boolean>, signal?: AbortSignal) {
    if (!signal) return operation;
    if (signal.aborted) return Promise.resolve(false);
    return new Promise<boolean>((resolve, reject) => {
        const abort = () => finish(false);
        const finish = (value: boolean) => {
            signal.removeEventListener("abort", abort);
            resolve(value);
        };
        signal.addEventListener("abort", abort, { once: true });
        void operation.then(finish, (error) => {
            signal.removeEventListener("abort", abort);
            reject(error);
        });
    });
}
