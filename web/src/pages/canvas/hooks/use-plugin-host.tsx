import { useCallback, useEffect, useMemo, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { nanoid } from "nanoid";
import { useCanvasEditorAccess } from "@/components/canvas/canvas-editor-access";
import { NODE_DEFAULT_SIZE } from "@/constant/canvas";
import { imageMetadata, replaceImageMetadata } from "@/lib/canvas/canvas-node-factory";
import { nextStaggeredCanvasPosition } from "@/lib/canvas/canvas-node-placement";
import { fitCanvasNodeToMedia } from "@/lib/canvas/canvas-node-size";
import { useTranslation } from "react-i18next";
import { App } from "antd";

import { requestEdit, requestGeneration, requestImageQuestion, type AiTextMessage } from "@/services/api/image";
import { uploadImage } from "@/services/image-storage";
import { prepareCanvasImageBlob, startCanvasLocalImageResult } from "@/services/canvas-local-image-results";
import { requestVideoGeneration, storeGeneratedVideo } from "@/services/api/video";
import { recordDurableOutput } from "@/services/generation-history-producers";
import { generationConfigProblem, decodeChannelModel, selectableModelsByCapability, type AiConfig, type ModelCapability } from "@/stores/use-config-store";
import { activeRemoteModels } from "@/services/platform-model-directory";
import { assertPlatformRemoteCapability } from "@/services/api/platform-boundary";
import { buildGenerationConfig } from "@/lib/canvas/canvas-generation-helpers";
import { buildNodeContext } from "@/lib/canvas/plugin-node-context";
import { getNodeDefinition } from "@/lib/canvas/node-registry";
import { ensurePluginsLoaded } from "@/lib/canvas/plugin-loader";
import { canvasThemes } from "@/lib/canvas-theme";
import type { CanvasMediaOperations } from "../canvas-media-operation";
import type { CanvasNodeToolbarItem, CanvasPluginAi, CanvasPluginHost } from "@/types/canvas-plugin";
import type { ReferenceImage } from "@/types/image";
import type { CanvasAgentOp } from "@/lib/canvas/canvas-agent-ops";
import type { CanvasConnection, CanvasNodeData, CanvasNodeMetadata, ViewportTransform } from "@/types/canvas";

type CanvasTheme = (typeof canvasThemes)[keyof typeof canvasThemes];

type PluginHostParams = {
    mediaScope: string;
    mediaOperations: CanvasMediaOperations;
    pageScope: CanvasPluginHost["pageScope"];
    effectiveConfig: AiConfig;
    isAiConfigReady: (config: AiConfig, model: string, capability: ModelCapability) => boolean;
    theme: CanvasTheme;
    nodesRef: MutableRefObject<CanvasNodeData[]>;
    connectionsRef: MutableRefObject<CanvasConnection[]>;
    viewportRef: MutableRefObject<ViewportTransform>;
    setNodes: Dispatch<SetStateAction<CanvasNodeData[]>>;
    setDialogNodeId: Dispatch<SetStateAction<string | null>>;
    applyAgentOps: (ops?: CanvasAgentOp[]) => unknown;
};

/**
 * Plugin node host capabilities: expose host-side AI generation, canvas access, and panel controls
 * through plugin-callable host/ai objects. Loads installed remote plugins on mount and returns renderers for plugin panels and toolbars.
 */
export function usePluginHost(params: PluginHostParams) {
    const { t } = useTranslation();
    const { message } = App.useApp();
    const { canEdit } = useCanvasEditorAccess();
    const { mediaScope, mediaOperations, pageScope, effectiveConfig, isAiConfigReady, theme, nodesRef, connectionsRef, viewportRef, setNodes, setDialogNodeId, applyAgentOps } = params;
    const assertCanEdit = useCallback(() => {
        if (!canEdit()) throw canvasEditorLostError();
    }, [canEdit]);

    // Host capabilities available to plugin nodes; methods receive nodeId and are not bound to a specific node.
    const pluginAi = useMemo<CanvasPluginAi>(() => {
        // Convert plugin reference images (data URLs or URLs) into the ReferenceImage[] expected by the host generation API.
        const toReferences = (refs?: string[]): ReferenceImage[] => (refs || []).filter(Boolean).map((src, index) => ({ id: `plugin-ref-${index}`, name: `ref-${index}.png`, type: "image/png", dataUrl: src }));
        // Admission uses the same model directory as the canvas; plugins receive an actionable error.
        const ensureReady = (config: AiConfig, capability: ModelCapability) => {
            assertPlatformRemoteCapability(config, capability);
            if (!isAiConfigReady(config, config.model, capability)) {
                throw new Error(generationConfigProblem(config, config.model, capability));
            }
        };
        return {
            generateImage: async (prompt, options) => {
                assertCanEdit();
                const config = { ...buildGenerationConfig(effectiveConfig, undefined, "image"), count: String(options?.count || 1), ...(options?.model ? { model: options.model } : {}), ...(options?.size ? { size: options.size } : {}) };
                ensureReady(config, "image");
                const references = toReferences(options?.references);
                const result = references.length ? await requestEdit(config, prompt, references, { signal: options?.signal }) : await requestGeneration(config, prompt, { signal: options?.signal });
                const images = await Promise.all(result.images.map(async (item) => {
                    const image = await uploadImage(item.blob || item.dataUrl, { signal: options?.signal });
                    const displayUrl = image.url || item.dataUrl;
                    await recordDurableOutput({ status: "success", kind: "image", origin: "ai", source: "plugin-host", title: prompt.slice(0, 32), prompt, model: config.model, storageKey: image.storageKey, fallbackUrl: displayUrl, width: image.width, height: image.height, bytes: image.bytes, mimeType: image.mimeType });
                    return displayUrl;
                }));
                assertCanEdit();
                return { images };
            },
            generateVideo: async (prompt, options) => {
                assertCanEdit();
                const config = {
                    ...buildGenerationConfig(effectiveConfig, undefined, "video"),
                    ...(options?.model ? { model: options.model } : {}),
                    ...(options?.size ? { size: options.size } : {}),
                    ...(options?.seconds ? { videoSeconds: options.seconds } : {}),
                };
                ensureReady(config, "video");
                const file = await storeGeneratedVideo(await requestVideoGeneration(config, prompt, toReferences(options?.references), { signal: options?.signal }));
                await recordDurableOutput({ status: "success", kind: "video", origin: "ai", source: "plugin-host", title: prompt.slice(0, 32), prompt, model: config.model, storageKey: file.storageKey, fallbackUrl: file.url, width: file.width, height: file.height, bytes: file.bytes, mimeType: file.mimeType, durationMs: file.durationMs });
                assertCanEdit();
                return { url: file.url, mimeType: file.mimeType, width: file.width, height: file.height, durationMs: file.durationMs };
            },
            generateText: async (prompt, options) => {
                assertCanEdit();
                const config = { ...buildGenerationConfig(effectiveConfig, undefined, "text"), ...(options?.model ? { model: options.model } : {}) };
                ensureReady(config, "text");
                const messages: AiTextMessage[] = [...(options?.system ? [{ role: "system" as const, content: options.system }] : []), { role: "user" as const, content: prompt }];
                const text = await requestImageQuestion(config, messages, (delta) => options?.onDelta?.(delta), { signal: options?.signal });
                await recordDurableOutput({ status: "success", kind: "text", origin: "ai", source: "plugin-host", title: prompt.slice(0, 32), prompt, model: config.model, text });
                assertCanEdit();
                return { text };
            },
            // List configured models for a capability; labels use the model name without the channel prefix.
            listModels: (capability) => effectiveConfig.channelMode === "remote"
                ? activeRemoteModels(capability as ModelCapability | undefined).map(model => ({ value: model.id, label: model.displayName || model.model || model.id }))
                : selectableModelsByCapability(effectiveConfig, capability as ModelCapability | undefined).map((value) => ({ value, label: decodeChannelModel(value)?.model || value })),
            defaultModel: (capability) => buildGenerationConfig(effectiveConfig, undefined, capability).model,
        };
    }, [assertCanEdit, effectiveConfig, isAiConfigReady, t]);

    const updatePluginMetadata = useCallback(
        (nodeId: string, patch: CanvasNodeMetadata) => {
            assertCanEdit();
            const node = nodesRef.current.find((item) => item.id === nodeId);
            const content = typeof patch.content === "string" ? patch.content : "";
            if (node?.type === "panorama:viewer" && content.startsWith("data:image/")) {
                const { content: _content, storageKey: _storageKey, naturalWidth: _naturalWidth, naturalHeight: _naturalHeight, bytes: _bytes, mimeType: _mimeType, status: _status, ...nonMediaPatch } = patch;
                // Controls such as interaction mode remain responsive while the image is written.
                if (Object.keys(nonMediaPatch).length > 0) setNodes((prev) => canEdit() ? prev.map((item) => (item.id === nodeId ? { ...item, metadata: { ...item.metadata, ...nonMediaPatch } } : item)) : prev);
                const operation = mediaOperations.begin(node);
                void uploadImage(content, { signal: operation.signal })
                    .then(async (image) => {
                        const record = await recordDurableOutput({ status: "success", kind: "image", origin: "upload", source: "canvas-upload", title: node.title, storageKey: image.storageKey, width: image.width, height: image.height, bytes: image.bytes, mimeType: image.mimeType });
                        operation.assertActive();
                        operation.commit(() => {
                            setNodes((prev) => prev.map((item) => (item.id === nodeId ? { ...item, metadata: { ...replaceImageMetadata(item.metadata, image), generationHistoryRecordId: record?.id } } : item)));
                        });
                    })
                    .catch((error) => {
                        if (!operation.signal.aborted && !isAbort(error)) message.error("图片保存失败，请重试");
                    })
                    .finally(() => operation.dispose());
                return;
            }
            setNodes((prev) => canEdit() ? prev.map((item) => (item.id === nodeId ? { ...item, metadata: { ...item.metadata, ...patch } } : item)) : prev);
        },
        [assertCanEdit, canEdit, mediaOperations, nodesRef, setNodes],
    );

    const pluginHost = useMemo<CanvasPluginHost>(
        () => ({
            pageScope,
            getNode: (id) => nodesRef.current.find((node) => node.id === id) || null,
            getNodes: () => nodesRef.current,
            getConnections: () => connectionsRef.current,
            getUpstream: (nodeId) =>
                connectionsRef.current
                    .filter((conn) => conn.toNodeId === nodeId)
                    .map((conn) => nodesRef.current.find((node) => node.id === conn.fromNodeId))
                    .filter((node): node is CanvasNodeData => Boolean(node)),
            getDownstream: (nodeId) =>
                connectionsRef.current
                    .filter((conn) => conn.fromNodeId === nodeId)
                    .map((conn) => nodesRef.current.find((node) => node.id === conn.toNodeId))
                    .filter((node): node is CanvasNodeData => Boolean(node)),
            updateNode: (nodeId, patch) => {
                assertCanEdit();
                setNodes((prev) => canEdit() ? prev.map((node) => (node.id === nodeId ? { ...node, ...patch } : node)) : prev);
            },
            updateMetadata: updatePluginMetadata,
            applyOps: (ops) => {
                assertCanEdit();
                applyAgentOps(ops);
            },
            addImageNode: async (sourceNodeId, input, options) => {
                assertCanEdit();
                const initialSource = nodesRef.current.find((node) => node.id === sourceNodeId);
                if (!initialSource) throw new Error("截图来源节点已关闭");
                const operation = mediaOperations.begin(initialSource, options?.signal);
                try {
                    operation.assertActive();
                    const { image, historyId } = await prepareCanvasImageBlob(input, mediaScope, { source: "plugin-host", title: options?.title || "全景截图" }, operation.signal);
                    operation.assertActive();
                    const source = nodesRef.current.find((node) => node.id === sourceNodeId);
                    if (!source) throw new DOMException("截图来源节点已关闭", "AbortError");
                    const title = options?.title || "全景截图";
                    const position = options?.position || nextStaggeredCanvasPosition({ x: source.position.x + source.width + 80, y: source.position.y }, nodesRef.current);
                    const id = nanoid();
                    const { width, height } = fitCanvasNodeToMedia(
                        { ...NODE_DEFAULT_SIZE.image, position: { x: 0, y: 0 } },
                        image.width,
                        image.height,
                    );
                    operation.commit(() => applyAgentOps([{ type: "add_node", id, nodeType: "image", title, position, width, height, metadata: { ...imageMetadata(image), generationHistoryRecordId: historyId } }]));
                    startCanvasLocalImageResult(image.storageKey);
                    return { id, content: image.url, storageKey: image.storageKey };
                } catch (error) {
                    if (isAbort(error) || isCanvasEditorLost(error)) throw error;
                    throw new Error("图片保存失败，请重试");
                } finally {
                    operation.dispose();
                }
            },
            storeImage: async (input) => {
                assertCanEdit();
                const stored = await uploadImage(input);
                assertCanEdit();
                return stored;
            },
            ai: pluginAi,
            openPanel: (nodeId) => setDialogNodeId(nodeId),
            closePanel: () => setDialogNodeId(null),
        }),
        [pageScope, applyAgentOps, assertCanEdit, pluginAi, updatePluginMetadata, mediaScope],
    );

    const renderPluginPanel = useCallback(
        (panelNode: CanvasNodeData) => {
            const Panel = getNodeDefinition(panelNode.type)?.Panel;
            if (!Panel) return null;
            const ctx = buildNodeContext(pluginHost, panelNode, theme, viewportRef.current.k);
            return <Panel ctx={ctx} onClose={() => setDialogNodeId(null)} />;
        },
        [pluginHost, theme],
    );

    // Build the node toolbar from plugin items and a host-provided interaction/move toggle when enabled.
    const buildNodeToolbarItems = useCallback(
        (node: CanvasNodeData): CanvasNodeToolbarItem[] => {
            const definition = getNodeDefinition(node.type);
            const ctx = buildNodeContext(pluginHost, node, theme, viewportRef.current.k);
            const custom = definition?.toolbar?.(ctx) || [];
            // Show the interaction/move toggle only for nodes with content that are not forced into an interactive state.
            if (!definition?.interactionToggle || !node.metadata?.content || definition.forceInteractive?.(node)) return custom;
            const interactive = Boolean(node.metadata?.interactive);
            const toggle: CanvasNodeToolbarItem = {
                id: "node-interaction-toggle",
                title: t(interactive ? "canvas.plugins.interactiveTitle" : "canvas.plugins.movableTitle"),
                label: t(interactive ? "canvas.plugins.move" : "canvas.plugins.interact"),
                icon: interactive ? "✋" : "🖐",
                active: interactive,
                onClick: () => pluginHost.updateMetadata(node.id, { interactive: !interactive }),
            };
            return [toggle, ...custom];
        },
        [pluginHost, t, theme],
    );

    // Load installed remote plugins on startup.
    useEffect(() => {
        void ensurePluginsLoaded();
    }, []);

    return { pluginHost, renderPluginPanel, buildNodeToolbarItems };
}

function canvasEditorLostError() {
    return Object.assign(new Error("请先确认画布编辑位置"), { code: "CANVAS_EDITOR_LOST", status: 409 });
}

function isAbort(error: unknown) {
    return typeof DOMException !== "undefined" && error instanceof DOMException ? error.name === "AbortError" : Boolean(error && typeof error === "object" && "name" in error && error.name === "AbortError");
}

function isCanvasEditorLost(error: unknown) {
    return Boolean(error && typeof error === "object" && "code" in error && error.code === "CANVAS_EDITOR_LOST");
}
