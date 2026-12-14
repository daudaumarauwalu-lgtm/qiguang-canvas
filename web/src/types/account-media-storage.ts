export type AccountMediaStorageUsage = {
    usedBytes: number;
    limitBytes: number;
    remainingBytes: number;
    full: boolean;
    nextChangeAt?: string;
};

export type AccountMediaStorageObject = {
    id: string;
    sourceKind: "light_generation_output";
    sourceId: string;
    mediaKind: "image" | "video" | "audio";
    publicUrl: string;
    byteSize: number;
    createdAt: string;
};

export type AccountMediaStorageObjects = {
    items: AccountMediaStorageObject[];
    coverage: "tracked_objects_only";
};
