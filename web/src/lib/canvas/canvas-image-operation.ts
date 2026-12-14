import type { ImageOperationPolicy } from "../platform-model-parameters";

// These modes have their own input contract, separate from configurable material limits.
export function imageOperationInputError(policy: ImageOperationPolicy | undefined, images: number, videos = 0, audios = 0, connecting = false): string | undefined {
    if (!policy) return undefined;
    if (videos || audios) return "此模式只支持图片，请断开视频和音频";
    if (images > policy.maxImages || (!connecting && images < policy.minImages)) {
        return policy.kind === "blend" ? "融图需要 2～5 张图片" : "换脸需要恰好 2 张图片";
    }
}

export function orderSwapFaceImages<T extends { id: string }>(images: T[], sourceId?: string): T[] {
    if (images.length !== 2 || !sourceId || images[0].id === sourceId) return images;
    return images[1].id === sourceId ? [images[1], images[0]] : images;
}
