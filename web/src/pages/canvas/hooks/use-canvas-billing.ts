import { useEffect, type MutableRefObject } from "react";
import type { CanvasNodeData } from "@/types/canvas";
import type { CanvasTaskObservation } from "@/lib/canvas/canvas-node-observation";
import { PLATFORM_BILLING_EVENT, type GenerationBillingUpdate } from "@/services/api/platform-generation-billing";
import { applyCanvasBilling, canvasBillingNodeIds } from "@/lib/canvas/canvas-node-billing";

export function useCanvasBilling(projectId: string, nodesRef: MutableRefObject<CanvasNodeData[]>, observeTaskNode: (observation: CanvasTaskObservation) => boolean) {
    useEffect(() => {
        const onBilling = (event: Event) => {
            const update = (event as CustomEvent<GenerationBillingUpdate>).detail;
            for (const nodeId of canvasBillingNodeIds(nodesRef.current, projectId, update)) {
                observeTaskNode({
                    identity: { projectId, nodeId, kind: "billing", runId: update.taskId, taskId: update.taskId },
                    phase: update.billing.status === "settled" ? "completed" : "progress",
                    update: (node) => applyCanvasBilling([node], projectId, update)[0],
                });
            }
        };
        window.addEventListener(PLATFORM_BILLING_EVENT, onBilling);
        return () => window.removeEventListener(PLATFORM_BILLING_EVENT, onBilling);
    }, [nodesRef, observeTaskNode, projectId]);
}
