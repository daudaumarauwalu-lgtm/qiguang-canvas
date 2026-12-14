import { useCallback, useRef } from "react";
import { App } from "antd";
import { useTranslation } from "react-i18next";
import { useAssetStore, type AssetDraft } from "@/stores/use-asset-store";
import { getDataUrlByteSize } from "@/lib/image-utils";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import { recordDurableOutput, saveCanvasTextAsset } from "@/services/generation-history-producers";
import type { CanvasTextHistoryAssociation, CanvasTextHistoryLinkOperation, CanvasTextHistoryLinkRequest } from "@/lib/canvas/canvas-text-history-link";

type AssetSaveIdentity = {
    kind: CanvasNodeData["type"];
    content?: string;
    storageKey?: string;
};

type AssetSaveOperation = {
    identity: AssetSaveIdentity;
    assetId?: string;
    assetPersisted: boolean;
    inFlight?: Promise<void>;
};

function isSameSave(left: AssetSaveIdentity, right: AssetSaveIdentity) {
    return left.kind === right.kind && left.content === right.content && left.storageKey === right.storageKey;
}

// Explicit asset saves share one owner for media selection, history adoption, and user feedback.
export function useCanvasNodeAssets(prepareTextHistoryLink: (source: CanvasTextHistoryLinkRequest) => CanvasTextHistoryLinkOperation | null) {
    const { message } = App.useApp();
    const { t } = useTranslation();
    const addAssetPersisted = useAssetStore((state) => state.addAssetPersisted);
    const operations = useRef(new Map<string, AssetSaveOperation>());

    return useCallback(
        async (node: CanvasNodeData) => {
            const content = node.type === CanvasNodeType.Text ? node.metadata?.content?.trim() : node.metadata?.content;
            const storageKey = node.metadata?.storageKey;
            // Cloud history exposes same-origin API paths; the durable history
            // writer accepts absolute HTTP URLs only. Never persist a blob URL
            // in place of the cloud source or change the asset's identity.
            const historyUrl = content?.startsWith("/api/v1/") && typeof window !== "undefined"
                ? new URL(content, window.location.origin).href : content;
            if (node.type === CanvasNodeType.Text && !content) {
                message.error(t("canvas.projectPage.noTextToSave"));
                return;
            }
            if (node.type === CanvasNodeType.Audio && !content && !storageKey) {
                message.error("节点中没有可保存的音频");
                return;
            }
            if (node.type === CanvasNodeType.Video && !content && !storageKey) {
                message.error(t("canvas.projectPage.noVideoToSave"));
                return;
            }
            if (node.type !== CanvasNodeType.Text && node.type !== CanvasNodeType.Audio && node.type !== CanvasNodeType.Video && !content && !storageKey) {
                message.error(t("canvas.projectPage.noImageToSave"));
                return;
            }

            const identity = { kind: node.type, content, storageKey };
            const operationKey = `${node.type}:${node.id}`;
            let operation = operations.current.get(operationKey);
            if (!operation || !isSameSave(operation.identity, identity)) {
                operation = { identity, assetPersisted: false };
                operations.current.set(operationKey, operation);
            }
            if (operation.inFlight) return operation.inFlight;

            let asset: AssetDraft;
            let recordHistory: (assetId: string) => Promise<boolean>;
            let textHistoryLink: CanvasTextHistoryLinkOperation | null = null;

            if (node.type === CanvasNodeType.Text) {
                const text = content!;
                const title = node.metadata?.prompt?.slice(0, 24) || t("canvas.projectPage.canvasText");
                const originalHistoryRecordId = node.metadata?.generationHistoryRecordId;
                const originalHistoryText = node.metadata?.generationHistoryText;
                const originalPrimaryText = node.metadata?.texts?.find((itemText) => itemText.id === node.metadata?.primaryTextId && itemText.content.trim() === text);
                if (originalHistoryRecordId === undefined || originalHistoryText !== text) {
                    textHistoryLink = prepareTextHistoryLink({
                        identity: { nodeId: node.id },
                        content: text,
                        before: historyAssociation(originalHistoryRecordId, originalHistoryText),
                        ...(originalPrimaryText ? {
                            slot: {
                                id: originalPrimaryText.id,
                                content: text,
                                before: historyAssociation(originalPrimaryText.generationHistoryRecordId, originalPrimaryText.generationHistoryText),
                            },
                        } : {}),
                    });
                }
                asset = {
                    kind: "text",
                    title,
                    coverUrl: "",
                    tags: [],
                    source: "Canvas",
                    data: { content: text },
                    metadata: { source: "canvas", nodeId: node.id },
                };
                recordHistory = async (assetId) => {
                    const saved = await saveCanvasTextAsset({
                        assetId,
                        title,
                        prompt: node.metadata?.prompt,
                        text,
                        generationHistoryRecordId: originalHistoryRecordId,
                        generationHistoryText: originalHistoryText,
                    });
                    if (!saved.historyRecorded) return false;
                    if (saved.generationHistoryRecordId && saved.generationHistoryText
                        && (saved.generationHistoryRecordId !== originalHistoryRecordId || saved.generationHistoryText !== originalHistoryText)) {
                        textHistoryLink?.complete(saved.generationHistoryRecordId, saved.generationHistoryText);
                    }
                    return true;
                };
            } else if (node.type === CanvasNodeType.Audio) {
                const title = node.title || "画布音频";
                asset = {
                    kind: "audio",
                    title,
                    coverUrl: "",
                    tags: [],
                    source: "Canvas",
                    data: { url: content, storageKey, bytes: node.metadata?.bytes || 0, mimeType: node.metadata?.mimeType || "audio/mpeg", durationMs: node.metadata?.durationMs },
                    metadata: { source: "canvas", nodeId: node.id, prompt: node.metadata?.prompt },
                };
                recordHistory = async () => Boolean(await recordDurableOutput({
                    status: "success",
                    kind: "audio",
                    origin: "upload",
                    source: "canvas-asset-save",
                    title,
                    prompt: node.metadata?.prompt,
                    storageKey,
                    fallbackUrl: historyUrl,
                    bytes: node.metadata?.bytes,
                    mimeType: node.metadata?.mimeType || "audio/mpeg",
                    durationMs: node.metadata?.durationMs,
                }));
            } else if (node.type === CanvasNodeType.Video) {
                const title = node.metadata?.prompt?.slice(0, 24) || t("canvas.projectPage.canvasVideo");
                asset = {
                    kind: "video",
                    title,
                    coverUrl: "",
                    tags: [],
                    source: "Canvas",
                    data: { url: content, storageKey, width: node.metadata?.naturalWidth, height: node.metadata?.naturalHeight, bytes: node.metadata?.bytes || 0, mimeType: node.metadata?.mimeType || "video/mp4" },
                    metadata: { source: "canvas", nodeId: node.id, prompt: node.metadata?.prompt },
                };
                recordHistory = async () => Boolean(await recordDurableOutput({
                    status: "success",
                    kind: "video",
                    origin: "upload",
                    source: "canvas-asset-save",
                    title,
                    prompt: node.metadata?.prompt,
                    storageKey,
                    fallbackUrl: historyUrl,
                    width: node.metadata?.naturalWidth,
                    height: node.metadata?.naturalHeight,
                    bytes: node.metadata?.bytes,
                    mimeType: node.metadata?.mimeType || "video/mp4",
                }));
            } else {
                const dataUrl = storageKey ? "" : content || "";
                const title = node.metadata?.prompt?.slice(0, 24) || t("canvas.projectPage.canvasImage");
                asset = {
                    kind: "image",
                    title,
                    coverUrl: content || "",
                    tags: [],
                    source: "Canvas",
                    data: {
                        dataUrl,
                        storageKey,
                        width: node.metadata?.naturalWidth || node.width,
                        height: node.metadata?.naturalHeight || node.height,
                        bytes: node.metadata?.bytes || getDataUrlByteSize(dataUrl),
                        mimeType: node.metadata?.mimeType || "image/png",
                    },
                    metadata: { source: "canvas", nodeId: node.id, prompt: node.metadata?.prompt },
                };
                recordHistory = async () => Boolean(await recordDurableOutput({
                    status: "success",
                    kind: "image",
                    origin: "upload",
                    source: "canvas-asset-save",
                    title,
                    prompt: node.metadata?.prompt,
                    storageKey,
                    fallbackUrl: historyUrl,
                    width: node.metadata?.naturalWidth || node.width,
                    height: node.metadata?.naturalHeight || node.height,
                    bytes: node.metadata?.bytes || getDataUrlByteSize(dataUrl),
                    mimeType: node.metadata?.mimeType || "image/png",
                }));
            }

            const currentOperation = operation;
            let completed = false;
            const saving = (async () => {
                if (!currentOperation.assetPersisted) {
                    const confirmation = addAssetPersisted(asset, currentOperation.assetId);
                    currentOperation.assetId = confirmation.assetId;
                    try {
                        await confirmation.persisted;
                    } catch {
                        message.error("收藏未保存到本机，请重试");
                        return;
                    }
                    currentOperation.assetPersisted = true;
                }

                let historyRecorded = false;
                try {
                    historyRecorded = await recordHistory(currentOperation.assetId!);
                } catch {
                    historyRecorded = false;
                }
                if (!historyRecorded) {
                    message.error("素材已收藏，但历史登记失败，请重试");
                    return;
                }

                completed = true;
                message.success(t("common.addedToAssets"));
            })().finally(() => {
                textHistoryLink?.dispose();
                currentOperation.inFlight = undefined;
                if (completed && operations.current.get(operationKey) === currentOperation) operations.current.delete(operationKey);
            });
            currentOperation.inFlight = saving;
            return saving;
        },
        [addAssetPersisted, message, prepareTextHistoryLink, t],
    );
}

function historyAssociation(generationHistoryRecordId?: string, generationHistoryText?: string): CanvasTextHistoryAssociation {
    return {
        ...(generationHistoryRecordId !== undefined ? { generationHistoryRecordId } : {}),
        ...(generationHistoryText !== undefined ? { generationHistoryText } : {}),
    };
}
