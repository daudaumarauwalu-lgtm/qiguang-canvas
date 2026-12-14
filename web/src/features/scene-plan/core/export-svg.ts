import { paperBounds } from "./paper";
import { getDoorGeometry } from "../assets/doors";
import type { PlanElement, Point, SceneDocument } from "./types";
import { ASSET_MAP } from "../assets/catalog";
import { EXPORT_LABEL_GAP, getLabelAnchor } from "../editor/labels";
import { validateDocument } from "./commands";

import { coneFillOpacity, coneStrokeOpacity } from "./vector";

const xml = (text: string) =>
    text
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "\ufffd")
        .replace(/[\uD800-\uDFFF]/gu, "\ufffd")
        .replace(
            /[&<>"']/g,
            (character) =>
                ({
                    "&": "&amp;",
                    "<": "&lt;",
                    ">": "&gt;",
                    '"': "&quot;",
                    "'": "&apos;",
                })[character]!,
        );
function cone(element: PlanElement): string {
    if (!element.showCone) return "";
    const angle = ((element.coneAngle ?? 55) * Math.PI) / 360,
        length = element.coneLength ?? 180;
    const style = `fill="${xml(element.stroke)}" fill-opacity="${coneFillOpacity(element)}" stroke="${xml(element.stroke)}" stroke-opacity="${coneStrokeOpacity(element)}" stroke-width="1" stroke-dasharray="none"`;
    if (element.coneAngle === 360) return `<circle cx="0" cy="0" r="${length}" ${style}/>`;
    return `<path d="M0 0L${-Math.sin(angle) * length} ${-Math.cos(angle) * length}A${length} ${length} 0 ${angle > Math.PI / 2 ? 1 : 0} 1 ${Math.sin(angle) * length} ${-Math.cos(angle) * length}Z" ${style}/>`;
}
function arrow(from: Point, to: Point, element: PlanElement): string {
    const angle = Math.atan2(to.y - from.y, to.x - from.x),
        size = Math.max(12, (element.strokeWidth ?? 2) * 3);
    return `<path data-role="arrow" d="M${to.x} ${to.y}L${to.x - Math.cos(angle - 0.48) * size} ${to.y - Math.sin(angle - 0.48) * size}L${to.x - Math.cos(angle + 0.48) * size} ${to.y - Math.sin(angle + 0.48) * size}Z" fill="${xml(element.stroke)}" stroke="none"/>`;
}
function svgElement(element: PlanElement, labels: boolean): string {
    if (!element.visible) return "";
    const stroke = xml(element.stroke);
    let shape = "";
    if (element.kind === "symbol" || element.kind === "vector") {
        const asset = ASSET_MAP.get(element.assetId!);
        const token = (value: string | undefined) => xml(value === "fill" ? element.fill : value === "stroke" ? element.stroke : (value ?? "none"));
        shape += `<g transform="translate(${-element.width / 2} ${-element.height / 2}) scale(${element.width / 100} ${element.height / 100})"${element.dashed ? ' stroke-dasharray="8 6"' : ""}>${(element.paths ?? getDoorGeometry(element)?.paths ?? asset!.paths).map((path) => `<path d="${xml(path.d)}" fill="${token(path.fill)}" stroke="${token(path.stroke)}" stroke-width="${path.strokeWidth ?? 2}" opacity="${path.opacity ?? 1}"/>`).join("")}</g>`;
    } else if (element.kind === "line" || element.kind === "path") {
        const points = element.points!.map((point) => ({
            x: point.x - element.x,
            y: point.y - element.y,
        }));
        shape += `<path d="${points.map((point, index) => `${index ? "L" : "M"}${point.x} ${point.y}`).join(" ")}" fill="none" stroke="${stroke}" stroke-width="${element.strokeWidth ?? 2}"${element.dashed ? ' stroke-dasharray="8 6"' : ""}/>`;
        if (element.arrowEnd) shape += arrow(points[points.length - 2], points[points.length - 1], element);
        if (element.arrowStart) shape += arrow(points[1], points[0], element);
        if (element.description === "measure") {
            const length = points.slice(1).reduce((sum, point, index) => sum + Math.hypot(point.x - points[index].x, point.y - points[index].y), 0);
            shape += `<text data-role="measure" transform="rotate(${-element.rotation})" x="0" y="-10" text-anchor="middle" fill="#51463c" font-size="14">${(length / 100).toFixed(2)} m</text>`;
        }
    } else if (element.kind === "text") {
        const size = element.fontSize ?? 22,
            lines = (element.text ?? element.label ?? "文字").split("\n");
        shape += `<text text-anchor="middle" dominant-baseline="middle" fill="${stroke}" font-size="${size}">${lines.map((line, index) => `<tspan x="0" y="${(index - (lines.length - 1) / 2) * size * 1.35}">${xml(line)}</tspan>`).join("")}</text>`;
    } else if (element.kind === "image") shape += `<image x="${-element.width / 2}" y="${-element.height / 2}" width="${element.width}" height="${element.height}" href="${xml(element.imageSrc!)}" preserveAspectRatio="none"/>`;
    const anchor = getLabelAnchor(element, EXPORT_LABEL_GAP);
    const label = labels && element.kind !== "text" && element.label ? `<text data-role="label" x="${anchor.x}" y="${anchor.y}" text-anchor="middle" dominant-baseline="text-before-edge" fill="#51463c" font-size="13">${xml(element.label)}</text>` : "";
    return `<g data-element-id="${xml(element.id)}"><g transform="translate(${element.x} ${element.y}) rotate(${element.rotation})">${cone(element)}<g opacity="${element.opacity}">${shape}</g></g>${label}</g>`;
}
export function exportSvg(value: SceneDocument, showLabels = true): string {
    const document = validateDocument(value);
    const p = paperBounds(document);
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${p.width}" height="${p.height}" viewBox="${p.x} ${p.y} ${p.width} ${p.height}" overflow="hidden"><title>${xml(document.title)}</title><rect x="${p.x}" y="${p.y}" width="${p.width}" height="${p.height}" fill="${xml(document.background)}"/><g font-family="Microsoft YaHei,PingFang SC,sans-serif" stroke-linecap="round" stroke-linejoin="round">${document.elements.map((element) => svgElement(element, showLabels)).join("")}</g></svg>`;
}
