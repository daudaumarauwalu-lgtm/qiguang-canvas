import type { DocumentPatch, SceneDocument } from "../core/types";
import { LiveRangeField as PaperSlider } from "./LiveRangeField";

export function PaperControls({ document: doc, onPreview, onCommit }: { document: SceneDocument; onPreview: (patch?: DocumentPatch) => void; onCommit: (patch: DocumentPatch) => void }) {
    return (
        <section className="property-section paper-controls">
            <h3>图纸尺寸与位置</h3>
            <PaperSlider label="X 缩放" value={doc.paperScaleX ?? doc.paperScale ?? 100} min={10} max={300} suffix="%" onPreview={(n) => onPreview(n === undefined ? undefined : { paperScaleX: n })} onCommit={(paperScaleX) => onCommit({ paperScaleX })} />
            <PaperSlider label="Y 缩放" value={doc.paperScaleY ?? doc.paperScale ?? 100} min={10} max={300} suffix="%" onPreview={(n) => onPreview(n === undefined ? undefined : { paperScaleY: n })} onCommit={(paperScaleY) => onCommit({ paperScaleY })} />
            <PaperSlider label="X 位置" value={(doc.paperOffsetX ?? 0) / 100} min={-20} max={20} suffix="m" onPreview={(n) => onPreview(n === undefined ? undefined : { paperOffsetX: n * 100 })} onCommit={(n) => onCommit({ paperOffsetX: n * 100 })} />
            <PaperSlider label="Y 位置" value={(doc.paperOffsetY ?? 0) / 100} min={-20} max={20} suffix="m" onPreview={(n) => onPreview(n === undefined ? undefined : { paperOffsetY: n * 100 })} onCommit={(n) => onCommit({ paperOffsetY: n * 100 })} />
            <p className="paper-help">以图纸中心分别缩放，物品保持原位。X 正数向右，Y 正数向下；数值输入可超出滑块范围。</p>
            <button className="paper-reset" onClick={() => onCommit({ paperScale: 100, paperScaleX: 100, paperScaleY: 100, paperOffsetX: 0, paperOffsetY: 0 })}>
                恢复原始图纸
            </button>
        </section>
    );
}
