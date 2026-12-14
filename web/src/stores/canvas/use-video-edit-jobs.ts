import { create } from "zustand";
import type { CanvasVideoEditInput } from "@/lib/canvas/canvas-video-editor-audio";

// Runtime observations only: never persisted into the canvas or undo snapshots.
type Job = { id: string; sourceKey?: string; sourceContent?: string; state: "running" | "error"; error?: string; input?: CanvasVideoEditInput };
export const useVideoEditJobs = create<{ jobs: Record<string, Job>; put: (key: string, job: Job) => void; clear: (key: string, id: string) => void }>((set) => ({
    jobs: {},
    put: (key, job) => set((state) => ({ jobs: { ...state.jobs, [key]: job } })),
    clear: (key, id) =>
        set((state) => {
            if (state.jobs[key]?.id !== id) return state;
            const jobs = { ...state.jobs };
            delete jobs[key];
            return { jobs };
        }),
}));

export function useNodeVideoEditJob(scope: string | undefined, nodeId: string, storageKey?: string, content?: string) {
    const job = useVideoEditJobs((state) => state.jobs[`${scope}:${nodeId}`]);
    return job && job.sourceKey === storageKey && job.sourceContent === content ? job : undefined;
}
