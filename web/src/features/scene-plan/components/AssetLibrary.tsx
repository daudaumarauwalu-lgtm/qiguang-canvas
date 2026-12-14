import { useMemo, useState } from "react";
import { ASSETS, CATEGORIES } from "../assets/catalog";
import { SymbolIcon } from "../assets/SymbolIcon";
import "./asset-library.css";

type AssetLibraryProps = {
  pendingAssetId: string | null;
  onPick: (assetId: string) => void;
};

export function AssetLibrary({ pendingAssetId, onPick }: AssetLibraryProps) {
  const [category, setCategory] = useState("people");
  const [query, setQuery] = useState("");
  const counts = useMemo(
    () =>
      new Map(
        CATEGORIES.map((item) => [
          item.id,
          ASSETS.filter((asset) => asset.category === item.id).length,
        ]),
      ),
    [],
  );
  const visible = useMemo(() => {
    const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    return ASSETS.filter(
      (asset) =>
        (category === "all" || asset.category === category) &&
        words.every((word) =>
          `${asset.name} ${asset.id} ${asset.tags.join(" ")}`
            .toLocaleLowerCase()
            .includes(word),
        ),
    );
  }, [category, query]);
  return (
    <aside className="asset-library" aria-label="图形库">
      <label className="asset-library-search">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="10" cy="10" r="6" />
          <path d="m15 15 5 5" />
        </svg>
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="搜索演员、相机、桌椅…"
          aria-label="搜索图形"
        />
      </label>
      <div className="asset-library-categories" aria-label="图形分类">
        <button
          type="button"
          aria-pressed={category === "all"}
          onClick={() => setCategory("all")}
        >
          <span>全部</span>
          <small>{ASSETS.length}</small>
        </button>
        {CATEGORIES.map((item) => (
          <button
            type="button"
            key={item.id}
            aria-pressed={category === item.id}
            onClick={() => setCategory(item.id)}
          >
            <span>{item.name}</span>
            <small>{counts.get(item.id)}</small>
          </button>
        ))}
      </div>
      <div className="asset-library-result-count" aria-live="polite">
        {query.trim()
          ? `找到 ${visible.length} 个图形`
          : `${category === "all" ? "全部图形" : CATEGORIES.find((item) => item.id === category)?.name} · ${visible.length}`}
      </div>
      <div className="asset-library-grid">
        {visible.map((asset) => (
          <button
            type="button"
            className="asset-library-tile"
            key={asset.id}
            draggable
            aria-pressed={pendingAssetId === asset.id}
            title={`${asset.name}：点击后在图纸中放置，也可直接拖入`}
            onClick={() => onPick(asset.id)}
            onDragStart={(event) => {
              event.dataTransfer.setData("application/x-scene-asset", asset.id);
              event.dataTransfer.effectAllowed = "copy";
            }}
          >
            <span className="asset-library-symbol">
              <SymbolIcon assetId={asset.id} size={48} />
            </span>
            <span className="asset-library-name">{asset.name}</span>
          </button>
        ))}
      </div>
      {visible.length === 0 && (
        <p className="asset-library-empty">
          没有找到图形
          <br />
          <span>试试其他名称，或切换到「全部」</span>
        </p>
      )}
      <div className="asset-library-hint">
        点击选取，再点图纸放置
        <br />
        也可以直接拖入图纸
      </div>
    </aside>
  );
}
