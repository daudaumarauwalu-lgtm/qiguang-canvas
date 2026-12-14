import { Popover } from "antd";
import { FileText, Music2, MousePointerSquareDashed, Video, X } from "lucide-react";
import { useState } from "react";
import { appPopupLayer } from "@/lib/app-layers";
import { CanvasImageReferenceItem } from "../canvas/canvas-image-reference-item";
import { useCanvasReferenceUrls } from "../canvas/use-canvas-reference-urls";
import type { AssistantCanvasReference } from "./assistant-canvas-references";
import styles from "./assistant.module.css";

export function AssistantReferenceStrip({ references, scope, picking, disabled, hasUploads, onPick, onFocus, onRemove, onClear }: {
    references: AssistantCanvasReference[]; scope: string; picking: boolean; disabled: boolean; hasUploads: boolean;
    onPick: () => void; onFocus: (id: string) => void; onRemove: (id: string) => void; onClear: () => void;
}) {
    const urls = useCanvasReferenceUrls(references, scope);
    const [anchor, setAnchor] = useState<HTMLDivElement | null>(null);
    return <div ref={setAnchor} data-assistant-references>
        <div className={styles.referenceStrip}>
            {!picking && <button type="button" className={styles.referencePick} aria-label="从画布添加" title="从画布添加" disabled={disabled} onClick={onPick}><MousePointerSquareDashed size={20} /></button>}
            {references.map(item => item.kind === "image" ? <CanvasImageReferenceItem key={item.id} url={urls.get(item.id)} name={item.title} nodeId={item.nodeId}
                onInsert={() => onFocus(item.nodeId)} onRemove={disabled ? undefined : () => onRemove(item.id)} removeLabel={`移除引用 ${item.title}`} /> :
                <Popover key={item.id} placement="topLeft" mouseEnterDelay={0.15} zIndex={appPopupLayer(anchor)} content={<div className={styles.referencePreview}>
                    {item.kind === "video" && urls.get(item.id) && <img src={urls.get(item.id)} alt={item.title} />}
                    {item.kind === "audio" && <Music2 size={40} />}
                    <strong>{item.title}</strong>{item.kind === "text" ? <p>{item.text}</p> : <p>{item.file ? "请先上传到画布，再从画布添加" : "发送素材引用，由智能体按需分析"}</p>}
                </div>}>
                    <div className={`${styles.referenceCard} group`} data-canvas-reference-kind={item.kind} data-canvas-reference-node={item.nodeId}>
                        <button type="button" aria-label={`定位素材 ${item.title}`} onClick={() => item.nodeId && onFocus(item.nodeId)}>
                            {item.kind === "video" && urls.get(item.id) ? <img src={urls.get(item.id)} alt={item.title} /> : item.kind === "audio" ? <Music2 size={20} /> : item.kind === "video" ? <Video size={20} /> : <FileText size={20} />}
                        </button>
                        {!disabled && <button type="button" className={styles.referenceRemove} aria-label={`移除引用 ${item.title}`} onClick={() => onRemove(item.id)}><X size={12} /></button>}
                    </div>
                </Popover>)}
            {hasUploads && <button type="button" className={styles.referenceClear} aria-label="清除所有上传素材" title="清除所有上传素材" disabled={disabled} onClick={onClear}><X size={16} /></button>}
        </div>
        {references.some(item => item.kind === "audio" || item.kind === "video") && <p className={styles.referenceNotice}>音视频发送素材引用，按需分析；直接选择的文件请先上传到画布</p>}
    </div>;
}
