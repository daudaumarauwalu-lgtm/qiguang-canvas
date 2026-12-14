import { ASSET_MAP } from "./catalog";

type SymbolIconProps = {
  assetId: string;
  size?: number;
  stroke?: string;
  fill?: string;
};

/** Resolves the same vector paths used by the editor and file exporters. */
export function SymbolIcon({
  assetId,
  size = 40,
  stroke,
  fill,
}: SymbolIconProps) {
  const asset = ASSET_MAP.get(assetId);
  if (!asset) return null;
  const colors = { stroke: stroke ?? asset.stroke, fill: fill ?? asset.fill };
  const color = (value: string | undefined, fallback: string) =>
    value === "stroke" || value === "fill"
      ? colors[value]
      : (value ?? fallback);
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 100 100"
      aria-hidden="true"
      focusable="false"
      fill="none"
    >
      {asset.paths.map((path, index) => (
        <path
          key={index}
          d={path.d}
          fill={color(path.fill, "none")}
          stroke={color(path.stroke, colors.stroke)}
          strokeWidth={path.strokeWidth ?? 2}
          strokeLinecap="round"
          strokeLinejoin="round"
          opacity={path.opacity ?? 1}
        />
      ))}
    </svg>
  );
}
