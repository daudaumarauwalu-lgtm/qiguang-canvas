import { FileText, Image as ImageIcon, Music2, Play, Plus, Puzzle, Video, X } from "lucide-react";
import { Popover } from "antd";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { canvasThemes } from "@/lib/canvas-theme";
import { getNodeDefinition } from "@/lib/canvas/node-registry";
import { getGroupResourceNodes } from "@/lib/canvas/canvas-resource-references";
import type { CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import { getCanvasTextNodeContent } from "@/lib/canvas/canvas-text-node-content";
import { compactReferenceDuration, referenceLabelIndex } from "@/lib/canvas/canvas-resource-reference-ui";
import { appPopupLayer } from "@/lib/app-layers";
import { useThemeStore } from "@/stores/use-theme-store";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import { CanvasReferenceImagePreview, canvasReferencePreviewPopoverStyles } from "./canvas-reference-image-preview";
import { CanvasReferenceTextPreview } from "./canvas-reference-text-preview";
import { CanvasImageReferenceItem } from "./canvas-image-reference-item";
import { useCanvasReferenceUrls } from "./use-canvas-reference-urls";
import { CanvasAudioPlayer, CanvasHoverVideo } from "./canvas-hover-video";

export function CanvasNodeReferenceBar({
    mediaScope,
    nodeId,
    nodes,
    connectedNodes,
    references,
    onDisconnect,
    onStartSelection,
    onInsertReference,
}: {
    mediaScope: string;
    nodeId: string;
    nodes: CanvasNodeData[];
    connectedNodes: CanvasNodeData[];
    references?: CanvasResourceReference[];
    onDisconnect?: (fromNodeId: string, toNodeId: string) => void;
    onStartSelection?: (nodeId: string) => void;
    onInsertReference?: (nodeId: string) => void;
}) {
    const { t } = useTranslation();
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const nodesById = new Map(nodes.map((node) => [node.id, node]));
    const groupedSourceByNodeId = new Map(connectedNodes.filter((item) => item.type === CanvasNodeType.Group).flatMap((group) => getGroupResourceNodes(group.id, nodes).map((child) => [child.id, group.id] as const)));
    const visibleReferences = references !== undefined
        ? references.flatMap((reference) => {
              const node = nodesById.get(reference.nodeId);
              return node ? [{ node, kind: reference.kind, label: reference.label, sourceNodeId: groupedSourceByNodeId.get(node.id) || node.id }] : [];
          })
        : connectedNodes.flatMap((sourceNode) =>
              (sourceNode.type === CanvasNodeType.Group ? getGroupResourceNodes(sourceNode.id, nodes) : [sourceNode]).map((node) => ({
                  node,
                  kind: getNodeDefinition(node.type)?.resource?.(node)?.kind || node.type,
                  label: undefined,
                  sourceNodeId: sourceNode.id,
              })),
          );
    const displayReferences = [...visibleReferences.filter(({ kind }) => kind === "text"), ...visibleReferences.filter(({ kind }) => kind !== "text")];
    return (
        <div className="mb-2">
            <div data-canvas-reference-bar className="flex min-h-12 flex-wrap gap-2 pb-1">
                {displayReferences.map(({ node, kind, label, sourceNodeId }) => (
                    <ReferenceItem key={`${sourceNodeId}:${node.id}`} node={node} kind={kind} label={label} mediaScope={mediaScope} onInsert={() => onInsertReference?.(node.id)} onRemove={() => onDisconnect?.(sourceNodeId, nodeId)} />
                ))}
                <button
                    type="button"
                    className="grid size-12 shrink-0 place-items-center rounded-xl border bg-transparent transition hover:opacity-70"
                    style={{ borderColor: theme.toolbar.border, color: theme.node.muted }}
                    title={t("canvas.references.select")}
                    onClick={() => onStartSelection?.(nodeId)}
                >
                    <Plus className="size-4" />
                </button>
            </div>
        </div>
    );
}

export function ReferenceItem({ node, kind, label, mediaScope, onInsert, onRemove }: { node: CanvasNodeData; kind: string; label?: string; mediaScope: string; onInsert?: () => void; onRemove: () => void }) {
    const { t } = useTranslation();
    const [anchor, setAnchor] = useState<HTMLDivElement | null>(null);
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const resource = getNodeDefinition(node.type)?.resource?.(node);
    const urls = useCanvasReferenceUrls([{ id: node.id, kind, storageKey: node.metadata?.storageKey, previewKey: node.metadata?.generationHistoryRecordId, previewUrl: node.metadata?.content || resource?.url }], mediaScope);
    const content = kind === "text" ? (node.type === CanvasNodeType.Text ? getCanvasTextNodeContent(node) : resource?.text) : urls.get(node.id);
    const labelIndex = referenceLabelIndex(label);
    const duration = kind === "video" || kind === "audio" ? compactReferenceDuration(node.metadata?.durationMs) : undefined;
    const Icon =
        resource?.kind === "image" || node.type === CanvasNodeType.Image
            ? ImageIcon
            : resource?.kind === "video" || node.type === CanvasNodeType.Video
              ? Video
              : resource?.kind === "audio" || node.type === CanvasNodeType.Audio
                ? Music2
                : resource?.kind === "text" || node.type === CanvasNodeType.Text
                  ? FileText
                  : Puzzle;
    if (resource?.kind === "image" || node.type === CanvasNodeType.Image) return <CanvasImageReferenceItem url={content} name={node.title} nodeId={node.id} label={label} index={labelIndex} onInsert={onInsert} onRemove={onRemove} removeLabel={t("canvas.references.disconnect")} />;
    return (
        <Popover placement="topLeft" mouseEnterDelay={0.15} arrow={false} zIndex={appPopupLayer(anchor)} styles={canvasReferencePreviewPopoverStyles} content={<ReferencePreview node={node} content={content} mediaScope={mediaScope} theme={theme} />}>
            <div
                ref={setAnchor}
                data-canvas-reference-kind={kind}
                data-canvas-reference-node={node.id}
                aria-label={label || node.title}
                className="group relative grid size-12 shrink-0 cursor-pointer place-items-center overflow-hidden rounded-xl border"
                style={{ background: theme.toolbar.activeBg, borderColor: theme.toolbar.border }}
                onPointerDown={(event) => {
                    // Keep the prompt editor's native selection so insertion happens at its current caret.
                    event.preventDefault();
                    event.stopPropagation();
                }}
                onClick={(event) => {
                    event.stopPropagation();
                    onInsert?.();
                }}
            >
                <span className="grid size-full place-items-center overflow-hidden">
                    {(resource?.kind === "video" || node.type === CanvasNodeType.Video) && content ? (
                        <img src={content} alt="" className="size-full object-cover" />
                    ) : (
                        <Icon className="size-4 opacity-65" />
                    )}
                </span>
                {kind === "video" ? (
                    <span data-canvas-reference-play className="pointer-events-none absolute inset-0 grid place-items-center" aria-hidden="true">
                        <span className="grid size-5 place-items-center rounded-full bg-black/65 text-white shadow-sm">
                            <Play className="ml-px size-3 fill-current" />
                        </span>
                    </span>
                ) : null}
                {labelIndex ? (
                    <span data-canvas-reference-index className="pointer-events-none absolute left-0.5 top-0.5 grid min-w-4 place-items-center rounded-full bg-black/75 px-1 text-[10px] leading-4 text-white shadow-sm" aria-hidden="true">
                        {labelIndex}
                    </span>
                ) : null}
                {duration ? (
                    <span data-canvas-reference-duration className="pointer-events-none absolute bottom-0.5 left-0.5 rounded bg-black/75 px-1 text-[9px] leading-4 text-white shadow-sm" aria-hidden="true">
                        {duration}
                    </span>
                ) : null}
                <button
                    type="button"
                    className="absolute right-0 top-0 grid size-5 place-items-center rounded-full border opacity-0 shadow-sm transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
                    style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border }}
                    aria-label={t("canvas.references.disconnect")}
                    title={t("canvas.references.disconnect")}
                    onMouseDown={(event) => event.stopPropagation()}
                    onClick={(event) => {
                        event.stopPropagation();
                        onRemove();
                    }}
                >
                    <X className="size-3" />
                </button>
            </div>
        </Popover>
    );
}

function ReferencePreview({ node, content, mediaScope, theme }: { node: CanvasNodeData; content?: string; mediaScope: string; theme: (typeof canvasThemes)[keyof typeof canvasThemes] }) {
    const { t } = useTranslation();
    const resource = getNodeDefinition(node.type)?.resource?.(node);
    if ((resource?.kind === "image" || node.type === CanvasNodeType.Image) && content) return <CanvasReferenceImagePreview url={content} alt={node.title} />;
    if (resource?.kind === "video" || node.type === CanvasNodeType.Video) return <div className="relative h-52 w-72 overflow-hidden rounded-lg"><CanvasHoverVideo storageKey={node.metadata?.storageKey} previewKey={node.metadata?.generationHistoryRecordId} src={node.metadata?.content || resource?.url} poster={content} scope={mediaScope} enabled /></div>;
    if (resource?.kind === "audio" || node.type === CanvasNodeType.Audio) return <CanvasAudioPlayer storageKey={node.metadata?.storageKey} src={node.metadata?.content || resource?.url} theme={theme} />;
    if (resource?.kind === "text" || node.type === CanvasNodeType.Text) return <CanvasReferenceTextPreview node={node} content={content} emptyText={t("canvas.references.empty")} theme={theme} />;
    return <div className="max-h-52 w-72 overflow-auto whitespace-pre-wrap text-sm">{resource?.text || node.metadata?.content || node.metadata?.prompt || node.title || t("canvas.references.empty")}</div>;
}
