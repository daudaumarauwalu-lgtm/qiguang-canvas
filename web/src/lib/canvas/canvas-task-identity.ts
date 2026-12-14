import type { CanvasNodeData, CanvasNodeMetadata } from "@/types/canvas";

export type CanvasTaskIdentityMetadataUpdater = (metadata: CanvasNodeMetadata | undefined) => CanvasNodeMetadata;

/** One observation must clear recovery identity and finish every slot owned by this rejected attempt. */
export function rejectedCanvasTaskPatch(metadata: CanvasNodeMetadata | undefined, kind: "image" | "video" | "audio", taskId: string, message: string): Partial<CanvasNodeMetadata> {
    return {
        status: "error",
        errorDetails: message,
        taskReviewRequired: undefined,
        ...(kind === "video" ? { videoTaskId: undefined, videoTaskProvider: undefined }
            : kind === "audio" ? { audioTaskId: undefined }
            : {
                imageTaskId: undefined, latestGeneratedPrimaryTaskId: undefined,
                images: metadata?.images?.map(slot => slot.generationTaskId === taskId && slot.status === "loading"
                    ? { ...slot, status: "error" as const, errorDetails: message } : slot),
            }),
    };
}

export type CanvasTaskIdentityInput = {
    projectId: string;
    nodeId: string;
    taskPatch: Partial<CanvasNodeMetadata>;
    /** Only unsubmitted preparations roll back; accepted and terminal facts survive save failure. */
    persistencePhase?: "before-request" | "accepted" | "terminal";
    canWrite?: () => boolean;
    isActive?: () => boolean;
    onTaskPatch?: (nodeId: string, updateMetadata: CanvasTaskIdentityMetadataUpdater) => void;
};

export type CanvasTaskIdentityPersistenceDependencies = {
    readNodes: (projectId: string) => CanvasNodeData[] | null;
    writeProjectNodes: (projectId: string, nodes: CanvasNodeData[]) => Promise<void>;
};

export function createCanvasTaskIdentityPersistence(dependencies: CanvasTaskIdentityPersistenceDependencies) {
    return async (input: CanvasTaskIdentityInput): Promise<void> => {
        if (input.canWrite && !input.canWrite()) throw editorChangedError();
        const nodes = dependencies.readNodes(input.projectId);
        if (!nodes) throw new Error("画布项目不存在，生成任务未保存");
        const previousNode = nodes.find((node) => node.id === input.nodeId);
        if (!previousNode) throw new Error("画布节点不存在，生成任务未保存");

        const applyTaskPatch = taskPatchUpdater(input.taskPatch);
        const patchedActivePage = notifyActivePage(input, applyTaskPatch);
        const currentNodes = dependencies.readNodes(input.projectId) || nodes;
        const nextNodes = patchedActivePage ? currentNodes : updateNodeMetadata(currentNodes, input.nodeId, applyTaskPatch);
        try {
            await dependencies.writeProjectNodes(input.projectId, nextNodes);
        } catch (error) {
            if (!input.persistencePhase || input.persistencePhase === "before-request") await rollbackTaskPatch(input, previousNode.metadata, dependencies);
            throw error;
        }
    };
}

function taskPatchUpdater(taskPatch: Partial<CanvasNodeMetadata>): CanvasTaskIdentityMetadataUpdater {
    return (metadata) => ({ ...metadata, ...taskPatch });
}

function rollbackTaskPatchUpdater(previousMetadata: CanvasNodeMetadata | undefined, taskPatch: Partial<CanvasNodeMetadata>): CanvasTaskIdentityMetadataUpdater {
    const taskKeys = Object.keys(taskPatch) as Array<keyof CanvasNodeMetadata>;
    const originalMetadata = previousMetadata ?? {};
    return (metadata) => {
        const next = { ...metadata };
        taskKeys.forEach((key) => {
            if (!Object.is(next[key], taskPatch[key])) return;
            if (Object.prototype.hasOwnProperty.call(originalMetadata, key)) Object.assign(next, { [key]: originalMetadata[key] });
            else delete (next as Record<string, unknown>)[key];
        });
        return next;
    };
}

async function rollbackTaskPatch(input: CanvasTaskIdentityInput, previousMetadata: CanvasNodeMetadata | undefined, dependencies: CanvasTaskIdentityPersistenceDependencies) {
    if (input.canWrite && !input.canWrite()) return;
    const nodes = dependencies.readNodes(input.projectId);
    if (!nodes || !nodes.some((node) => node.id === input.nodeId)) return;
    const rollback = rollbackTaskPatchUpdater(previousMetadata, input.taskPatch);
    try {
        const rolledBackActivePage = notifyActivePage(input, rollback);
        const currentNodes = dependencies.readNodes(input.projectId) || nodes;
        const nextNodes = rolledBackActivePage ? currentNodes : updateNodeMetadata(currentNodes, input.nodeId, rollback);
        await dependencies.writeProjectNodes(input.projectId, nextNodes);
    } catch {
        // The original persistence failure remains the actionable error.
    }
}

function updateNodeMetadata(nodes: CanvasNodeData[], nodeId: string, updateMetadata: CanvasTaskIdentityMetadataUpdater) {
    return nodes.map((node) => (node.id === nodeId ? { ...node, metadata: updateMetadata(node.metadata) } : node));
}

function notifyActivePage(input: CanvasTaskIdentityInput, updateMetadata: CanvasTaskIdentityMetadataUpdater) {
    if (!input.onTaskPatch || (input.isActive && !input.isActive())) return false;
    input.onTaskPatch(input.nodeId, updateMetadata);
    return true;
}

function editorChangedError() {
    return Object.assign(new Error("画布编辑位置已变化"), { name: "AbortError" });
}
