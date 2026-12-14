import { useState } from "react";
import {
  Eye,
  EyeOff,
  LockKeyhole,
  UnlockKeyhole,
  Route,
  Type,
  Image as ImageIcon,
  Minus,
} from "lucide-react";
import type { EditorCommand, PlanElement } from "../core/types";
import { SymbolIcon } from "../assets/SymbolIcon";
export function LayerList({
  elements,
  selectedIds,
  onSelect,
  onCommit,
}: {
  elements: PlanElement[];
  selectedIds: string[];
  onSelect: (ids: string[]) => void;
  onCommit: (ops: EditorCommand[], label: string) => void;
}) {
  const [scroll, setScroll] = useState(0),
    [query, setQuery] = useState("");
  const rows = [...elements]
      .reverse()
      .filter(
        (e) => !query || e.name.includes(query) || e.label.includes(query),
      ),
    height = 46,
    start = Math.max(0, Math.floor(scroll / height) - 4),
    end = Math.min(rows.length, start + 30);
  const toggle = (e: PlanElement, key: "visible" | "locked") =>
    onCommit(
      [{ type: "update", ids: [e.id], patch: { [key]: !e[key] } }],
      key === "locked" ? "切换锁定" : "切换显示",
    );
  return (
    <div className="layer-list">
      <div className="layer-search">
        <input
          aria-label="搜索图层"
          placeholder="查找人物、机位或道具"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setScroll(0);
          }}
        />
      </div>
      <div className="layer-meta">
        {rows.length} 个图形<span>上方图形覆盖下方</span>
      </div>
      <div
        className="layer-scroll"
        onScroll={(e) => setScroll(e.currentTarget.scrollTop)}
      >
        <div style={{ height: rows.length * height, position: "relative" }}>
          {rows.slice(start, end).map((e, i) => (
            <div
              key={e.id}
              className={`layer-row ${selectedIds.includes(e.id) ? "selected" : ""} ${!e.visible ? "hidden" : ""}`}
              style={{ top: (start + i) * height }}
              role="button"
              tabIndex={0}
              aria-label={`选择图层 ${e.name}`}
              onClick={(event) =>
                onSelect(
                  event.shiftKey
                    ? selectedIds.includes(e.id)
                      ? selectedIds.filter((id) => id !== e.id)
                      : [...selectedIds, e.id]
                    : [e.id],
                )
              }
              onKeyDown={(event) => {
                if (event.key === "Enter") onSelect([e.id]);
              }}
            >
              <span className="layer-icon">
                {e.assetId ? (
                  <SymbolIcon
                    assetId={e.assetId}
                    size={29}
                    stroke={e.stroke}
                    fill={e.fill}
                  />
                ) : e.kind === "text" ? (
                  <Type size={17} />
                ) : e.kind === "image" ? (
                  <ImageIcon size={17} />
                ) : e.kind === "path" ? (
                  <Route size={17} />
                ) : (
                  <Minus size={17} />
                )}
              </span>
              <span className="layer-name">{e.name}</span>
              <button
                title={e.visible ? "隐藏图形" : "显示图形"}
                aria-label={`${e.visible ? "隐藏" : "显示"} ${e.name}`}
                onClick={(event) => {
                  event.stopPropagation();
                  toggle(e, "visible");
                }}
              >
                {e.visible ? <Eye size={13} /> : <EyeOff size={13} />}
              </button>
              <button
                title={e.locked ? "解锁图形" : "锁定图形"}
                aria-label={`${e.locked ? "解锁" : "锁定"} ${e.name}`}
                onClick={(event) => {
                  event.stopPropagation();
                  toggle(e, "locked");
                }}
              >
                {e.locked ? (
                  <LockKeyhole size={13} />
                ) : (
                  <UnlockKeyhole size={13} />
                )}
              </button>
            </div>
          ))}
        </div>
        {!rows.length && <div className="empty-state">图纸上还没有图形</div>}
      </div>
      <div className="library-footer">按住 Shift 可以选择多个图形</div>
    </div>
  );
}
