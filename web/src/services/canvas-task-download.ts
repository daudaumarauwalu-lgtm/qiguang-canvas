import { waitForPlatformVideoTask } from "./api/video";
import { readCanvasGeneratedMedia } from "./canvas-generated-media";
import { waitForPlatformImageTask } from "./api/image";
import { waitForPlatformAudioTask } from "./api/audio";

/** A download waits for the existing server archive; it never creates or saves a task. */
export async function resolveCanvasTaskDownload(projectId: string, taskId: string, signal?: AbortSignal, kind: "image" | "video" | "audio" = "video", resultOrdinal = 0) {
    if (kind === "image") {
        // Existing image observation with an explicit identity only queries; never POSTs.
        await waitForPlatformImageTask(taskId, signal);
    } else if (kind === "audio") await waitForPlatformAudioTask(taskId, { signal });
    else await waitForPlatformVideoTask({ id: taskId, provider: "platform", model: "" }, { signal });
    signal?.throwIfAborted();
    return readCanvasGeneratedMedia(projectId, taskId, resultOrdinal, kind, signal);
}
