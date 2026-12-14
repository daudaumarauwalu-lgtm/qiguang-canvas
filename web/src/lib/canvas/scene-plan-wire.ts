import { validateVectorPaths } from "@/features/scene-plan/core/vector";
/** Wire-only validation. Mirrored at the server trust boundary; no renderer or media bytes. */
export function validateScenePlan(value: unknown, imageCount = 0): string {
    const fail = (): never => {
        throw new Error("调度图数据不完整或超出限制");
    };
    if (typeof value !== "string" || new TextEncoder().encode(value).length > 2 * 1024 * 1024) fail();
    let doc: Record<string, unknown>;
    try {
        doc = JSON.parse(value as string);
    } catch {
        return fail();
    }
    const object = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : fail());
    const keys = (v: Record<string, unknown>, allowed: string[]) => {
        if (Object.keys(v).some((k) => !allowed.includes(k))) fail();
    };
    let totalText = 0,
        totalPoints = 0;
    const text = (v: unknown, max = 10000) => {
        if (typeof v !== "string" || v.length > max) fail();
        totalText += (v as string).length;
    };
    const id = (v: unknown) => {
        if (typeof v !== "string" || !/^[A-Za-z0-9_:.-]{1,160}$/.test(v)) fail();
    };
    const number = (v: unknown, min: number, max: number) => {
        if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max) fail();
    };
    const color = (v: unknown) => {
        if (typeof v !== "string" || !/^(#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})|[a-zA-Z]{1,24})$/.test(v)) fail();
    };
    object(doc);
    keys(doc, ["activeViewId", "inactiveViews", "schemaVersion", "id", "title", "sceneCode", "description", "revision", "width", "height", "background", "elements", "paperScale", "paperScaleX", "paperScaleY", "paperOffsetX", "paperOffsetY"]);
    if (doc.schemaVersion !== 1) fail();
    id(doc.id);
    text(doc.title);
    text(doc.sceneCode);
    text(doc.description);
    if (!Number.isSafeInteger(doc.revision) || (doc.revision as number) < 0) fail();
    const viewKeys = ["id", "width", "height", "background", "elements", "paperScale", "paperScaleX", "paperScaleY", "paperOffsetX", "paperOffsetY"];
    if (doc.activeViewId !== undefined) id(doc.activeViewId);
    if (doc.inactiveViews !== undefined && (!Array.isArray(doc.inactiveViews) || doc.inactiveViews.length > 15)) fail();
    const views = (doc.inactiveViews ?? []) as unknown[];
    const viewIds = new Set<unknown>([doc.activeViewId ?? "original"]);
    for (const raw of views) {
        const view = object(raw);
        keys(view, viewKeys);
        id(view.id);
        if (viewIds.has(view.id)) fail();
        viewIds.add(view.id);
    }
    if (!viewIds.has("original")) fail();
    const ids = new Set<string>();
    let elementCount = 0;
    for (const rawView of [doc, ...views]) {
        const doc = object(rawView);
        number(doc.width, 100, 50000);
        number(doc.height, 100, 50000);
        for (const k of ["paperScale", "paperScaleX", "paperScaleY", "paperOffsetX", "paperOffsetY"]) if (doc[k] !== undefined) number(doc[k], -Number.MAX_VALUE, Number.MAX_VALUE);
        for (const k of ["paperScale", "paperScaleX", "paperScaleY"]) if (doc[k] !== undefined && !((doc[k] as number) > 0)) fail();
        const scaleX = ((doc.paperScaleX as number | undefined) ?? (doc.paperScale as number | undefined) ?? 100) / 100;
        const scaleY = ((doc.paperScaleY as number | undefined) ?? (doc.paperScale as number | undefined) ?? 100) / 100;
        const width = (doc.width as number) * scaleX,
            height = (doc.height as number) * scaleY;
        const x = ((doc.width as number) - width) / 2 + ((doc.paperOffsetX as number | undefined) ?? 0);
        const y = ((doc.height as number) - height) / 2 + ((doc.paperOffsetY as number | undefined) ?? 0);
        if (!(width > 0 && height > 0) || ![width, height, x, y, x + width, y + height].every(Number.isFinite)) fail();
        color(doc.background);
        if (!Array.isArray(doc.elements) || doc.elements.length > 5000) fail();

        for (const raw of doc.elements as unknown[]) {
            const e = object(raw);
            keys(e, [
                "id",
                "kind",
                "assetId",
                "name",
                "x",
                "y",
                "width",
                "height",
                "rotation",
                "stroke",
                "fill",
                "opacity", "coneOpacity", "paths",
                "locked",
                "visible",
                "label",
                "points",
                "text",
                "fontSize",
                "strokeWidth",
                "dashed",
                "arrowStart",
                "arrowEnd",
                "showCone",
                "coneAngle",
                "coneLength",
                "doorAngle",
                "doorOpen",
                "doorHinge",
                "doorSwing",
                "imageSrc",
                "description",
            ]);
            id(e.id);
            if (ids.has(e.id as string)) fail();
            ids.add(e.id as string);
            if (!["symbol", "vector", "line", "path", "text", "image"].includes(e.kind as string)) fail();
            if (e.kind === "symbol" || e.assetId !== undefined) id(e.assetId);
            text(e.name);
            text(e.label);
            for (const k of ["text", "description"]) if (e[k] !== undefined) text(e[k]);
            for (const k of ["x", "y", "rotation"]) number(e[k], -100000, 100000);
            for (const k of ["width", "height"]) number(e[k], 0.1, 50000);
            color(e.stroke);
            color(e.fill);
            number(e.opacity, 0, 1);
            if (e.coneOpacity !== undefined) number(e.coneOpacity, 0, 1);
            if (e.kind === "vector") { validateVectorPaths(e.paths); totalText += JSON.stringify(e.paths).length; }
            else if (e.paths !== undefined) fail();
            for (const k of ["locked", "visible"]) if (typeof e[k] !== "boolean") fail();
            for (const k of ["dashed", "arrowStart", "arrowEnd", "showCone"]) if (e[k] !== undefined && typeof e[k] !== "boolean") fail();
            for (const [k, min, max] of [
                ["fontSize", 1, 1000],
                ["strokeWidth", 0, 500],
                ["coneAngle", 1, 360],
                ["coneLength", 1, 50000],
                ["doorAngle", 0, 180],
                ["doorOpen", 0, 100],
            ] as const)
                if (e[k] !== undefined) number(e[k], min, max);
            if (e.doorHinge !== undefined && !["left", "right"].includes(e.doorHinge as string)) fail();
            if (e.doorSwing !== undefined && !["in", "out"].includes(e.doorSwing as string)) fail();
            if (["doorAngle", "doorOpen", "doorHinge", "doorSwing"].some((k) => e[k] !== undefined)) {
                if (e.kind !== "symbol" || !["door", "door-double", "door-sliding"].includes(e.assetId as string)) fail();
                if (e.assetId === "door-sliding" ? ["doorAngle", "doorHinge", "doorSwing"].some((k) => e[k] !== undefined) : e.doorOpen !== undefined) fail();
            }
            if (e.points !== undefined || e.kind === "path" || e.kind === "line") {
                if (!Array.isArray(e.points) || e.points.length < 2 || e.points.length > 2000) fail();
                totalPoints += (e.points as unknown[]).length;
                for (const p of e.points as unknown[]) {
                    const point = object(p);
                    keys(point, ["x", "y"]);
                    number(point.x, -100000, 100000);
                    number(point.y, -100000, 100000);
                }
            }
            if (e.kind === "text") text(e.text);
            if (e.imageSrc !== undefined || e.kind === "image") {
                if (e.kind !== "image" || typeof e.imageSrc !== "string" || !/^scene-image:\d+$/.test(e.imageSrc)) fail();
                const index = Number((e.imageSrc as string).split(":")[1]);
                if (!Number.isSafeInteger(index) || index >= imageCount) fail();
            }
        }
        elementCount += (doc.elements as unknown[]).length;
    }
    if (elementCount > 5000) fail();
    if (totalText > 1000000 || totalPoints > 50000) fail();
    return JSON.stringify(doc);
}
