import axios from "axios";
import { platformRequestError, type PlatformChatMessage } from "./platform";
import {readAssistantStream,type AssistantResult} from './assistant-stream';
import {isAssistantExecution,type AssistantPublicEvent,type AssistantExecution} from '@/lib/assistant-execution';

type RequestOutcome = AssistantResult & {error?:string; status?: "processing" | "completed" | "failed" | "unknown"; result?: AssistantResult & { error?: string } };
export class AssistantRequestFailed extends Error {constructor(message:string,readonly execution?:AssistantExecution){super(message);}}
export class AssistantRequestMissing extends Error {}

export class AssistantCloudHttpError extends Error {
    constructor(message:string,readonly status:number){super(message);}
}

export async function requestAssistantCloud<T>(projectId:string,signal:AbortSignal,params:Record<string,string>,body?:unknown):Promise<T>{
    const response=await fetch(`/api/canvas-assistant/projects/${encodeURIComponent(projectId)}?${new URLSearchParams(params)}`,{
        method:body?'POST':'GET',credentials:'same-origin',headers:body?{'Content-Type':'application/json'}:undefined,
        body:body?JSON.stringify(body):undefined,
        // Accepted mutations may finish after the panel unmounts. Reads belong
        // to the current view and are cancelled when its scope closes.
        signal:body?undefined:signal,
    });
    const data: unknown = await response.json().catch(() => null);
    const fallback = response.status === 401 ? '登录已过期，请重新登录' : '暂时无法连接云端，请稍后重试';
    if (!response.ok) {
        const message = data && typeof data === 'object' && 'error' in data && typeof data.error === 'string' ? data.error : fallback;
        throw new AssistantCloudHttpError(message, response.status);
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new AssistantCloudHttpError('云端返回的数据暂时无法读取，请稍后重试', response.status);
    return data as T;
}

function readResult(data: RequestOutcome) {
    if (data.status === "failed") throw new AssistantRequestFailed(data.result?.error || data.error || "原请求未完成，本次未扣积分，可以重新发送",isAssistantExecution(data.result?.execution||data.execution)?data.result?.execution||data.execution:undefined);
    if (data.status === "unknown") throw new Error("原请求结果暂时无法确认。请稍后查询原回答或联系管理员，不要重复发送。");
    const result = data.status === "completed" ? data.result : data;
    if (result?.reply?.trim()) return {...result,execution:isAssistantExecution(result.execution)?result.execution:undefined};
    if (data.status !== "processing") throw new Error("暂时没有可取回的回答，请稍后查询原回答");
    return null;
}

function pause(signal: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
        signal.throwIfAborted();
        const abort = () => { clearTimeout(timer); reject(signal.reason); };
        const timer = setTimeout(() => { signal.removeEventListener("abort", abort); resolve(); }, 2000);
        signal.addEventListener("abort", abort, { once: true });
    });
}

// Recovery only queries the same request; a page reload never creates another model call.
export async function recoverCanvasAssistant(requestId: string, signal: AbortSignal) {
    const deadline = Date.now() + 10 * 60_000;
    while (true) {
        const response = await axios.get<RequestOutcome>("/api/chat", { params: { requestId }, signal }).catch((error: unknown) => {
            if (axios.isCancel(error) || signal.aborted) throw error;
            if (axios.isAxiosError(error) && error.response?.status === 404) throw new AssistantRequestMissing("服务器尚未收到原请求。可点击继续发送原请求，系统会保留同一请求编号，避免重复调用。");
            throw new Error("暂时无法查询原回答，请检查网络后再次查询");
        });
        const result = readResult(response.data);
        if (result) return result;
        if (Date.now() >= deadline) throw new Error("原回答仍在处理中，可以稍后再次查询");
        await pause(signal);
    }
}

export async function requestCanvasAssistant(requestId: string, modelId: string, messages: PlatformChatMessage[], signal: AbortSignal, assistantMode: "general" | "director" = "general",observe?:(event:AssistantPublicEvent)=>void, reasoningEffort?: import('@/lib/reasoning-effort').ReasoningEffort) {
    try {
        const response = await fetch('/api/chat',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({mode:'canvas-assistant',stream:true,assistantMode,requestId,modelId,messages,reasoningEffort}),signal});
        if(response.headers.get('content-type')?.includes('text/event-stream')) {
            const outcome=await readAssistantStream(response,signal,observe);
            if(outcome.status==='failed')throw new AssistantRequestFailed(outcome.error||'原请求未完成',outcome.execution);
            if(outcome.result)return readResult(outcome.result)??await recoverCanvasAssistant(requestId,signal);
            return recoverCanvasAssistant(requestId,signal);
        }
        const data=await response.json() as RequestOutcome;
        if(!response.ok&&[400,401,402,403].includes(response.status))throw new AssistantRequestFailed(platformRequestError(data,'请求未受理，请稍后再试',response.status).message);
        return readResult(data)??await recoverCanvasAssistant(requestId,signal);
    } catch (error) {
        if (axios.isCancel(error) || signal.aborted || error instanceof AssistantRequestFailed) throw error;
        if (axios.isAxiosError(error) && [400, 401, 402, 403].includes(error.response?.status || 0)) {
            throw new AssistantRequestFailed(platformRequestError(error.response?.data, "请求未受理，请稍后再试", error.response?.status).message);
        }
        // A disconnected POST may already have completed and charged. Read its outcome, never POST again.
        return recoverCanvasAssistant(requestId, signal);
    }
}
