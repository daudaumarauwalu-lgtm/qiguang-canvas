import { create } from "zustand";
import { listPromptLibrary, listSystemPrompts, mergePromptLibraryRead, type PromptLibraryItem } from "@/services/api/prompt-library";

export type PromptLibraryBucketKey = "mine" | "system";

type PromptLibraryBucket = {
    data: PromptLibraryItem[] | undefined;
    isPending: boolean;
    isError: boolean;
    systemVersion?: string;
};

type PromptLibraryStore = {
    buckets: Record<string, PromptLibraryBucket>;
    getItems: (bucket: PromptLibraryBucketKey, accountId: string) => PromptLibraryItem[] | undefined;
    setItems: (
        bucket: PromptLibraryBucketKey,
        accountId: string,
        updater: PromptLibraryItem[] | ((previous: PromptLibraryItem[] | undefined) => PromptLibraryItem[] | undefined),
    ) => void;
    cancelFetch: (bucket: PromptLibraryBucketKey, accountId: string) => void;
    fetchMine: (accountId: string) => Promise<void>;
    fetchSystem: (accountId: string) => Promise<void>;
};

const activeControllers = new Map<string, AbortController>();
const bucketId = (bucket: PromptLibraryBucketKey, accountId: string) => `${bucket}:${accountId}`;

export const usePromptLibraryStore = create<PromptLibraryStore>()((set, get) => ({
    buckets: {},
    getItems: (bucket, accountId) => get().buckets[bucketId(bucket, accountId)]?.data,
    setItems: (bucket, accountId, updater) =>
        set((state) => {
            const key = bucketId(bucket, accountId);
            const existing = state.buckets[key] || { data: undefined, isPending: false, isError: false };
            const nextData = typeof updater === "function" ? updater(existing.data) : updater;
            return {
                buckets: {
                    ...state.buckets,
                    [key]: { ...existing, data: nextData, isPending: false, isError: false },
                },
            };
        }),
    cancelFetch: (bucket, accountId) => {
        const key = bucketId(bucket, accountId);
        activeControllers.get(key)?.abort();
        activeControllers.delete(key);
    },
    fetchMine: async (accountId) => {
        const key = bucketId("mine", accountId);
        activeControllers.get(key)?.abort();
        const controller = new AbortController();
        activeControllers.set(key, controller);
        const before = get().buckets[key]?.data || [];
        set((state) => ({
            buckets: {
                ...state.buckets,
                [key]: { ...(state.buckets[key] || { data: undefined }), isPending: state.buckets[key]?.data === undefined, isError: false },
            },
        }));
        try {
            const latest = await listPromptLibrary(controller.signal);
            if (controller.signal.aborted || activeControllers.get(key) !== controller) return;
            activeControllers.delete(key);
            set((state) => {
                const current = state.buckets[key]?.data || [];
                return {
                    buckets: {
                        ...state.buckets,
                        [key]: {
                            ...state.buckets[key],
                            data: mergePromptLibraryRead(before, current, latest),
                            isPending: false,
                            isError: false,
                        },
                    },
                };
            });
        } catch {
            if (controller.signal.aborted || activeControllers.get(key) !== controller) return;
            activeControllers.delete(key);
            set((state) => ({
                buckets: {
                    ...state.buckets,
                    [key]: { ...(state.buckets[key] || { data: undefined }), isPending: false, isError: true },
                },
            }));
        }
    },
    fetchSystem: async (accountId) => {
        const key = bucketId("system", accountId);
        activeControllers.get(key)?.abort();
        const controller = new AbortController();
        activeControllers.set(key, controller);
        const prevEntry = get().buckets[key];
        const before = prevEntry?.data || [];
        set((state) => ({
            buckets: {
                ...state.buckets,
                [key]: { ...(state.buckets[key] || { data: undefined }), isPending: state.buckets[key]?.data === undefined, isError: false },
            },
        }));
        try {
            const response = await listSystemPrompts(controller.signal, prevEntry?.systemVersion);
            if (controller.signal.aborted || activeControllers.get(key) !== controller) return;
            activeControllers.delete(key);
            set((state) => {
                const current = state.buckets[key]?.data || [];
                return {
                    buckets: {
                        ...state.buckets,
                        [key]: {
                            data: response.unchanged ? current : mergePromptLibraryRead(before, current, response.items || []),
                            isPending: false,
                            isError: false,
                            systemVersion: response.version,
                        },
                    },
                };
            });
        } catch {
            if (controller.signal.aborted || activeControllers.get(key) !== controller) return;
            activeControllers.delete(key);
            set((state) => ({
                buckets: {
                    ...state.buckets,
                    [key]: { ...(state.buckets[key] || { data: undefined }), isPending: false, isError: true },
                },
            }));
        }
    },
}));
