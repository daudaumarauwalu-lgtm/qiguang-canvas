import { nanoid } from "nanoid";
import { restoreCanvasCloudDocument } from "@/lib/canvas/canvas-cloud-document";
import { getCanvasTextNodeContent } from "@/lib/canvas/canvas-text-node-content";
import { getCanvasProjectSnapshot, listCanvasProjectSnapshots } from "@/services/api/canvas-project-snapshots";
import { listCanvasProjectChanges } from "@/services/api/canvas-project-changes";
import { prepareCanvasSnapshotRestore } from "@/services/canvas-snapshot-restore";
import type { CanvasNodeData, CanvasConnection, CanvasNodeMetadata } from "@/types/canvas";
import type { CanvasChangeRecord } from "@/types/canvas-change-records";

export type RecoveryField = "position" | "size" | "prompt" | "text" | "media";
export type CanvasRecoveryRequest = {
    action: "inspect" | "prepare" | "apply";
    snapshotId?: string;
    before?: string;
    selections?: { nodeId: string; fields?: RecoveryField[] }[];
    edgeIds?: string[];
    planId?: string;
    acknowledgeUnknown?: boolean;
};
type Document = { nodes: CanvasNodeData[]; connections: CanvasConnection[] };
type Host = {
    projectId: string;
    signal: AbortSignal;
    assertActive: () => void;
    read: () => Document;
    commit: (document: Document) => void;
    confirm: () => Promise<void>;
};
type Plan = { id: string; baseline: string; document: Document; applied?: string; report: RecoveryReport };
type RecoveryReport = {
    snapshotId: string;
    nodes: { id: string; fields: string[]; deletionEvidence: "unknown" | "recorded_restore" }[];
    edges: string[];
    skipped: { id: string; reason: string }[];
    evidenceIncomplete: boolean;
    note: string;
};
const FIELDS: RecoveryField[] = ["position", "size", "prompt", "text", "media"];
const PROMPT_FIELDS = ["prompt", "promptDocument", "composerContent", "composerDocument"] as const;
const MEDIA_FIELDS = ["storageKey", "content", "sourceVideoStorageKey", "generationHistoryRecordId"] as const;
const signature = (document: Document) => JSON.stringify([document.nodes, document.connections]);
const EVIDENCE_NOTE = "日志有保留期限；没有删除记录只代表原因未知，不能证明异常丢失。";

/** One on-demand plan per live editor. No background work, document owner, queue or task runner. */
export function createCanvasEvidenceRecovery(host: Host) {
    let plan: Plan | undefined;
    let busy = false;
    const active = () => { host.signal.throwIfAborted(); host.assertActive(); };
    return async (request: CanvasRecoveryRequest) => {
        active();
        if (busy) throw new Error("恢复检查正在进行，请等待当前操作结束");
        busy = true;
        try {
            if (request.action === "inspect") {
                const [snapshots, changes, snapshot] = await Promise.all([
                    listCanvasProjectSnapshots(host.projectId, host.signal),
                    listCanvasProjectChanges(host.projectId, { limit: 100, before: request.before }, host.signal),
                    request.snapshotId ? getCanvasProjectSnapshot(host.projectId, request.snapshotId, host.signal) : undefined,
                ]);
                active();
                return { snapshots, changes, snapshot, note: "日志是有保留期限的证据；没有删除记录不代表异常丢失。生成任务卡不是恢复时重新生成的授权。" };
            }
            if (request.action === "prepare") {
                plan = undefined;
                if (!request.snapshotId || !Array.isArray(request.selections) || request.selections.length > 5000
                    || (request.edgeIds?.length ?? 0) > 10000) throw new Error("请选择保存版本和有界恢复对象");
                if (new Set(request.selections.map(item => item.nodeId)).size !== request.selections.length
                    || request.selections.some(item => !item.nodeId || item.fields?.some(field => !FIELDS.includes(field)))) throw new Error("恢复对象或字段无效");
                const baseline = signature(host.read());
                const [snapshot, changes] = await Promise.all([
                    getCanvasProjectSnapshot(host.projectId, request.snapshotId, host.signal),
                    listCanvasProjectChanges(host.projectId, { limit: 100 }, host.signal),
                ]);
                active();
                if (signature(host.read()) !== baseline) throw new Error("检查期间画布已变化，请重新准备恢复");
                const original = host.read();
                const source = restoreCanvasCloudDocument(snapshot.document);
                const oldNodes = new Map(source.nodes.map(node => [node.id, node]));
                const cloudNodes = new Map(snapshot.document.nodes.map(node => [node.id, node]));
                const currentNodes = new Map(original.nodes.map(node => [node.id, node]));
                const replacements = new Map<string, CanvasNodeData>();
                const report: RecoveryReport = { snapshotId: snapshot.id, nodes: [], edges: [], skipped: [], evidenceIncomplete: Boolean(changes.nextCursor) || changes.records.some(record => !record.context?.complete), note: EVIDENCE_NOTE };
                for (const selection of request.selections) {
                    const old = oldNodes.get(selection.nodeId);
                    const current = currentNodes.get(selection.nodeId);
                    if (!old) { report.skipped.push({ id: selection.nodeId, reason: "版本中没有此节点" }); continue; }
                    const fields = selection.fields || (current ? [] : FIELDS);
                    if (current && current.type !== old.type) { report.skipped.push({ id: old.id, reason: "节点类型已改变" }); continue; }
                    const evidence = deletionEvidence(changes.records, old.id);
                    if (!current && evidence === "recorded_remove") { report.skipped.push({ id: old.id, reason: "有已保存的明确删除操作，默认不恢复" }); continue; }
                    // A recovered old loading card must not silently resume its task through continuity.
                    if (!current && old.metadata?.generationCards?.some(card => card.status === "loading" || card.status === "paused")) {
                        report.skipped.push({ id: old.id, reason: "旧节点含未终结任务，需先核对原任务" }); continue;
                    }
                    let prepared = old;
                    if (!current || fields.includes("media")) {
                        try {
                            // Keep per-node missing-media isolation without decoding the whole snapshot for every selection.
                            const selectedSnapshot = { ...snapshot, document: { ...snapshot.document, nodes: [cloudNodes.get(old.id)!], edges: [] } };
                            const result = await prepareCanvasSnapshotRestore(selectedSnapshot, host.projectId, host.signal, { selectedNodeIds: [old.id], existingNodeIds: [] });
                            prepared = result.document.nodes[0];
                        } catch (error) {
                            active();
                            const status = (error as { status?: number }).status;
                            if (status !== 404) throw error; // auth, malformed identity and unknown failures are not missing files.
                            report.skipped.push({ id: old.id, reason: "素材暂不可用；未伪造素材引用" }); continue;
                        }
                    }
                    if (!current && prepared.type === "image" && hasRemovedSnapshotImage(prepared, prepared.metadata, changes.records)) {
                        report.skipped.push({ id: old.id, reason: "旧节点含已明确删除的图片，不能整节点恢复" }); continue;
                    }
                    const node = current ? restoreFields(current, prepared, fields, changes.records) : prepared;
                    if (JSON.stringify(current) === JSON.stringify(node)) continue;
                    replacements.set(node.id, node);
                    report.nodes.push({ id: node.id, fields: current ? fields : ["missing_node"], deletionEvidence: evidence === "recorded_restore" ? evidence : "unknown" });
                }
                const nodes = original.nodes.map(node => replacements.get(node.id) || node);
                for (const [id, node] of replacements) if (!currentNodes.has(id)) nodes.push(node);
                const ids = new Set(nodes.map(node => node.id));
                // Preserve only real existing/restored group relationships. Never invent parent placement.
                const groups = new Set(nodes.filter(node => node.type === "group").map(node => node.id));
                const finalNodes = nodes.map(node => !currentNodes.has(node.id) && node.metadata?.groupId && !groups.has(node.metadata.groupId)
                    ? { ...node, metadata: { ...node.metadata, groupId: undefined } } : node);
                const connections = [...original.connections];
                const edgeIds = new Set(connections.map(edge => edge.id));
                const requestedEdges = new Set(request.edgeIds || []);
                for (const edge of source.connections) {
                    if (!requestedEdges.has(edge.id)) continue;
                    if (edgeIds.has(edge.id)) { report.skipped.push({ id: edge.id, reason: "已有同编号连线，保持当前内容" }); continue; }
                    if (!ids.has(edge.fromNodeId) || !ids.has(edge.toNodeId)) { report.skipped.push({ id: edge.id, reason: "连线端点未恢复" }); continue; }
                    if (deletionEvidence(changes.records, edge.id, "edge") === "recorded_remove") { report.skipped.push({ id: edge.id, reason: "有明确删除连线操作，默认不恢复" }); continue; }
                    connections.push({ ...edge }); edgeIds.add(edge.id); report.edges.push(edge.id);
                }
                active();
                if (signature(host.read()) !== baseline) throw new Error("检查期间画布或任务状态已变化，请重新准备恢复");
                plan = { id: nanoid(), baseline, document: { nodes: finalNodes, connections }, report };
                return { planId: plan.id, ...report, requiresUnknownAcknowledgement: report.nodes.some(node => node.deletionEvidence === "unknown") || report.edges.length > 0 };
            }
            if (request.action !== "apply" || !plan || request.planId !== plan.id) throw new Error("恢复清单不存在或已失效，请重新准备");
            const expected = plan.applied || plan.baseline;
            if (signature(host.read()) !== expected) throw new Error("画布或任务状态已变化，旧恢复清单不能覆盖当前内容");
            if (!request.acknowledgeUnknown && (plan.report.nodes.some(node => node.deletionEvidence === "unknown") || plan.report.edges.length)) throw new Error("部分对象缺少完整删除原因证据，请核对清单后明确确认");
            if (!plan.applied) {
                active();
                host.commit(plan.document);
                plan.applied = signature(host.read());
            }
            await host.confirm(); // retry confirms the same local edit; never replays adds or task creation.
            active();
            if (signature(host.read()) !== plan.applied) throw new Error("保存期间画布或任务状态已变化，不能确认原恢复清单，请重新检查");
            return { planId: plan.id, status: "cloud_confirmed", ...plan.report };
        } finally { busy = false; }
    };
}

function restoreFields(current: CanvasNodeData, old: CanvasNodeData, fields: RecoveryField[], records: CanvasChangeRecord[]): CanvasNodeData {
    let node = current;
    if (fields.includes("position")) node = { ...node, position: { ...old.position } };
    if (fields.includes("size")) node = { ...node, width: old.width, height: old.height };
    const metadata = { ...current.metadata };
    if (fields.includes("prompt")) for (const key of PROMPT_FIELDS) {
        if (old.metadata?.[key] === undefined) delete metadata[key];
        else Object.assign(metadata, { [key]: structuredClone(old.metadata[key]) });
    }
    if (fields.includes("text") && current.type === "text") {
        // Do not overwrite active streaming text or its durable generation association.
        if (metadata.status === "loading") throw new Error("文本仍在生成，不能用旧内容覆盖");
        const content = getCanvasTextNodeContent(old);
        metadata.content = content;
        delete metadata.generationHistoryRecordId;
        delete metadata.generationHistoryText;
        const primaryId = metadata.primaryTextId || metadata.texts?.[0]?.id;
        if (primaryId) metadata.texts = metadata.texts?.map(text => {
            if (text.id !== primaryId) return text;
            const restored = { ...text, content };
            delete restored.generationHistoryRecordId;
            return restored;
        });
    }
    if (fields.includes("media") && current.type !== "text" && current.type !== "group") {
        if (metadata.imageTaskId || metadata.videoTaskId || metadata.status === "loading") throw new Error("节点仍有当前任务，不能恢复旧素材选择");
        // A deleted image can also be selected through the node's top-level media fields.
        const removedImage = current.type === "image" && hasRemovedSnapshotImage(old, metadata, records);
        if (!metadata.storageKey && !metadata.content && !removedImage) for (const key of MEDIA_FIELDS) Object.assign(metadata, { [key]: old.metadata?.[key] });
        if (current.type === "image") {
            const present = new Set(metadata.images?.map(image => image.id));
            const added = (old.metadata?.images || []).filter(image => {
                return !present.has(image.id)
                    && !snapshotImageRemoved(image, current.id, metadata, records);
            });
            if (added.length) metadata.images = [...(metadata.images || []), ...added];
        }
    }
    return JSON.stringify(metadata) === JSON.stringify(current.metadata || {}) ? node : { ...node, metadata };
}

type SnapshotImage = NonNullable<CanvasNodeMetadata["images"]>[number];
function imageResultIdentity(image: Pick<SnapshotImage, "generationHistoryRecordId" | "generationTaskId" | "generationResultOrdinal">) {
    const history = /^light:([^:]+):(\d+)$/.exec(image.generationHistoryRecordId || "");
    return { taskId: image.generationTaskId || history?.[1], resultOrdinal: image.generationResultOrdinal ?? (history ? Number(history[2]) : undefined) };
}
function snapshotImageRemoved(image: Pick<SnapshotImage, "id" | "generationHistoryRecordId" | "generationTaskId" | "generationResultOrdinal">, nodeId: string, current: CanvasNodeMetadata | undefined, records: CanvasChangeRecord[]) {
    const identity = imageResultIdentity(image);
    return Boolean(identity.taskId && identity.resultOrdinal !== undefined && current?.deletedImageResults?.some(deleted => deleted.taskId === identity.taskId && deleted.resultOrdinal === identity.resultOrdinal))
        || deletionEvidence(records, image.id, "image", nodeId, identity) === "recorded_remove";
}
function hasRemovedSnapshotImage(old: CanvasNodeData, current: CanvasNodeMetadata | undefined, records: CanvasChangeRecord[]) {
    return (old.metadata?.images || []).some(image => snapshotImageRemoved(image, old.id, current, records))
        || snapshotImageRemoved({ id: old.metadata?.primaryImageId || "", generationHistoryRecordId: old.metadata?.generationHistoryRecordId }, old.id, current, records);
}

/** Browser declaration + accepted save is evidence, never proof of human intent or complete history. */
function deletionEvidence(records: CanvasChangeRecord[], id: string, kind: "node" | "edge" | "image" = "node", nodeId?: string, result?: { taskId?: string; resultOrdinal?: number }): "unknown" | "recorded_remove" | "recorded_restore" {
    let gap = false;
    for (const record of records) {
        if (record.kind !== "saved") continue;
        if (!record.context?.complete) gap = true;
        for (const operation of [...(record.context?.operations || [])].reverse()) {
            if (!operation.targets.some(target => target.kind === kind && (!nodeId || target.nodeId === nodeId)
                && (target.id === id || (kind === "image" && result?.taskId && result.resultOrdinal !== undefined && target.taskId === result.taskId && target.resultOrdinal === result.resultOrdinal)))) continue;
            const delta = record.delta;
            const removed = kind === "node" ? delta?.removedNodes : delta?.removedEdges;
            const added = kind === "node" ? delta?.addedNodes : delta?.addedEdges;
            if (kind === "image" && operation.action === "remove") return "recorded_remove";
            if (operation.action === "remove" && removed?.some(item => item.id === id)) return "recorded_remove";
            if (!gap && operation.action === "restore" && (kind === "image" || added?.some(item => item.id === id))) return "recorded_restore";
            // An unsupported/partial restore cannot erase an older known deletion.
            // Only the last matching command in this batch describes its final intent.
            break;
        }
    }
    return "unknown";
}
