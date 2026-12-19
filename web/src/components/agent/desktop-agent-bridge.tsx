import { useEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { App } from "antd";
import { nanoid } from "nanoid";

import { audioMetadata, imageMetadata, videoMetadata } from "@/lib/canvas/canvas-node-factory";
import { fitNodeSize } from "@/lib/canvas/canvas-node-size";
import {
    agentCanvasGenerationSize,
    buildAgentWorkflowOps,
    buildCanvasAutoLayoutOps,
    placeAgentCanvasNode,
    placeAgentCanvasNodeInColumn,
    snapshotToPositionedRects,
} from "@/lib/canvas/canvas-agent-layout";
import type { CanvasAgentOp, CanvasAgentSnapshot } from "@/lib/canvas/canvas-agent-ops";
import { isToolRequiringConfirmationSummary } from "@/lib/agent/desktop-agent-helpers";
import { getMediaBlob, readMediaMeta, resolveMediaUrl, uploadMediaFile } from "@/services/file-storage";
import { getImageBlob, readImageUrlMeta, resolveImageUrl, uploadImage } from "@/services/image-storage";
import { hasDesktopMediaBlob } from "@/services/desktop-media-storage";
import { useAgentStore, type AgentCanvasContext } from "@/stores/use-agent-store";
import { useCanvasPreferencesStore } from "@/stores/canvas/use-canvas-preferences-store";
import { useCanvasStore, type CanvasProject } from "@/stores/canvas/use-canvas-store";
import { generationConfigProblem, resolveModelForCapability, useConfigStore } from "@/stores/use-config-store";
import type { CanvasGenerationMode, CanvasNodeData, CanvasNodeMetadata } from "@/types/canvas";
import type { DesktopAgentToolRequest } from "@/types/desktop";

function delay(ms: number) {
    return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

function summarizeNode(node: CanvasNodeData, includeDetails = false) {
    const meta = node.metadata || {};
    const rawText = typeof meta.composerContent === "string" && meta.composerContent
        ? meta.composerContent
        : typeof meta.prompt === "string" && meta.prompt
          ? meta.prompt
          : typeof meta.content === "string"
            ? meta.content
            : "";
    const textPreview = !includeDetails && rawText.length > 360 ? `${rawText.slice(0, 360)}...` : rawText;
    const isMedia = node.type === "image" || node.type === "video" || node.type === "audio";
    const primaryImg = Array.isArray(meta.images) && meta.images.length
        ? meta.images.find((item) => item.id === meta.primaryImageId) || meta.images[0]
        : undefined;
    const storageKey = primaryImg?.storageKey || meta.storageKey;
    return {
        id: node.id,
        type: node.type,
        title: node.title,
        position: node.position,
        width: node.width,
        height: node.height,
        status: meta.status || "idle",
        text: textPreview || undefined,
        model: meta.model || undefined,
        generationMode: meta.generationMode || undefined,
        errorDetails: meta.errorDetails || undefined,
        ...(isMedia
            ? {
                  hasMedia: Boolean(storageKey || (typeof meta.content === "string" && meta.content)),
                  storageKey: storageKey || undefined,
                  mimeType: primaryImg?.mimeType || meta.mimeType || undefined,
                  naturalWidth: primaryImg?.naturalWidth || meta.naturalWidth || undefined,
                  naturalHeight: primaryImg?.naturalHeight || meta.naturalHeight || undefined,
                  imageCount: Array.isArray(meta.images) ? meta.images.length : undefined,
              }
            : {}),
        ...(includeDetails ? { metadata: compactMetadataForDetails(meta) } : {}),
    };
}

function compactMetadataForDetails(meta: Record<string, unknown>) {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(meta)) {
        if (typeof value === "string" && value.startsWith("data:") && value.length > 256) {
            out[key] = `${value.slice(0, 64)}...(${value.length} chars)`;
        } else {
            out[key] = value;
        }
    }
    return out;
}

function summarizeSnapshot(snapshot: CanvasAgentSnapshot | CanvasProject, includeDetails = false) {
    return {
        projectId: "projectId" in snapshot ? snapshot.projectId : snapshot.id,
        title: snapshot.title,
        nodeCount: snapshot.nodes.length,
        connectionCount: snapshot.connections.length,
        selectedNodeIds: "selectedNodeIds" in snapshot ? snapshot.selectedNodeIds : [],
        viewport: snapshot.viewport,
        nodes: snapshot.nodes.map((node) => summarizeNode(node, includeDetails)),
        connections: snapshot.connections,
    };
}

function base64ToBlob(base64: string, mimeType: string) {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
    }
    return new Blob([bytes], { type: mimeType || "application/octet-stream" });
}

async function blobToBase64(blob: Blob) {
    const buffer = await blob.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    let binary = "";
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
}

async function waitForCanvasHydration(timeoutMs = 6000) {
    const deadline = Date.now() + timeoutMs;
    while (!useCanvasStore.getState().hydrated && Date.now() < deadline) {
        await delay(50);
    }
}

export function DesktopAgentBridge() {
    const navigate = useNavigate();
    const { modal } = App.useApp();
    const navigateRef = useRef(navigate);
    navigateRef.current = navigate;
    const modalRef = useRef(modal);
    modalRef.current = modal;

    useEffect(() => {
        const api = typeof window !== "undefined" ? window.desktopApi : undefined;
        if (!api?.isDesktop || typeof api.onAgentToolRequest !== "function") return;

        const confirmIfNeeded = async (req: DesktopAgentToolRequest) => {
            const check = isToolRequiringConfirmationSummary(req.name, req.args, req.executionMode);
            if (!check.required) return;
            const confirmed = await new Promise<boolean>((resolve) => {
                modalRef.current.confirm({
                    title: "外部 AI Agent 请求操作画布",
                    content: check.message,
                    okText: "允许执行",
                    cancelText: "拒绝",
                    centered: true,
                    onOk: () => resolve(true),
                    onCancel: () => resolve(false),
                });
            });
            if (!confirmed) {
                throw new Error("用户在画布上拒绝了本次 Agent 操作");
            }
        };

        const ensureActiveCanvas = async (requestedProjectId?: string, autoCreate = true): Promise<AgentCanvasContext> => {
            await waitForCanvasHydration();
            const currentContext = useAgentStore.getState().canvasContext;
            const cleanId = typeof requestedProjectId === "string" ? requestedProjectId.trim() : "";

            if (cleanId) {
                if (currentContext && currentContext.target.projectId === cleanId) {
                    return currentContext;
                }
                const targetProject = useCanvasStore.getState().openProject(cleanId);
                if (!targetProject) {
                    throw new Error(`找不到画布项目：${cleanId}`);
                }
                navigateRef.current(`/canvas/${cleanId}`);
            } else if (currentContext) {
                return currentContext;
            } else {
                if (!autoCreate) {
                    throw new Error("当前未打开任何画布项目，请先打开或新建画布");
                }
                const newId = useCanvasStore.getState().createProject("Agent 创作画布");
                navigateRef.current(`/canvas/${newId}`);
            }

            const expectedId = cleanId || useCanvasStore.getState().projects[0]?.id;
            const deadline = Date.now() + 6000;
            while (Date.now() < deadline) {
                const ctx = useAgentStore.getState().canvasContext;
                if (ctx && (!expectedId || ctx.target.projectId === expectedId)) {
                    return ctx;
                }
                await delay(60);
            }
            throw new Error("切换到目标画布超时，请确认画布页面已打开");
        };

        const runTool = async (req: DesktopAgentToolRequest): Promise<unknown> => {
            await confirmIfNeeded(req);
            const args = req.args || {};
            const defaultGap = useCanvasPreferencesStore.getState().nodeArrangementGap || 32;

            switch (req.name) {
                case "canvas_list_projects": {
                    await waitForCanvasHydration();
                    const { projects } = useCanvasStore.getState();
                    const keyword = String(args.keyword || "").trim().toLowerCase();
                    const filtered = keyword
                        ? projects.filter((p) => p.title.toLowerCase().includes(keyword))
                        : projects;
                    const pageSize = Math.max(1, Math.min(100, Math.floor(Number(args.pageSize)) || 20));
                    const page = Math.max(1, Math.floor(Number(args.page)) || 1);
                    const start = (page - 1) * pageSize;
                    const activeProjectId = useAgentStore.getState().canvasContext?.target.projectId || null;
                    return {
                        total: filtered.length,
                        page,
                        pageSize,
                        activeProjectId,
                        items: filtered.slice(start, start + pageSize).map((p) => ({
                            id: p.id,
                            title: p.title,
                            isActive: p.id === activeProjectId,
                            nodeCount: p.nodes.length,
                            connectionCount: p.connections.length,
                            createdAt: p.createdAt,
                            updatedAt: p.updatedAt,
                        })),
                    };
                }

                case "canvas_create_project": {
                    await waitForCanvasHydration();
                    const title = typeof args.title === "string" && args.title.trim() ? args.title.trim() : undefined;
                    const newId = useCanvasStore.getState().createProject(title);
                    const ctx = await ensureActiveCanvas(newId, false);
                    return summarizeSnapshot(ctx.snapshot);
                }

                case "canvas_open_project": {
                    const projectId = String(args.projectId || "").trim();
                    if (!projectId) throw new Error("请提供 projectId");
                    const ctx = await ensureActiveCanvas(projectId, false);
                    return summarizeSnapshot(ctx.snapshot);
                }

                case "canvas_get_state": {
                    await waitForCanvasHydration();
                    const includeDetails = Boolean(args.includeDetails);
                    const projectId = typeof args.projectId === "string" ? args.projectId.trim() : "";
                    const current = useAgentStore.getState().canvasContext;
                    if (projectId) {
                        if (current && current.target.projectId === projectId) {
                            return summarizeSnapshot(current.snapshot, includeDetails);
                        }
                        const project = useCanvasStore.getState().openProject(projectId);
                        if (!project) throw new Error(`找不到画布项目：${projectId}`);
                        return summarizeSnapshot(project, includeDetails);
                    }
                    if (current) {
                        return summarizeSnapshot(current.snapshot, includeDetails);
                    }
                    const latest = useCanvasStore.getState().projects[0];
                    if (!latest) {
                        return {
                            projectId: null,
                            title: "",
                            nodeCount: 0,
                            connectionCount: 0,
                            selectedNodeIds: [],
                            nodes: [],
                            connections: [],
                            note: "当前尚无画布项目，可直接调用 canvas_create_project、canvas_create_workflow 或 canvas_generate_* 自动创建并开始创作。",
                        };
                    }
                    return summarizeSnapshot(latest, includeDetails);
                }

                case "canvas_get_selection": {
                    const ctx = await ensureActiveCanvas(undefined, false);
                    const snap = ctx.snapshot;
                    const selectedSet = new Set(snap.selectedNodeIds);
                    const selectedNodes = snap.nodes.filter((n) => selectedSet.has(n.id));
                    const connectingEdges = snap.connections.filter(
                        (c) => selectedSet.has(c.fromNodeId) || selectedSet.has(c.toNodeId),
                    );
                    const upstreamIds = new Set(connectingEdges.filter((e) => selectedSet.has(e.toNodeId)).map((e) => e.fromNodeId));
                    const downstreamIds = new Set(connectingEdges.filter((e) => selectedSet.has(e.fromNodeId)).map((e) => e.toNodeId));
                    return {
                        projectId: snap.projectId,
                        selectedNodeIds: snap.selectedNodeIds,
                        selectedNodes: selectedNodes.map((n) => summarizeNode(n, true)),
                        upstreamNodes: snap.nodes.filter((n) => upstreamIds.has(n.id) && !selectedSet.has(n.id)).map((n) => summarizeNode(n)),
                        downstreamNodes: snap.nodes.filter((n) => downstreamIds.has(n.id) && !selectedSet.has(n.id)).map((n) => summarizeNode(n)),
                        connectingEdges,
                    };
                }

                case "canvas_import_local_media": {
                    const items = Array.isArray(args.items) ? args.items : [];
                    if (!items.length) throw new Error("请至少提供一个要导入的本地文件或媒体项");
                    const ctx = await ensureActiveCanvas(typeof args.projectId === "string" ? args.projectId : undefined, true);
                    const virtualNodes = snapshotToPositionedRects(ctx.snapshot.nodes);
                    const rootBatchOriginX = virtualNodes.length
                        ? Math.max(...virtualNodes.map((n) => n.position.x + n.size.width)) + defaultGap
                        : 0;
                    const ops: CanvasAgentOp[] = [];
                    const importedNodes: Array<Record<string, unknown>> = [];

                    for (const rawItem of items) {
                        const item = (rawItem || {}) as {
                            filePath?: string;
                            url?: string;
                            kind?: "image" | "video" | "audio";
                            title?: string;
                            sourceNodeIds?: string[];
                            x?: number;
                            y?: number;
                        };
                        let sourceInput: string | Blob = "";
                        let guessedKind = item.kind;
                        let defaultTitle = item.title || "";

                        let size: { width: number; height: number } | undefined;
                        let metadata: CanvasNodeMetadata | undefined;

                        if (item.filePath && item.filePath.trim()) {
                            if (typeof api.importLocalMediaFileForAgent === "function") {
                                // Fast path: copy directly on disk into data/media/ without 700MB base64 IPC round-trip.
                                const direct = await api.importLocalMediaFileForAgent(item.filePath);
                                guessedKind = guessedKind || direct.kind;
                                defaultTitle = defaultTitle || direct.fileName;
                                if (guessedKind === "video") {
                                    const url = (await resolveMediaUrl(direct.storageKey)) || undefined;
                                    const meta = url ? await readMediaMeta(url, "video").catch(() => ({} as { width?: number; height?: number; durationMs?: number })) : {};
                                    const uploaded = { storageKey: direct.storageKey, url, bytes: direct.bytes, mimeType: direct.mimeType, ...meta };
                                    size = uploaded.width && uploaded.height ? fitNodeSize(uploaded.width, uploaded.height) : agentCanvasGenerationSize("16:9", "video");
                                    metadata = videoMetadata(uploaded);
                                    defaultTitle = defaultTitle || "导入视频";
                                } else if (guessedKind === "audio") {
                                    const url = (await resolveMediaUrl(direct.storageKey)) || undefined;
                                    const meta = url ? await readMediaMeta(url, "audio").catch(() => ({} as { durationMs?: number })) : {};
                                    const uploaded = { storageKey: direct.storageKey, url, bytes: direct.bytes, mimeType: direct.mimeType, ...meta };
                                    size = agentCanvasGenerationSize(undefined, "audio");
                                    metadata = audioMetadata(uploaded);
                                    defaultTitle = defaultTitle || "导入音频";
                                } else {
                                    const url = (await resolveImageUrl(direct.storageKey)) || undefined;
                                    const meta = url ? await readImageUrlMeta(url).catch(() => null) : null;
                                    const uploaded = { storageKey: direct.storageKey, url, bytes: direct.bytes, mimeType: direct.mimeType, ...(meta || {}) };
                                    size = fitNodeSize(uploaded.width || 1024, uploaded.height || 1024);
                                    metadata = imageMetadata(uploaded);
                                    defaultTitle = defaultTitle || "导入图片";
                                }
                            } else {
                                const fileData = await api.readLocalFileForAgent(item.filePath);
                                sourceInput = base64ToBlob(fileData.bufferBase64, fileData.mimeType);
                                defaultTitle = defaultTitle || fileData.fileName;
                                if (!guessedKind) {
                                    if (fileData.mimeType.startsWith("video/")) guessedKind = "video";
                                    else if (fileData.mimeType.startsWith("audio/")) guessedKind = "audio";
                                    else guessedKind = "image";
                                }
                            }
                        } else if (item.url && item.url.trim()) {
                            sourceInput = item.url.trim();
                            if (!guessedKind) {
                                if (/\.(mp4|mov|webm|mkv)(\?|$)/i.test(sourceInput) || sourceInput.startsWith("data:video/")) {
                                    guessedKind = "video";
                                } else if (/\.(mp3|wav|ogg|m4a|aac|flac)(\?|$)/i.test(sourceInput) || sourceInput.startsWith("data:audio/")) {
                                    guessedKind = "audio";
                                } else {
                                    guessedKind = "image";
                                }
                            }
                        } else {
                            throw new Error("每个导入项必须提供 filePath 或 url");
                        }

                        const nodeId = `${guessedKind}-${nanoid(8)}`;
                        if (!size || !metadata) {
                            if (guessedKind === "video") {
                                const uploaded = await uploadMediaFile(sourceInput, "video", { kind: "video" });
                                size = uploaded.width && uploaded.height
                                    ? fitNodeSize(uploaded.width, uploaded.height)
                                    : agentCanvasGenerationSize("16:9", "video");
                                metadata = videoMetadata(uploaded);
                                defaultTitle = defaultTitle || "导入视频";
                            } else if (guessedKind === "audio") {
                                const uploaded = await uploadMediaFile(sourceInput, "audio", { kind: "audio" });
                                size = agentCanvasGenerationSize(undefined, "audio");
                                metadata = audioMetadata(uploaded);
                                defaultTitle = defaultTitle || "导入音频";
                            } else {
                                const uploaded = await uploadImage(sourceInput);
                                size = fitNodeSize(uploaded.width || 1024, uploaded.height || 1024);
                                metadata = imageMetadata(uploaded);
                                defaultTitle = defaultTitle || "导入图片";
                            }
                        }

                        const sourceIds = Array.isArray(item.sourceNodeIds) ? item.sourceNodeIds : [];
                        const position = typeof item.x === "number" && typeof item.y === "number"
                            ? { x: item.x, y: item.y }
                            : sourceIds.length
                              ? placeAgentCanvasNode(virtualNodes, sourceIds, size, defaultGap)
                              : placeAgentCanvasNodeInColumn(virtualNodes, { x: rootBatchOriginX, y: 0 }, size, defaultGap);
                        virtualNodes.push({ id: nodeId, position, size });

                        ops.push({
                            type: "add_node",
                            id: nodeId,
                            nodeType: guessedKind,
                            title: defaultTitle,
                            position,
                            width: Math.round(size.width),
                            height: Math.round(size.height),
                            metadata,
                        });
                        for (const fromNodeId of sourceIds) {
                            ops.push({ type: "connect_nodes", fromNodeId, toNodeId: nodeId });
                        }
                        importedNodes.push({ id: nodeId, type: guessedKind, title: defaultTitle, position, ...size });
                    }

                    if (importedNodes.length) {
                        ops.push({ type: "select_nodes", ids: importedNodes.map((n) => String(n.id)) });
                    }
                    const next = ctx.applyOps(ops);
                    return {
                        projectId: next.projectId,
                        importedNodes,
                    };
                }

                case "canvas_create_text_nodes": {
                    const items = Array.isArray(args.items) ? args.items : [];
                    if (!items.length) throw new Error("请至少提供一个文本卡片内容");
                    const gap = typeof args.gap === "number" ? args.gap : defaultGap;
                    const ctx = await ensureActiveCanvas(typeof args.projectId === "string" ? args.projectId : undefined, true);
                    const virtualNodes = snapshotToPositionedRects(ctx.snapshot.nodes);
                    const rootBatchOriginX = virtualNodes.length
                        ? Math.max(...virtualNodes.map((n) => n.position.x + n.size.width)) + gap
                        : 0;
                    const ops: CanvasAgentOp[] = [];
                    const createdNodes: Array<Record<string, unknown>> = [];

                    for (const rawItem of items) {
                        const item = (rawItem || {}) as {
                            id?: string;
                            title?: string;
                            text?: string;
                            sourceNodeIds?: string[];
                            width?: number;
                            height?: number;
                            x?: number;
                            y?: number;
                        };
                        const id = item.id?.trim() || `text-${nanoid(8)}`;
                        const size = {
                            width: Math.max(160, Math.round(item.width || 340)),
                            height: Math.max(100, Math.round(item.height || 240)),
                        };
                        const sourceIds = Array.isArray(item.sourceNodeIds) ? item.sourceNodeIds : [];
                        const pos = typeof item.x === "number" && typeof item.y === "number"
                            ? { x: item.x, y: item.y }
                            : sourceIds.length
                              ? placeAgentCanvasNode(virtualNodes, sourceIds, size, gap)
                              : placeAgentCanvasNodeInColumn(virtualNodes, { x: rootBatchOriginX, y: 0 }, size, gap);
                        virtualNodes.push({ id, position: pos, size });
                        ops.push({
                            type: "add_node",
                            id,
                            nodeType: "text",
                            title: item.title || "文本卡片",
                            position: pos,
                            width: size.width,
                            height: size.height,
                            metadata: { content: item.text || "", status: "success", fontSize: 14 },
                        });
                        for (const fromNodeId of sourceIds) {
                            ops.push({ type: "connect_nodes", fromNodeId, toNodeId: id });
                        }
                        createdNodes.push({ id, title: item.title || "文本卡片", position: pos, ...size });
                    }

                    ops.push({ type: "select_nodes", ids: createdNodes.map((n) => String(n.id)) });
                    const next = ctx.applyOps(ops);
                    return { projectId: next.projectId, createdNodes };
                }

                case "canvas_create_workflow": {
                    const ctx = await ensureActiveCanvas(typeof args.projectId === "string" ? args.projectId : undefined, true);
                    const gap = typeof args.gap === "number" ? args.gap : defaultGap;
                    const rawNodes = Array.isArray(args.nodes) ? args.nodes : [];
                    if (!rawNodes.length) throw new Error("workflow.nodes 不能为空");

                    // Validate any autoRun generation models upfront so users don't get broken nodes.
                    const aiConfig = useConfigStore.getState().config;
                    const normalizedNodes = rawNodes.map((item) => {
                        const obj = { ...(item as Record<string, unknown>) };
                        const mode = (obj.generationMode ||
                            (obj.nodeType === "image" || obj.nodeType === "video" || obj.nodeType === "audio"
                                ? obj.nodeType
                                : undefined)) as CanvasGenerationMode | undefined;
                        if (obj.autoRun && mode) {
                            const selectedModel = resolveModelForCapability(
                                aiConfig,
                                typeof obj.model === "string" ? obj.model : undefined,
                                mode,
                            );
                            const problem = generationConfigProblem(aiConfig, selectedModel, mode);
                            if (problem) throw new Error(problem);
                            obj.model = selectedModel;
                            obj.generationMode = mode;
                        }
                        if (typeof obj.aspectRatio === "string") {
                            if (mode === "image" || obj.nodeType === "image") obj.imageAspectRatio = obj.aspectRatio;
                            if (mode === "video" || obj.nodeType === "video") obj.videoAspectRatio = obj.aspectRatio;
                        }
                        return obj;
                    });

                    const workflow = buildAgentWorkflowOps(
                        ctx.snapshot,
                        {
                            nodes: normalizedNodes as Parameters<typeof buildAgentWorkflowOps>[1]["nodes"],
                            edges: Array.isArray(args.edges) ? (args.edges as Array<{ from: string; to: string }>) : [],
                            gap,
                        },
                        defaultGap,
                    );
                    const next = ctx.applyOps(workflow.ops);
                    return {
                        projectId: next.projectId,
                        createdNodes: workflow.createdNodes,
                        createdConnections: workflow.createdConnections,
                    };
                }

                case "canvas_connect_nodes": {
                    const pairs = Array.isArray(args.connections) ? args.connections : [];
                    if (!pairs.length) throw new Error("请提供至少一条连线");
                    const ctx = await ensureActiveCanvas(typeof args.projectId === "string" ? args.projectId : undefined, false);
                    const ops: CanvasAgentOp[] = pairs.map((c) => ({
                        type: "connect_nodes",
                        fromNodeId: String((c as { fromNodeId?: string }).fromNodeId || ""),
                        toNodeId: String((c as { toNodeId?: string }).toNodeId || ""),
                    }));
                    const next = ctx.applyOps(ops);
                    return { projectId: next.projectId, connectionCount: next.connections.length, connections: next.connections };
                }

                case "canvas_disconnect_nodes": {
                    const ctx = await ensureActiveCanvas(typeof args.projectId === "string" ? args.projectId : undefined, false);
                    const ids = new Set<string>(Array.isArray(args.connectionIds) ? args.connectionIds.map(String) : []);
                    if (Array.isArray(args.pairs)) {
                        for (const pair of args.pairs as Array<{ fromNodeId?: string; toNodeId?: string }>) {
                            for (const conn of ctx.snapshot.connections) {
                                if (conn.fromNodeId === pair.fromNodeId && conn.toNodeId === pair.toNodeId) {
                                    ids.add(conn.id);
                                }
                            }
                        }
                    }
                    const next = ctx.applyOps([
                        {
                            type: "delete_connections",
                            ids: Array.from(ids),
                            all: Boolean(args.all),
                        },
                    ]);
                    return { projectId: next.projectId, connectionCount: next.connections.length };
                }

                case "canvas_update_nodes": {
                    const items = Array.isArray(args.items) ? args.items : [];
                    if (!items.length) throw new Error("请提供需要更新的节点列表");
                    const ctx = await ensureActiveCanvas(typeof args.projectId === "string" ? args.projectId : undefined, false);
                    const ops: CanvasAgentOp[] = items.map((raw) => {
                        const item = raw as {
                            id: string;
                            title?: string;
                            text?: string;
                            prompt?: string;
                            x?: number;
                            y?: number;
                            width?: number;
                            height?: number;
                            metadata?: Record<string, unknown>;
                        };
                        const existing = ctx.snapshot.nodes.find((n) => n.id === item.id);
                        const patch: Partial<CanvasNodeData> = {};
                        if (item.title !== undefined) patch.title = item.title;
                        if (item.width !== undefined) patch.width = item.width;
                        if (item.height !== undefined) patch.height = item.height;
                        if (item.x !== undefined || item.y !== undefined) {
                            patch.position = {
                                x: item.x ?? existing?.position.x ?? 0,
                                y: item.y ?? existing?.position.y ?? 0,
                            };
                        }
                        const metadata: CanvasNodeMetadata = { ...(item.metadata as CanvasNodeMetadata | undefined) };
                        if (item.text !== undefined) metadata.content = item.text;
                        if (item.prompt !== undefined) metadata.prompt = item.prompt;
                        return {
                            type: "update_node" as const,
                            id: item.id,
                            ...(Object.keys(patch).length ? { patch } : {}),
                            ...(Object.keys(metadata).length ? { metadata } : {}),
                        };
                    });
                    const next = ctx.applyOps(ops);
                    return { projectId: next.projectId, updatedCount: ops.length };
                }

                case "canvas_delete_nodes": {
                    const ids = Array.isArray(args.ids) ? args.ids.map(String).filter(Boolean) : [];
                    if (!ids.length) throw new Error("请提供要删除的节点 ID");
                    const ctx = await ensureActiveCanvas(typeof args.projectId === "string" ? args.projectId : undefined, false);
                    const next = ctx.applyOps([{ type: "delete_node", ids }]);
                    return { projectId: next.projectId, remainingNodeCount: next.nodes.length };
                }

                case "canvas_auto_layout": {
                    const ctx = await ensureActiveCanvas(typeof args.projectId === "string" ? args.projectId : undefined, false);
                    const result = buildCanvasAutoLayoutOps(ctx.snapshot, {
                        nodeIds: Array.isArray(args.nodeIds) ? args.nodeIds.map(String) : undefined,
                        horizontalGap: typeof args.horizontalGap === "number" ? args.horizontalGap : 72,
                        verticalGap: typeof args.verticalGap === "number" ? args.verticalGap : defaultGap,
                    });
                    if (result.ops.length) {
                        ctx.applyOps(result.ops);
                    }
                    return {
                        projectId: ctx.snapshot.projectId,
                        movedCount: result.movedCount,
                        totalArranged: result.layout.length,
                        layout: result.layout,
                    };
                }

                case "canvas_generate":
                case "canvas_generate_image":
                case "canvas_generate_video":
                case "canvas_generate_audio":
                case "canvas_generate_text": {
                    const modeFromName = req.name === "canvas_generate"
                        ? (args.mode as CanvasGenerationMode)
                        : (req.name.replace("canvas_generate_", "") as CanvasGenerationMode);
                    const mode: CanvasGenerationMode =
                        modeFromName === "video" || modeFromName === "audio" || modeFromName === "text" ? modeFromName : "image";

                    const ctx = await ensureActiveCanvas(typeof args.projectId === "string" ? args.projectId : undefined, true);
                    const aiConfig = useConfigStore.getState().config;
                    const resolvedModel = resolveModelForCapability(
                        aiConfig,
                        typeof args.model === "string" ? args.model : undefined,
                        mode,
                    );
                    const configProblem = generationConfigProblem(aiConfig, resolvedModel, mode);
                    if (configProblem) {
                        throw new Error(configProblem);
                    }

                    const referenceNodeIds = Array.isArray(args.referenceNodeIds)
                        ? args.referenceNodeIds.map(String).filter(Boolean)
                        : [];
                    const existingNodeId = typeof args.nodeId === "string" ? args.nodeId.trim() : "";
                    const rawPrompt = typeof args.prompt === "string" ? args.prompt : "";

                    let targetNodeId = existingNodeId;
                    const ops: CanvasAgentOp[] = [];

                    const aspect = typeof args.aspectRatio === "string" ? args.aspectRatio : typeof args.size === "string" ? args.size : undefined;
                    const extraMetadata: Record<string, unknown> = {
                        model: resolvedModel,
                        generationMode: mode,
                        ...(args.size !== undefined ? { size: args.size } : {}),
                        ...(aspect && mode === "image" ? { imageAspectRatio: aspect } : {}),
                        ...(aspect && mode === "video" ? { videoAspectRatio: aspect } : {}),
                        ...(args.quality !== undefined ? { quality: args.quality } : {}),
                        ...(args.count !== undefined ? { count: args.count } : {}),
                        ...(args.seconds !== undefined ? { seconds: String(args.seconds) } : {}),
                        ...(args.vquality !== undefined ? { vquality: String(args.vquality) } : {}),
                        ...(args.videoMode !== undefined ? { videoMode: args.videoMode } : {}),
                        ...(args.generateAudio !== undefined ? { generateAudio: String(args.generateAudio) } : {}),
                        ...(args.audioVoice !== undefined ? { audioVoice: args.audioVoice } : {}),
                    };

                    let finalPrompt = rawPrompt;
                    if (existingNodeId) {
                        const existingNode = ctx.snapshot.nodes.find((n) => n.id === existingNodeId);
                        if (!existingNode) throw new Error(`找不到要生成的节点：${existingNodeId}`);
                        for (const refId of referenceNodeIds) {
                            ops.push({ type: "connect_nodes", fromNodeId: refId, toNodeId: existingNodeId });
                        }
                        if (!finalPrompt.trim()) {
                            finalPrompt = String(existingNode.metadata?.composerContent || existingNode.metadata?.prompt || existingNode.metadata?.content || "");
                        }
                        ops.push({
                            type: "update_node",
                            id: existingNodeId,
                            metadata: {
                                ...extraMetadata,
                                ...(rawPrompt.trim() ? { prompt: rawPrompt, content: rawPrompt } : {}),
                            },
                        });
                    } else {
                        if (!rawPrompt.trim() && !referenceNodeIds.length) {
                            throw new Error("请提供生成提示词 prompt 或参考节点 referenceNodeIds");
                        }
                        targetNodeId = `text-${nanoid(8)}`;
                        const size = { width: 340, height: 240 };
                        const position = typeof args.x === "number" && typeof args.y === "number"
                            ? { x: args.x, y: args.y }
                            : placeAgentCanvasNode(snapshotToPositionedRects(ctx.snapshot.nodes), referenceNodeIds, size, defaultGap);
                        const mentionedIds = new Set([...rawPrompt.matchAll(/@\[node:([\w-]+)\]/g)].map((m) => m[1]));
                        const refTokens = referenceNodeIds.filter((id) => !mentionedIds.has(id)).map((id) => `@[node:${id}]`);
                        finalPrompt = [rawPrompt, ...refTokens].filter((part) => part.trim()).join("\n");
                        const modeTitleMap: Record<CanvasGenerationMode, string> = {
                            image: "图片生成",
                            video: "视频生成",
                            audio: "音频生成",
                            text: "文本生成",
                        };
                        ops.push({
                            type: "add_node",
                            id: targetNodeId,
                            nodeType: "text",
                            title: typeof args.title === "string" && args.title.trim() ? args.title.trim() : modeTitleMap[mode],
                            position,
                            ...size,
                            metadata: {
                                content: rawPrompt,
                                status: "idle",
                                fontSize: 14,
                                prompt: finalPrompt,
                                ...extraMetadata,
                            },
                        });
                        for (const refId of referenceNodeIds) {
                            ops.push({ type: "connect_nodes", fromNodeId: refId, toNodeId: targetNodeId });
                        }
                    }

                    ops.push({ type: "select_nodes", ids: [targetNodeId] });
                    ops.push({ type: "run_generation", nodeId: targetNodeId, mode, prompt: finalPrompt });
                    ctx.applyOps(ops);

                    if (!args.waitForCompletion) {
                        return {
                            ok: true,
                            projectId: ctx.snapshot.projectId,
                            triggerNodeId: targetNodeId,
                            mode,
                            model: resolvedModel,
                            status: "started",
                            hint: "已提交画布生成任务，可稍后用 generation_get_status 查询完成状态。",
                        };
                    }

                    const timeoutSec = Math.min(600, Math.max(5, Number(args.timeoutSeconds) || 120));
                    const deadline = Date.now() + timeoutSec * 1000;
                    const initialTriggerNode = ctx.snapshot.nodes.find((n) => n.id === targetNodeId);
                    const initialRunId = initialTriggerNode?.metadata?.generationRunId || "";
                    const initialStorageKey = initialTriggerNode?.metadata?.storageKey || "";
                    const initialContent = initialTriggerNode?.metadata?.content || "";
                    const initialChildIds = new Set(
                        ctx.snapshot.connections
                            .filter((c) => c.fromNodeId === targetNodeId)
                            .map((c) => c.toNodeId),
                    );
                    let sawTriggerRunning = false;

                    // Give queueMicrotask inside useAgentBridge a brief moment to kick off generation
                    await delay(120);

                    while (Date.now() < deadline) {
                        const latestCtx = useAgentStore.getState().canvasContext;
                        if (!latestCtx || latestCtx.target.projectId !== ctx.target.projectId) {
                            throw new Error("生成过程中画布已切换或关闭");
                        }
                        const snap = latestCtx.snapshot;
                        const childIds = snap.connections
                            .filter((c) => c.fromNodeId === targetNodeId)
                            .map((c) => c.toNodeId);
                        // Only match newly created child nodes (never stale pre-existing children from prior runs).
                        const newChildNodes = snap.nodes.filter(
                            (n) => childIds.includes(n.id) && !initialChildIds.has(n.id),
                        );
                        const triggerNode = snap.nodes.find((n) => n.id === targetNodeId);
                        const triggerStatus = triggerNode?.metadata?.status;
                        if (triggerStatus === "loading") sawTriggerRunning = true;
                        const triggerUpdatedForNewRun = Boolean(
                            triggerNode && (
                                sawTriggerRunning
                                || (triggerNode.metadata?.generationRunId && triggerNode.metadata.generationRunId !== initialRunId)
                                || (triggerNode.metadata?.storageKey && triggerNode.metadata.storageKey !== initialStorageKey)
                                || (triggerNode.metadata?.content && triggerNode.metadata.content !== initialContent)
                            ),
                        );

                        if (mode === "text" && triggerNode && (!existingNodeId || triggerUpdatedForNewRun)) {
                            if (triggerStatus === "success" || triggerStatus === "error") {
                                return {
                                    ok: triggerStatus === "success",
                                    projectId: snap.projectId,
                                    triggerNodeId: targetNodeId,
                                    resultNodes: [summarizeNode(triggerNode, true)],
                                };
                            }
                        } else if (newChildNodes.length) {
                            const allSettled = newChildNodes.every((n) => {
                                const st = n.metadata?.status;
                                return st === "success" || st === "error";
                            });
                            if (allSettled) {
                                const anySucceeded = newChildNodes.some((n) => n.metadata?.status === "success");
                                return {
                                    ok: anySucceeded,
                                    projectId: snap.projectId,
                                    triggerNodeId: targetNodeId,
                                    resultNodes: newChildNodes.map((n) => summarizeNode(n, true)),
                                };
                            }
                        } else if (existingNodeId && triggerNode && triggerUpdatedForNewRun && (triggerStatus === "success" || triggerStatus === "error")) {
                            return {
                                ok: triggerStatus === "success",
                                projectId: snap.projectId,
                                triggerNodeId: targetNodeId,
                                resultNodes: [summarizeNode(triggerNode, true)],
                                ...(triggerStatus === "error" ? { error: triggerNode.metadata?.errorDetails || "生成失败" } : {}),
                            };
                        } else if (triggerStatus === "error" && (!existingNodeId || triggerUpdatedForNewRun)) {
                            return {
                                ok: false,
                                projectId: snap.projectId,
                                triggerNodeId: targetNodeId,
                                error: triggerNode?.metadata?.errorDetails || "生成失败",
                            };
                        }
                        await delay(450);
                    }

                    return {
                        ok: true,
                        timedOut: true,
                        projectId: ctx.snapshot.projectId,
                        triggerNodeId: targetNodeId,
                        status: "running",
                        hint: `已等待 ${timeoutSec} 秒仍在生成中，请稍后使用 generation_get_status 查询完成状态。`,
                    };
                }

                case "generation_get_status": {
                    const ctx = await ensureActiveCanvas(typeof args.projectId === "string" ? args.projectId : undefined, false);
                    const filterIds = Array.isArray(args.nodeIds) && args.nodeIds.length
                        ? new Set(args.nodeIds.map(String))
                        : null;
                    const nodes = ctx.snapshot.nodes.filter((n) => (filterIds ? filterIds.has(n.id) : Boolean(n.metadata?.status)));
                    return {
                        projectId: ctx.snapshot.projectId,
                        items: nodes.map((n) => ({
                            id: n.id,
                            type: n.type,
                            title: n.title,
                            status: n.metadata?.status || "idle",
                            model: n.metadata?.model || undefined,
                            errorDetails: n.metadata?.errorDetails || undefined,
                            storageKey: n.metadata?.storageKey || undefined,
                        })),
                    };
                }

                case "canvas_get_node_media": {
                    const nodeId = String(args.nodeId || "").trim();
                    if (!nodeId) throw new Error("请提供 nodeId");
                    const ctx = await ensureActiveCanvas(typeof args.projectId === "string" ? args.projectId : undefined, false);
                    const node = ctx.snapshot.nodes.find((n) => n.id === nodeId);
                    if (!node) throw new Error(`当前画布中找不到节点：${nodeId}`);

                    const meta = node.metadata || {};
                    const primaryImg = Array.isArray(meta.images) && meta.images.length
                        ? meta.images.find((item) => item.id === meta.primaryImageId) || meta.images[0]
                        : undefined;
                    const storageKey = primaryImg?.storageKey || meta.storageKey;
                    const includeImage = args.includeBase64Image !== false;
                    const hasDiskCopy = storageKey ? await hasDesktopMediaBlob(storageKey) : false;
                    if (hasDiskCopy && storageKey && (node.type !== "image" || !includeImage)) {
                        const diskMeta = await api.hasMediaFile?.(storageKey);
                        const mimeType = (diskMeta && diskMeta.exists ? diskMeta.mimeType : "") || primaryImg?.mimeType || meta.mimeType || "application/octet-stream";
                        const exported = await api.exportAgentMediaFile({
                            storageKey,
                            bytesBase64: "",
                            mimeType,
                            suggestedName: node.title || node.id,
                            outputDir: typeof args.outputDir === "string" ? args.outputDir : undefined,
                        });
                        return {
                            nodeId: node.id,
                            kind: node.type,
                            title: node.title,
                            mimeType: exported.mimeType,
                            bytes: exported.bytes,
                            width: primaryImg?.naturalWidth || meta.naturalWidth || undefined,
                            height: primaryImg?.naturalHeight || meta.naturalHeight || undefined,
                            localFilePath: exported.localFilePath,
                        };
                    }

                    let blob: Blob | null = null;
                    if (storageKey) {
                        if (node.type === "image" || storageKey.startsWith("image:")) {
                            blob = await getImageBlob(storageKey);
                        } else {
                            blob = await getMediaBlob(storageKey);
                        }
                    }
                    if (!blob && typeof meta.content === "string" && meta.content.trim()) {
                        if (meta.content.startsWith("data:") || /^https?:\/\//i.test(meta.content)) {
                            const res = await fetch(meta.content);
                            if (res.ok) blob = await res.blob();
                        }
                    }
                    if (!blob) {
                        throw new Error(`节点 ${nodeId} 目前没有可导出的图片、视频或音频文件`);
                    }

                    const mimeType = blob.type || primaryImg?.mimeType || meta.mimeType || "application/octet-stream";
                    const bytesBase64 = await blobToBase64(blob);
                    const exported = await api.exportAgentMediaFile({
                        ...(hasDiskCopy && storageKey ? { storageKey } : {}),
                        bytesBase64,
                        mimeType,
                        suggestedName: node.title || node.id,
                        outputDir: typeof args.outputDir === "string" ? args.outputDir : undefined,
                    });

                    const includeBase64Block = includeImage && mimeType.startsWith("image/") && blob.size <= 10 * 1024 * 1024;
                    return {
                        nodeId: node.id,
                        kind: node.type,
                        title: node.title,
                        mimeType: exported.mimeType,
                        bytes: exported.bytes,
                        width: primaryImg?.naturalWidth || meta.naturalWidth || undefined,
                        height: primaryImg?.naturalHeight || meta.naturalHeight || undefined,
                        localFilePath: exported.localFilePath,
                        ...(includeBase64Block
                            ? {
                                  _mcpImageBlock: {
                                      type: "image",
                                      mimeType: exported.mimeType,
                                      data: bytesBase64,
                                  },
                              }
                            : {}),
                    };
                }

                case "canvas_apply_ops": {
                    const ops = Array.isArray(args.ops) ? (args.ops as CanvasAgentOp[]) : [];
                    if (!ops.length) throw new Error("ops 不能为空");
                    const ctx = await ensureActiveCanvas(typeof args.projectId === "string" ? args.projectId : undefined, true);
                    const next = ctx.applyOps(ops);
                    return summarizeSnapshot(next);
                }

                default:
                    throw new Error(`未知画布工具：${req.name}`);
            }
        };

        const unsubscribe = api.onAgentToolRequest((req) => runTool(req));
        (window as unknown as { __qiguangAgentBridgeMounted?: boolean }).__qiguangAgentBridgeMounted = true;
        api.notifyAgentBridgeReady();
        return () => {
            (window as unknown as { __qiguangAgentBridgeMounted?: boolean }).__qiguangAgentBridgeMounted = false;
            unsubscribe?.();
        };
    }, []);

    return null;
}
