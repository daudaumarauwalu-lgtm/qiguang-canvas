import type { CanvasNodeData } from '@/types/canvas';
import { localAgentVersion } from '@/lib/canvas/canvas-version-adoption';
export { localAgentVersion } from '@/lib/canvas/canvas-version-adoption';
import type { Task } from './use-agent-tasks';
import type { VersionAdoption } from '@/lib/canvas/canvas-version-adoption';

export type AgentCanvas = {
    read: () => CanvasNodeData[];
    subscribe: (listener: () => void) => () => void;
    adoption: () => VersionAdoption | undefined;
    adopt: (nodeId: string, taskId: string, submit: () => Promise<unknown>) => Promise<void>;
    blocked: () => string | undefined;
};

// Only membership/selection changes invalidate cards. Dragging, zooming and
// prompt edits do not serialize media or trigger task-list requests.
export function agentCanvasSnapshot(tasks: Task[], nodes: CanvasNodeData[]) {
    const byId = new Map(nodes.map(node => [node.id, node]));
    return JSON.stringify(tasks.map(task => task.steps.map(step => ({
        exists: byId.has(step.nodeId),
        versions: step.versions?.map(version => localAgentVersion(byId.get(step.nodeId), version.taskId)),
    }))));
}

export function tasksOnCanvas(tasks: Task[], nodes: CanvasNodeData[]): Task[] {
    const byId = new Map(nodes.map(node => [node.id, node]));
    return tasks.map(task => ({ ...task, steps: task.steps.map(step => {
        const node = byId.get(step.nodeId);
        const versions = step.versions?.map(version => {
            const state = localAgentVersion(node, version.taskId);
            const completed = version.available || version.removed;
            return { ...version, available: !!completed && state.present, removed: !!completed && !state.present,
                adopted: version.taskId === step.adoptedTaskId && state.selected };
        });
        return { ...step, canFocus: !!step.canFocus && !!node, versions,
            adoptedTaskId: versions?.find(version => version.adopted)?.taskId };
    }) }));
}
