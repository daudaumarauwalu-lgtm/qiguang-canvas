import { nanoid } from "nanoid";

import { getCanvasPromptMetrics } from "@/lib/canvas/canvas-prompt-metrics";
import { inferMediaRatio } from "@/lib/media-size";
import {
    selectImageModelParameters,
    type ImageAdjustmentControl,
    type PlatformModelParameters,
} from "@/lib/platform-model-parameters";
import type { GenerationProgressObservation } from "@/services/api/generation-progress";
import { downloadMediaBlobSegmented } from "@/services/segmented-media-download";
import {
    buildChannelRequestHeaders,
    findChannelModel,
    modelOptionName,
    withLocalProxy,
    type AiConfig,
    type ModelChannel,
} from "@/stores/use-config-store";

const MJ_MODEL_NAME_RE = /(\bmidjourney\b|^mj(?:[-_/\s@]|$)|[-_/\s]mj(?:[-_/\s@]|$)|\bniji(?:[-_/\s@\d]|$))/i;
const NATIVE_MJ_MODEL_NAME_RE = /^mj_(imagine|fast|relax|turbo)$/i;

const MJ_ASPECT_RATIOS = ["1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3", "4:5", "5:4", "21:9", "9:21"];

const MJ_VARIANTS = [
    { id: "v8.2", label: "v8.2", version: "8.2", description: "Midjourney V8.2 最新旗舰写实与综合创作版本 (--v 8.2)" },
    { id: "niji-8", label: "Niji 8", version: "niji-8", description: "Midjourney 最新二次元/动漫插画专用模型 (--niji 8)" },
] as const;

const MJ_ADJUSTMENT_CONTROLS: ImageAdjustmentControl[] = [
    {
        key: "midjourneyStylize",
        label: "风格化 (--s)",
        tooltip: "数值越高艺术感与构图美感越强，数值越低越严格贴合提示词（默认 100）",
        min: 0,
        max: 1000,
        step: 10,
        defaultValue: 100,
    },
    {
        key: "midjourneyChaos",
        label: "混乱度 (--c)",
        tooltip: "控制四张图之间的构图差异度，数值越高四张图风格跨度越大（默认 0）",
        min: 0,
        max: 100,
        step: 5,
        defaultValue: 0,
    },
    {
        key: "midjourneyWeird",
        label: "怪异度 (--w)",
        tooltip: "为画面引入超现实、奇特先锋的创意美学（默认 0）",
        min: 0,
        max: 3000,
        step: 50,
        defaultValue: 0,
    },
    {
        key: "midjourneyImageWeight",
        label: "参考图权重 (--iw)",
        tooltip: "连入参考垫图时生效：数值越高越贴近参考图，数值越低越听从文字提示词（默认 1）",
        min: 0,
        max: 3,
        step: 0.1,
        defaultValue: 1,
    },
];

export type LocalMidjourneyGeneratedImage = {
    id: string;
    dataUrl: string;
    blob?: Blob;
    resultOrdinal?: number;
};

export function isLocalMidjourneyModel(
    config: Pick<AiConfig, "channelMode" | "apiFormat" | "channels" | "model" | "imageModel"> | undefined,
    modelValue?: string,
): boolean {
    if (!config || config.channelMode === "remote") return false;
    const target = (modelValue || config.model || config.imageModel || "").trim();
    const entry = target ? findChannelModel(config as AiConfig, target) : null;
    if (
        entry?.model.protocol === "midjourney"
        || entry?.channel.apiFormat === "midjourney"
        || entry?.model.modelFamily?.toLowerCase() === "midjourney"
        || config.apiFormat === "midjourney"
    ) {
        return true;
    }
    const rawName = (entry?.model.name || modelOptionName(target)).trim();
    return Boolean(rawName && MJ_MODEL_NAME_RE.test(rawName));
}

export function resolveLocalImageModelParameters(
    config: Pick<AiConfig, "channelMode" | "apiFormat" | "channels" | "model" | "imageModel"> | undefined,
    modelValue?: string,
): PlatformModelParameters | undefined {
    if (!config || !isLocalMidjourneyModel(config, modelValue)) return undefined;
    const target = (modelValue || config.model || config.imageModel || "").trim();
    const entry = target ? findChannelModel(config as AiConfig, target) : null;
    const rawName = (entry?.model.name || modelOptionName(target)).trim();
    const lowerName = rawName.toLowerCase();

    const preferredVariantId = lowerName.includes("niji") ? "niji-8" : "v8.2";

    const orderedVariants = [
        ...MJ_VARIANTS.filter((item) => item.id === preferredVariantId),
        ...MJ_VARIANTS.filter((item) => item.id !== preferredVariantId),
    ];

    return {
        id: `local-mj:${rawName || "midjourney"}`,
        capabilities: { image: true, batch: false, maxBatchSize: 1 },
        imageModelPublicConfig: {
            version: 1,
            variantOptions: orderedVariants.map((item) => ({
                id: item.id,
                label: item.label,
                description: item.description,
                enabled: true,
            })),
            cards: orderedVariants.map((item) => ({
                id: `local-mj-card:${item.id}`,
                enabled: true,
                variantGroupId: item.id,
                resultsPerInvocation: 4,
                batchEnabled: false,
                maxBatchSize: 1,
                referenceImageLimit: { enabled: true, maxCount: 5 },
                adjustmentControls: MJ_ADJUSTMENT_CONTROLS,
                promptTextPolicy: {
                    compiler: "duoyuan-midjourney-imagine-v1",
                    warningBytes: 3500,
                    maxBytes: 4000,
                    version: item.version,
                },
                sizePricing: [
                    { label: "1K", size: "1K", aspectRatios: MJ_ASPECT_RATIOS, enabled: true },
                    { label: "2K", size: "2K", aspectRatios: MJ_ASPECT_RATIOS, enabled: true },
                ],
            })),
        },
    };
}

export function compileMidjourneyOutboundPrompt(
    prompt: string,
    config: Pick<
        AiConfig,
        | "imageVariantId"
        | "imageAspectRatio"
        | "quality"
        | "size"
        | "count"
        | "midjourneyPersonalization"
        | "midjourneyStylize"
        | "midjourneyWeird"
        | "midjourneyChaos"
        | "midjourneyImageWeight"
    >,
    referenceImageCount: number,
    modelParameters: PlatformModelParameters | undefined,
): string {
    const view = selectImageModelParameters(modelParameters, config, true);
    const ratio = view.ratio || config.imageAspectRatio || inferMediaRatio(config.size);
    const resolutionLabel = view.resolutionLabel || (config.size === "2K" ? "2K" : "1K");
    return getCanvasPromptMetrics({
        prompt,
        policy: view.promptTextPolicy || {
            compiler: "duoyuan-midjourney-imagine-v1",
            warningBytes: 3500,
            maxBytes: 4000,
            version: "8.2",
        },
        ratio: ratio && ratio !== "auto" ? ratio : undefined,
        parameters: config as Record<string, unknown>,
        referenceImageCount,
        resolutionLabel,
    }).finalPrompt;
}

export function shouldUseNativeMidjourneyProxyApi(
    requestConfig: Pick<AiConfig, "apiFormat" | "model">,
    modelName?: string,
): boolean {
    if (requestConfig.apiFormat === "midjourney") return true;
    const raw = (modelName || modelOptionName(requestConfig.model || "")).trim();
    return NATIVE_MJ_MODEL_NAME_RE.test(raw);
}

export function stripTrailingV1FromBaseUrl(baseUrl: string): string {
    return String(baseUrl || "").trim().replace(/\/+$/, "").replace(/\/v1$/i, "");
}

function throwIfAborted(signal?: AbortSignal): void {
    if (signal?.aborted) {
        throw signal.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError");
    }
}

async function delayWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
    throwIfAborted(signal);
    await new Promise<void>((resolve, reject) => {
        const onAbort = () => {
            globalThis.clearTimeout(timer);
            reject(signal?.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError"));
        };
        const timer = globalThis.setTimeout(() => {
            signal?.removeEventListener("abort", onAbort);
            resolve();
        }, ms);
        signal?.addEventListener("abort", onAbort, { once: true });
    });
}

function parseMjProgressPercent(rawProgress: unknown): number | undefined {
    if (typeof rawProgress === "number" && Number.isFinite(rawProgress)) {
        return Math.max(0, Math.min(100, Math.round(rawProgress)));
    }
    const text = String(rawProgress || "").trim().replace(/%$/, "");
    if (!text) return undefined;
    const parsed = Number(text);
    return Number.isFinite(parsed) ? Math.max(0, Math.min(100, Math.round(parsed))) : undefined;
}

export async function runLocalMidjourneyProxyTask(
    requestConfig: Pick<AiConfig, "baseUrl" | "apiKey" | "proxyEnabled" | "proxyUrl">,
    compiledPrompt: string,
    referenceDataUrls: string[],
    options?: {
        channel?: Partial<ModelChannel>;
        signal?: AbortSignal;
        onProgress?: (progress: GenerationProgressObservation) => void;
        pollIntervalMs?: number;
        timeoutMs?: number;
        fetchImpl?: typeof fetch;
        wrapUrl?: (url: string) => string;
    },
): Promise<string[]> {
    throwIfAborted(options?.signal);
    const mjRoot = stripTrailingV1FromBaseUrl(requestConfig.baseUrl);
    if (!mjRoot) throw new Error("请先填写 Midjourney 中转站接口地址（Base URL）");
    const apiKey = String(requestConfig.apiKey || "").trim();
    if (!apiKey) throw new Error("请先填写 Midjourney 中转站 API Key");

    const fetchImpl = options?.fetchImpl || globalThis.fetch;
    const wrapUrl = options?.wrapUrl || withLocalProxy;
    const headers: Record<string, string> = {
        ...buildChannelRequestHeaders(options?.channel),
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
        "mj-api-secret": apiKey,
    };

    const base64Array = referenceDataUrls.filter((item) => typeof item === "string" && item.trim().length > 0);
    options?.onProgress?.({ stage: "submitting" });

    const submitUrl = wrapUrl(`${mjRoot}/mj/submit/imagine`);
    const submitRes = await fetchImpl(submitUrl, {
        method: "POST",
        headers,
        body: JSON.stringify({
            prompt: compiledPrompt,
            ...(base64Array.length ? { base64Array } : {}),
        }),
        signal: options?.signal,
    });

    const submitText = await submitRes.text().catch(() => "");
    let submitPayload: Record<string, unknown> = {};
    try {
        submitPayload = submitText ? (JSON.parse(submitText) as Record<string, unknown>) : {};
    } catch {
        submitPayload = {};
    }

    const submitCode = submitPayload.code;
    const nestedData = submitPayload.data && typeof submitPayload.data === "object"
        ? (submitPayload.data as Record<string, unknown>)
        : null;
    const taskId = String(
        submitPayload.result
        || nestedData?.taskId
        || nestedData?.id
        || submitPayload.taskId
        || submitPayload.id
        || "",
    ).trim();

    if (
        !submitRes.ok
        || (typeof submitCode === "number" && submitCode !== 1 && submitCode !== 21 && submitCode !== 22)
        || !taskId
    ) {
        const errObj = submitPayload.error && typeof submitPayload.error === "object"
            ? (submitPayload.error as Record<string, unknown>)
            : null;
        const msg = String(
            submitPayload.description
            || errObj?.message
            || submitPayload.message
            || submitPayload.msg
            || submitText.slice(0, 180)
            || `Midjourney 任务提交失败（HTTP ${submitRes.status}）`,
        ).trim();
        throw new Error(msg);
    }

    options?.onProgress?.({ stage: "accepted", taskId, taskStatus: "submitted" });

    const pollIntervalMs = Math.max(200, options?.pollIntervalMs ?? 2500);
    const maxTimeoutMs = Math.max(10_000, options?.timeoutMs ?? Math.max(Number(options?.channel?.timeoutMs) || 0, 10 * 60_000));
    const deadline = Date.now() + maxTimeoutMs;

    let consecutivePollErrors = 0;
    while (Date.now() < deadline) {
        await delayWithAbort(pollIntervalMs, options?.signal);

        const pollUrl = wrapUrl(`${mjRoot}/mj/task/${encodeURIComponent(taskId)}/fetch`);
        let pollRes: Response;
        try {
            pollRes = await fetchImpl(pollUrl, {
                method: "GET",
                headers: {
                    ...buildChannelRequestHeaders(options?.channel),
                    Authorization: `Bearer ${apiKey}`,
                    "mj-api-secret": apiKey,
                },
                signal: options?.signal,
            });
        } catch (error) {
            if (options?.signal?.aborted) throw error;
            consecutivePollErrors += 1;
            if (consecutivePollErrors >= 4) {
                throw new Error(`Midjourney 查询任务网络中断：${error instanceof Error ? error.message : String(error)}`);
            }
            continue;
        }

        if (!pollRes.ok) {
            if (pollRes.status === 401 || pollRes.status === 403) {
                throw new Error(`Midjourney 查询任务鉴权失败（HTTP ${pollRes.status}），请检查 API Key`);
            }
            consecutivePollErrors += 1;
            if (pollRes.status === 404 || pollRes.status === 400 || pollRes.status === 422 || consecutivePollErrors >= 4) {
                const detail = await pollRes.text().catch(() => "");
                throw new Error(`Midjourney 查询任务失败（HTTP ${pollRes.status}）${detail ? `：${detail.slice(0, 140)}` : ""}`);
            }
            continue;
        }
        consecutivePollErrors = 0;

        const rawTask = (await pollRes.json().catch(() => ({}))) as Record<string, unknown>;
        const task = rawTask.data && typeof rawTask.data === "object"
            ? (rawTask.data as Record<string, unknown>)
            : rawTask;
        const status = String(task.status || "").trim().toUpperCase();
        const percent = parseMjProgressPercent(task.progress);

        if (status === "FAILURE" || status === "FAILED" || status === "CANCEL" || status === "CANCELLED") {
            const failReason = String(task.failReason || task.description || task.message || "Midjourney 生成失败").trim();
            throw new Error(failReason || "Midjourney 生成失败");
        }

        if (status === "SUCCESS" || status === "SUCCEEDED") {
            options?.onProgress?.({ stage: "delivering", progress: 100, taskId, taskStatus: "completed" });
            const imageUrls = Array.isArray(task.imageUrls)
                ? task.imageUrls
                    .map((item) => (typeof item === "string" ? item : item && typeof item === "object" ? String((item as Record<string, unknown>).url || "") : ""))
                    .map((item) => item.trim())
                    .filter(Boolean)
                : [];
            if (imageUrls.length >= 4) {
                return imageUrls.slice(0, 4);
            }
            const singleUrl = String(task.imageUrl || task.url || imageUrls[0] || "").trim();
            if (!singleUrl) {
                throw new Error("Midjourney 生成完成，但未返回图片地址");
            }
            return [singleUrl];
        }

        options?.onProgress?.({
            stage: status === "NOT_START" || status === "SUBMITTED" ? "accepted" : "processing",
            ...(percent !== undefined ? { progress: percent } : {}),
            taskId,
            taskStatus: status.toLowerCase() || "processing",
        });
    }

    throw new Error("Midjourney 生成超时，请稍后重试或适当调大渠道超时时间");
}

async function decodeImageForSplit(blob: Blob, signal?: AbortSignal): Promise<{
    width: number;
    height: number;
    drawToCanvas: (ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, sx: number, sy: number, sw: number, sh: number, dw: number, dh: number) => void;
    dispose: () => void;
}> {
    throwIfAborted(signal);
    if (typeof createImageBitmap === "function") {
        const bitmap = await createImageBitmap(blob);
        return {
            width: bitmap.width,
            height: bitmap.height,
            drawToCanvas: (ctx, sx, sy, sw, sh, dw, dh) => ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, dw, dh),
            dispose: () => {
                try {
                    bitmap.close();
                } catch {
                    // Ignore close error
                }
            },
        };
    }

    if (typeof document !== "undefined" && typeof Image !== "undefined") {
        const objectUrl = URL.createObjectURL(blob);
        try {
            const img = await new Promise<HTMLImageElement>((resolve, reject) => {
                const element = new Image();
                const onAbort = () => {
                    element.onload = null;
                    element.onerror = null;
                    reject(signal?.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError"));
                };
                if (signal?.aborted) return onAbort();
                signal?.addEventListener("abort", onAbort, { once: true });
                element.onload = () => {
                    signal?.removeEventListener("abort", onAbort);
                    resolve(element);
                };
                element.onerror = () => {
                    signal?.removeEventListener("abort", onAbort);
                    reject(new Error("无法解析 Midjourney 四宫格原图"));
                };
                element.src = objectUrl;
            });
            return {
                width: img.naturalWidth,
                height: img.naturalHeight,
                drawToCanvas: (ctx, sx, sy, sw, sh, dw, dh) => ctx.drawImage(img, sx, sy, sw, sh, 0, 0, dw, dh),
                dispose: () => URL.revokeObjectURL(objectUrl),
            };
        } catch (error) {
            URL.revokeObjectURL(objectUrl);
            throw error;
        }
    }

    throw new Error("当前环境不支持四宫格拆图");
}

async function renderQuadrantPngBlob(
    decoded: Awaited<ReturnType<typeof decodeImageForSplit>>,
    sx: number,
    sy: number,
    sw: number,
    sh: number,
): Promise<Blob> {
    if (typeof OffscreenCanvas !== "undefined") {
        const canvas = new OffscreenCanvas(sw, sh);
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("无法创建离屏画布拆分四宫格");
        decoded.drawToCanvas(ctx, sx, sy, sw, sh, sw, sh);
        return await canvas.convertToBlob({ type: "image/png" });
    }

    if (typeof document !== "undefined") {
        const canvas = document.createElement("canvas");
        canvas.width = sw;
        canvas.height = sh;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("无法创建画布拆分四宫格");
        decoded.drawToCanvas(ctx, sx, sy, sw, sh, sw, sh);
        return await new Promise<Blob>((resolve, reject) => {
            canvas.toBlob((blob) => {
                if (blob) resolve(blob);
                else reject(new Error("四宫格单图导出失败"));
            }, "image/png");
        });
    }

    throw new Error("当前环境缺少画布拆图能力");
}

export async function splitMidjourneyGridBlobToFour(
    gridBlob: Blob,
    signal?: AbortSignal,
): Promise<Blob[]> {
    const decoded = await decodeImageForSplit(gridBlob, signal);
    try {
        const { width, height } = decoded;
        if (width < 64 || height < 64) {
            throw new Error("Midjourney 返回图片尺寸过小，无法拆分为 4 张单图");
        }
        const halfW = Math.floor(width / 2);
        const halfH = Math.floor(height / 2);
        const rightW = width - halfW;
        const bottomH = height - halfH;
        const quadrants = [
            { sx: 0, sy: 0, sw: halfW, sh: halfH },
            { sx: halfW, sy: 0, sw: rightW, sh: halfH },
            { sx: 0, sy: halfH, sw: halfW, sh: bottomH },
            { sx: halfW, sy: halfH, sw: rightW, sh: bottomH },
        ];
        const blobs: Blob[] = [];
        for (const q of quadrants) {
            throwIfAborted(signal);
            blobs.push(await renderQuadrantPngBlob(decoded, q.sx, q.sy, q.sw, q.sh));
        }
        return blobs;
    } finally {
        decoded.dispose();
    }
}

export async function expandMidjourneyImagesToFour<T extends LocalMidjourneyGeneratedImage>(
    images: T[],
    signal?: AbortSignal,
): Promise<LocalMidjourneyGeneratedImage[]> {
    throwIfAborted(signal);
    if (!images.length) return [];
    if (images.length >= 4) {
        return images.slice(0, 4).map((item, idx) => ({
            ...item,
            resultOrdinal: idx,
        }));
    }
    if (images.length !== 1) {
        return images.map((item, idx) => ({
            ...item,
            resultOrdinal: idx,
        }));
    }

    const first = images[0];
    let sourceBlob: Blob;
    if (first.blob) {
        sourceBlob = first.blob;
    } else if (/^https?:\/\//i.test(first.dataUrl)) {
        sourceBlob = await downloadMediaBlobSegmented(withLocalProxy(first.dataUrl), { signal });
    } else {
        const res = await fetch(first.dataUrl, { signal });
        if (!res.ok) throw new Error(`Midjourney 原图读取失败（HTTP ${res.status}）`);
        sourceBlob = await res.blob();
    }

    try {
        const parts = await splitMidjourneyGridBlobToFour(sourceBlob, signal);
        return parts.map((blob, resultOrdinal) => ({
            id: nanoid(),
            dataUrl: first.dataUrl,
            blob,
            resultOrdinal,
        }));
    } catch (error) {
        if (signal?.aborted) throw error;
        return [{ ...first, blob: sourceBlob, resultOrdinal: 0 }];
    }
}
