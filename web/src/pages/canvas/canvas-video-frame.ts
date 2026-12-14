import { nanoid } from "nanoid";
import { extractCanvasVideoFrame } from "@/lib/canvas/canvas-video-frame";
import { readCanvasOriginal } from "@/services/canvas-original-read";
import { canvasCloudMediaStorageKey } from "@/services/canvas-cloud-media-identity";
import type { createCanvasDocumentEditor } from "@/lib/canvas/canvas-document-editor";
import type { CanvasNodeData } from "@/types/canvas";
import type { CanvasMediaOperations } from "./canvas-media-operation";
import { prepareCanvasFile } from "./canvas-file-import";

type Request = {
    source: CanvasNodeData;
    seconds: number;
    mediaId: string;
    cloudProjectId: string;
    projectId: string;
    userId: string;
    scope: string;
    gap: number;
    signal: AbortSignal;
    operations: CanvasMediaOperations;
    editor: ReturnType<typeof createCanvasDocumentEditor>;
    waitForCommit: (signal: AbortSignal) => Promise<void>;
};

/** Reuse durable file/history preparation and commit the image plus provenance edge once. */
export async function insertCanvasVideoFrame(request: Request) {
    const { source, editor } = request;
    const operation = request.operations.begin(source, request.signal);
    try {
        operation.assertActive();
        const key = canvasCloudMediaStorageKey("video", request.cloudProjectId, request.mediaId);
        const original = await readCanvasOriginal(key, { kind: "video", scope: request.scope, signal: operation.signal });
        if (!original) throw new Error("原视频暂时不可读取，请稍后重试");
        const image = await extractCanvasVideoFrame(original, request.seconds, operation.signal);
        operation.assertActive();
        const file = new File([image], `${source.title || "视频"} · ${request.seconds.toFixed(2)}秒.png`, { type: "image/png" });
        const apply = await prepareCanvasFile(file, operation.signal, { projectId: request.projectId, userId: request.userId });
        await request.waitForCommit(operation.signal);
        operation.assertActive();
        const current = editor.read().nodes.find(node => node.id === source.id)!;
        const node = apply({ x: 0, y: 0 });
        const x = current.position.x + current.width + request.gap;
        // Find the first free vertical slot to the right, including unconnected neighbours.
        const column = editor.read().nodes.filter(item => item.id !== source.id
            && item.position.x < x + node.width + request.gap && item.position.x + item.width + request.gap > x)
            .sort((a, b) => a.position.y - b.position.y);
        let y = current.position.y;
        for (const item of column) {
            if (y + node.height + request.gap <= item.position.y) break;
            if (y < item.position.y + item.height + request.gap) y = item.position.y + item.height + request.gap;
        }
        node.position = { x, y };
        operation.commit(() => editor.command(() => {
            editor.update("nodes", nodes => [...nodes, node]);
            editor.update("connections", edges => [...edges, { id: nanoid(), fromNodeId: source.id, toNodeId: node.id }]);
        }));
    } finally { operation.dispose(); }
}
