import { getDoorGeometry } from "../assets/doors";
import type { PlanElement, Point, Viewport } from "../core/types";

export type Bounds = { x: number; y: number; width: number; height: number };
/** Shared by canvas text editing and the property inspector; counts Unicode characters, not UTF-16 halves. */
export function measureTextElement(
  text: string,
  fontSize: number,
): { width: number; height: number } {
  const lines = text.split("\n");
  return {
    width: Math.max(
      60,
      Math.max(...lines.map((line) => Array.from(line).length)) * fontSize,
    ),
    height: Math.max(30, lines.length * fontSize * 1.35),
  };
}
export const worldToScreen = (p: Point, v: Viewport): Point => ({
  x: p.x * v.scale + v.x,
  y: p.y * v.scale + v.y,
});
export const screenToWorld = (p: Point, v: Viewport): Point => ({
  x: (p.x - v.x) / v.scale,
  y: (p.y - v.y) / v.scale,
});
export const snapPoint = (p: Point, enabled: boolean, interval = 10): Point =>
  enabled
    ? {
        x: Math.round(p.x / interval) * interval,
        y: Math.round(p.y / interval) * interval,
      }
    : p;
export function rotatePoint(p: Point, center: Point, degrees: number): Point {
  const a = (degrees * Math.PI) / 180,
    c = Math.cos(a),
    s = Math.sin(a),
    x = p.x - center.x,
    y = p.y - center.y;
  return { x: center.x + x * c - y * s, y: center.y + x * s + y * c };
}
export function transformElementPoints(e: PlanElement): Point[] {
  const points =
    (e.kind === "line" || e.kind === "path") && e.points?.length
      ? e.points
      : [
          { x: e.x - e.width / 2, y: e.y - e.height / 2 },
          { x: e.x + e.width / 2, y: e.y - e.height / 2 },
          { x: e.x + e.width / 2, y: e.y + e.height / 2 },
          { x: e.x - e.width / 2, y: e.y + e.height / 2 },
        ];
  return points.map((p) => rotatePoint(p, e, e.rotation));
}
export function boundsOfPoints(points: Point[]): Bounds {
  if (!points.length) return { x: 0, y: 0, width: 0, height: 0 };
  const xs = points.map((p) => p.x),
    ys = points.map((p) => p.y),
    x = Math.min(...xs),
    y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}
export const getElementBounds = (e: PlanElement): Bounds =>
  boundsOfPoints([
    ...transformElementPoints(e),
    ...(getDoorGeometry(e)?.outline ?? []).map(([x, y]) =>
      rotatePoint(
        {
          x: e.x + ((x - 50) * e.width) / 100,
          y: e.y + ((y - 50) * e.height) / 100,
        },
        e,
        e.rotation,
      ),
    ),
  ]);
export function unionBounds(elements: PlanElement[]): Bounds {
  return boundsOfPoints(
    elements.flatMap((e) => {
      const b = getElementBounds(e);
      return [
        { x: b.x, y: b.y },
        { x: b.x + b.width, y: b.y + b.height },
      ];
    }),
  );
}
export function boundsIntersect(a: Bounds, b: Bounds): boolean {
  return (
    a.x <= b.x + b.width &&
    a.x + a.width >= b.x &&
    a.y <= b.y + b.height &&
    a.y + a.height >= b.y
  );
}
export function distanceToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x,
    dy = b.y - a.y,
    d = dx * dx + dy * dy;
  const t = d
    ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / d))
    : 0;
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}
export function hitTestElement(
  e: PlanElement,
  p: Point,
  tolerance = 5,
): boolean {
  if (!e.visible) return false;
  if ((e.kind === "line" || e.kind === "path") && e.points?.length) {
    const points = transformElementPoints(e);
    return points.some(
      (a, i) =>
        i > 0 &&
        distanceToSegment(p, points[i - 1], a) <=
          Math.max(tolerance, (e.strokeWidth ?? 2) / 2),
    );
  }
  const local = rotatePoint(p, e, -e.rotation);
  const door = getDoorGeometry(e);
  if (door) {
    const b = boundsOfPoints(
      door.outline.map(([x, y]) => ({
        x: e.x + ((x - 50) * e.width) / 100,
        y: e.y + ((y - 50) * e.height) / 100,
      })),
    );
    return (
      local.x >= b.x - tolerance &&
      local.x <= b.x + b.width + tolerance &&
      local.y >= b.y - tolerance &&
      local.y <= b.y + b.height + tolerance
    );
  }
  return (
    Math.abs(local.x - e.x) <= e.width / 2 + tolerance &&
    Math.abs(local.y - e.y) <= e.height / 2 + tolerance
  );
}
export function translateElement(
  e: PlanElement,
  dx: number,
  dy: number,
): PlanElement {
  return {
    ...e,
    x: e.x + dx,
    y: e.y + dy,
    points: e.points?.map((p) => ({ x: p.x + dx, y: p.y + dy })),
  };
}
/** Resize in the element's unrotated coordinate frame, preserving its opposite corner. */
export function resizeElement(
  e: PlanElement,
  anchor: Point,
  pointer: Point,
): PlanElement {
  const local = rotatePoint(pointer, anchor, -e.rotation);
  const originalLocalCenter = rotatePoint(e, anchor, -e.rotation);
  const width = Math.max(4, Math.abs(local.x - anchor.x)),
    height = Math.max(4, Math.abs(local.y - anchor.y));
  const sx = originalLocalCenter.x >= anchor.x ? 1 : -1,
    sy = originalLocalCenter.y >= anchor.y ? 1 : -1;
  const center = rotatePoint(
    { x: anchor.x + (sx * width) / 2, y: anchor.y + (sy * height) / 2 },
    anchor,
    e.rotation,
  );
  const points = e.points?.map((p) => ({
    x: center.x + ((p.x - e.x) * width) / Math.max(e.width, 1),
    y: center.y + ((p.y - e.y) * height) / Math.max(e.height, 1),
  }));
  return { ...e, ...center, width, height, points };
}
export function zoomAt(
  v: Viewport,
  screenPoint: Point,
  scale: number,
): Viewport {
  const world = screenToWorld(screenPoint, v),
    next = Math.max(0.1, Math.min(6, scale));
  return {
    x: screenPoint.x - world.x * next,
    y: screenPoint.y - world.y * next,
    scale: next,
  };
}
