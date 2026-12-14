import type { AccountMediaStorageObjects, AccountMediaStorageUsage } from "@/types/account-media-storage";

export async function getAccountMediaStorageUsage(): Promise<AccountMediaStorageUsage> {
    return {
        usedBytes: 0,
        limitBytes: 0,
        remainingBytes: 0,
        full: false,
    };
}

export async function listAccountMediaStorageObjects(): Promise<AccountMediaStorageObjects> {
    return {
        items: [],
        coverage: "tracked_objects_only",
    };
}

export async function deleteAccountMediaStorageObject(objectId: string) {
    return { id: objectId, deleted: true as const };
}
