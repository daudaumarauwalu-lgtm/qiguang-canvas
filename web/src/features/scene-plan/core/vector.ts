import type { GlyphPath, PlanElement } from "./types";

function checkPath(d: string) {
    const tokens = d.match(/[MmLlHhVvCcSsQqTtAaZz]|[-+]?(?:\d*\.\d+|\d+\.?\d*)(?:[eE][-+]?\d+)?/g) ?? [];
    if (d.replace(/[MmLlHhVvCcSsQqTtAaZz]|[-+]?(?:\d*\.\d+|\d+\.?\d*)(?:[eE][-+]?\d+)?/g, "").replace(/[\s,]/g, "")) throw new Error("自绘路径格式无效");
    const arity: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };
    let i = 0;
    while (i < tokens.length) {
        const command = tokens[i++].toUpperCase(),
            count = arity[command];
        if (count === undefined) throw new Error("自绘路径缺少指令");
        if (!count) continue;
        const start = i;
        while (i < tokens.length && !/^[a-z]$/i.test(tokens[i])) i++;
        if (i === start || (i - start) % count) throw new Error("自绘路径坐标不完整");
        if (command === "A")
            for (let j = start; j < i; j += count) {
                if (Number(tokens[j]) < 0 || Number(tokens[j + 1]) < 0 || !["0", "1"].includes(tokens[j + 3]) || !["0", "1"].includes(tokens[j + 4])) throw new Error("自绘圆弧参数无效");
            }
    }
}

// Only drawing data: no SVG markup, URLs, scripts or external resources.
export function validateVectorPaths(value: unknown): GlyphPath[] {
    if (!Array.isArray(value) || !value.length || value.length > 64) throw new Error("自绘图形需要1至64条轮廓");
    let bytes = 0;
    for (const path of value) {
        if (!path || typeof path !== "object" || Array.isArray(path) || Object.keys(path).some((k) => !["d", "fill", "stroke", "strokeWidth", "opacity"].includes(k))) throw new Error("自绘轮廓格式无效");
        if (typeof path.d !== "string" || !/^[Mm]/.test(path.d) || !/^[MmLlHhVvCcSsQqTtAaZz0-9eE.,+\s-]+$/.test(path.d)) throw new Error("自绘轮廓只允许路径坐标");
        bytes += path.d.length;
        if (bytes > 16000 || (path.d.match(/[MmLlHhVvCcSsQqTtAaZz]/g)?.length ?? 0) > 512) throw new Error("自绘轮廓过于复杂，请简化");
        const numbers = path.d.match(/[-+]?(?:\d*\.\d+|\d+\.?\d*)(?:[eE][-+]?\d+)?/g) || [];
        if (numbers.some((n: string) => !Number.isFinite(Number(n)) || Math.abs(Number(n)) > 1000)) throw new Error("自绘坐标超出范围");
        checkPath(path.d);
        for (const key of ["fill", "stroke"]) if (path[key] !== undefined && (typeof path[key] !== "string" || !/^(none|fill|stroke|#[0-9a-fA-F]{3}|#[0-9a-fA-F]{6})$/.test(path[key]))) throw new Error("自绘颜色无效");
        for (const [key, max] of [
            ["strokeWidth", 20],
            ["opacity", 1],
        ] as const)
            if (path[key] !== undefined && (typeof path[key] !== "number" || !Number.isFinite(path[key]) || path[key] < 0 || path[key] > max)) throw new Error("自绘线条参数无效");
    }
    return Object.freeze(value.map((path) => Object.freeze({ ...path, fill: path.fill ?? "fill", stroke: path.stroke ?? "stroke" }))) as unknown as GlyphPath[];
}

// Missing fields retain the appearance of already-saved legacy scenes.
export const coneFillOpacity = (e: Pick<PlanElement, "opacity" | "coneOpacity">) => e.coneOpacity ?? e.opacity * 0.1;
export const coneStrokeOpacity = (e: Pick<PlanElement, "opacity" | "coneOpacity">) => (e.coneOpacity === undefined ? e.opacity * 0.2 : Math.min(1, e.coneOpacity * 2));
