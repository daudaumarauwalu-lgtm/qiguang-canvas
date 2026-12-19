import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

export function resolveCanvasGenerationFailureError(error: unknown, fallbackMessage: string): string {
    return error instanceof Error && error.message.trim() ? error.message : fallbackMessage;
}

export type CanvasMediaFailureUpdateOptions = {
    errorDetails: string;
    reviewRequired?: boolean;
    clearReview?: boolean;
    clearVideoTaskId?: boolean;
    forceNodeError?: boolean;
    failedImageId?: string;
    resumedImageTaskId?: string;
};

export function buildCanvasMediaFailureNodeUpdate(
    node: CanvasNodeData,
    options: CanvasMediaFailureUpdateOptions,
): CanvasNodeData {
    const isVideo = node.type === CanvasNodeType.Video;
    const isAudio = node.type === CanvasNodeType.Audio;
    const status = options.forceNodeError || isVideo || isAudio || !node.metadata?.content
        ? ("error" as const)
        : ("success" as const);
    const shouldUpdateImages = Boolean(node.metadata?.images?.length && (options.failedImageId || options.resumedImageTaskId));

    return {
        ...node,
        metadata: {
            ...node.metadata,
            status,
            errorDetails: options.errorDetails,
            ...(options.reviewRequired
                ? { taskReviewRequired: true }
                : options.clearReview
                  ? { taskReviewRequired: undefined }
                  : {}),
            ...(options.clearVideoTaskId && isVideo ? { videoTaskId: undefined } : {}),
            ...(shouldUpdateImages
                ? {
                      images: node.metadata?.images?.map((image) =>
                          (options.resumedImageTaskId && image.generationTaskId === options.resumedImageTaskId)
                          || (options.failedImageId && image.id === options.failedImageId)
                              ? { ...image, status: "error" as const, errorDetails: options.errorDetails }
                              : image,
                      ),
                  }
                : {}),
        },
    };
}

export function shouldShowCanvasGenerationErrorToast({
    hasObservedTargetNode,
}: {
    hasObservedTargetNode: boolean;
}): boolean {
    return !hasObservedTargetNode;
}
