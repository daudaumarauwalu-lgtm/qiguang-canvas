import axios from "axios";
import type { CustomModelTemplate, ModelCapability, ModelChannel } from "@/lib/channel-config-manifest";
import { buildChannelRequestHeaders, withLocalProxy } from "@/stores/use-config-store";

export type TemplateVariables = {
    prompt: string;
    model: string;
    apiKey: string;
    baseUrl: string;
    size: string;
    ratio: string;
    aspectRatio: string;
    quality: string;
    count: number;
    seconds: number;
    resolution: string;
    videoMode: string;
    generateAudio: boolean;
    audio: boolean;
    enableAudio: boolean;
    withAudio: boolean;
    sound: "on" | "off";
    soundOnOff: "on" | "off";
    watermark: boolean;
    images: string[];
    firstImage: string;
    secondImage: string;
    firstImageBase64: string;
    messages: unknown[];
    systemPrompt: string;
};

export type CustomTemplateExecutionResult = {
    urls: string[];
    base64List: string[];
    text: string;
    taskId?: string;
};

/** Resolve `a.b[0].c` or `data[].url` paths against an arbitrary JSON payload. */
export function extractValuesByPath(payload: unknown, pathExpr: string): unknown[] {
    if (!pathExpr || payload === null || payload === undefined) return [];
    const tokens: Array<{ key: string; index?: number | "all" }> = [];
    const parts = pathExpr.split(".").filter(Boolean);

    for (const part of parts) {
        const match = part.match(/^([^\[\]]*)(\[(\d*)\])?$/);
        if (!match) {
            tokens.push({ key: part });
            continue;
        }
        const [, key, bracket, indexStr] = match;
        if (bracket !== undefined) {
            if (key) tokens.push({ key });
            tokens.push({ key: "", index: indexStr === "" ? "all" : Number(indexStr) });
        } else {
            tokens.push({ key: part });
        }
    }

    let current: unknown[] = [payload];
    for (const token of tokens) {
        const next: unknown[] = [];
        for (const item of current) {
            if (item === null || item === undefined) continue;
            if (token.key) {
                if (typeof item === "object" && !Array.isArray(item)) {
                    const val = (item as Record<string, unknown>)[token.key];
                    if (val !== undefined && val !== null) next.push(val);
                }
            } else if (token.index === "all") {
                if (Array.isArray(item)) next.push(...item);
            } else if (typeof token.index === "number") {
                if (Array.isArray(item) && item[token.index] !== undefined) next.push(item[token.index]);
            }
        }
        current = next;
        if (!current.length) break;
    }
    return current;
}

export function extractByPath(payload: unknown, pathOrPaths?: string | string[]): string[] {
    if (!pathOrPaths) return [];
    const candidates = Array.isArray(pathOrPaths) ? pathOrPaths : [pathOrPaths];
    for (const candidate of candidates) {
        const values = extractValuesByPath(payload, candidate.trim());
        const strings = values
            .flatMap((v) => (Array.isArray(v) ? v : [v]))
            .map((v) => (v === null || v === undefined ? "" : String(v).trim()))
            .filter(Boolean);
        if (strings.length) return strings;
    }
    return [];
}

export function extractFirstByPath(payload: unknown, pathOrPaths?: string | string[]): string {
    return extractByPath(payload, pathOrPaths)[0] || "";
}

function isEmptyTemplateValue(value: unknown): boolean {
    if (value === undefined || value === null || value === "") return true;
    if (Array.isArray(value) && value.length === 0) return true;
    return false;
}

/**
 * Recursively interpolate `{{var}}` placeholders.
 * Exact `"{{var}}"` values preserve their native JSON type (number, boolean, array, object).
 */
export function interpolateTemplate(
    node: unknown,
    vars: Record<string, unknown>,
    omitEmptyFields: string[] = [],
): unknown {
    if (typeof node === "string") {
        const exactMatch = node.match(/^\{\{\s*([a-zA-Z0-9_]+)\s*\}\}$/);
        if (exactMatch) {
            const key = exactMatch[1];
            return key in vars ? vars[key] : "";
        }
        return node.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_all, key: string) => {
            const val = vars[key];
            if (val === undefined || val === null) return "";
            return typeof val === "object" ? JSON.stringify(val) : String(val);
        });
    }
    if (Array.isArray(node)) {
        return node.map((item) => interpolateTemplate(item, vars, omitEmptyFields));
    }
    if (node && typeof node === "object") {
        const omitSet = new Set(omitEmptyFields);
        const result: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
            const resolved = interpolateTemplate(value, vars, omitEmptyFields);
            if (omitSet.has(key) && isEmptyTemplateValue(resolved)) {
                continue;
            }
            result[key] = resolved;
        }
        return result;
    }
    return node;
}

function joinChannelEndpoint(baseUrl: string, endpoint: string): string {
    const raw = endpoint.trim();
    if (/^https?:\/\//i.test(raw)) return raw;
    const base = baseUrl.trim().replace(/\/+$/, "");
    const cleanPath = raw.startsWith("/") ? raw : `/${raw}`;
    if (base.toLowerCase().endsWith("/v1") && cleanPath.toLowerCase().startsWith("/v1/")) {
        return `${base}${cleanPath.slice(3)}`;
    }
    return `${base}${cleanPath}`;
}

function buildRequestHeaders(
    channel: ModelChannel,
    templateHeaders: Record<string, string> | undefined,
    vars: Record<string, unknown>,
    hasBody: boolean,
): Record<string, string> {
    const interpolatedTemplateHeaders = (interpolateTemplate(templateHeaders || {}, vars) || {}) as Record<string, unknown>;
    const merged: Record<string, string> = {};
    if (hasBody) merged["Content-Type"] = "application/json";
    if (channel.apiKey.trim()) merged.Authorization = `Bearer ${channel.apiKey.trim()}`;

    for (const [k, v] of Object.entries(interpolatedTemplateHeaders)) {
        if (k.trim() && v !== undefined && v !== null && String(v).trim() !== "") {
            merged[k.trim()] = String(v);
        }
    }

    return {
        ...merged,
        ...buildChannelRequestHeaders(channel),
    };
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) {
            reject(new DOMException("Aborted", "AbortError"));
            return;
        }
        const timer = setTimeout(resolve, ms);
        signal?.addEventListener(
            "abort",
            () => {
                clearTimeout(timer);
                reject(new DOMException("Aborted", "AbortError"));
            },
            { once: true },
        );
    });
}

function readHttpErrorDetail(error: unknown, fallback: string): string {
    if (axios.isAxiosError(error)) {
        const data = error.response?.data;
        if (data && typeof data === "object") {
            const record = data as Record<string, unknown>;
            const nested = record.error && typeof record.error === "object" ? (record.error as Record<string, unknown>).message : undefined;
            const msg = nested || record.message || record.msg || record.error;
            if (typeof msg === "string" && msg.trim()) return msg.trim();
        }
        if (typeof data === "string" && data.trim()) return data.trim().slice(0, 200);
        if (error.response?.status) return `${fallback}（HTTP ${error.response.status}）`;
        return error.message || fallback;
    }
    return error instanceof Error ? error.message : fallback;
}

export async function runCustomModelTemplate(args: {
    capability: ModelCapability;
    channel: ModelChannel;
    modelName: string;
    template: CustomModelTemplate;
    vars: Partial<TemplateVariables>;
    signal?: AbortSignal;
    onTaskCreated?: (taskId: string) => void;
    proxyFn?: (url: string) => string;
}): Promise<CustomTemplateExecutionResult> {
    const { channel, modelName, template, signal, onTaskCreated } = args;
    const proxy = args.proxyFn || withLocalProxy;
    const images = args.vars.images || [];
    const firstImage = args.vars.firstImage ?? images[0] ?? "";
    const secondImage = args.vars.secondImage ?? images[1] ?? "";
    const firstImageBase64 = firstImage.startsWith("data:") ? firstImage.split(",", 2)[1] || "" : "";

    const generateAudio = args.vars.generateAudio ?? true;
    const soundOnOff: "on" | "off" = generateAudio ? "on" : "off";

    const vars: Record<string, unknown> = {
        prompt: args.vars.prompt || "",
        model: modelName,
        apiKey: channel.apiKey || "",
        baseUrl: channel.baseUrl || "",
        size: args.vars.size || "1024x1024",
        ratio: args.vars.ratio || args.vars.aspectRatio || "1:1",
        aspectRatio: args.vars.aspectRatio || args.vars.ratio || "1:1",
        quality: args.vars.quality || "auto",
        count: args.vars.count ?? 1,
        seconds: args.vars.seconds ?? 5,
        resolution: args.vars.resolution || "720p",
        videoMode: args.vars.videoMode || "frames",
        generateAudio,
        audio: args.vars.audio ?? generateAudio,
        enableAudio: args.vars.enableAudio ?? generateAudio,
        withAudio: args.vars.withAudio ?? generateAudio,
        sound: args.vars.sound ?? soundOnOff,
        soundOnOff: args.vars.soundOnOff ?? soundOnOff,
        watermark: args.vars.watermark ?? false,
        images,
        firstImage,
        secondImage,
        firstImageBase64,
        messages: args.vars.messages || [],
        systemPrompt: args.vars.systemPrompt || "",
    };

    const submitMethod = (template.submit.method || "POST").toUpperCase() as "POST" | "GET";
    const submitUrl = joinChannelEndpoint(channel.baseUrl, String(interpolateTemplate(template.submit.url, vars)));
    const submitBody =
        submitMethod === "GET" || template.submit.body === undefined
            ? undefined
            : interpolateTemplate(template.submit.body, vars, template.submit.omitEmptyFields || []);

    let submitData: unknown;
    try {
        const response = await axios.request({
            method: submitMethod,
            url: proxy(submitUrl),
            data: submitBody,
            headers: buildRequestHeaders(channel, template.submit.headers, vars, submitBody !== undefined),
            signal,
        });
        submitData = response.data;
    } catch (error) {
        if (axios.isCancel(error) || signal?.aborted) throw error;
        throw new Error(readHttpErrorDetail(error, "提交自定义模型请求失败"));
    }

    if (template.mode === "sync") {
        const urls = extractByPath(submitData, template.extract.resultUrlsPath);
        const base64List = extractByPath(submitData, template.extract.base64Path);
        const text = extractFirstByPath(submitData, template.extract.textPath);

        if (!urls.length && !base64List.length && !text) {
            const errMsg = extractFirstByPath(submitData, template.extract.errorPath);
            throw new Error(errMsg || "中转站已响应，但未按配置单的提取路径找到返回结果，请检查提取规则。");
        }
        return { urls, base64List, text };
    }

    // Async submit + polling flow
    const taskId = extractFirstByPath(submitData, template.extract.taskIdPath);
    if (!taskId) {
        const errMsg = extractFirstByPath(submitData, template.extract.errorPath);
        throw new Error(errMsg || "异步任务提交成功，但未提取到任务编号（taskId），请检查 taskIdPath 配置。");
    }
    onTaskCreated?.(taskId);

    if (!template.poll || !template.poll.url) {
        throw new Error("当前模型为异步模式，但配置单缺少轮询（poll）配置。");
    }

    const pollVars = { ...vars, taskId };
    const intervalMs = Math.max(800, template.poll.intervalMs ?? 3000);
    const timeoutMs = Math.max(10_000, template.poll.timeoutMs ?? 600_000);
    const successValues = new Set((template.poll.successValues || ["succeeded", "succeed", "completed", "success", "done", "finished"]).map((v) => v.toLowerCase()));
    const failedValues = new Set((template.poll.failedValues || ["failed", "fail", "error", "cancelled", "canceled", "rejected"]).map((v) => v.toLowerCase()));
    const deadline = Date.now() + timeoutMs;

    let consecutivePollErrors = 0;
    for (;;) {
        signal?.throwIfAborted();
        const pollMethod = (template.poll.method || "GET").toUpperCase() as "GET" | "POST";
        const pollUrl = joinChannelEndpoint(channel.baseUrl, String(interpolateTemplate(template.poll.url, pollVars)));
        const pollBody =
            pollMethod === "GET" || template.poll.body === undefined
                ? undefined
                : interpolateTemplate(template.poll.body, pollVars, []);

        let pollData: unknown;
        try {
            const pollRes = await axios.request({
                method: pollMethod,
                url: proxy(pollUrl),
                data: pollBody,
                headers: buildRequestHeaders(channel, template.poll.headers, pollVars, pollBody !== undefined),
                signal,
            });
            pollData = pollRes.data;
            consecutivePollErrors = 0;
        } catch (error) {
            if (axios.isCancel(error) || signal?.aborted) throw error;
            const status = axios.isAxiosError(error) ? error.response?.status : undefined;
            const permanent = status !== undefined && status >= 400 && status < 500 && status !== 408 && status !== 429;
            consecutivePollErrors += 1;
            if (permanent || consecutivePollErrors >= 4 || Date.now() >= deadline) {
                throw new Error(readHttpErrorDetail(error, "查询异步任务进度失败"));
            }
            await delay(intervalMs, signal);
            continue;
        }

        const statusRaw = extractFirstByPath(pollData, template.poll.statusPath).toLowerCase();
        if (failedValues.has(statusRaw)) {
            const errMsg = extractFirstByPath(pollData, template.poll.errorPath);
            throw new Error(errMsg || `模型任务执行失败（状态：${statusRaw || "unknown"}）`);
        }

        if (successValues.has(statusRaw)) {
            const urls = extractByPath(pollData, template.poll.resultUrlPath);
            if (!urls.length) {
                throw new Error("任务已完成，但未按配置单的 resultUrlPath 提取到成品链接。");
            }
            return { urls, base64List: [], text: "", taskId };
        }

        if (Date.now() >= deadline) {
            throw new Error(`任务轮询超时（已等待 ${Math.round(timeoutMs / 1000)} 秒），请稍后重试或调大 timeoutMs。`);
        }
        await delay(intervalMs, signal);
    }
}
