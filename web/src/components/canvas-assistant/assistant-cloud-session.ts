import { imageToDataUrl } from "@/services/image-storage";
import { readFileAsDataUrl } from "@/lib/image-utils";
import { emptyHistory, type AssistantHistory, type Conversation } from "./assistant-conversations";
import type { AssistantImage, AssistantMessage } from "./assistant-messages";
import type { AssistantDocument } from "./assistant-documents";
import type { AssistantProgress } from "@/lib/assistant-execution";
import {AssistantCloudHttpError,requestAssistantCloud} from '@/services/api/canvas-assistant';
import { encodeAssistantCloudImage, decodeAssistantCloudImage } from './assistant-cloud-images';

export type AssistantCloudRun = {
    id: string;
    status: string;
    text: string;
    question?: { question: string; options?: { label: string; description?: string }[]; selectionMode?: "single_select" | "multi_select"; toolCallId: string };
    progress?: AssistantProgress;
    created_at: string;
};
export type AssistantBillingState={billing:{runId?:string;runStatus?:string;creditsUsed:number;reservedCredits:number;status:string;nonModelCreditsUsed:number}|null;pendingBilling:{count:number;reservedCredits:number}};
type Metadata = Omit<Conversation, "messages" | "prompt" | "attachments" | "documents" | "media" | "pendingRequest">;
type Directory = { revision: number; folders: AssistantHistory["folders"]; threads: { id: string; metadata: Metadata; revision: number; message_count: number; position: number }[] };
export type AssistantCloudBase = { directory: Directory; folders: AssistantHistory["folders"]; threads: Metadata[] };
type WireDocument = Omit<AssistantDocument, "original" | "pages"> & { original?: { type: string; base64: string }; pages?: AssistantImage[] };
type WireMessage = Omit<AssistantMessage, "documents"> & { documents?: WireDocument[] };
const metadata = (thread: Conversation): Metadata => {
    const { messages: _messages, prompt: _prompt, attachments: _attachments, documents: _documents, media: _media, pendingRequest: _pending, ...value } = thread;
    return value;
};
const comparable = (value: unknown) => JSON.stringify(value);
export async function encodeCloudMessage(message: AssistantMessage, signal: AbortSignal, encodeImage?: (image: AssistantImage) => Promise<AssistantImage>): Promise<WireMessage> {
    const { documents: _documents, credits: _credits, ...plain } = message;
    const images = async (values: AssistantImage[]) => {
        const result: AssistantImage[] = [];
        for (const image of values) result.push(encodeImage ? await encodeImage(image) : { id: image.id, name: image.name, url: image.source ? await imageToDataUrl(image.source, { signal }) : image.url });
        return result;
    };
    const documents = message.documents
        ? await Promise.all(
              message.documents.map(async (doc) => {
                  const { original, pages, ...rest } = doc;
                  const data = original instanceof Blob ? await readFileAsDataUrl(original, { signal }) : undefined;
                  return { ...rest, ...(pages ? { pages: await images(pages) } : {}), ...(data ? { original: { type: original.type, base64: data.slice(data.indexOf(",") + 1) } } : {}) };
              }),
          )
        : undefined;
    return { ...plain, ...(message.images ? { images: await images(message.images) } : {}), ...(documents ? { documents } : {}) };
}
function decodeCloudMessage(message: WireMessage): AssistantMessage {
    const { documents, ...plain } = message;
    return {
        ...plain,
        ...(plain.images ? { images: plain.images.map(decodeAssistantCloudImage) } : {}),
        ...(documents
            ? {
                  documents: documents.map((doc) => {
                      const { original, ...rest } = doc;
                      const bytes = original ? Uint8Array.from(atob(original.base64), (c) => c.charCodeAt(0)) : new Uint8Array();
                      return { ...rest, ...(rest.pages ? { pages: rest.pages.map(decodeAssistantCloudImage) } : {}), original: new Blob([bytes], { type: original?.type || "" }) };
                  }),
              }
            : {}),
    };
}
/** Local drafts/selection stay device-local. The directory and message authority
 * are server-owned; unloaded threads never become empty remote replacements. */
export class AssistantCloudSession {
    readonly billing=new Map<string,AssistantBillingState>();
    private directory: Directory = { revision: 0, folders: [], threads: [] };
    private loaded = new Map<string, { messages: AssistantMessage[]; revision: number; before: number | null }>();
    private baseline: AssistantHistory = emptyHistory();
    private legacy = new Map<string, Conversation>();
    private migrationJobs = new Map<string, Promise<void>>();
    constructor(
        readonly projectId: string,
        readonly signal: AbortSignal,
    ) {}
    private async request<T>(params: Record<string, string> = {}, body?: unknown): Promise<T> {
        return requestAssistantCloud<T>(this.projectId,this.signal,params,body);
    }
    async load(local: AssistantHistory) {
        this.directory = await this.request<Directory>();
        this.baseline = this.merge(local);
        return this.baseline;
    }
    saveBase(): AssistantCloudBase {
        return structuredClone({ directory: this.directory, folders: this.baseline.folders, threads: this.baseline.threads.map(metadata) });
    }
    restoreBase(base: AssistantCloudBase) {
        this.directory = base.directory;
        this.baseline = { ...emptyHistory(), folders: base.folders, threads: base.threads.map((value) => ({ ...value, messages: [], prompt: "", attachments: [] })) };
    }
    private merge(local: AssistantHistory): AssistantHistory {
        const draftFolder = (draft: Conversation) => (draft.folderId && !this.directory.folders.some((f) => f.id === draft.folderId) ? { ...draft, folderId: null } : draft);
        return {
            ...local,
            newDraft: draftFolder(local.newDraft),
            modeDrafts: Object.fromEntries(Object.entries(local.modeDrafts || {}).map(([mode, draft]) => [mode, draftFolder(draft)])),
            activeId: local.activeId && this.directory.threads.some((t) => t.id === local.activeId && t.metadata.deletedAt === null) ? local.activeId : null,
            folders: this.directory.folders,
            threads: this.directory.threads.map((row) => {
                const draft = local.threads.find((t) => t.id === row.id);
                return { ...row.metadata, messages: this.legacy.get(row.id)?.messages || this.loaded.get(row.id)?.messages || [], prompt: draft?.prompt || "", attachments: draft?.attachments || [], documents: draft?.documents || [], pendingRequest: draft?.pendingRequest };
            }),
        };
    }
    async prepareMigration(legacy: AssistantHistory) {
        if (!legacy.threads.length && !legacy.folders.length) return;
        const folderIds = new Set(this.directory.folders.map((f) => f.id));
        const folders = [...this.directory.folders, ...legacy.folders.filter((f) => !folderIds.has(f.id))];
        if (folders.length !== this.directory.folders.length) {
            const result = await this.request<{ revision: number }>({}, { action: "directory", revision: this.directory.revision, folders, order: this.directory.threads.map((t) => t.id) });
            this.directory = { ...this.directory, folders, revision: result.revision };
        }
        for (const thread of legacy.threads) {
            this.signal.throwIfAborted();
            // Each thread is confirmed independently. No full-history cloud overwrite.
            try {
                await this.request({}, { action: "import", metadata: metadata(thread), messages: [], expectedMessageIds: thread.messages.map(message => message.id) });
            } catch (error) {
                if (error instanceof AssistantCloudHttpError && error.status === 410) continue;
                throw error;
            }
            this.legacy.set(thread.id, thread);
        }
        this.directory = await this.request<Directory>();
    }
    async migrateThread(id: string) {
        const existing = this.migrationJobs.get(id);
        if (existing) return existing;
        const thread = this.legacy.get(id);
        if (!thread) return;
        const job = (async () => {
            const { messageIds } = await this.request<{ messageIds: string[] }>({ threadId: id, receipts: '1' });
            const confirmed = new Set(messageIds);
            for (const message of thread.messages) {
                this.signal.throwIfAborted();
                if (confirmed.has(message.id)) continue;
                await this.request({}, { action: 'import', metadata: metadata(thread), messages: [await this.encode(message)] });
                await new Promise<void>(resolve => setTimeout(resolve, 0));
            }
            if (thread.pendingRequest) {
                const pending = { requestId: thread.pendingRequest.requestId, modelId: thread.pendingRequest.modelId, reasoningEffort: thread.pendingRequest.reasoningEffort, message: await this.encode(thread.pendingRequest.message) };
                await this.request({}, { action: 'import', metadata: metadata(thread), messages: [], pending });
            }
            this.signal.throwIfAborted();
            this.legacy.delete(id);
        })().catch(error => {
            if (error instanceof AssistantCloudHttpError && error.status === 410) { this.legacy.delete(id); return; }
            throw error;
        }).finally(() => this.migrationJobs.delete(id));
        this.migrationJobs.set(id, job);
        return job;
    }
    async migrateRemaining(onThread: (id: string) => void) {
        let failure: unknown;
        for (const id of this.legacy.keys()) {
            this.signal.throwIfAborted();
            try { await this.migrateThread(id); onThread(id); }
            catch (error) { failure = error; }
        }
        if (failure) throw failure;
    }
    private encode(message: AssistantMessage) { return encodeCloudMessage(message, this.signal, image => encodeAssistantCloudImage(this.projectId, image, this.signal)); }
    async save(next: AssistantHistory) {
        const previous = this.baseline;
        const addedThreads = next.threads.some((thread) => !this.directory.threads.some((row) => row.id === thread.id));
        if (comparable(next.folders) !== comparable(previous.folders) || comparable(next.threads.map((t) => t.id)) !== comparable(previous.threads.map((t) => t.id))) {
            const result = await this.request<{ revision: number }>({}, { action: "directory", revision: this.directory.revision, folders: next.folders, order: next.threads.map((t) => t.id) });
            this.directory = { ...this.directory, folders: next.folders, revision: result.revision };
        }
        for (const thread of next.threads) {
            let row = this.directory.threads.find((t) => t.id === thread.id);
            if (!row) {
                row = await this.request<Directory["threads"][number]>({}, { action: "create", metadata: metadata(thread) });
                this.directory.threads.push(row);
            } else {
                const old = previous.threads.find((t) => t.id === thread.id);
                const currentMetadata = metadata(thread),
                    oldMetadata = old ? metadata(old) : row.metadata;
                const patch = Object.fromEntries(Object.entries(currentMetadata).filter(([key, value]) => !["id", "createdAt", "credits"].includes(key) && comparable(value) !== comparable(oldMetadata[key as keyof Metadata])));
                if (Object.keys(patch).length) {
                    let result: { revision: number };
                    try {
                        result = await this.request({}, { action: "patch", threadId: thread.id, revision: row.revision, patch });
                    } catch (error) {
                        if (!(error instanceof AssistantCloudHttpError) || error.status !== 409) throw error;
                        const latest = await this.request<Directory>();
                        const refreshed = latest.threads.find((item) => item.id === thread.id);
                        // New messages/credits also advance the thread revision. Rebase
                        // only when none of the fields this user edited has changed.
                        if (
                            !refreshed ||
                            !Object.entries(patch).every(
                                ([key, value]) => comparable(refreshed.metadata[key as keyof Metadata]) === comparable(oldMetadata[key as keyof Metadata]) || comparable(refreshed.metadata[key as keyof Metadata]) === comparable(value)
                                    // A manual name wins over a concurrent first-turn summary,
                                    // but never silently overwrites another user's manual rename.
                                    || (patch.titleState === "manual" && oldMetadata.titleState === "pending" && refreshed.metadata.titleState === "summarized" && (key === "title" || key === "titleState")),
                            )
                        )
                            throw error;
                        this.directory = latest;
                        row = refreshed;
                        result = await this.request({}, { action: "patch", threadId: thread.id, revision: row.revision, patch });
                    }
                    row.revision = result.revision;
                    row.metadata = { ...row.metadata, ...patch };
                }
            }
        }
        // New rows do not exist during the first directory write. Apply their order
        // after creation as well; either write can be retried with its revision.
        if (addedThreads) {
            const result = await this.request<{ revision: number }>({}, { action: "directory", revision: this.directory.revision, folders: next.folders, order: next.threads.map((t) => t.id) });
            this.directory = { ...this.directory, revision: result.revision };
        }
        // An expired local trash item is only hidden locally; server cleanup owns
        // retention. Never interpret omission from a lazy cache as remote deletion.
        this.baseline = next;
    }
    async openThread(local: AssistantHistory, id: string, earlier = false) {
        if (this.legacy.has(id)) return this.merge(local);
        const row = this.directory.threads.find((t) => t.id === id);
        if (!row) return local;
        const cached = this.loaded.get(id);
        if (!earlier && cached?.revision === row.revision) return this.merge(local);
        if (earlier && cached?.before === null) return local;
        const result = await this.request<{ messages: WireMessage[]; before: number | null }>({ threadId: id, ...(earlier && cached?.before !== undefined && cached.before !== null ? { before: String(cached.before) } : {}) });
        const added = result.messages.map((message) => {
            const existing = cached?.messages.find((item) => item.id === message.id);
            return existing && existing.failure === message.failure && comparable(existing.credits) === comparable(message.credits) && comparable(existing.locations) === comparable(message.locations) ? existing : decodeCloudMessage(message);
        });
        const messages = earlier ? [...added, ...(cached?.messages || [])] : [...(cached?.messages.filter((m) => !added.some((n) => n.id === m.id)) || []), ...added];
        this.loaded.set(id, { messages, revision: row.revision, before: earlier || !cached ? result.before : cached.before });
        return this.merge(local);
    }
    async refresh(local: AssistantHistory, id?: string) {
        this.directory = await this.request<Directory>();
        const next = this.merge(local);
        return id ? this.openThread(next, id) : next;
    }
    accept(value: AssistantHistory) {
        this.baseline = value;
    }
    hasEarlier(id: string) {
        return this.loaded.get(id)?.before != null;
    }
    runs(id: string) {
        return this.request<{ runs: AssistantCloudRun[] } & Partial<AssistantBillingState>>({ threadId: id, runs: "1" }).then((value) => {
            const cached = this.loaded.get(id);
            if (cached && comparable(this.billing.get(id)?.billing) !== comparable(value.billing ?? null)) cached.revision = -1;
            this.billing.set(id,{billing:value.billing??null,pendingBilling:value.pendingBilling??{count:0,reservedCredits:0}});
            return value.runs;
        });
    }
    async send(thread: Conversation, message: AssistantMessage, requestId: string, answerFor?: string, answer?: string | string[]) {
        await this.migrateThread(thread.id);
        await this.request({}, { action: "send", threadId: thread.id, requestId, message: await this.encode(message), modelId: thread.model, reasoningEffort: thread.reasoningEffort??undefined, mode: thread.mode || "general", generation:thread.generation||{mode:'manual'}, ...(answerFor ? { answerFor, answer } : {}) });
        // An accepted queue item may not be materialized by the worker yet.
        // Keep its visible bubble until the authoritative history contains it.
        const cached = this.loaded.get(thread.id);
        this.loaded.set(thread.id, { messages: [...(cached?.messages || thread.messages).filter(item => item.id !== message.id), message], revision: -1, before: cached?.before ?? null });
        return requestId;
    }
    changeRun(threadId: string, requestId: string, action: "cancel" | "steer" | "skip-question") {
        return this.request({}, { action, threadId, requestId });
    }
}
