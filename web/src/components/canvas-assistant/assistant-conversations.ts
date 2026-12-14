import { isReasoningEffort, resolveReasoningEffort, type ReasoningEffort } from '@/lib/reasoning-effort';
import type { AssistantDocument } from "./assistant-documents";
import type { GenerationPreferences } from '@/services/api/platform-assistant-agent';
import { isAssistantSource, type AssistantImage, type AssistantMessage, type AssistantMediaReference } from "./assistant-messages";
import {isAssistantExecution} from '@/lib/assistant-execution';

export const TRASH_RETENTION = 3 * 24 * 60 * 60 * 1000;
export const supportedImage = /^data:image\/(png|jpeg|webp|gif);base64,/;
export type AssistantMode = "general" | "director";
export type AssistantModelCapabilities = { id: string; disabled?: boolean; reasoningEfforts?: ReasoningEffort[] };
export type TaskCredits = { dialogue: number; models: number };
export type PendingAssistantRequest = { requestId: string; modelId: string; reasoningEffort?: ReasoningEffort; mode?:AssistantMode; message: AssistantMessage;startedAt?:number };
export type Conversation = {
    reasoningEffort?: ReasoningEffort | null;
    titleState?: "pending" | "summarized" | "manual";
    generation?: GenerationPreferences;
    documents?: AssistantDocument[]; mode?: AssistantMode; credits?: TaskCredits | null; trashBatch?: string | null;
    id: string; title: string; createdAt: number; folderId: string | null; pinned: boolean;
    deletedAt: number | null; unread: boolean; model: string; messages: AssistantMessage[];
    prompt: string; attachments: AssistantImage[];
    media?: AssistantMediaReference[];
    pendingRequest?: PendingAssistantRequest | null;
};
export type ConversationFolder = { id: string; name: string; collapsed: boolean; parentId?: string | null; kind?: "director" | "box"; deletedAt?: number | null; trashBatch?: string | null };
export type AssistantHistory = {
    version: 7; activeId: string | null; threads: Conversation[]; folders: ConversationFolder[];
    // An unsent conversation has an identity for drafts/uploads, but is not a history entry.
    newDraft: Conversation;
    modeDrafts?: Partial<Record<AssistantMode, Conversation>>;
    // Device-local defaults for this account/canvas; existing conversations keep their own settings.
    modelPreferences?: { lastModel: string; efforts: Record<string, ReasoningEffort | null> };
};

export function newConversation(model = "", folderId: string | null = null, mode: AssistantMode = "general"): Conversation {
    return { mode, titleState: "pending", credits: null, id: crypto.randomUUID(), title: "新对话", createdAt: Date.now(), folderId, pinned: false,
        deletedAt: null, unread: false, model, messages: [], prompt: "", attachments: [] };
}

export function emptyHistory(): AssistantHistory {
    return { version: 7, activeId: null, threads: [], folders: [], newDraft: newConversation() };
}

export function currentConversation(history: AssistantHistory): Conversation | undefined {
    return history.activeId === null ? history.newDraft : history.threads.find(t => t.id === history.activeId);
}

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object";
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;
const imagesValid = (value: unknown): value is AssistantImage[] => Array.isArray(value) && value.every(image =>
    object(image) && typeof image.id === "string" && typeof image.name === "string" && typeof image.url === "string" && ((typeof image.fileReference === "string" && /^file:[A-Za-z0-9][A-Za-z0-9._~:-]*$/.test(image.fileReference) && image.fileReference.length <= 128 && image.url === `/api/v1/media-files/${encodeURIComponent(image.fileReference)}/content`) || (supportedImage.test(image.url) && image.source === undefined) || (image.url === "" && object(image.source)
        && typeof image.source.url === "string" && (image.source.url === "" || /^(https?:\/\/|\/(?!\/))/.test(image.source.url))
        && (image.source.storageKey === undefined || (typeof image.source.storageKey === "string" && image.source.storageKey.startsWith("image:")))
        && (image.source.previewKey === undefined || typeof image.source.previewKey === "string")
        && Boolean(image.source.url || image.source.storageKey))));
const documentsValid = (value: unknown): boolean => value === undefined || (Array.isArray(value) && value.every(d => object(d) && typeof d.id === "string" && typeof d.name === "string" && typeof d.text === "string" && ["ready", "failed"].includes(String(d.status)) && (d.pages === undefined || imagesValid(d.pages))));
const mediaValid = (value: unknown): boolean => value === undefined || (Array.isArray(value) && value.every(item => object(item)
    && typeof item.nodeId === 'string' && typeof item.name === 'string' && typeof item.mediaRef === 'string' && ['video', 'audio'].includes(String(item.kind))));
const messagesValid = (value: unknown): value is AssistantMessage[] => Array.isArray(value) && value.every(message =>
    object(message) && typeof message.id === "string" && ["user", "assistant"].includes(String(message.role))
    && (message.failure === undefined || (message.role === "user" && typeof message.failure === "string" && !!message.failure.trim()))
    && documentsValid(message.documents) && mediaValid(message.media) && typeof message.text === "string" && (message.images === undefined || imagesValid(message.images))
    && (message.execution===undefined||isAssistantExecution(message.execution))
    && (message.sources === undefined || (Array.isArray(message.sources) && message.sources.every(isAssistantSource))));

/** Validate at the storage boundary. Unknown/corrupt versions must never be replaced with an empty history. */
export function readHistory(saved: unknown): { history: AssistantHistory; migrated: boolean } {
    if (saved === null) return { history: emptyHistory(), migrated: false };
    if (!object(saved)) throw new Error("历史记录无法读取，原始记录已保留，请勿清理浏览器数据");
    if (saved.version === 1 && messagesValid(saved.messages) && typeof saved.model === "string") {
        const thread = newConversation(saved.model);
        delete thread.titleState;
        thread.messages = saved.messages;
        thread.title = saved.messages.find(item => item.role === "user")?.text.slice(0, 24) || "新对话";
        return { history: { version: 7, activeId: thread.id, threads: [thread], folders: [], newDraft: newConversation(saved.model) }, migrated: true };
    }
    if ((saved.version !== 2 && saved.version !== 3 && saved.version !== 4 && saved.version !== 5 && saved.version !== 6 && saved.version !== 7) || !Array.isArray(saved.threads) || !Array.isArray(saved.folders)
        || !(saved.activeId === null || typeof saved.activeId === "string")) throw new Error("历史记录版本无法读取，原始记录已保留");
    const validFolders = saved.folders.every(folder => object(folder) && typeof folder.id === "string"
        && typeof folder.name === "string" && typeof folder.collapsed === "boolean"
        && (folder.parentId == null || typeof folder.parentId === "string")
        && (folder.kind === undefined || folder.kind === "box" || folder.kind === "director")
        && (folder.deletedAt == null || finite(folder.deletedAt)));
    const validThread = (thread: unknown) => object(thread) && typeof thread.id === "string"
        && typeof thread.title === "string" && finite(thread.createdAt) && (thread.deletedAt === null || finite(thread.deletedAt))
        && (thread.folderId === null || typeof thread.folderId === "string") && typeof thread.pinned === "boolean"
        && (thread.reasoningEffort == null || isReasoningEffort(thread.reasoningEffort))
        && typeof thread.unread === "boolean" && typeof thread.model === "string" && typeof thread.prompt === "string"
        && (thread.mode === undefined || thread.mode === "general" || thread.mode === "director")
        && (thread.credits == null || (object(thread.credits) && finite(thread.credits.dialogue) && finite(thread.credits.models)))
        && documentsValid(thread.documents) && mediaValid(thread.media) && imagesValid(thread.attachments) && messagesValid(thread.messages)
        && (thread.pendingRequest == null || (object(thread.pendingRequest)
            && typeof thread.pendingRequest.requestId === "string" && /^[a-zA-Z0-9_-]{16,80}$/.test(thread.pendingRequest.requestId)
            && (thread.pendingRequest.reasoningEffort === undefined || isReasoningEffort(thread.pendingRequest.reasoningEffort))
            && typeof thread.pendingRequest.modelId === "string" && messagesValid([thread.pendingRequest.message])
            && (thread.pendingRequest.startedAt===undefined||finite(thread.pendingRequest.startedAt))
            && (thread.pendingRequest.message as AssistantMessage).role === "user"));
    if (!validFolders || !saved.threads.every(validThread)
        || (saved.version !== 2 && !validThread(saved.newDraft))) throw new Error("历史记录不完整，原始记录已保留");
    const history = (saved.version === 2 ? { ...saved, version: 7, newDraft: newConversation() } : { ...saved, version: 7 }) as AssistantHistory;
    if (saved.modelPreferences !== undefined && (!object(saved.modelPreferences) || typeof saved.modelPreferences.lastModel !== 'string'
        || !object(saved.modelPreferences.efforts) || Array.isArray(saved.modelPreferences.efforts)
        || !Object.values(saved.modelPreferences.efforts).every(value => value === null || isReasoningEffort(value)))) throw new Error("历史记录中的模型偏好无法读取，原始记录已保留");
    if (history.modeDrafts && Object.entries(history.modeDrafts).some(([mode, draft]) => !["general", "director"].includes(mode) || !validThread(draft) || draft.messages.length !== 0)) throw new Error("草稿记录不完整，原始记录已保留");
    const folderIds = new Set(history.folders.map(folder => folder.id));
    const threadIds = new Set(history.threads.map(thread => thread.id));
    const drafts = [history.newDraft, ...Object.values(history.modeDrafts || {})];
    if (new Set(drafts.map(d => d.id)).size !== drafts.length || drafts.some(d => threadIds.has(d.id) || (d.folderId !== null && !folderIds.has(d.folderId)))) throw new Error("草稿关联异常，原始记录已保留");
    if (history.folders.some(f => f.parentId && (!folderIds.has(f.parentId) || folderAncestors(history, f.parentId).includes(f.id)))) throw new Error("对话箱关联异常，原始记录已保留");
    if (folderIds.size !== history.folders.length || threadIds.size !== history.threads.length
        || history.threads.some(thread => thread.folderId !== null && !folderIds.has(thread.folderId))
        || threadIds.has(history.newDraft.id) || history.newDraft.messages.length !== 0 || history.newDraft.deletedAt !== null
        || (history.newDraft.folderId !== null && !folderIds.has(history.newDraft.folderId))
        || (history.activeId !== null && !history.threads.some(thread => thread.id === history.activeId && thread.deletedAt === null))) {
        throw new Error("历史记录关联异常，原始记录已保留");
    }
    return { history, migrated: saved.version !== 7 };
}

export function pruneTrash(history: AssistantHistory, now = Date.now()): AssistantHistory {
    const threads = history.threads.filter(thread => thread.deletedAt === null || now - thread.deletedAt < TRASH_RETENTION);
    const expiredFolders = new Set(history.folders.filter(f => f.deletedAt != null && now - f.deletedAt >= TRASH_RETENTION).map(f => f.id));
    // Keep deleted parents while an unexpired child still requires its original path.
    for (const thread of threads) for (const id of folderAncestors(history, thread.folderId)) expiredFolders.delete(id);
    for (const folder of history.folders.filter(f => !expiredFolders.has(f.id))) for (const id of folderAncestors(history, folder.parentId || null)) expiredFolders.delete(id);
    const folders = history.folders.filter(f => !expiredFolders.has(f.id));
    return threads.length === history.threads.length && folders.length === history.folders.length ? history : { ...history, threads, folders };
}

export type HistoryAction =
    | { type: "add"; thread: Conversation }
    | { type: "model-select"; id: string; model: string; effort?: ReasoningEffort | null; supportedEfforts?: ReasoningEffort[] }
    | { type: "models-reconcile"; models: AssistantModelCapabilities[] }
    | { type: "new"; model: string; folderId: string | null; mode?: AssistantMode }
    | { type: "select"; id: string }
    | { type: "patch"; id: string; patch: Partial<Pick<Conversation, "title" | "titleState" | "reasoningEffort" | "model" | "prompt" | "attachments" | "messages" | "unread" | "pendingRequest" | "credits" | "documents" | "media" | "generation">> }
    | { type: "pin"; id: string }
    | { type: "trash"; id: string; now: number }
    | { type: "restore"; id: string; now: number }
    | { type: "folder-add"; folder: ConversationFolder }
    | { type: "folder-toggle"; id: string }
    | { type: "folder-delete" | "folder-restore"; id: string; now?: number }
    | { type: "move"; id: string; folderId: string | null }
    | { type: "reorder"; id: string; target: string; after: boolean };

export function updateHistory(history: AssistantHistory, action: HistoryAction): AssistantHistory {
    switch (action.type) {
        case "models-reconcile": {
            const models = new Map(action.models.map(model => [model.id, model]));
            let changed = false;
            const reconcile = (thread: Conversation) => {
                if (thread.pendingRequest || thread.deletedAt !== null || !thread.reasoningEffort || !models.has(thread.model)) return thread;
                const effort = resolveReasoningEffort(thread.reasoningEffort, models.get(thread.model)?.reasoningEfforts);
                if (effort === thread.reasoningEffort) return thread;
                changed = true;
                return { ...thread, reasoningEffort: effort };
            };
            const threads = history.threads.map(reconcile);
            const newDraft = reconcile(history.newDraft);
            const modeDrafts = Object.fromEntries(Object.entries(history.modeDrafts || {}).map(([mode, draft]) => [mode, reconcile(draft)]));
            let modelPreferences = history.modelPreferences;
            if (modelPreferences) {
                const efforts = { ...modelPreferences.efforts };
                for (const [id, effort] of Object.entries(efforts)) {
                    if (effort && models.has(id) && resolveReasoningEffort(effort, models.get(id)?.reasoningEfforts) !== effort) {
                        efforts[id] = null;
                        changed = true;
                    }
                }
                if (changed) modelPreferences = { ...modelPreferences, efforts };
            }
            return changed ? { ...history, threads, newDraft, ...(history.modeDrafts ? { modeDrafts } : {}), ...(modelPreferences ? { modelPreferences } : {}) } : history;
        }
        case "model-select": {
            const thread = currentConversation(history);
            if (!thread || thread.id !== action.id || thread.deletedAt !== null || thread.pendingRequest) return history;
            const efforts = { ...history.modelPreferences?.efforts };
            if (thread.model && !Object.hasOwn(efforts, thread.model)) efforts[thread.model] = thread.reasoningEffort ?? null;
            // Omitted means switch model; null explicitly remembers the provider default.
            const remembered = action.effort === undefined
                ? (action.model === thread.model ? thread.reasoningEffort ?? null : efforts[action.model] ?? null)
                : action.effort;
            const effort = action.supportedEfforts === undefined ? remembered : resolveReasoningEffort(remembered, action.supportedEfforts);
            if (history.modelPreferences?.lastModel === action.model && efforts[action.model] === effort && thread.model === action.model && thread.reasoningEffort === effort) return history;
            return { ...updateHistory(history, { type: 'patch', id: thread.id, patch: { model: action.model, reasoningEffort: effort } }),
                modelPreferences: { lastModel: action.model, efforts: { ...efforts, [action.model]: effort } } };
        }
        case "add": return { ...history, activeId: action.thread.id, threads: [action.thread, ...history.threads],
            newDraft: action.thread.id === history.newDraft.id ? newConversation(action.thread.model, action.thread.folderId, action.thread.mode) : history.newDraft };
        case "new": {
            let folders = history.folders;
            let folderId = action.folderId;
            if (folderId && !folders.some(f => f.id === folderId && f.deletedAt == null)) return history;
            const mode = action.mode || (folderAncestors(history, folderId).some(id => folders.find(f => f.id === id)?.kind === "director") ? "director" : "general");
            if (mode === "director" && !folderId) {
                let section = folders.find(f => f.kind === "director" && f.deletedAt == null);
                if (!section) { section = { id: crypto.randomUUID(), name: "导演执行", kind: "director", collapsed: false }; folders = [...folders, section]; }
                folderId = section.id;
            }
            const previousMode = history.newDraft.mode || "general";
            const drafts = { ...history.modeDrafts, [previousMode]: history.newDraft };
            const draft = drafts[mode] || newConversation(action.model, folderId, mode);
            delete drafts[mode];
            const latest = currentConversation(history);
            const model = history.modelPreferences?.lastModel || action.model || draft.model;
            const reasoningEffort = history.modelPreferences && Object.hasOwn(history.modelPreferences.efforts, model)
                ? history.modelPreferences.efforts[model] : (latest?.model === model ? latest.reasoningEffort : null) ?? null;
            const settings = draft.prompt || draft.attachments.length || draft.documents?.length
                ? { model: draft.model || model, reasoningEffort: draft.reasoningEffort }
                : { model, reasoningEffort };
            return { ...history, folders, activeId: null, modeDrafts: drafts, newDraft: { ...draft, mode, ...settings, folderId } };
        }
        case "select": return history.threads.some(t => t.id === action.id && t.deletedAt === null)
            ? { ...history, activeId: action.id, threads: history.threads.map(t => t.id === action.id ? { ...t, unread: false } : t) } : history;
        case "patch": return { ...history,
            modeDrafts: Object.fromEntries(Object.entries(history.modeDrafts || {}).map(([mode, draft]) => [mode, draft.id === action.id ? { ...draft, ...action.patch } : draft])),
            newDraft: history.newDraft.id === action.id ? { ...history.newDraft, ...action.patch } : history.newDraft,
            threads: history.threads.map(t => t.id === action.id && t.deletedAt === null ? { ...t, ...action.patch } : t) };
        case "pin": return { ...history, threads: history.threads.map(t => t.id === action.id && t.deletedAt === null ? { ...t, pinned: !t.pinned } : t) };
        case "trash": return { ...history, activeId: history.activeId === action.id ? history.threads.find(t => t.id !== action.id && t.deletedAt === null)?.id || null : history.activeId,
            threads: history.threads.map(t => t.id === action.id && t.deletedAt === null ? { ...t, deletedAt: action.now, pinned: false, unread: false } : t) };
        case "restore": {
            const thread = history.threads.find(t => t.id === action.id && t.deletedAt !== null && action.now - t.deletedAt < TRASH_RETENTION);
            return thread ? { ...history, activeId: thread.id, folders: history.folders.map(f => folderAncestors(history, thread.folderId).includes(f.id) ? { ...f, deletedAt: null, trashBatch: null } : f), threads: history.threads.map(t => t.id === thread.id ? { ...t, deletedAt: null, trashBatch: null } : t) } : history;
        }
        case "folder-add": return { ...history, folders: [...history.folders, action.folder] };
        case "folder-toggle": return { ...history, folders: history.folders.map(f => f.id === action.id ? { ...f, collapsed: !f.collapsed } : f) };
        case "folder-delete": {
            const folder = history.folders.find(f => f.id === action.id && f.deletedAt == null);
            if (!folder) return history;
            const now = action.now ?? Date.now(), batch = crypto.randomUUID();
            const ids = folderDescendants(history, action.id);
            const deleted = (t: Conversation) => t.deletedAt === null && t.folderId !== null && ids.has(t.folderId);
            const resetDraft = (t: Conversation) => t.folderId && ids.has(t.folderId) ? { ...t, folderId: null } : t;
            return { ...history, activeId: history.threads.some(t => t.id === history.activeId && deleted(t)) ? null : history.activeId,
                newDraft: resetDraft(history.newDraft), modeDrafts: Object.fromEntries(Object.entries(history.modeDrafts || {}).map(([k, d]) => [k, resetDraft(d)])),
                folders: history.folders.map(f => ids.has(f.id) && f.deletedAt == null ? { ...f, deletedAt: now, trashBatch: batch } : f),
                threads: history.threads.map(t => deleted(t) ? { ...t, deletedAt: now, trashBatch: batch, pinned: false, unread: false } : t) };
        }
        case "folder-restore": {
            const now = action.now ?? Date.now();
            const folder = history.folders.find(f => f.id === action.id && f.deletedAt != null && now - f.deletedAt < TRASH_RETENTION);
            if (!folder) return history;
            const ids = folderDescendants(history, action.id), ancestors = folderAncestors(history, action.id);
            const eligible = (v: { deletedAt?: number | null; trashBatch?: string | null }) => v.deletedAt != null && now - v.deletedAt < TRASH_RETENTION && v.trashBatch === folder.trashBatch;
            return { ...history,
                folders: history.folders.map(f => ancestors.includes(f.id) || (ids.has(f.id) && eligible(f)) ? { ...f, deletedAt: null, trashBatch: null } : f),
                threads: history.threads.map(t => t.folderId && ids.has(t.folderId) && eligible(t) ? { ...t, deletedAt: null, trashBatch: null } : t) };
        }
        case "move": return history.threads.some(t => t.id === action.id && (t.mode || "general") !== (folderAncestors(history, action.folderId).some(id => history.folders.find(f => f.id === id)?.kind === "director") ? "director" : "general")) ? history : action.folderId !== null && !history.folders.some(f => f.id === action.folderId && f.deletedAt == null) ? history
            : { ...history, threads: history.threads.map(t => t.id === action.id && t.deletedAt === null ? { ...t, folderId: action.folderId, pinned: false } : t) };
        case "reorder": {
            const moving = history.threads.find(t => t.id === action.id);
            const target = history.threads.find(t => t.id === action.target);
            if (!moving || !target || moving.id === target.id || moving.deletedAt !== null || target.deletedAt !== null
                || moving.pinned !== target.pinned || (!moving.pinned && moving.folderId !== target.folderId)) return history;
            const threads = history.threads.filter(t => t.id !== action.id);
            threads.splice(threads.findIndex(t => t.id === target.id) + Number(action.after), 0, moving);
            return { ...history, threads };
        }
    }
}

/** Only new requests adopt current capabilities. Recovery keeps its original payload and identity. */
export function prepareAssistantRequest(thread: Conversation, models: readonly AssistantModelCapabilities[]): PendingAssistantRequest {
    if (thread.pendingRequest) return thread.pendingRequest;
    const model = models.find(item => item.id === thread.model);
    if (!model || model.disabled) throw new Error('模型配置暂不可用，请重新选择模型');
    return {
        requestId: crypto.randomUUID(), modelId: thread.model,
        reasoningEffort: resolveReasoningEffort(thread.reasoningEffort, model.reasoningEfforts) ?? undefined,
        mode: thread.mode || 'general', message: prepareAssistantMessage(thread), startedAt: Date.now(),
    };
}

/** Retry the same visible question once; edited content is a new question. */
export function prepareAssistantMessage(thread: Conversation): AssistantMessage {
    const text = thread.prompt.trim() || (thread.media?.length ? '请分析这些音视频素材。' : thread.documents?.length ? "请理解这份剧本，并帮我确定接下来的制作范围。" : "请分析这些图片，并给出创作建议。");
    const last = thread.messages.at(-1);
    const same = last?.failure && last.text === text
        && JSON.stringify(last.media || []) === JSON.stringify(thread.media || [])
        && JSON.stringify(last.documents?.map(d => d.id) || []) === JSON.stringify(thread.documents?.map(d => d.id) || [])
        && (last.images?.length || 0) === thread.attachments.length
        && thread.attachments.every((image, index) => last.images?.[index].id === image.id && last.images[index].url === image.url);
    return { id: same ? last.id : crypto.randomUUID(), role: "user", text, images: thread.attachments, ...(thread.media?.length ? { media: thread.media } : {}), ...(thread.documents?.length ? { documents: thread.documents } : {}) };
}

export function folderAncestors(history: AssistantHistory, id: string | null): string[] {
    const ids: string[] = [];
    while (id && !ids.includes(id)) { ids.push(id); id = history.folders.find(f => f.id === id)?.parentId || null; }
    return ids;
}
export function folderDescendants(history: AssistantHistory, id: string): Set<string> {
    return new Set(history.folders.filter(f => folderAncestors(history, f.id).includes(id)).map(f => f.id));
}
