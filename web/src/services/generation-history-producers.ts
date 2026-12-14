import { recordSuccessfulOutput } from "@/services/generation-history";
import { scheduleGenerationRetention } from "@/services/generation-history-runtime";
import type { GenerationHistoryInput, GenerationHistoryRecord } from "@/types/generation-history";

export type DurableGenerationOutput = GenerationHistoryInput & {
    transient?: boolean;
    localTransform?: boolean;
};

type HistoryWriter = (input: GenerationHistoryInput) => Promise<GenerationHistoryRecord>;
type DurableHistoryWriter = (input: GenerationHistoryInput) => Promise<GenerationHistoryRecord | null>;
type RetentionScheduler = () => void;
type HistoryDiagnostic = (error: unknown, input: GenerationHistoryInput) => void;

export function createDurableOutputRecorder(write: HistoryWriter, scheduleRetention: RetentionScheduler = () => undefined, reportError: HistoryDiagnostic = defaultHistoryDiagnostic) {
    return async (output: DurableGenerationOutput) => {
        if (output.status !== "success" || output.transient || output.localTransform) return null;
        const { transient: _transient, localTransform: _localTransform, ...input } = output;
        let record: GenerationHistoryRecord;
        try {
            record = await write(input);
        } catch (error) {
            reportHistoryError(reportError, error, input);
            return null;
        }
        try {
            scheduleRetention();
        } catch (error) {
            reportHistoryError(reportError, error, input);
        }
        return record;
    };
}

export const recordDurableOutput = createDurableOutputRecorder(recordSuccessfulOutput, scheduleGenerationRetention);

export function historyPreservationErrorMessage(error: unknown): string {
    const failure = error && typeof error === "object" ? error as { code?: unknown; name?: unknown } : {};
    if (failure.code === "HISTORY_SOURCE_CHANGED") return "素材或编辑权限已变化，本次未提交生成，请确认当前图片后重试";
    if (failure.code === "HISTORY_IDENTITY_PENDING") return "原素材还在核对中，本次未提交生成；请稍后重试";
    if (failure.code === "HISTORY_IDENTITY_CONFLICT" || failure.code === "CLOUD_HISTORY_IDENTITY_CONFLICT") return "原图与历史记录的对应关系尚未确认，本次未提交生成；原图已保留，可在同步详情查看原图核对记录";
    if (failure.name === "QuotaExceededError") return "浏览器本地存储空间不足，已保留原素材；请先备份当前画布";
    return "生成记录暂时无法保存，已保留原素材；请先备份当前画布并查看同步状态";
}

type CanvasTextAssetInput = {
    assetId: string;
    title: string;
    prompt?: string;
    text: string;
    generationHistoryRecordId?: string;
    generationHistoryText?: string;
    record?: DurableHistoryWriter;
};

type CanvasTextHistorySlot = {
    id: string;
    content: string;
    generationHistoryRecordId?: string;
    generationHistoryText?: string;
};

export function selectCanvasTextPrimary(texts: readonly CanvasTextHistorySlot[] | undefined, itemId: string) {
    const text = texts?.find((item) => item.id === itemId);
    return text?.content ? { content: text.content, primaryTextId: text.id, generationHistoryRecordId: text.generationHistoryRecordId, generationHistoryText: text.generationHistoryText } : null;
}

export function resolveCanvasTextPrimary(texts: readonly CanvasTextHistorySlot[], preferredId?: string) {
    return (preferredId ? selectCanvasTextPrimary(texts, preferredId) : null) || texts.map((text) => selectCanvasTextPrimary([text], text.id)).find(Boolean) || null;
}

export async function saveCanvasTextAsset({ assetId, title, prompt, text, generationHistoryRecordId, generationHistoryText, record = recordDurableOutput }: CanvasTextAssetInput) {
    if (generationHistoryRecordId && generationHistoryText === text) return { assetId, historyRecorded: true, generationHistoryRecordId, generationHistoryText };
    const saved = await record({ status: "success", kind: "text", origin: "upload", source: "canvas-asset-save", title, prompt, text });
    return {
        assetId,
        historyRecorded: Boolean(saved),
        generationHistoryRecordId: saved?.id,
        generationHistoryText: saved ? text : undefined,
    };
}

function defaultHistoryDiagnostic(error: unknown, input: GenerationHistoryInput) {
    console.error("Generation History write failed; durable output was preserved", { error, source: input.source, kind: input.kind, storageKey: input.storageKey });
}

function reportHistoryError(reportError: HistoryDiagnostic, error: unknown, input: GenerationHistoryInput) {
    try {
        reportError(error, input);
    } catch {
        // Diagnostics must never turn an already durable output into a failed producer result.
    }
}
