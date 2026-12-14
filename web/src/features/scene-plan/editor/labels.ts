import { getDoorGeometry } from "../assets/doors";
import type { PlanElement, Point } from "../core/types";
import { ASSET_MAP } from "../assets/catalog";
import outlines from "../assets/glyph-outlines.json";
import { getElementBounds } from "./geometry";

export const SCREEN_LABEL_GAP = 2;
export const EXPORT_LABEL_GAP = 4;
const glyphOutlines: Record<string, number[][]> = outlines;
const strokeRadii = new Map(
  [...ASSET_MAP.values()].map((asset) => [
    asset.id,
    Math.max(
      0,
      ...asset.paths.map((path) =>
        path.stroke && path.stroke !== "none" ? (path.strokeWidth ?? 2) / 2 : 0,
      ),
    ),
  ]),
);
// Editor snapshots and gesture previews are immutable. Reuse each element's edge
// when panning/zooming; only a changed element needs to project its outline again.
const bottomEdges = new WeakMap<PlanElement, number>();

/** Labels follow the visible symbol, excluding its invisible box and camera cone. */
export function getLabelAnchor(element: PlanElement, gap: number): Point {
  let bottom = bottomEdges.get(element);
  if (bottom === undefined) {
    const outline =
      element.kind === "symbol" && element.assetId
        ? (getDoorGeometry(element)?.outline ?? glyphOutlines[element.assetId])
        : undefined;
    if (outline?.length) {
      const angle = (element.rotation * Math.PI) / 180;
      const xScale = (element.width * Math.sin(angle)) / 100;
      const yScale = (element.height * Math.cos(angle)) / 100;
      let edge = -Infinity;
      for (const [x, y] of outline)
        edge = Math.max(edge, (x - 50) * xScale + (y - 50) * yScale);
      const stroke = getDoorGeometry(element)
        ? 3
        : (strokeRadii.get(element.assetId!) ?? 0);
      bottom = element.y + edge + stroke * Math.hypot(xScale, yScale);
    } else {
      const bounds = getElementBounds(element);
      bottom = bounds.y + bounds.height;
    }
    bottomEdges.set(element, bottom);
  }
  return { x: element.x, y: bottom + gap };
}
