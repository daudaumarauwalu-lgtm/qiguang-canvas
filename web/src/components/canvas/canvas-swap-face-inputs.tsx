import { ArrowRight, ArrowLeftRight, Plus } from "lucide-react";
import type { CanvasNodeData } from "@/types/canvas";
import { getGroupResourceNodes } from "@/lib/canvas/canvas-resource-references";
import { ReferenceItem } from "./canvas-node-reference-bar";

export function CanvasSwapFaceInputs({ mediaScope, nodeId, images, nodes, connectedNodes, onSelect, onDisconnect, onSwap }: {
    mediaScope: string;
    nodeId: string;
    images: Array<{ id: string }>;
    nodes: CanvasNodeData[];
    connectedNodes: CanvasNodeData[];
    onSelect?: (nodeId: string) => void;
    onDisconnect?: (from: string, to: string) => void;
    onSwap: () => void;
}) {
    return <div data-canvas-swap-face-inputs className="flex min-h-24 items-center gap-3 py-2">
        {["人脸来源", "目标图片"].map((label, index) => {
            const node = nodes.find(item => item.id === images[index]?.id);
            const source = node && connectedNodes.find(item => item.id === node.id || getGroupResourceNodes(item.id, nodes).some(child => child.id === node.id));
            return <div key={label} className="contents">
                {index === 1 && <div className="flex shrink-0 flex-col items-center gap-1 text-xs opacity-70"><ArrowRight className="size-5" /><span>换到</span><button type="button" aria-label="交换人脸来源和目标图片" title="交换两张图片" disabled={images.length !== 2} onClick={onSwap} className="mt-1 rounded p-1 disabled:opacity-30"><ArrowLeftRight className="size-4" /></button></div>}
                <div data-swap-face-role={index === 0 ? "source" : "target"} className="flex min-w-0 flex-1 flex-col items-center gap-1 rounded-xl border border-current/15 p-2">
                    <span className="text-sm">{label}</span>
                    {node ? <ReferenceItem node={node} kind="image" mediaScope={mediaScope} onRemove={() => onDisconnect?.(source?.id || node.id, nodeId)} /> : <button type="button" aria-label={`选择${label}`} onClick={() => onSelect?.(nodeId)} className="grid size-12 place-items-center rounded-xl border border-dashed border-current/30"><Plus className="size-4" /></button>}
                    <span className="max-w-full truncate text-xs opacity-60">{node?.title || "上传或连线图片"}</span>
                </div>
            </div>;
        })}
    </div>;
}
