import { canvasDatabaseName } from "#canvas-database-scope";
import type { ReasoningEffort } from '@/lib/reasoning-effort';
import { isDocumentFile, prepareAssistantDocument, type AssistantDocument } from "./assistant-documents";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePlatformModelDirectory } from '@/hooks/use-platform-model-directory';
import localforage from "localforage";
import { useUserStore } from "@/stores/use-user-store";
import { imageToDataUrl } from "@/services/image-storage";
import { readFileAsDataUrl } from "@/lib/image-utils";
import { inspectMediaBlob } from "@/services/media-file-validation";
import { AssistantRequestFailed, AssistantRequestMissing, recoverCanvasAssistant, requestCanvasAssistant } from "@/services/api/canvas-assistant";
import {applyAssistantProgress,type AssistantProgress} from '@/lib/assistant-execution';
import type { CanvasNodeData } from "@/types/canvas";
import { assistantRequestMessages, isAssistantContextMessage, normalizeAssistantSources, type AssistantImage, type AssistantMessage } from "./assistant-messages";
import { captureAssistantReferences, withAssistantReferences, type AssistantCanvasReference } from "./assistant-canvas-references";
import { useAssistantCanvasReferences } from "./use-assistant-canvas-references";
import { folderDescendants, type AssistantMode, currentConversation, prepareAssistantRequest, emptyHistory, pruneTrash, readHistory, supportedImage, updateHistory, type AssistantHistory, type Conversation, type HistoryAction } from "./assistant-conversations";
import { AssistantCloudSession, type AssistantCloudRun, type AssistantCloudBase } from './assistant-cloud-session';
import { updateGenerationTask } from '@/services/api/platform-assistant-agent';

const historyStore = localforage.createInstance({ name: canvasDatabaseName(), storeName: "canvas_assistant" });
// A canvas can unmount/remount before IndexedDB finishes. The next reader waits for its previous writer.
const pendingWrites = new Map<string, Promise<unknown>>();
const errorText = (error: unknown) => (error instanceof Error ? error.message : "图片对话暂时不可用");
type Running = { controller: AbortController } & ({ kind: "images" } | { kind: "reply"; preparing?: boolean; submitted:boolean; pending: AssistantMessage; progress:AssistantProgress });

/** One owner for account/canvas history, drafts and request lifetimes. Canvas and provider state stay outside. */
export function useCanvasAssistant(accountId: string, projectId: string, enabled: boolean, cloudProjectId?: string, readNodes: () => CanvasNodeData[] = () => [], beforeSend?: () => Promise<void>) {
    const legacyKey = JSON.stringify([accountId, projectId]);
    const key = cloudProjectId ? JSON.stringify([accountId, cloudProjectId, 'cloud-drafts']) : legacyKey;
    const [open, setOpen] = useState(false);
    const modelDirectory = usePlatformModelDirectory(open);
    const models = useMemo(() => modelDirectory.models.filter(item => item.type === 'text' || item.capabilities?.text)
        .map(item => ({ id: item.id, name: item.displayName || item.model || item.id, disabled: item.locked, reasoningEfforts: item.reasoningEfforts, assistantToolCalling: item.assistantToolCalling })), [modelDirectory.models]);
    const [activated, setActivated] = useState(false);
    useEffect(() => { if(open)setActivated(true); }, [open]);
    const cloud = useRef<AssistantCloudSession | null>(null);
    const [cloudRuns,setCloudRuns]=useState<AssistantCloudRun[]>([]);
    const cloudRunsRef=useRef(cloudRuns);
    const lastBilling=useRef({signature:'',pending:false});
    cloudRunsRef.current=cloudRuns;
    const [loadingThread,setLoadingThread]=useState(false);
    const syncing=useRef(false);
    const queuedFiles=useRef<File[]>([]);
    const [history, setHistory] = useState<AssistantHistory>(emptyHistory);
    const current = useRef(history);
    const [previewId, setPreviewId] = useState<string | null>(null);
    const [ready, setReady] = useState(false);
    const [storageError, setStorageError] = useState("");
    const [cloudReadError, setCloudReadError] = useState("");
    const [migrationError, setMigrationError] = useState("");
    const resumeMigration = useRef<() => void>(() => {});
    const [loadFailed, setLoadFailed] = useState(false);
    const [loadAttempt, setLoadAttempt] = useState(0);
    const [saving, setSaving] = useState(false);
    const [errors, setErrors] = useState<Record<string, string>>({});
    const [referenceErrors, setReferenceErrors] = useState<Record<string, { references: AssistantCanvasReference[]; message: string }>>({});
    const [running, setRunning] = useState<Record<string, Running>>({});
    const jobs = useRef(new Map<string, Running>());
    const submissions = useRef(new Map<string, { pause: boolean }>());
    const [submittingThreads, setSubmittingThreads] = useState<string[]>([]);
    const missingRequests = useRef(new Set<string>());
    const lifecycle = useRef<AbortController | null>(null);
    const save = useRef<(value: AssistantHistory, draftOnly?: boolean) => void>(() => {});
    const lastSaveError = useRef<Error | null>(null);
    const lastHistoryKey=useRef(key);
    const recovering = useRef(false);
    const active = previewId ? history.threads.find((t) => t.id === previewId) : currentConversation(history);
    const writable = enabled && ready && !!active && active.deletedAt === null && !previewId;
    const canvasReferences = useAssistantCanvasReferences(active?.id, ready, enabled && !loadFailed && !loadingThread && !previewId && (!ready || writable) && !active?.pendingRequest && !jobs.current.has(active?.id || ""));
    const selectCanvasNodes = useCallback((ids: string[], nodes: CanvasNodeData[], mode: "replace" | "toggle" = "replace") => {
        canvasReferences.update(captureAssistantReferences(ids, nodes), mode);
    }, [canvasReferences.update]);

    useEffect(() => {
        if(lastHistoryKey.current!==key){lastSaveError.current=null;lastHistoryKey.current=key;}
        const scope = new AbortController();
        lifecycle.current = scope;
        setReady(false);
        setLoadFailed(false);
        setRunning({});
        submissions.current.clear();
        setSubmittingThreads([]);
        setCloudRuns([]);
        setLoadingThread(false);
        setMigrationError("");
        if (!enabled || !activated) return () => scope.abort();
        const retryBase=cloud.current?.saveBase();
        cloud.current=cloudProjectId?new AssistantCloudSession(cloudProjectId,scope.signal):null;
        const remote=cloud.current;
        const migrationKey=legacyKey+':cloud-migrated:'+cloudProjectId;
        let migrationPending = false;
        let migrating = false;
        const migrate = () => {
            if (!remote || !migrationPending || migrating || scope.signal.aborted) return;
            migrating = true;
            void remote.migrateRemaining(id => {
                if (scope.signal.aborted) return;
                const thread = current.current.threads.find(item => item.id === id);
                // A legacy request is adopted by its original identity. Do not
                // clear a new message submitted while other threads migrate.
                if (thread?.pendingRequest && thread.pendingRequest.requestId === legacyPending.get(id)) {
                    const value = { ...current.current, threads: current.current.threads.map(item => item.id === id ? { ...item, pendingRequest: null } : item) };
                    current.current = value; setHistory(value); save.current(value);
                }
            }).then(async () => {
                if (scope.signal.aborted) return;
                await historyStore.setItem(migrationKey, true);
                migrationPending = false;
                setMigrationError("");
            }).catch(error => {
                if (!scope.signal.aborted) setMigrationError(`部分旧对话尚未同步，本机记录已保留：${errorText(error)}`);
            }).finally(() => { migrating = false; });
        };
        const legacyPending = new Map<string, string>();
        resumeMigration.current = migrate;
        // Serialize writes so a slow draft save cannot replace a later reply or delete.
        let timer: ReturnType<typeof setTimeout> | undefined;
        let latest: AssistantHistory | undefined;
        const flush = () => {
            clearTimeout(timer);
            const value = latest;
            latest = undefined;
            if (!value) return;
            const previous = pendingWrites.get(key);
            const persist = async () => {
                const cached=remote?{...value,threads:value.threads.map(thread=>({...thread,messages:[]})),cloudPending:true,cloudBase:remote.saveBase()}:value;
                await historyStore.setItem(key,cached);
                if(remote){await remote.save(value);await historyStore.setItem(key,{...cached,cloudPending:false});}
            };
            const write = (previous ? previous.then(persist) : persist())
                .then(() => {
                    lastSaveError.current = null;
                    if (!scope.signal.aborted) setStorageError("");
                })
                .catch((error) => {
                    lastSaveError.current = new Error("对话尚未保存，暂不能接管画布，请在原页面重试");
                    if (!scope.signal.aborted) setStorageError(remote ? errorText(error) : "本机保存失败，请先复制需要的内容；继续编辑会再次尝试保存");
                })
                .finally(() => {
                    if (pendingWrites.get(key) === write) {
                        pendingWrites.delete(key);
                        if (!scope.signal.aborted && !latest) setSaving(false);
                    }
                });
            pendingWrites.set(key, write);
        };
        const load = async () => {
            await pendingWrites.get(key);
            // A failed handover can reactivate this same component. Keep its unsaved content.
            const retryUnsaved = !!lastSaveError.current;
            const saved = retryUnsaved ? remote&&retryBase?{...current.current,cloudPending:true,cloudBase:retryBase}:current.current : await historyStore.getItem<unknown>(key);
            const loaded = readHistory(saved);
            if (scope.signal.aborted) return;
            if (loaded.migrated) await historyStore.setItem(key + ":backup-v" + (saved as { version: number }).version, saved);
            if (scope.signal.aborted) return;
            let value = remote ? loaded.history : pruneTrash(loaded.history);
            if(remote){
                await remote.load(value);
                const pending=saved as {cloudPending?:boolean;cloudBase?:AssistantCloudBase}|null;
                if(pending?.cloudPending&&pending.cloudBase){remote.restoreBase(pending.cloudBase);await remote.save(value);await historyStore.setItem(key,{...value,threads:value.threads.map(thread=>({...thread,messages:[]})),cloudPending:false});}
                if(!await historyStore.getItem(migrationKey)){
                    await pendingWrites.get(legacyKey);
                    const legacy=readHistory(await historyStore.getItem(legacyKey)).history;
                    if(saved===null)value=legacy;
                    for (const thread of legacy.threads) if(thread.pendingRequest) legacyPending.set(thread.id, thread.pendingRequest.requestId);
                    await remote.prepareMigration(legacy);
                    migrationPending = true;
                }
                value=await remote.load(value);
                if (value.activeId) {
                    value=await remote.openThread(value,value.activeId);
                    const runs=await remote.runs(value.activeId!);
                    if(scope.signal.aborted)return;
                    setCloudRuns(runs);
                }
            }
            if(scope.signal.aborted)return;
            current.current = value;
            setHistory(value);
            setReady(true);
            setCloudReadError("");
            setStorageError("");
            save.current = (next, draftOnly) => {
                setSaving(true);
                latest = next;
                clearTimeout(timer);
                if (draftOnly) timer = setTimeout(flush, 180);
                else flush();
            };
            if (retryUnsaved || saved === null || loaded.migrated || value !== loaded.history) save.current(value);
            migrate();
        };
        // The canvas already admits only one editable page; do not introduce a second ownership lock here.
        void load().catch((failure) => {
            if (!scope.signal.aborted) {
                setLoadFailed(true);
                setStorageError(errorText(failure));
            }
        });
        const prune = () => {
            if(remote)return;
            const value = pruneTrash(current.current);
            if (value !== current.current) {
                current.current = value;
                setHistory(value);
                save.current(value);
                setPreviewId((id) => (value.threads.some((t) => t.id === id) ? id : null));
            }
        };
        const interval = setInterval(prune, 60_000);
        const migrationRetry = setInterval(migrate, 30_000);
        window.addEventListener('online', migrate);
        const onVisibilityChange = () => {
            if (document.hidden) flush();
        };
        document.addEventListener("visibilitychange", onVisibilityChange);
        window.addEventListener("pagehide", flush);
        window.addEventListener("focus", prune);
        return () => {
            scope.abort();
            flush();
            save.current = () => {};
            for (const job of jobs.current.values()) job.controller.abort();
            jobs.current.clear();
            missingRequests.current.clear();
            clearInterval(interval);
            clearInterval(migrationRetry);
            window.removeEventListener('online', migrate);
            resumeMigration.current = () => {};
            document.removeEventListener("visibilitychange", onVisibilityChange);
            window.removeEventListener("pagehide", flush);
            window.removeEventListener("focus", prune);
        };
    }, [key, legacyKey, cloudProjectId, loadAttempt, enabled, activated]);

    const refreshCloud=useCallback(async(earlier=false)=>{
        const remote=cloud.current,scope=lifecycle.current;
        if(!remote||!ready||saving||lastSaveError.current||!scope||scope.signal.aborted||syncing.current||pendingWrites.has(key))return;
        syncing.current=true;
        const before=current.current;
        const selected=previewId||current.current.activeId;
        try{
            const value=earlier&&selected?await remote.openThread(current.current,selected,true):await remote.refresh(current.current,selected||undefined);
            const runs=selected?await remote.runs(selected):[];
            if(scope.signal.aborted||current.current!==before)return;
            const costState=selected?remote.billing.get(selected):null;
            const signature=JSON.stringify([accountId,selected,costState]);
            const pending=Boolean(costState?.pendingBilling.count);
            const billingChanged=signature!==lastBilling.current.signature&&Boolean(costState?.billing||pending||lastBilling.current.pending);
            lastBilling.current={signature,pending};
            if((billingChanged||(cloudRunsRef.current.some(run=>run.status==='running')&&!runs.some(run=>run.status==='running')))&&useUserStore.getState().user?.id===accountId)void useUserStore.getState().hydrateSession({fresh:true});
            remote.accept(value);
            current.current=value;setHistory(value);setCloudRuns(runs);setCloudReadError("");
        }catch(error){if(!scope.signal.aborted)setCloudReadError(errorText(error));}
        finally{syncing.current=false;}
    },[key,ready,previewId,saving,accountId]);
    useEffect(()=>{
        if(!cloudProjectId||!open||!ready)return;
        void refreshCloud();
        const timer=setInterval(()=>{if(!document.hidden)void refreshCloud();},1500);
        return()=>clearInterval(timer);
    },[cloudProjectId,open,ready,refreshCloud]);

    const recoverHistory = async () => {
        if (!enabled || !loadFailed || recovering.current) return;
        recovering.current = true;
        const scope = lifecycle.current!;
        try {
            // An explicit recovery action keeps the exact unreadable record before replacing it.
            await pendingWrites.get(key);
            const saved = await historyStore.getItem(key);
            if (scope.signal.aborted) return;
            if (saved !== null) await historyStore.setItem(`${key}:recovery:${Date.now()}`, saved);
            if(cloudProjectId){
                await pendingWrites.get(legacyKey);
                const legacy=await historyStore.getItem(legacyKey);
                if(legacy!==null)await historyStore.setItem(`${legacyKey}:recovery:${Date.now()}`,legacy);
                await historyStore.setItem(legacyKey+':cloud-migrated:'+cloudProjectId,true);
            }
            if (scope.signal.aborted) return;
            await historyStore.setItem(key, emptyHistory());
            if (!scope.signal.aborted) setLoadAttempt((value) => value + 1);
        } catch {
            if (!scope.signal.aborted) setStorageError("无法备份原记录，请重试读取；原记录未删除");
        } finally {
            recovering.current = false;
        }
    };

    const readCloudDirectory = async () => {
        const remote=cloud.current,scope=lifecycle.current;
        if(!remote||!scope||recovering.current)return;
        recovering.current=true;
        try{
            await pendingWrites.get(key);
            const saved=await historyStore.getItem(key);
            if(saved!==null)await historyStore.setItem(`${key}:recovery:${Date.now()}`,saved);
            const value=await remote.load(ready?current.current:readHistory(saved).history);
            if(scope.signal.aborted)return;
            // Explicitly choosing cloud metadata keeps this device's text and
            // attachments; the complete conflicting edit remains in its backup.
            await historyStore.setItem(key,{...value,threads:value.threads.map(thread=>({...thread,messages:[]})),cloudPending:false});
            lastSaveError.current=null;
            current.current=value;
            setLoadAttempt(value=>value+1);
        }catch(error){if(!scope.signal.aborted)setStorageError(errorText(error));}
        finally{recovering.current=false;}
    };

    const dispatch = useCallback(
        (action: HistoryAction) => {
            if (!enabled || !ready) return;
            const next = updateHistory(current.current, action);
            if (next === current.current) return;
            current.current = next;
            setHistory(next);
            save.current(next, action.type === "patch" && Object.keys(action.patch).length === 1 && "prompt" in action.patch);
        },
        [enabled, ready],
    );
    const setModel = useCallback(
        (model: string, reasoningEffort?: ReasoningEffort | null) => {
            const thread = currentConversation(current.current);
            const selected = models.find(item => item.id === model);
            if (ready && !previewId && selected && thread && !thread.pendingRequest && jobs.current.get(thread.id)?.kind !== "reply") dispatch({ type: "model-select", id: thread.id, model, effort: reasoningEffort, supportedEfforts: selected.reasoningEfforts || [] });
        },
        [ready, previewId, dispatch, models],
    );
    useEffect(() => {
        if (modelDirectory.status === 'ready') dispatch({ type: 'models-reconcile', models });
    }, [modelDirectory.status, models, history, dispatch]);
    const patch = (id: string, value: Extract<HistoryAction, { type: "patch" }>["patch"]) => dispatch({ type: "patch", id, patch: value });
    const setError = (id: string, value: string) => setErrors((old) => ({ ...old, [id]: value }));
    const refreshJobs = () => setRunning(Object.fromEntries(jobs.current));
    const newChat = (folderId: string | null = null, mode?: AssistantMode) => {
        dispatch({ type: "new", model: active?.model || "", folderId, mode });
        setPreviewId(null);
        setCloudRuns([]);
        setLoadingThread(false);
        return current.current.newDraft;
    };
    const select = (id: string) => {
        dispatch({ type: "select", id });
        setPreviewId(null);
        setCloudRuns([]);
        if(cloud.current){setLoadingThread(true);void Promise.resolve(pendingWrites.get(key)).then(async()=>{
            const scope=lifecycle.current;const remote=cloud.current;if(!scope||!remote)return;
            const before=current.current;
            try{const value=await remote.openThread(before,id);if(!scope.signal.aborted&&current.current===before&&current.current.activeId===id){remote.accept(value);current.current=value;setHistory(value);const runs=await remote.runs(id);if(!scope.signal.aborted&&current.current.activeId===id)setCloudRuns(runs);}}
            catch(error){if(!scope.signal.aborted&&current.current.activeId===id)setStorageError(errorText(error));}
            finally{if(!scope.signal.aborted&&current.current.activeId===id)setLoadingThread(false);}
        });}
    };
    const stopJob = (id: string) => {
        jobs.current.get(id)?.controller.abort();
        jobs.current.delete(id);
        refreshJobs();
    };
    const trash = (id: string) => {
        stopJob(id);
        dispatch({ type: "trash", id, now: Date.now() });
        if(active?.id===id)setCloudRuns([]);
        if (previewId === id) setPreviewId(null);
    };
    const restore = (id: string) => {
        dispatch({ type: "restore", id, now: Date.now() });
        setPreviewId(null);
    };

    const addImages = async (read: (signal: AbortSignal) => Promise<AssistantImage[] | { images: AssistantImage[]; documents: AssistantDocument[] }>) => {
        setOpen(true);
        if (!enabled || !ready) {
            setStorageError("对话记录尚未就绪，请稍后重新加入图片");
            return;
        }
        const thread = writable ? active! : newChat();
        if (jobs.current.has(thread.id) || thread.pendingRequest) {
            setError(thread.id, "当前对话正在处理，请完成或停止后再加入图片");
            return;
        }
        const job: Running = { kind: "images", controller: new AbortController() };
        jobs.current.set(thread.id, job);
        refreshJobs();
        setError(thread.id, "");
        const scope = lifecycle.current!;
        try {
            const prepared = await read(job.controller.signal);
            const images = Array.isArray(prepared) ? prepared : prepared.images;
            const documents = Array.isArray(prepared) ? [] : prepared.documents;
            if (images.some((image) => !supportedImage.test(image.url))) throw new Error("目前支持 PNG、JPEG、WebP 和 GIF 图片，请转换格式后再添加");
            if (scope.signal.aborted || job.controller.signal.aborted) return;
            const target = current.current.newDraft.id === thread.id ? current.current.newDraft : current.current.threads.find((t) => t.id === thread.id && t.deletedAt === null) || Object.values(current.current.modeDrafts || {}).find(t => t.id === thread.id);
            if (!target) return;
            const attachments = [...target.attachments];
            for (const image of images) if (!attachments.some((item) => item.url === image.url)) attachments.push(image);
            patch(thread.id, { attachments, ...(documents.length ? { documents: [...(target.documents || []), ...documents] } : {}) });
        } catch (failure) {
            if (!scope.signal.aborted && !job.controller.signal.aborted) setError(thread.id, errorText(failure));
        } finally {
            if (!scope.signal.aborted && jobs.current.get(thread.id) === job) {
                jobs.current.delete(thread.id);
                refreshJobs();
            }
        }
    };
    const addFiles = (files: File[]) => {
        if(!ready){setOpen(true);queuedFiles.current.push(...files);return;}
        if (!writable || active.pendingRequest || jobs.current.has(active.id)) return;
        const audioFiles = files.filter(file => file.type.startsWith("audio/") || /\.(mp3|wav|m4a|aac|ogg|flac)$/i.test(file.name));
        canvasReferences.update(audioFiles.map(file => ({ id: `upload:${crypto.randomUUID()}`, nodeId: "", kind: "audio", label: file.name, title: file.name, active: true, file })), "toggle");
        files = files.filter(file => !audioFiles.includes(file));
        if (!files.length) return;
        void addImages(async (signal) => {
            const images: AssistantImage[] = [];
            const documents: AssistantDocument[] = [];
            for (const file of files) {
                if (isDocumentFile(file)) { documents.push(await prepareAssistantDocument(file, signal)); continue; }
                await inspectMediaBlob(file, "image", { signal });
                images.push({ id: crypto.randomUUID(), name: file.name, url: await readFileAsDataUrl(file, { signal }) });
            }
            return { images, documents };
        });
    };
    useEffect(()=>{
        if(!ready)return;
        const files=queuedFiles.current.splice(0);
        if(files.length)addFiles(files);
    },[ready]);
    const runReply = useCallback(async (thread: Conversation, submit: boolean) => {
        const request = thread.pendingRequest;
        if (!request || jobs.current.has(thread.id) || thread.deletedAt !== null) return;
        let userMessage = request.message;
        missingRequests.current.delete(request.requestId);
        let messages = [...thread.messages.filter(message => message.id !== userMessage.id), userMessage];
        const job: Running = { kind: "reply", controller: new AbortController(), submitted:!submit,pending: userMessage,progress:{startedAt:request.startedAt||Date.now(),phase:submit?'accepted':'recovering',text:'',steps:[]} };
        jobs.current.set(thread.id, job);
        refreshJobs();
        setError(thread.id, "");
        const scope = lifecycle.current!;
        try {
            if (submit) {
                // Persist the identity before any paid call; a reload can then locate the same result.
                await pendingWrites.get(key);
                if (lastSaveError.current) {
                    dispatch({ type: "patch", id: thread.id, patch: { pendingRequest: null, prompt: thread.prompt || userMessage.text, documents: userMessage.documents || [], attachments: userMessage.images || [] } });
                    throw new Error("本机保存失败，尚未发送请求，请恢复保存后重试");
                }
            }
            if (scope.signal.aborted || job.controller.signal.aborted) return;
            if (submit && messages.some(message => isAssistantContextMessage(message) && message.images?.some(image => image.source))) {
                job.preparing = true;
                refreshJobs();
                try {
                    const prepared: AssistantMessage[] = [];
                    for (const message of messages) {
                        const images: AssistantImage[] = [];
                        for (const image of message.images || []) {
                            if (!image.source || !isAssistantContextMessage(message)) { images.push(image); continue; }
                            const url = await imageToDataUrl(image.source, { signal: job.controller.signal });
                            if (!supportedImage.test(url)) throw new Error("图片格式暂不支持");
                            images.push({ id: image.id, name: image.name, url });
                        }
                        prepared.push(message.images ? { ...message, images } : message);
                    }
                    if (scope.signal.aborted || job.controller.signal.aborted) return;
                    messages = prepared;
                    userMessage = messages[messages.length - 1];
                    // Freeze the original bytes before POST so recovery cannot pick a newer node image.
                    dispatch({ type: "patch", id: thread.id, patch: {
                        messages: messages.slice(0, -1), pendingRequest: { ...request, message: userMessage },
                    } });
                    await pendingWrites.get(key);
                    if (lastSaveError.current) throw new Error("本机保存失败");
                } catch (failure) {
                    if (job.controller.signal.aborted || scope.signal.aborted) return;
                    throw new AssistantRequestFailed("原图准备失败，尚未发送给模型。请检查图片是否仍可读取后重试。");
                } finally {
                    job.preparing = false;
                    if (!scope.signal.aborted && jobs.current.get(thread.id) === job) refreshJobs();
                }
            }
            if (scope.signal.aborted || job.controller.signal.aborted) return;
            if(submit)job.submitted=true;
            const result = submit
                ? await requestCanvasAssistant(request.requestId, request.modelId, assistantRequestMessages(messages), job.controller.signal, thread.mode || "general",event=>{
                    if(scope.signal.aborted||job.controller.signal.aborted||jobs.current.get(thread.id)!==job)return;
                    job.progress=applyAssistantProgress(job.progress,event);refreshJobs();
                }, request.reasoningEffort)
                : await recoverCanvasAssistant(request.requestId, job.controller.signal);
            if (scope.signal.aborted || job.controller.signal.aborted) return;
            const sources = normalizeAssistantSources(result.searchSources);
            dispatch({ type: "patch", id: thread.id, patch: {
                messages: [...messages, { id: request.requestId, role: "assistant", text: result.reply!, ...(typeof result.creditsUsed === 'number' ? { credits: { dialogue: result.creditsUsed, models: 0 } } : {}), ...(sources.length ? { sources } : {}),...(result.execution?{execution:result.execution}:{}) }],
                pendingRequest: null,
                prompt: "",
                attachments: [], documents: [],
                credits: typeof result.creditsUsed === "number" ? { dialogue: result.creditsUsed, models: 0 } : null,
                unread: current.current.activeId !== thread.id,
                ...(current.current.threads.find((t) => t.id === thread.id)?.title === "新对话" ? { title: userMessage.text.slice(0, 24) } : {}),
            } });
            if (useUserStore.getState().user?.id === accountId) void useUserStore.getState().hydrateSession({ fresh: true });
        } catch (failure) {
            if (!scope.signal.aborted && !job.controller.signal.aborted) {
                if (failure instanceof AssistantRequestFailed) {
                    dispatch({ type: "patch", id: thread.id, patch: {
                        pendingRequest: null,
                        credits: { dialogue: 0, models: 0 },
                        prompt: job.submitted?'':userMessage.text, documents:job.submitted?[]:userMessage.documents||[],attachments:job.submitted?[]:userMessage.images||[],
                        messages: [...thread.messages.filter(message => message.id !== userMessage.id), { ...userMessage, failure: errorText(failure),...(failure.execution?{execution:failure.execution}:{}) }],
                    } });
                }
                if (failure instanceof AssistantRequestMissing) missingRequests.current.add(request.requestId);
                setError(thread.id, failure instanceof AssistantRequestFailed ? "" : errorText(failure));
            }
        } finally {
            if (!scope.signal.aborted && jobs.current.get(thread.id) === job) {
                jobs.current.delete(thread.id);
                refreshJobs();
            }
        }
    }, [accountId, dispatch, key]);
    useEffect(() => {
        if (!enabled || !ready || cloudProjectId) return;
        for (const thread of current.current.threads) if (thread.pendingRequest && thread.deletedAt === null) void runReply(thread, false);
    }, [enabled, ready, runReply, cloudProjectId]);
    const send = async () => {
        let thread = currentConversation(current.current);
        if (!writable || !thread || jobs.current.has(thread.id) || submissions.current.has(thread.id)) return;
        const modelId = thread.model;
        if (!thread.pendingRequest && (modelDirectory.status !== 'ready' || !models.some(model => model.id === modelId && !model.disabled))) {
            setError(thread.id, '模型配置暂不可用，请稍后重新选择模型');
            return;
        }
        if (!cloud.current && !thread.pendingRequest && thread.mode === "director" && !thread.folderId) {
            dispatch({ type: "new", model: thread.model, folderId: null, mode: "director" });
            thread = currentConversation(current.current)!;
        }
        const submittedReferences = canvasReferences.read(thread.id);
        const referenceThreadId = thread.id;
        if (!thread.pendingRequest) {
            try { thread = withAssistantReferences(thread, submittedReferences, readNodes(), cloudProjectId); }
            catch (error) { setReferenceErrors(previous => ({ ...previous, [referenceThreadId]: { references: submittedReferences, message: errorText(error) } })); return; }
            setReferenceErrors(previous => { const next = { ...previous }; delete next[referenceThreadId]; return next; });
        }
        if(cloud.current){
            const remote=cloud.current,scope=lifecycle.current!;
            if(!thread.model||(!thread.pendingRequest&&!thread.prompt.trim()&&!thread.attachments.length&&!thread.documents?.length&&!thread.media?.length))return;
            if(thread.documents?.some(d=>d.status!=='ready')){setError(thread.id,'请先重试或移除准备失败的文档');return;}
            const pending=prepareAssistantRequest(thread, models);
            // The pending message owns the submitted content immediately, including
            // while saving the canvas or preparing attachments. Keep its identity
            // on failures so recovery cannot submit a second paid request.
            const next={...thread,reasoningEffort:pending.reasoningEffort??null,pendingRequest:pending,prompt:'',attachments:[],documents:[],media:[],...(current.current.newDraft.id===thread.id ? {title:pending.message.text.slice(0,24)||'素材创作'} : {})};
            const submission={pause:false};
            submissions.current.set(thread.id,submission);
            setSubmittingThreads([...submissions.current.keys()]);
            if(current.current.newDraft.id===thread.id)dispatch({type:'add',thread:next});
            else patch(thread.id,{reasoningEffort:next.reasoningEffort,pendingRequest:pending,prompt:'',attachments:[],documents:[]});
            canvasReferences.clear(referenceThreadId, submittedReferences);
            try{
                await pendingWrites.get(key);if(lastSaveError.current)throw lastSaveError.current;
                if(scope.signal.aborted)return;
                await beforeSend?.();
                if(scope.signal.aborted)return;
                await remote.send({...next,model:pending.modelId,reasoningEffort:pending.reasoningEffort,mode:pending.mode||next.mode},pending.message,pending.requestId);
                if(scope.signal.aborted)return;
                if(submission.pause)await updateGenerationTask(`/api/canvas-assistant/projects/${encodeURIComponent(cloudProjectId!)}/generation`,{action:'pause',taskId:pending.requestId});
                if(current.current.activeId===thread.id)setCloudRuns(runs=>runs.some(run=>run.id===pending.requestId)?runs:[...runs,{id:pending.requestId,status:'queued',text:pending.message.text,created_at:new Date(pending.startedAt ?? Date.now()).toISOString()}]);
                const savedThread=current.current.threads.find(item=>item.id===thread.id)||thread;
                patch(thread.id,{messages:[...savedThread.messages.filter(item=>item.id!==pending.message.id),pending.message],pendingRequest:null});
                await pendingWrites.get(key);await refreshCloud();
            }catch(error){if(!scope.signal.aborted)setError(thread.id,errorText(error));}
            finally{if(submissions.current.get(thread.id)===submission)submissions.current.delete(thread.id);if(!scope.signal.aborted)setSubmittingThreads([...submissions.current.keys()]);}
            return;
        }
        if (thread.pendingRequest) return runReply(thread, missingRequests.current.has(thread.pendingRequest.requestId));
        if (!thread.model || (!thread.prompt.trim() && !thread.attachments.length && !thread.documents?.length)) return;
        if (thread.documents?.some(d => d.status !== "ready")) { setError(thread.id, "请先重试或移除准备失败的文档"); return; }
        const pendingRequest = prepareAssistantRequest(thread, models);
        const message = pendingRequest.message;
        const next = { ...thread, reasoningEffort: pendingRequest.reasoningEffort ?? null, credits: null, prompt: "", attachments: [], documents: [], pendingRequest };
        if (current.current.newDraft.id === thread.id) dispatch({ type: "add", thread: { ...next, createdAt: Date.now(), title: message.text.slice(0, 24) } });
        else patch(thread.id, { reasoningEffort: next.reasoningEffort, credits: null, pendingRequest: next.pendingRequest, prompt: "", attachments: [], documents: [] });
        canvasReferences.clear(referenceThreadId, submittedReferences);
        await runReply(next, true);
    };
    const stop = () => {
        if (!active || !jobs.current.has(active.id)) return;
        const job = jobs.current.get(active.id);
        const preparing = job?.kind === "reply" && job.preparing;
        if (preparing && active.pendingRequest) missingRequests.current.add(active.pendingRequest.requestId);
        stopJob(active.id);
        setError(active.id, preparing ? "已停止准备图片，尚未发送给模型。可点击继续发送原请求。" : "已停止等待，原请求仍可能产生用量。点击查询原回答可继续取回结果。");
    };
    const activeJob = active ? running[active.id] : undefined;
    const cloudRun=cloudRuns.find(run=>run.status==='running')||cloudRuns.find(run=>run.status==='queued');
    const questionRun=cloudRuns.find(run=>run.status==='waiting');
    const pending = active?.pendingRequest?.message;
    return {
        open,
        models,
        modelDirectory,
        cloudProjectId,
        setGeneration: (generation: import('@/services/api/platform-assistant-agent').GenerationPreferences) => { if(writable&&!active.pendingRequest)patch(active.id,{generation}); },
        cloudSynced:!!cloudProjectId,
        readCloudDirectory,
        cloudRuns,
        billing:active?cloud.current?.billing.get(active.id):undefined,
        questionRun,
        skipQuestion: async () => {
            if (!writable || !active || !cloud.current || !questionRun) return;
            const threadId = active.id, runId = questionRun.id;
            try { await cloud.current.changeRun(threadId, runId, 'skip-question'); setError(threadId, ''); await refreshCloud(); }
            catch (error) { setError(threadId, errorText(error)); }
        },
        loadingThread,
        hasEarlier:!!active&&!!cloud.current?.hasEarlier(active.id),
        loadEarlier:()=>refreshCloud(true),
        changeQueuedRun:async(id:string,action:'cancel'|'steer')=>{if(!active||!cloud.current)return;try{await cloud.current.changeRun(active.id,id,action);await refreshCloud();}catch(error){setError(active.id,errorText(error));}},
        answerQuestion:async(answer:string|string[])=>{
            if(!active||!cloud.current||!questionRun)return;
            const id=crypto.randomUUID();
            try{await cloud.current.send(active,{id:crypto.randomUUID(),role:'user',text:Array.isArray(answer)?answer.join('、'):answer},id,questionRun.id,answer);await refreshCloud();}catch(error){setError(active.id,errorText(error));}
        },
        mediaScope: `${accountId}:${projectId}`,
        preparingOriginals: activeJob?.kind === "reply" && !!activeJob.preparing,
        setOpen,
        history,
        active,
        previewId,
        setPreviewId: (id:string|null)=>{setPreviewId(id);setCloudRuns([]);},
        ready,
        dispatch,
        select,
        trash,
        restore,
        trashFolder: (id: string) => { const ids = folderDescendants(current.current, id); for (const t of current.current.threads) if (t.folderId && ids.has(t.folderId)) stopJob(t.id); dispatch({ type: "folder-delete", id }); setPreviewId(null); },
        running,
        saving,
        storageError,
        cloudReadError,
        retryCloudRead: () => void refreshCloud(),
        loadFailed,
        canRecoverHistory:!cloudProjectId||/历史记录|对话箱|草稿记录/.test(storageError),
        recoverHistory,
        retryLoad: () => setLoadAttempt((value) => value + 1),
        migrationError,
        retryMigration: () => resumeMigration.current(),
        flushDraft: () => {
            if (ready) save.current(current.current);
        },
        prepareHandover: async () => {
            for (const job of jobs.current.values()) job.controller.abort();
            jobs.current.clear();
            refreshJobs();
            if (ready) save.current(current.current);
            await pendingWrites.get(key);
            if (lastSaveError.current) throw lastSaveError.current;
        },
        newChat,
        selectCanvasNodes,
        canvasReferences: canvasReferences.references,
        removeCanvasReference: canvasReferences.remove,
        clearUploads: () => {
            if (!writable || active.pendingRequest || jobs.current.has(active.id)) return;
            canvasReferences.clear(active.id);
            if (active.attachments.length || active.documents?.length) patch(active.id, { attachments: [], documents: [] });
        },
        addFiles,
        send,
        editFailed: (message:AssistantMessage) => {if(writable&&!active.pendingRequest&&message.failure)patch(active.id,{prompt:message.text,attachments:message.images||[],documents:message.documents||[]});},
        retryFailed: async(message:AssistantMessage) => {if(!writable||active.pendingRequest||!message.failure)return;patch(active.id,{prompt:message.text,attachments:message.images||[],documents:message.documents||[]});await send();},
        stop,
        submitting: !!active && submittingThreads.includes(active.id),
        pauseSubmission: () => { const submission=active&&submissions.current.get(active.id);if(submission)submission.pause=true; },
        prompt: active?.prompt || "",
        model: active?.model || "",
        rememberedEfforts: history.modelPreferences?.efforts,
        attachments: active?.attachments || [],
        documents: active?.documents || [],
        removeDocument: (id: string) => { if (writable && !active.pendingRequest) patch(active.id, { documents: active.documents?.filter(d => d.id !== id) }); },
        retryDocument: async (id: string) => {
            if (!writable || active.pendingRequest || jobs.current.has(active.id)) return;
            const doc = active.documents?.find(d => d.id === id); if (!doc || !(doc.original instanceof Blob)) return;
            const job: Running = { kind: "images", controller: new AbortController() }; jobs.current.set(active.id, job); refreshJobs();
            try { const next = await prepareAssistantDocument(new File([doc.original], doc.name), job.controller.signal); const target = current.current.newDraft.id === active.id ? current.current.newDraft : current.current.threads.find(t => t.id === active.id && t.deletedAt === null) || Object.values(current.current.modeDrafts || {}).find(t => t.id === active.id); if (!job.controller.signal.aborted && target) patch(active.id, { documents: target.documents?.map(d => d.id === id ? { ...next, id } : d) }); }
            finally { jobs.current.delete(active.id); refreshJobs(); }
        },
        messages: pending && active ? [...active.messages.filter(message => message.id !== pending.id), pending] : active?.messages || [],
        busy: activeJob?.kind === "reply" || !!cloudRun,
        activeCloudRunId: cloudRun?.id,
        progress: cloudRun?.progress || (activeJob?.kind==='reply'?activeJob.progress:undefined),
        awaitingReply: !!active?.pendingRequest,
        resumeLabel: active?.pendingRequest && missingRequests.current.has(active.pendingRequest.requestId) ? "继续发送原请求" : "查询原回答",
        preparingImages: activeJob?.kind === "images",
        readOnly: !writable,
        error: storageError || cloudReadError || (active && referenceErrors[active.id]?.references === canvasReferences.references && referenceErrors[active.id]?.message) || (active && errors[active.id]) || "",
        setPrompt: (prompt: string) => {
            if (writable && !active.pendingRequest && (cloudProjectId || jobs.current.get(active.id)?.kind !== "reply")) patch(active.id, { prompt });
        },
        setModel,
        removeAttachment: (id: string) => {
            if (writable && !active.pendingRequest && jobs.current.get(active.id)?.kind !== "reply") patch(active.id, { attachments: active.attachments.filter((item) => item.id !== id) });
        },
    };
}

export type CanvasAssistantController = ReturnType<typeof useCanvasAssistant>;
