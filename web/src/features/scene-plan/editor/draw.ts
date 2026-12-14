import { paperBounds } from "../core/paper";
import { getDoorGeometry } from "../assets/doors";
import type {
  AssetDefinition,
  GlyphPath,
  PlanElement,
  SceneDocument,
  Viewport,
} from "../core/types";
import { ASSET_MAP } from "../assets/catalog";
import { EXPORT_LABEL_GAP, SCREEN_LABEL_GAP, getLabelAnchor } from "./labels";
import { coneFillOpacity, coneStrokeOpacity } from "../core/vector";
import {
  boundsIntersect,
  getElementBounds,
  rotatePoint,
  screenToWorld,
} from "./geometry";

export type DrawOptions = {
  grid?: boolean;
  showLabels?: boolean;
  selectedIds?: string[];
  viewport?: Viewport;
  viewportWidth?: number;
  viewportHeight?: number;
  pixelRatio?: number;
  overlayElements?: PlanElement[];
  onInvalidate?: () => void;
};
export type DrawStats = {
  durationMs: number;
  drawnElements: number;
  culledElements: number;
};
const paths = new Map<string, Path2D>();
type GlyphBitmap = {
  source: HTMLCanvasElement | OffscreenCanvas;
  width: number;
  height: number;
  padX: number;
  padY: number;
  bytes: number;
};
const glyphBitmaps = new Map<string, GlyphBitmap>();
const GLYPH_BITMAP_LIMIT = 256,
  GLYPH_BITMAP_BYTES = 32 * 1024 * 1024;
let glyphBitmapBytes = 0;
function trimGlyphBitmaps() {
  while (
    glyphBitmaps.size > GLYPH_BITMAP_LIMIT ||
    glyphBitmapBytes > GLYPH_BITMAP_BYTES
  ) {
    const first = glyphBitmaps.entries().next().value as
      | [string, GlyphBitmap]
      | undefined;
    if (!first) break;
    glyphBitmaps.delete(first[0]);
    glyphBitmapBytes -= first[1].bytes;
    first[1].source.width = 0;
    first[1].source.height = 0;
  }
}
/** Finite resolution bands reuse the same raster through small wheel-zoom changes. */
function glyphResolution(pixels: number): number {
  return Math.max(16, 2 ** Math.ceil(Math.log2(Math.max(1, pixels))));
}
type ImageRecord = {
  image: HTMLImageElement;
  listeners: Set<() => void>;
  settled: boolean;
  exportWaiters: number;
  error?: Error;
};
const images = new Map<string, ImageRecord>();
const IMAGE_CACHE_LIMIT = 32;
let activeImageSources = new Set<string>();
let preparedImageSources: Set<string> | null = null;
const documentImageSources = (document: SceneDocument): Set<string> =>
  new Set(
    document.elements
      .filter((e) => e.visible && e.kind === "image" && e.imageSrc)
      .map((e) => e.imageSrc!),
  );
function trimImageCache() {
  // The 32-entry target excludes eviction of live document images and unfinished loads/exports.
  // A document with more than 32 images must remain complete when it is exported.
  for (const [src, record] of images) {
    if (images.size <= IMAGE_CACHE_LIMIT) break;
    if (
      !record.settled ||
      record.exportWaiters ||
      activeImageSources.has(src) ||
      preparedImageSources?.has(src)
    )
      continue;
    images.delete(src);
  }
}
function getImage(src: string): ImageRecord {
  let record = images.get(src);
  if (record) {
    images.delete(src);
    images.set(src, record);
    return record;
  }
  const image = new Image();
  record = { image, listeners: new Set(), settled: false, exportWaiters: 0 };
  images.set(src, record);
  const current = record;
  const settle = (error?: Error) => {
    current.error = error;
    current.settled = true;
    current.listeners.forEach((cb) => cb());
    current.listeners.clear();
    trimImageCache();
  };
  image.onload = () =>
    settle(
      image.naturalWidth > 0
        ? undefined
        : new Error("图片内容无法读取，未导出 PNG"),
    );
  image.onerror = () => settle(new Error("图片载入失败，未导出 PNG"));
  image.src = src;
  trimImageCache();
  return record;
}
/** PNG export waits for exactly the image cache used by drawDocument. */
export async function prepareDocumentImages(
  document: SceneDocument,
): Promise<void> {
  const sources = documentImageSources(document);
  preparedImageSources = sources;
  const records = [...sources].map((src) => getImage(src));
  records.forEach((record) => record.exportWaiters++);
  try {
    await Promise.all(
      records.map((record) => {
        if (record.error) return Promise.reject(record.error);
        if (record.image.complete && record.image.naturalWidth > 0)
          return Promise.resolve();
        if (record.image.complete)
          return Promise.reject(new Error("图片内容无法读取，未导出 PNG"));
        return new Promise<void>((resolve, reject) => {
          const loaded = () => {
            clearTimeout(timer);
            record.listeners.delete(loaded);
            if (record.error) reject(record.error);
            else if (record.image.naturalWidth > 0) resolve();
            else reject(new Error("图片内容无法读取，未导出 PNG"));
          };
          const timer = setTimeout(() => {
            record.listeners.delete(loaded);
            reject(new Error("图片载入超过 15 秒，请稍后重试导出 PNG"));
          }, 15_000);
          record.listeners.add(loaded);
        });
      }),
    );
  } catch (error) {
    if (preparedImageSources === sources) preparedImageSources = null;
    throw error;
  } finally {
    records.forEach((record) => record.exportWaiters--);
    trimImageCache();
  }
}
const glyphPath = (d: string) => {
  let p = paths.get(d);
  if (!p) {
    p = new Path2D(d);
    paths.set(d, p);
    if (paths.size > 2048) paths.delete(paths.keys().next().value!);
  }
  return p;
};
function resolveColor(
  token: string | undefined,
  e: PlanElement,
): string | undefined {
  return token === "fill" ? e.fill : token === "stroke" ? e.stroke : token;
}
function paintGlyph(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  paths: GlyphPath[],
  e: PlanElement,
) {
  ctx.save();
  ctx.translate(-e.width / 2, -e.height / 2);
  ctx.scale(e.width / 100, e.height / 100);
  for (const path of paths) {
    ctx.save();
    ctx.globalAlpha *= path.opacity ?? 1;
    const shape = glyphPath(path.d),
      fill = resolveColor(path.fill, e),
      stroke = resolveColor(path.stroke, e);
    if (fill && fill !== "none") {
      ctx.fillStyle = fill;
      ctx.fill(shape);
    }
    if (stroke && stroke !== "none") {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = path.strokeWidth ?? 2;
      ctx.stroke(shape);
    }
    ctx.restore();
  }
  ctx.restore();
}
function paintScreenGlyph(
  ctx: CanvasRenderingContext2D,
  asset: AssetDefinition,
  e: PlanElement,
  options: DrawOptions,
): boolean {
  // Exports never take this branch: their glyphs remain real Path2D vector draws at full output resolution.
  if (!options.viewport) return false;
  const door = getDoorGeometry(e);
  const glyphs = door?.paths ?? asset.paths;
  const screenScale = options.viewport.scale * (options.pixelRatio ?? 1);
  const width = glyphResolution(e.width * screenScale),
    height = glyphResolution(e.height * screenScale);
  // Very large close-up symbols stay vector-sharp instead of allocating huge offscreen textures.
  if (width > 1024 || height > 1024) return false;
  const key = JSON.stringify([
    asset.id,
    ...(door
      ? [
          e.doorAngle ?? 90,
          e.doorOpen ?? 50,
          e.doorHinge ?? "left",
          e.doorSwing ?? "in",
        ]
      : []),
    e.stroke,
    e.fill,
    !!e.dashed,
    width,
    height,
  ]);
  let bitmap = glyphBitmaps.get(key);
  if (bitmap) {
    glyphBitmaps.delete(key);
    glyphBitmaps.set(key, bitmap);
  } else {
    const strokeMargin = Math.max(
      10,
      ...(door?.outline.map(
        ([x, y]) => Math.max(Math.abs(x - 50), Math.abs(y - 50)) - 50 + 4,
      ) ?? []),
      ...glyphs.map((path) => (path.strokeWidth ?? 2) / 2 + 2),
    );
    const padX = Math.ceil((width * strokeMargin) / 100) + 2,
      padY = Math.ceil((height * strokeMargin) / 100) + 2;
    const totalWidth = width + padX * 2,
      totalHeight = height + padY * 2;
    let source: HTMLCanvasElement | OffscreenCanvas;
    if (typeof OffscreenCanvas !== "undefined")
      source = new OffscreenCanvas(totalWidth, totalHeight);
    else if (
      typeof document !== "undefined" &&
      typeof document.createElement === "function"
    ) {
      source = document.createElement("canvas");
      source.width = totalWidth;
      source.height = totalHeight;
    } else return false;
    const raster = source.getContext("2d") as
      | CanvasRenderingContext2D
      | OffscreenCanvasRenderingContext2D
      | null;
    if (!raster) return false;
    raster.translate(padX + width / 2, padY + height / 2);
    raster.lineCap = "round";
    raster.lineJoin = "round";
    if (e.dashed) raster.setLineDash([8, 6]);
    paintGlyph(raster, glyphs, { ...e, width, height });
    bitmap = {
      source,
      width,
      height,
      padX,
      padY,
      bytes: totalWidth * totalHeight * 4,
    };
    glyphBitmaps.set(key, bitmap);
    glyphBitmapBytes += bitmap.bytes;
    trimGlyphBitmaps();
  }
  // X/Y resolution bands are independent: nonuniformly resized furniture retains its exact aspect ratio.
  // Padding is projected outside the symbol's bounds so edge strokes and round caps are never clipped.
  const padWorldX = (bitmap.padX * e.width) / bitmap.width,
    padWorldY = (bitmap.padY * e.height) / bitmap.height;
  ctx.drawImage(
    bitmap.source,
    -e.width / 2 - padWorldX,
    -e.height / 2 - padWorldY,
    e.width + padWorldX * 2,
    e.height + padWorldY * 2,
  );
  return true;
}
function arrow(
  ctx: CanvasRenderingContext2D,
  from: { x: number; y: number },
  to: { x: number; y: number },
  size: number,
) {
  const a = Math.atan2(to.y - from.y, to.x - from.x);
  ctx.beginPath();
  ctx.moveTo(to.x, to.y);
  ctx.lineTo(
    to.x - Math.cos(a - 0.48) * size,
    to.y - Math.sin(a - 0.48) * size,
  );
  ctx.lineTo(
    to.x - Math.cos(a + 0.48) * size,
    to.y - Math.sin(a + 0.48) * size,
  );
  ctx.closePath();
  ctx.fill();
}
function paintElement(
  ctx: CanvasRenderingContext2D,
  e: PlanElement,
  options: DrawOptions,
) {
  ctx.save();
  ctx.globalAlpha = e.opacity;
  ctx.translate(e.x, e.y);
  ctx.rotate((e.rotation * Math.PI) / 180);
  ctx.strokeStyle = e.stroke;
  ctx.fillStyle = e.fill;
  ctx.lineWidth = e.strokeWidth ?? 2;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  if (e.dashed) ctx.setLineDash([8, 6]);
  const asset = e.assetId ? ASSET_MAP.get(e.assetId) : undefined;
  if (e.showCone) {
    const length = e.coneLength ?? 180,
      angle = ((e.coneAngle ?? 55) * Math.PI) / 360;
    ctx.save();
    ctx.setLineDash([]);
    ctx.fillStyle = e.stroke;
    ctx.globalAlpha = coneFillOpacity(e);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, length, -Math.PI / 2 - angle, -Math.PI / 2 + angle);
    ctx.closePath();
    ctx.fill();
    ctx.globalAlpha = coneStrokeOpacity(e);
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();
  }
  if ((e.kind === "line" || e.kind === "path") && e.points?.length) {
    const points = e.points.map((p) => ({ x: p.x - e.x, y: p.y - e.y }));
    ctx.beginPath();
    points.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = e.stroke;
    if (points.length > 1 && e.arrowEnd)
      arrow(
        ctx,
        points[points.length - 2],
        points[points.length - 1],
        Math.max(12, (e.strokeWidth ?? 2) * 3),
      );
    if (points.length > 1 && e.arrowStart)
      arrow(ctx, points[1], points[0], Math.max(12, (e.strokeWidth ?? 2) * 3));
    if (e.description === "measure" && points.length > 1) {
      const length = points
        .slice(1)
        .reduce(
          (sum, p, i) => sum + Math.hypot(p.x - points[i].x, p.y - points[i].y),
          0,
        );
      ctx.save();
      ctx.rotate((-e.rotation * Math.PI) / 180);
      ctx.font = '14px "Microsoft YaHei", sans-serif';
      ctx.textAlign = "center";
      ctx.fillStyle = "#51463c";
      ctx.fillText(`${(length / 100).toFixed(2)} m`, 0, -10);
      ctx.restore();
    }
  } else if (e.kind === "text") {
    ctx.fillStyle = e.stroke;
    const size = e.fontSize ?? 22;
    ctx.font = `${size}px "Microsoft YaHei", "PingFang SC", sans-serif`;
    ctx.textBaseline = "middle";
    ctx.textAlign = "center";
    const lines = (e.text ?? e.label ?? "文字").split("\n");
    lines.forEach((line, i) =>
      ctx.fillText(line, 0, (i - (lines.length - 1) / 2) * size * 1.35),
    );
  } else if (e.kind === "image" && e.imageSrc) {
    const record = getImage(e.imageSrc);
    if (record.image.complete && record.image.naturalWidth > 0)
      ctx.drawImage(
        record.image,
        -e.width / 2,
        -e.height / 2,
        e.width,
        e.height,
      );
    else {
      if (options.onInvalidate && !record.image.complete)
        record.listeners.add(options.onInvalidate);
      ctx.fillStyle = "#f0ede7";
      ctx.fillRect(-e.width / 2, -e.height / 2, e.width, e.height);
      ctx.strokeRect(-e.width / 2, -e.height / 2, e.width, e.height);
    }
  } else if (e.kind === "vector" && e.paths) {
    paintGlyph(ctx, e.paths, e);
  } else if (asset) {
    if (!paintScreenGlyph(ctx, asset, e, options))
      paintGlyph(ctx, getDoorGeometry(e)?.paths ?? asset.paths, e);
  } else {
    ctx.fillRect(-e.width / 2, -e.height / 2, e.width, e.height);
    ctx.strokeRect(-e.width / 2, -e.height / 2, e.width, e.height);
  }
  ctx.restore();
  if (options.showLabels !== false && e.label && e.kind !== "text") {
    // Keep a small screen-space gap at every zoom, anchored to the visible outline.
    const anchor = getLabelAnchor(
        e,
        options.viewport
          ? SCREEN_LABEL_GAP / options.viewport.scale
          : EXPORT_LABEL_GAP,
      ),
      fontSize = options.viewport ? 12 / options.viewport.scale : 13;
    ctx.save();
    ctx.font = `${fontSize}px "Microsoft YaHei", "PingFang SC", sans-serif`;
    ctx.fillStyle = "#51463c";
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.fillText(e.label, anchor.x, anchor.y);
    ctx.restore();
  }
}

/** Draws only; no document mutations. Without a viewport, canvas units are document world units. */
export function drawDocument(
  ctx: CanvasRenderingContext2D,
  doc: SceneDocument,
  options: DrawOptions = {},
): DrawStats {
  const start = performance.now(),
    ratio = options.pixelRatio ?? 1,
    width = options.viewportWidth ?? ctx.canvas.width / ratio,
    height = options.viewportHeight ?? ctx.canvas.height / ratio;
  activeImageSources = documentImageSources(doc);
  if (
    preparedImageSources &&
    [...preparedImageSources].every((src) => activeImageSources.has(src))
  )
    preparedImageSources = null;
  trimImageCache();
  const viewport = options.viewport ?? { x: 0, y: 0, scale: 1 };
  ctx.save();
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = "#e9e5de";
  ctx.fillRect(0, 0, width, height);
  ctx.translate(viewport.x, viewport.y);
  ctx.scale(viewport.scale, viewport.scale);
  ctx.fillStyle = doc.background || "#fff";
  const paper = paperBounds(doc);
  ctx.fillRect(paper.x, paper.y, paper.width, paper.height);
  ctx.save();
  ctx.beginPath();
  ctx.rect(paper.x, paper.y, paper.width, paper.height);
  ctx.clip();
  const topLeft = screenToWorld({ x: 0, y: 0 }, viewport),
    bottomRight = screenToWorld({ x: width, y: height }, viewport);
  const visible = {
    x: topLeft.x,
    y: topLeft.y,
    width: bottomRight.x - topLeft.x,
    height: bottomRight.y - topLeft.y,
  };
  if (options.grid) {
    // Keep the dots at least 16 screen pixels apart instead of a dense 9-pixel lattice at 45%.
    const step =
      20 * viewport.scale >= 16
        ? 20
        : 50 * viewport.scale >= 16
          ? 50
          : 100 * viewport.scale >= 16
            ? 100
            : 200;
    ctx.fillStyle = "#e1dcd3";
    const startX = Math.ceil(Math.max(paper.x, topLeft.x) / step) * step;
    const startY = Math.ceil(Math.max(paper.y, topLeft.y) / step) * step;
    // Count screen-visible dots, rather than incrementing huge world coordinates
    // (at large numeric offsets, x + step can equal x in floating-point arithmetic).
    const columns = Math.min(Math.floor((Math.min(paper.x + paper.width, bottomRight.x) - startX) / step), Math.ceil(width / (step * viewport.scale)) + 1);
    const rows = Math.min(Math.floor((Math.min(paper.y + paper.height, bottomRight.y) - startY) / step), Math.ceil(height / (step * viewport.scale)) + 1);
    for (let column = 0; column <= columns; column++)
      for (let row = 0; row <= rows; row++) {
        const x = startX + column * step, y = startY + row * step;
        ctx.beginPath();
        ctx.arc(x, y, 0.8 / viewport.scale, 0, Math.PI * 2);
        ctx.fill();
      }
  }
  let drawnElements = 0,
    culledElements = 0;
  const overrides = options.overlayElements?.length
    ? new Map(options.overlayElements.map((e) => [e.id, e]))
    : undefined;
  for (const original of doc.elements) {
    const e = overrides?.get(original.id) ?? original;
    if (!e.visible) continue;
    const bounds = getElementBounds(e),
      padding = Math.max(
        options.viewport ? 35 / viewport.scale : 35,
        e.showCone ? (e.coneLength ?? 180) : 0,
      );
    if (
      !boundsIntersect(
        {
          x: bounds.x - padding,
          y: bounds.y - padding,
          width: bounds.width + padding * 2,
          height: bounds.height + padding * 2,
        },
        visible,
      )
    ) {
      culledElements++;
      continue;
    }
    paintElement(ctx, e, options);
    drawnElements++;
  }
  if (options.overlayElements?.length) {
    const documentIds = new Set(doc.elements.map((e) => e.id));
    for (const e of options.overlayElements)
      if (!documentIds.has(e.id) && e.visible) {
        paintElement(ctx, e, options);
        drawnElements++;
      }
  }
  ctx.restore();
  if (options.selectedIds?.length) {
    const selected = new Set(options.selectedIds);
    for (const original of doc.elements) {
      const e = overrides?.get(original.id) ?? original;
      if (!selected.has(e.id) || !e.visible) continue;
      ctx.save();
      ctx.translate(e.x, e.y);
      ctx.rotate((e.rotation * Math.PI) / 180);
      ctx.strokeStyle = e.locked ? "#a2917e" : "#9a5b33";
      ctx.lineWidth = 1.4 / viewport.scale;
      ctx.setLineDash(e.locked ? [5 / viewport.scale, 4 / viewport.scale] : []);
      ctx.strokeRect(
        -e.width / 2 - 3,
        -e.height / 2 - 3,
        e.width + 6,
        e.height + 6,
      );
      ctx.restore();
      if (options.selectedIds.length === 1 && !e.locked) {
        const corners = [
          { x: e.x - e.width / 2, y: e.y - e.height / 2 },
          { x: e.x + e.width / 2, y: e.y - e.height / 2 },
          { x: e.x + e.width / 2, y: e.y + e.height / 2 },
          { x: e.x - e.width / 2, y: e.y + e.height / 2 },
        ].map((p) => rotatePoint(p, e, e.rotation));
        const rotationPoint = rotatePoint(
          { x: e.x, y: e.y - e.height / 2 - 28 / viewport.scale },
          e,
          e.rotation,
        );
        const topPoint = rotatePoint(
          { x: e.x, y: e.y - e.height / 2 },
          e,
          e.rotation,
        );
        ctx.strokeStyle = "#9a5b33";
        ctx.lineWidth = 1 / viewport.scale;
        ctx.beginPath();
        ctx.moveTo(topPoint.x, topPoint.y);
        ctx.lineTo(rotationPoint.x, rotationPoint.y);
        ctx.stroke();
        ctx.fillStyle = "#fff";
        for (const p of corners) {
          ctx.fillRect(
            p.x - 3.5 / viewport.scale,
            p.y - 3.5 / viewport.scale,
            7 / viewport.scale,
            7 / viewport.scale,
          );
          ctx.strokeRect(
            p.x - 3.5 / viewport.scale,
            p.y - 3.5 / viewport.scale,
            7 / viewport.scale,
            7 / viewport.scale,
          );
        }
        ctx.beginPath();
        ctx.arc(
          rotationPoint.x,
          rotationPoint.y,
          4.5 / viewport.scale,
          0,
          Math.PI * 2,
        );
        ctx.fill();
        ctx.stroke();
      }
    }
  }
  ctx.restore();
  return {
    durationMs: performance.now() - start,
    drawnElements,
    culledElements,
  };
}
