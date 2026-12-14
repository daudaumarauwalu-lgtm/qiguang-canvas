import { paperBounds } from "./paper";
import type { SceneDocument } from "./types";
import { drawDocument, prepareDocumentImages } from "../editor/draw";
import { validateDocument } from "./commands";
export { exportSvg } from "./export-svg";

export function sceneExportSize(value: SceneDocument, maxSide = Infinity) {
  const paper = paperBounds(value);
  const scale = Math.min(2, 8192 / Math.max(paper.width, paper.height), 4096 / Math.sqrt(paper.width) / Math.sqrt(paper.height), maxSide / Math.max(paper.width, paper.height));
  return { paper, scale, width: Math.max(1, Math.round(paper.width * scale)), height: Math.max(1, Math.round(paper.height * scale)) };
}
export async function exportPng(value: SceneDocument, maxSide = Infinity): Promise<Blob> {
  const scene = validateDocument(value);
  // Await the renderer's actual image cache rather than a separate Image or a guessed frame.
  await prepareDocumentImages(scene);
  const canvas = document.createElement("canvas");
  const { paper, scale, width, height } = sceneExportSize(scene, maxSide);
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("浏览器无法创建导出图像");
  drawDocument(context, scene, {
    showLabels: true,
    grid: false,
    pixelRatio: scale,
    viewportWidth: paper.width,
    viewportHeight: paper.height,
    viewport: { x: -paper.x, y: -paper.y, scale: 1 },
  });
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("图片导出失败"))),
      "image/png",
    ),
  );
}
export function downloadFile(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob),
    anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}
export function safeFilename(title: string): string {
  return (
    title.replace(/[\\/:*?"<>|\u0000-\u001F]/g, "").trim() || "调度图"
  ).slice(0, 80);
}
