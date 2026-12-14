import { deleteStoredImages, uploadImage, type UploadedImage } from "./image-storage";

type GeneratedImageSource = { blob: Blob; name: string };
type GeneratedImageStageDependencies = {
    upload: typeof uploadImage;
    remove: typeof deleteStoredImages;
};

export type StagedAgentGeneratedImages = {
    images: Array<GeneratedImageSource & { upload: UploadedImage }>;
    commit: () => void;
    discard: () => Promise<void>;
};

/** Owns only the new storage keys created while importing one Agent image result batch. */
export async function stageAgentGeneratedImages(
    sources: GeneratedImageSource[],
    signal: AbortSignal,
    dependencies: GeneratedImageStageDependencies = { upload: uploadImage, remove: deleteStoredImages },
): Promise<StagedAgentGeneratedImages> {
    const images: StagedAgentGeneratedImages["images"] = [];
    const removeCreatedKeys = async () => {
        const keys = images.flatMap((image) => image.upload.storageKey ? [image.upload.storageKey] : []);
        if (keys.length) await dependencies.remove(keys);
    };
    try {
        for (const source of sources) images.push({ ...source, upload: await dependencies.upload(source.blob, { signal }) });
    } catch (error) {
        await removeCreatedKeys().catch(() => undefined);
        throw error;
    }

    let settled = false;
    return {
        images,
        commit: () => { settled = true; },
        discard: async () => {
            if (settled) return;
            settled = true;
            await removeCreatedKeys();
        },
    };
}
