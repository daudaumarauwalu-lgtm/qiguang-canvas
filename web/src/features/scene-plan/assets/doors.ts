import type { GlyphPath, PlanElement } from "../core/types";

export const isDoor = (e: PlanElement) =>
  e.kind === "symbol" &&
  ["door", "door-double", "door-sliding"].includes(e.assetId ?? "");
type DoorGeometry = { paths: GlyphPath[]; outline: number[][] };
const cache = new WeakMap<PlanElement, DoorGeometry>();
/** Fixed jambs and independent leaves, in the same normalized coordinates as catalog symbols. */
export function getDoorGeometry(e: PlanElement): DoorGeometry | undefined {
  if (!isDoor(e)) return undefined;
  const previous = cache.get(e);
  if (previous) return previous;
  const paths: GlyphPath[] = [],
    outline: number[][] = [];
  const line = (points: number[][], width = 2, opacity = 1) => {
    outline.push(...points);
    paths.push({
      d: points.map(([x, y], i) => `${i ? "L" : "M"} ${x} ${y}`).join(" "),
      stroke: "stroke",
      strokeWidth: width,
      opacity,
    });
  };
  if (e.assetId === "door-sliding") {
    const offset = (e.doorOpen ?? 50) * 0.38;
    line([
      [7, 29],
      [93, 29],
    ]);
    line([
      [7, 71],
      [93, 71],
    ]);
    line(
      [
        [12 - offset, 43],
        [50 - offset, 43],
      ],
      6,
    );
    line(
      [
        [50 + offset, 57],
        [88 + offset, 57],
      ],
      6,
    );
  } else {
    const double = e.assetId === "door-double";
    const left = double ? 12 : 17,
      right = double ? 88 : 90,
      y = double ? 84 : 88;
    line(
      [
        [left - 4, y - 7],
        [left - 4, y + 3],
      ],
      5,
    );
    line(
      [
        [right + 4, y - 7],
        [right + 4, y + 3],
      ],
      5,
    );
    // A faint threshold makes the closed opening legible without moving its frame.
    line(
      [
        [left, y],
        [right, y],
      ],
      1,
      0.28,
    );
    const angle = e.doorAngle ?? 90,
      swing = e.doorSwing === "out" ? 1 : -1;
    const leaf = (hinge: number, direction: number, length: number) => {
      const point = (degrees: number) => {
        const radians = (degrees * Math.PI) / 180;
        return [
          hinge + direction * length * Math.cos(radians),
          y + swing * length * Math.sin(radians),
        ];
      };
      if (angle > 0) {
        const samples = Math.max(1, Math.ceil(angle / 3));
        line(
          Array.from({ length: samples + 1 }, (_, i) =>
            point((angle * i) / samples),
          ),
          1,
          0.45,
        );
      }
      line([[hinge, y], point(angle)], 3);
    };
    if (double) {
      leaf(left, 1, 38);
      leaf(right, -1, 38);
    } else {
      const reversed = e.doorHinge === "right";
      leaf(reversed ? right : left, reversed ? -1 : 1, 73);
    }
  }
  const result = { paths, outline };
  cache.set(e, result);
  return result;
}
