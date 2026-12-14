import type { AccountProfile, AccountProfilePatch } from "@/services/api/platform-account";

export type EditableAccountProfile = Pick<AccountProfile, "name" | "profile" | "image">;
export type ProfileDraftStatus = "idle" | "dirty" | "saving" | "saved" | "error";

export type ProfileDraftSnapshot = {
    draft: EditableAccountProfile;
    status: ProfileDraftStatus;
    error: string | null;
};

type ProfileDraftControllerOptions = {
    accountId: string;
    initial: EditableAccountProfile;
    save: (patch: AccountProfilePatch) => Promise<AccountProfile>;
    onSaved?: (profile: AccountProfile) => void;
    debounceMs?: number;
};

export type ProfileDraftController = {
    getSnapshot: () => ProfileDraftSnapshot;
    subscribe: (listener: () => void) => () => void;
    update: (patch: AccountProfilePatch, saveImmediately?: boolean) => void;
    acceptServerProfile: (profile: AccountProfile) => void;
    flush: () => Promise<boolean>;
    retry: () => Promise<boolean>;
    activate: () => void;
    deactivate: () => void;
    dispose: () => void;
};

const EDITABLE_FIELDS: (keyof EditableAccountProfile)[] = ["name", "profile", "image"];

function errorMessage(error: unknown) {
    return error instanceof Error && error.message ? error.message : "保存失败，请重试";
}

export function createProfileDraftController({ accountId, initial, save, onSaved, debounceMs = 600 }: ProfileDraftControllerOptions): ProfileDraftController {
    let snapshot: ProfileDraftSnapshot = { draft: { ...initial }, status: "idle", error: null };
    let pending: AccountProfilePatch = {};
    let inFlightPatch: AccountProfilePatch | null = null;
    let drainPromise: Promise<boolean> | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let generation = 0;
    let active = true;
    const listeners = new Set<() => void>();

    const emit = (next: ProfileDraftSnapshot) => {
        if (!active) return;
        snapshot = next;
        listeners.forEach((listener) => listener());
    };

    const clearTimer = () => {
        if (timer !== null) clearTimeout(timer);
        timer = null;
    };

    const hasPending = () => Object.keys(pending).length > 0;

    const drain = () => {
        clearTimer();
        if (!active) return Promise.resolve(false);
        if (drainPromise) return drainPromise;
        const currentGeneration = generation;

        const run = async () => {
            while (active && currentGeneration === generation && hasPending()) {
                const patch = pending;
                pending = {};
                inFlightPatch = patch;
                emit({ ...snapshot, status: "saving", error: null });
                let savedProfile: AccountProfile;
                try {
                    savedProfile = await save(patch);
                } catch (error) {
                    if (!active || currentGeneration !== generation) return false;
                    pending = { ...patch, ...pending };
                    inFlightPatch = null;
                    emit({ ...snapshot, status: "error", error: errorMessage(error) });
                    return false;
                }

                if (!active || currentGeneration !== generation) return false;
                if (savedProfile.id !== accountId) {
                    pending = {};
                    inFlightPatch = null;
                    emit({ ...snapshot, status: "error", error: "账号已经切换，请重新打开个人资料" });
                    return false;
                }
                const nextDraft = { ...snapshot.draft };
                for (const field of EDITABLE_FIELDS) {
                    if (field in patch && !(field in pending)) nextDraft[field] = savedProfile[field];
                }
                inFlightPatch = null;
                emit({ draft: nextDraft, status: hasPending() ? "dirty" : "saved", error: null });
                onSaved?.(savedProfile);
            }
            return active && currentGeneration === generation;
        };

        drainPromise = run().finally(() => {
            if (currentGeneration === generation) drainPromise = null;
        });
        return drainPromise;
    };

    const schedule = () => {
        clearTimer();
        timer = setTimeout(() => {
            timer = null;
            void drain();
        }, debounceMs);
    };

    const deactivate = () => {
        clearTimer();
        generation += 1;
        active = false;
        pending = {};
        inFlightPatch = null;
        drainPromise = null;
    };

    return {
        getSnapshot: () => snapshot,
        subscribe: (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        update: (patch, saveImmediately = false) => {
            if (!active) return;
            const changedPatch: AccountProfilePatch = {};
            if (patch.name !== undefined && snapshot.draft.name !== patch.name) changedPatch.name = patch.name;
            if (patch.profile !== undefined && snapshot.draft.profile !== patch.profile) changedPatch.profile = patch.profile;
            if (patch.image !== undefined && snapshot.draft.image !== patch.image) changedPatch.image = patch.image;
            if (!Object.keys(changedPatch).length) return;
            pending = { ...pending, ...changedPatch };
            emit({ draft: { ...snapshot.draft, ...changedPatch }, status: inFlightPatch ? "saving" : "dirty", error: null });
            if (saveImmediately) void drain();
            else schedule();
        },
        acceptServerProfile: (profile) => {
            if (!active || profile.id !== accountId) return;
            const nextDraft = { ...snapshot.draft };
            for (const field of EDITABLE_FIELDS) {
                if (!(field in pending) && !(field in (inFlightPatch || {}))) nextDraft[field] = profile[field];
            }
            emit({ ...snapshot, draft: nextDraft });
        },
        flush: drain,
        retry: drain,
        activate: () => {
            active = true;
        },
        deactivate,
        dispose: () => {
            deactivate();
            listeners.clear();
        },
    };
}
