import { LiveRangeField } from "./LiveRangeField";
import { NumberField } from "./NumberField";
export { NumberField } from "./NumberField";
import { isDoor } from "../assets/doors";
import { PaperControls } from "./PaperControls";
import { useEffect, useRef, useState } from "react";
import {
  Copy,
  FlipHorizontal,
  Layers,
  LockKeyhole,
  Trash2,
  ChevronDown,
  AlignHorizontalJustifyCenter,
  AlignHorizontalJustifyStart,
} from "lucide-react";
import type {
  DocumentPatch,
  EditorCommand,
  ElementPatch,
  PlanElement,
  SceneDocument,
} from "../core/types";
import { SymbolIcon } from "../assets/SymbolIcon";
import { ASSET_MAP } from "../assets/catalog";
import { measureTextElement } from "../editor/geometry";

function TextField({
  label,
  value,
  onCommit,
  multiline = false,
}: {
  label: string;
  value: string;
  onCommit: (s: string) => void;
  multiline?: boolean;
}) {
  const [draft, setDraft] = useState(value),
    focused = useRef(false),
    cancelled = useRef(false);
  useEffect(() => {
    if (!focused.current) setDraft(value);
  }, [value]);
  const props = {
    value: draft,
    onFocus: () => (focused.current = true),
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      setDraft(e.target.value),
    onBlur: () => {
      focused.current = false;
      if (cancelled.current) {
        cancelled.current = false;
        setDraft(value);
        return;
      }
      if (draft !== value) onCommit(draft);
      setDraft(value);
    },
    onKeyDown: (
      e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>,
    ) => {
      if (e.key === "Escape") {
        cancelled.current = true;
        setDraft(value);
        e.currentTarget.blur();
      } else if (e.key === "Enter" && !multiline) e.currentTarget.blur();
    },
    "aria-label": label,
  };
  return (
    <label className="text-field">
      <span>{label}</span>
      {multiline ? <textarea {...props} rows={3} /> : <input {...props} />}
    </label>
  );
}
function SliderField({
  label,
  value,
  min = 0,
  max = 100,
  onCommit,
  suffix = "",
}: {
  label: string;
  value: number;
  min?: number;
  max?: number;
  onCommit: (n: number) => void;
  suffix?: string;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <label className="slider-field">
      <span>
        {label}
        <b>
          {Math.round(draft)}
          {suffix}
        </b>
      </span>
      <input
        aria-label={label}
        type="range"
        min={min}
        max={max}
        value={draft}
        onChange={(e) => setDraft(Number(e.target.value))}
        onPointerUp={() => {
          if (draft !== value) onCommit(draft);
        }}
        onKeyUp={() => {
          if (draft !== value) onCommit(draft);
        }}
      />
    </label>
  );
}
const COLORS = [
  "#477366",
  "#a4583d",
  "#b18d4d",
  "#68798f",
  "#937888",
  "#4c5650",
  "#9a9d91",
];
type Props = {
  document: SceneDocument;
  selection: PlanElement[];
  onCommit: (commands: EditorCommand[], label: string) => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onElementPreview: (patch?: ElementPatch) => void;
  onConeOpacityChange?: (value: number) => void;
  onRemoveBackground?: () => void;
  onPaperPreview: (patch?: DocumentPatch) => void;
};
export function PropertyInspector({
  document: doc,
  selection,
  onCommit,
  onDuplicate,
  onDelete,
  onPaperPreview,
  onElementPreview,
  onConeOpacityChange,
  onRemoveBackground,
}: Props) {
  const item = selection[0],
    multiple = selection.length > 1;
  const patch = (p: ElementPatch, label = "修改图形") =>
    onCommit(
      [{ type: "update", ids: selection.map((e) => e.id), patch: p }],
      label,
    );
  const patchDoc = (p: DocumentPatch) =>
    onCommit([{ type: "document", patch: p }], "修改场景");
  const camera = item?.assetId && ASSET_MAP.get(item.assetId)?.camera;
  if (!item)
    return (
      <aside className="inspector">
        <div className="panel-heading">
          <span>场景设置</span>
          <span className="panel-kicker">图纸</span>
        </div>
        <div className="inspector-scroll">
          <div className="scene-summary">
            <span className="scene-code">{doc.sceneCode}</span>
            <h2>{doc.title}</h2>
            <p>
              从图形库拖入人物、机位和道具，
              <br />
              在图纸上安排你的场面。
            </p>
          </div>
          <TextField
            label="场景名称"
            value={doc.title}
            onCommit={(title) => patchDoc({ title })}
          />
          <TextField
            label="场次编号"
            value={doc.sceneCode}
            onCommit={(sceneCode) => patchDoc({ sceneCode })}
          />
          {onRemoveBackground && <button className="paper-reset" onClick={onRemoveBackground}>移除底图 · 恢复原场景</button>}
          <PaperControls document={doc} onPreview={onPaperPreview} onCommit={patchDoc} />
          <section className="property-section">
            <h3>场景备注</h3>
            <TextField
              label="场景说明"
              value={doc.description}
              onCommit={(description) => patchDoc({ description })}
              multiline
            />
          </section>
          <div className="inspector-footnote">
            俯瞰布局用于沟通站位与机位。
            <br />
            所有尺寸均可自由调整。
          </div>
        </div>
      </aside>
    );
  return (
    <aside className="inspector">
      <div className="panel-heading">
        <span>图形属性</span>
        <span className="panel-kicker">
          {multiple
            ? `${selection.length} 项`
            : camera
              ? "摄影机"
              : item.kind === "symbol"
                ? "图形"
                : "标记"}
        </span>
      </div>
      <div className="inspector-scroll">
        <div className="object-summary">
          {item.assetId ? (
            <SymbolIcon
              assetId={item.assetId}
              size={38}
              stroke={item.stroke}
              fill={item.fill}
            />
          ) : (
            <Layers size={25} />
          )}
          <div>
            <h2>
              {multiple ? `已选择 ${selection.length} 个图形` : item.name}
            </h2>
            <p>
              {multiple
                ? "一起移动、调整颜色或复制"
                : camera
                  ? "机位与拍摄方向"
                  : item.kind === "image"
                    ? "场地底图"
                    : item.kind === "path"
                      ? "静态走位路线"
                      : "俯瞰调度图形"}
            </p>
          </div>
        </div>
        {!multiple && (
          <TextField
            label="名称"
            value={item.name}
            onCommit={(name) => patch({ name }, "修改名称")}
          />
        )}
        {!multiple && (
          <TextField
            label={item.kind === "text" ? "文字内容" : "图上标注"}
            value={item.kind === "text" ? (item.text ?? "") : item.label}
            onCommit={(v) =>
              patch(
                item.kind === "text"
                  ? {
                      text: v,
                      name: v,
                      ...measureTextElement(v, item.fontSize ?? 22),
                    }
                  : { label: v },
                "修改标注",
              )
            }
          />
        )}
        {item.locked ? (
          <div className="locked-notice">
            <LockKeyhole size={14} />
            这个图形已锁定
            <button onClick={() => patch({ locked: false }, "解锁图形")}>
              解锁
            </button>
          </div>
        ) : (
          <>
            {!multiple && isDoor(item) && (
              <section className="property-section door-controls">
                <h3>
                  门的开合<span>门框固定</span>
                </h3>
                <div className="door-options">
                  {[0, 45, 90].map((angle, index) => {
                    const sliding = item.assetId === "door-sliding";
                    const value = sliding ? index * 50 : angle;
                    const current = sliding
                      ? (item.doorOpen ?? 50)
                      : (item.doorAngle ?? 90);
                    return (
                      <button
                        key={angle}
                        aria-pressed={current === value}
                        onClick={() =>
                          patch(
                            sliding
                              ? { doorOpen: value }
                              : { doorAngle: value },
                            ["关门", "半开门", "开门"][index],
                          )
                        }
                      >
                        {["关门", "半开", "开门"][index]}
                      </button>
                    );
                  })}
                </div>
                {item.assetId === "door-sliding" ? (
                  <SliderField
                    key={item.id}
                    label="开启程度"
                    value={item.doorOpen ?? 50}
                    suffix="%"
                    onCommit={(value) =>
                      patch({ doorOpen: value }, "推拉门开合")
                    }
                  />
                ) : (
                  <>
                    <NumberField
                      key={item.id}
                      label="开合角度"
                      value={item.doorAngle ?? 90}
                      min={0}
                      max={180}
                      step={1}
                      suffix="°"
                      onCommit={(value) =>
                        patch({ doorAngle: value }, "调整开合角度")
                      }
                    />
                    {item.assetId === "door" && (
                      <div className="door-options">
                        <button
                          aria-pressed={(item.doorHinge ?? "left") === "left"}
                          onClick={() =>
                            patch({ doorHinge: "left" }, "左侧门轴")
                          }
                        >
                          左侧门轴
                        </button>
                        <button
                          aria-pressed={item.doorHinge === "right"}
                          onClick={() =>
                            patch({ doorHinge: "right" }, "右侧门轴")
                          }
                        >
                          右侧门轴
                        </button>
                      </div>
                    )}
                    <div className="door-options">
                      <button
                        aria-pressed={(item.doorSwing ?? "in") === "in"}
                        onClick={() => patch({ doorSwing: "in" }, "向内开门")}
                      >
                        向内开
                      </button>
                      <button
                        aria-pressed={item.doorSwing === "out"}
                        onClick={() => patch({ doorSwing: "out" }, "向外开门")}
                      >
                        向外开
                      </button>
                    </div>
                    <p className="door-hint">
                      内外方向以门图形为准，整体旋转可调整朝向。
                    </p>
                  </>
                )}
              </section>
            )}
            <section className="property-section">
              <h3>
                位置与大小<span>米</span>
              </h3>
              <div className="field-grid">
                <NumberField
                  label="位置 X"
                  value={item.x / 100}
                  min={-1000}
                  max={1000}
                  onCommit={(v) => patch({ x: v * 100 })}
                />
                <NumberField
                  label="位置 Y"
                  value={item.y / 100}
                  min={-1000}
                  max={1000}
                  onCommit={(v) => patch({ y: v * 100 })}
                />
                <NumberField
                  label="宽度"
                  value={item.width / 100}
                  min={0.01}
                  max={80}
                  onCommit={(v) => patch({ width: v * 100 })}
                />
                <NumberField
                  label="高度"
                  value={item.height / 100}
                  min={0.01}
                  max={80}
                  onCommit={(v) => patch({ height: v * 100 })}
                />
              </div>
              <div className="rotation-row">
                <NumberField
                  label="旋转角度"
                  value={item.rotation}
                  step={5}
                  suffix="°"
                  onCommit={(rotation) => patch({ rotation })}
                />
                <button
                  className="quiet-button"
                  title="旋转 90 度"
                  aria-label="旋转 90 度"
                  onClick={() =>
                    patch({ rotation: (item.rotation + 90) % 360 })
                  }
                >
                  <FlipHorizontal size={15} />
                </button>
              </div>
              {item.kind === "text" && (
                <NumberField
                  label="文字字号"
                  value={item.fontSize ?? 22}
                  step={1}
                  min={1}
                  max={1000}
                  onCommit={(fontSize) =>
                    patch(
                      {
                        fontSize,
                        ...measureTextElement(item.text ?? "", fontSize),
                      },
                      "修改文字大小",
                    )
                  }
                />
              )}
            </section>
            <section className="property-section">
              <h3>线条与颜色</h3>
              <div className="color-swatches">
                {COLORS.map((color) => (
                  <button
                    key={color}
                    aria-label={`颜色 ${color}`}
                    title={color}
                    className={item.stroke === color ? "is-active" : ""}
                    style={{ "--swatch": color } as React.CSSProperties}
                    onClick={() => patch({ stroke: color }, "修改颜色")}
                  />
                ))}
                <label className="custom-color" title="自定义颜色">
                  <input
                    aria-label="自定义颜色"
                    type="color"
                    value={
                      item.stroke.startsWith("#") ? item.stroke : "#477366"
                    }
                    onChange={(e) =>
                      patch({ stroke: e.target.value }, "修改颜色")
                    }
                  />
                </label>
              </div>
              <SliderField
                label="不透明度"
                value={item.opacity * 100}
                onCommit={(v) => patch({ opacity: v / 100 })}
                suffix="%"
              />
              {(item.kind === "line" || item.kind === "path") && (
                <>
                  <label className="switch-row">
                    <span>虚线</span>
                    <input
                      type="checkbox"
                      checked={Boolean(item.dashed)}
                      onChange={(e) => patch({ dashed: e.target.checked })}
                    />
                  </label>
                  <label className="switch-row">
                    <span>末端箭头</span>
                    <input
                      type="checkbox"
                      checked={Boolean(item.arrowEnd)}
                      onChange={(e) => patch({ arrowEnd: e.target.checked })}
                    />
                  </label>
                </>
              )}
            </section>
            {camera && (
              <section className="property-section">
                <h3>拍摄范围</h3>
                <label className="switch-row">
                  <span>显示视野扇形</span>
                  <input
                    type="checkbox"
                    checked={Boolean(item.showCone)}
                    onChange={(e) => patch({ showCone: e.target.checked })}
                  />
                </label>
                {item.showCone && (
                  <>
                    <LiveRangeField bounded
                      label="视野范围不透明度"
                      value={(item.coneOpacity ?? item.opacity * 0.1) * 100}
                      min={0} max={100} suffix="%"
                      onPreview={n => onElementPreview(n === undefined ? undefined : { coneOpacity: n / 100 })}
                      onCommit={n => { patch({ coneOpacity: n / 100 }); onConeOpacityChange?.(n / 100); }}
                    />
                    <LiveRangeField bounded
                      onPreview={(n) => onElementPreview(n === undefined ? undefined : { coneAngle: n })}
                      label="视野角度"
                      value={item.coneAngle ?? 45}
                      min={10}
                      max={120}
                      suffix="°"
                      onCommit={(coneAngle) => patch({ coneAngle })}
                    />
                    <LiveRangeField bounded
                      onPreview={(n) => onElementPreview(n === undefined ? undefined : { coneLength: n * 100 })}
                      label="拍摄距离"
                      value={(item.coneLength ?? 280) / 100}
                      min={0.3}
                      max={30}
                      suffix="m"
                      onCommit={(v) => patch({ coneLength: v * 100 })}
                    />
                  </>
                )}
              </section>
            )}
          </>
        )}
        {!multiple && (
          <details className="property-section notes-section">
            <summary>
              备注
              <ChevronDown size={13} />
            </summary>
            <TextField
              label="拍摄与调度说明"
              value={item.description ?? ""}
              onCommit={(description) => patch({ description })}
              multiline
            />
          </details>
        )}
        <section className="property-section">
          <h3>排列</h3>
          <div className="arrange-actions">
            <button
              onClick={() =>
                onCommit(
                  [
                    {
                      type: "reorder",
                      ids: selection.map((e) => e.id),
                      direction: "front",
                    },
                  ],
                  "置于顶层",
                )
              }
            >
              <Layers size={14} />
              置顶
            </button>
            <button
              onClick={() =>
                onCommit(
                  [
                    {
                      type: "reorder",
                      ids: selection.map((e) => e.id),
                      direction: "back",
                    },
                  ],
                  "置于底层",
                )
              }
            >
              <Layers size={14} />
              置底
            </button>
            <button
              onClick={() =>
                patch(
                  { locked: !item.locked },
                  item.locked ? "解锁图形" : "锁定图形",
                )
              }
            >
              <LockKeyhole size={14} />
              {item.locked ? "解锁" : "锁定"}
            </button>
          </div>
          {multiple && (
            <div className="arrange-actions">
              <button
                onClick={() =>
                  onCommit(
                    [
                      {
                        type: "updateMany",
                        updates: selection.map((e) => ({
                          id: e.id,
                          patch: { x: item.x },
                        })),
                      },
                    ],
                    "水平对齐",
                  )
                }
              >
                <AlignHorizontalJustifyCenter size={14} />
                水平居中
              </button>
              <button
                onClick={() =>
                  onCommit(
                    [
                      {
                        type: "updateMany",
                        updates: selection.map((e) => ({
                          id: e.id,
                          patch: { y: item.y },
                        })),
                      },
                    ],
                    "垂直对齐",
                  )
                }
              >
                <AlignHorizontalJustifyStart size={14} />
                垂直居中
              </button>
            </div>
          )}
        </section>
        <div className="object-actions">
          <button onClick={onDuplicate}>
            <Copy size={14} />
            复制
          </button>
          <button className="danger-action" onClick={onDelete}>
            <Trash2 size={14} />
            删除
          </button>
        </div>
      </div>
    </aside>
  );
}
