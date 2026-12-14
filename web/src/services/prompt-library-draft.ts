import localforage from "localforage";
import { nanoid } from "nanoid";
import "@/lib/localforage-storage";
import { createAtomicLocalStore } from "@/lib/atomic-local-store";
import type { PromptLibraryItem } from "./api/prompt-library";

// Persist the exact attempted operation before sending it. A restored editor
// must not mistake an unacknowledged create/delete for an unsent local edit.
export type PromptLibraryPendingWrite =
    | { kind: "save"; item: PromptLibraryItem; base: PromptLibraryItem | null; saved?: PromptLibraryItem; operationId?: string }
    | { kind: "reset"; item: PromptLibraryItem; base: PromptLibraryItem; operationId: string; saved?: PromptLibraryItem }
    | { kind: "delete"; item: PromptLibraryItem; deleted?: true };
export type PromptLibraryDraft = { editorId?: string; item: PromptLibraryItem; base: PromptLibraryItem | null; pendingWrite?: PromptLibraryPendingWrite };
const store = createAtomicLocalStore({
    name: () => String(localforage.config("name") || "infinite-canvas"),
    storeName: () => String(localforage.config("storeName") || "app_state"),
    initialize: () => localforage.ready(),
});
let tabIdentity: Promise<string> | undefined;
function identity() {
    return (tabIdentity ??= new Promise<string>((resolve, reject) => {
        if (!navigator.locks) {
            reject(new Error("当前浏览器无法安全保存提示词草稿，请更新浏览器"));
            return;
        }
        const claim = (candidate: string) => {
            void navigator.locks
                .request(`canvas-prompt-draft:${candidate}`, { ifAvailable: true }, (lock) => {
                    // Duplicated tabs inherit sessionStorage. Give an occupied identity a new owner.
                    if (!lock) {
                        claim(nanoid());
                        return;
                    }
                    sessionStorage.setItem("canvas-prompt-draft-tab", candidate);
                    resolve(candidate);
                    return new Promise<void>(() => {}); // Browser releases this on page unload.
                })
                .catch(reject);
        };
        try {
            claim(sessionStorage.getItem("canvas-prompt-draft-tab") || nanoid());
        } catch (error) {
            reject(error);
        }
    }));
}
const key = async (accountId: string) => `infinite-canvas:prompt-draft:${accountId}:${await identity()}`;

type DraftRecord = { version: 2; drafts: PromptLibraryDraft[] };
// A session can be replaced while its editor is still writing local drafts.
// Keep the existing write ordering outside the hook so the next session reads
// only after the previous session's queued edits have reached local storage.
const localWrites = new Map<string, Promise<unknown>>();
export function enqueuePromptLibraryDraftWrite(accountId: string, operation: () => Promise<unknown>) {
    const write = (localWrites.get(accountId) || Promise.resolve()).catch(() => {}).then(operation);
    localWrites.set(accountId, write);
    const release = () => {
        if (localWrites.get(accountId) === write) localWrites.delete(accountId);
    };
    void write.then(release, release);
    return write;
}
// The deployed version stored one draft in this exact account/tab slot.
function drafts(value: DraftRecord | PromptLibraryDraft | null): PromptLibraryDraft[] {
    if (!value) return [];
    if ("version" in value && value.version === 2) return value.drafts;
    if ("item" in value) return [value];
    throw new Error("提示词草稿格式无效，请保留本机数据后重试");
}
export const readPromptLibraryDrafts = async (accountId: string) => {
    // Errors belong to the originating editor. An aborted atomic transaction
    // leaves the last committed draft readable (including failed fork/delete).
    while (localWrites.has(accountId)) await localWrites.get(accountId)!.catch(() => {});
    return drafts(await store.getItem<DraftRecord | PromptLibraryDraft>(await key(accountId)));
};
export const preservePromptLibraryDraft = async (accountId: string, draft: PromptLibraryDraft) =>
    store.updateItem<DraftRecord | PromptLibraryDraft>(await key(accountId), (current) => ({
        version: 2,
        drafts: [...drafts(current).filter((entry) => entry.item.id !== draft.item.id), draft],
    }));

// Only clear the acknowledged item snapshot; other rows and newer edits survive.
export const clearSavedPromptLibraryDraft = async (accountId: string, saved: PromptLibraryDraft) =>
    store.updateItem<DraftRecord | PromptLibraryDraft | null>(await key(accountId), (current) => {
        const remaining = drafts(current).filter((entry) => entry.item.id !== saved.item.id || entry.item.title !== saved.item.title || entry.item.content !== saved.item.content
            || JSON.stringify(entry.pendingWrite) !== JSON.stringify(saved.pendingWrite));
        return remaining.length ? { version: 2, drafts: remaining } : null;
    });

// Keep both sides of "save separately" in one local transaction, so a failed
// cleanup cannot leave an invisible extra copy for each retry.
export const forkPromptLibraryDraft = async (accountId: string, source: PromptLibraryDraft, copy: PromptLibraryDraft) =>
    store.updateItem<DraftRecord | PromptLibraryDraft>(await key(accountId), (current) => ({
        version: 2,
        drafts: [...drafts(current).filter((entry) => entry.item.id !== source.item.id || entry.item.title !== source.item.title || entry.item.content !== source.item.content), copy],
    }));
