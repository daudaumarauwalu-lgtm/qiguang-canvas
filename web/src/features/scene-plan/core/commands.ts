import { VIEW_KEYS, allSceneElements, isSceneBackground } from "./backgrounds";
import { validateVectorPaths } from "./vector";
import { ASSET_MAP } from "../assets/catalog";
import { paperBounds } from "./paper";
import type {
  DocumentPatch,
  EditorCommand,
  ElementPatch,
  PlanElement,
  Point,
  SceneDocument,
} from "./types";

export const LIMITS = Object.freeze({
  elements: 5000,
  coordinate: 100000,
  dimension: 50000,
  text: 10000,
  totalText: 1_000_000,
  imageBytes: 8 * 1024 * 1024,
  totalImageBytes: 24 * 1024 * 1024,
  points: 2000,
  totalPoints: 50_000,
  sceneFileBytes: 64 * 1024 * 1024,
  history: 80,
});
const elementKeys = new Set([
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
  "opacity",
  "coneOpacity",
  "paths",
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
const documentKeys = new Set([
  "activeViewId", "inactiveViews",
  "paperScale", "paperScaleX", "paperScaleY", "paperOffsetX", "paperOffsetY",
  "schemaVersion",
  "id",
  "title",
  "sceneCode",
  "description",
  "revision",
  "width",
  "height",
  "background",
  "elements",
]);
const documentPatchKeys = new Set([
  "paperScale", "paperScaleX", "paperScaleY", "paperOffsetX", "paperOffsetY",
  "title",
  "sceneCode",
  "description",
  "width",
  "height",
  "background",
]);
const patchKeys = new Set(
  [...elementKeys].filter((key) => key !== "id" && key !== "kind"),
);
function object(value: unknown, name: string): Record<string, unknown> {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    (Object.getPrototypeOf(value) !== Object.prototype &&
      Object.getPrototypeOf(value) !== null)
  )
    throw new Error(`${name}必须是普通对象`);
  return value as Record<string, unknown>;
}
function keys(
  value: Record<string, unknown>,
  allowed: Set<string>,
  name: string,
) {
  for (const key of Object.keys(value))
    if (!allowed.has(key)) throw new Error(`${name}包含未知字段：${key}`);
}
function string(
  value: unknown,
  name: string,
  max: number = LIMITS.text,
): asserts value is string {
  if (typeof value !== "string" || value.length > max)
    throw new Error(`${name}必须是长度不超过 ${max} 的文字`);
}
function number(
  value: unknown,
  name: string,
  min: number,
  max: number,
): asserts value is number {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < min ||
    value > max
  )
    throw new Error(`${name}必须是 ${min} 到 ${max} 的有限数字`);
}
function identifier(value: unknown) {
  string(value, "标识", 160);
  if (!/^[\w\-:.]+$/.test(value))
    throw new Error("标识只能包含字母、数字、下划线、短横线、冒号和点");
}
function color(value: unknown, name: string) {
  string(value, name, 40);
  if (
    !/^(?:#(?:[\da-fA-F]{3}|[\da-fA-F]{4}|[\da-fA-F]{6}|[\da-fA-F]{8})|transparent|none|[a-zA-Z]{1,24})$/.test(
      value,
    )
  )
    throw new Error(`${name}颜色不合法`);
}
function imageBytes(value: string | undefined) {
  return value
    ? Math.floor(((value.length - value.indexOf(",") - 1) * 3) / 4)
    : 0;
}
function elementTextLength(element: PlanElement): number {
  return (
    element.name.length +
    element.label.length +
    (element.text?.length ?? 0) +
    (element.description?.length ?? 0) + (element.paths ? JSON.stringify(element.paths).length : 0)
  );
}
function documentTextLength(
  document: Pick<SceneDocument, "title" | "sceneCode" | "description">,
): number {
  return (
    document.title.length +
    document.sceneCode.length +
    document.description.length
  );
}
function checkTotals(
  imageTotal: number,
  textTotal: number,
  pointTotal: number,
): void {
  if (imageTotal > LIMITS.totalImageBytes)
    throw new Error("文档内图片总大小超过上限");
  if (textTotal > LIMITS.totalText)
    throw new Error("文档文字总量超过 1000000 字符");
  if (pointTotal > LIMITS.totalPoints)
    throw new Error("文档路线点总量超过 50000");
}
function validateImage(value: unknown) {
  string(value, "图片", Math.ceil((LIMITS.imageBytes * 4) / 3) + 64);
  // Durable documents keep owner-checked media slots. The host resolves these
  // before rendering; shared edit commands may preserve them without loading bytes.
  if (/^scene-image:(?:[0-9]|1[0-4])$/.test(value)) return;
  if (
    !/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(value)
  )
    throw new Error("图片只接受 PNG、JPEG、WebP 的 base64 数据");
  const base64 = value.slice(value.indexOf(",") + 1);
  if (base64.length % 4 !== 0 || imageBytes(value) > LIMITS.imageBytes)
    throw new Error("图片编码或大小不合法");
  // Check the file signature as well as the declared MIME; SVG cannot masquerade as a raster.
  const prefix = atob(base64.slice(0, 32));
  const mime = value.slice(5, value.indexOf(";"));
  const valid =
    mime === "image/png"
      ? prefix.startsWith("\x89PNG\r\n\x1a\n")
      : mime === "image/jpeg"
        ? prefix.startsWith("\xff\xd8\xff")
        : prefix.startsWith("RIFF") && prefix.slice(8, 12) === "WEBP";
  if (!valid) throw new Error("图片内容与声明的格式不符");
}
export function validateElement(value: unknown): PlanElement {
  const source = object(value, "元素");
  keys(source, elementKeys, "元素");
  identifier(source.id);
  if (
    !["symbol", "vector", "line", "path", "text", "image"].includes(source.kind as string)
  )
    throw new Error("未知元素类型");
  if (source.assetId !== undefined) {
    identifier(source.assetId);
    if (!ASSET_MAP.has(source.assetId as string)) throw new Error("未知素材");
  }
  if (source.kind === "symbol" && source.assetId === undefined)
    throw new Error("图形缺少素材标识");
  for (const key of ["name", "label"]) string(source[key], key);
  for (const key of ["description", "text"])
    if (source[key] !== undefined) string(source[key], key);
  for (const key of ["x", "y", "rotation"])
    number(source[key], key, -LIMITS.coordinate, LIMITS.coordinate);
  for (const key of ["width", "height"])
    number(source[key], key, 0.1, LIMITS.dimension);
  for (const key of ["stroke", "fill"]) color(source[key], key);
  number(source.opacity, "透明度", 0, 1);
  if (source.coneOpacity !== undefined) number(source.coneOpacity, "视野不透明度", 0, 1);
  if (source.kind === "vector") validateVectorPaths(source.paths);
  else if (source.paths !== undefined) throw new Error("只有自绘图形可保存自定义轮廓");
  for (const key of ["locked", "visible"])
    if (typeof source[key] !== "boolean") throw new Error(`${key}必须是布尔值`);
  for (const key of ["dashed", "arrowStart", "arrowEnd", "showCone"])
    if (source[key] !== undefined && typeof source[key] !== "boolean")
      throw new Error(`${key}必须是布尔值`);
  for (const [key, min, max] of [
    ["fontSize", 1, 1000],
    ["strokeWidth", 0, 500],
    ["coneAngle", 1, 360],
    ["coneLength", 1, LIMITS.dimension],
  ] as const)
    if (source[key] !== undefined) number(source[key], key, min, max);
  for (const [key, allowed] of [
    ["doorHinge", ["left", "right"]],
    ["doorSwing", ["in", "out"]],
  ] as const)
    if (
      source[key] !== undefined &&
      !(allowed as readonly unknown[]).includes(source[key])
    )
      throw new Error("门的方向无效");
  if (source.doorAngle !== undefined)
    number(source.doorAngle, "开合角度", 0, 180);
  if (source.doorOpen !== undefined)
    number(source.doorOpen, "开启程度", 0, 100);
  const doorFields = ["doorAngle", "doorOpen", "doorHinge", "doorSwing"];
  if (doorFields.some((key) => source[key] !== undefined)) {
    if (
      source.kind !== "symbol" ||
      !["door", "door-double", "door-sliding"].includes(
        source.assetId as string,
      )
    )
      throw new Error("只有门可以设置开合");
    if (
      source.assetId === "door-sliding"
        ? ["doorAngle", "doorHinge", "doorSwing"].some(
            (key) => source[key] !== undefined,
          )
        : source.doorOpen !== undefined
    )
      throw new Error("门的开合参数不匹配");
  }
  let points: Point[] | undefined;
  if (source.points !== undefined) {
    if (
      !Array.isArray(source.points) ||
      source.points.length < 2 ||
      source.points.length > LIMITS.points
    )
      throw new Error("线条点数必须在 2 到 2000 之间");
    points = source.points.map((value) => {
      const point = object(value, "点");
      keys(point, new Set(["x", "y"]), "点");
      number(point.x, "点 x", -LIMITS.coordinate, LIMITS.coordinate);
      number(point.y, "点 y", -LIMITS.coordinate, LIMITS.coordinate);
      return Object.freeze({ x: point.x, y: point.y });
    });
    Object.freeze(points);
  }
  if ((source.kind === "line" || source.kind === "path") && !points)
    throw new Error("线条缺少点坐标");
  if (source.kind === "text" && typeof source.text !== "string")
    throw new Error("文字元素缺少文字");
  if (source.imageSrc !== undefined) validateImage(source.imageSrc);
  if (source.kind === "image" && source.imageSrc === undefined)
    throw new Error("图片元素缺少图片");
  return Object.freeze({
    ...source,
    ...(source.kind === "vector" ? { paths: validateVectorPaths(source.paths) } : {}),
    ...(points ? { points } : {}),
  }) as PlanElement;
}
export function validateDocument(value: unknown): SceneDocument {
  const source = object(value, "文档");
  keys(source, documentKeys, "文档");
  if (source.schemaVersion !== 1) throw new Error("不支持此文档版本");
  identifier(source.id);
  number(source.revision, "修订号", 0, Number.MAX_SAFE_INTEGER);
  if (!Number.isInteger(source.revision)) throw new Error("修订号必须是整数");
  for (const key of ["title", "sceneCode", "description"])
    string(source[key], key);
  for (const key of ["width", "height"])
    number(source[key], key, 1, LIMITS.dimension);
  color(source.background, "背景");
  for (const key of ["paperScale", "paperScaleX", "paperScaleY", "paperOffsetX", "paperOffsetY"]) if (source[key] !== undefined) number(source[key], key, -Number.MAX_VALUE, Number.MAX_VALUE);
  paperBounds(source as unknown as SceneDocument);
  if (
    !Array.isArray(source.elements) ||
    source.elements.length > LIMITS.elements
  )
    throw new Error("文档元素数量超过上限");
  const inactiveViews = source.inactiveViews === undefined ? undefined : (() => {
    if (!Array.isArray(source.inactiveViews) || source.inactiveViews.length > 15) throw new Error("底图场景数量超过上限");
    const active = source.activeViewId ?? "original";
    identifier(active);
    const viewIds = new Set<unknown>([active]);
    return source.inactiveViews.map(raw => {
      const view = object(raw, "底图场景");
      keys(view, new Set(["id", ...VIEW_KEYS]), "底图场景");
      identifier(view.id);
      if (viewIds.has(view.id)) throw new Error("场景标识重复");
      viewIds.add(view.id);
      const checked = validateDocument({ ...view, schemaVersion: 1, revision: 0, title: "", sceneCode: "", description: "" });
      return Object.freeze(Object.fromEntries([["id", view.id], ...VIEW_KEYS.filter(k => checked[k] !== undefined).map(k => [k, checked[k]])]));
    });
  })();
  if (source.activeViewId !== undefined) identifier(source.activeViewId);
  if ((source.activeViewId ?? "original") !== "original" && !inactiveViews?.some(v => v.id === "original")) throw new Error("缺少原场景");
  const elements = source.elements.map(validateElement);
  const allElements = [...elements, ...(inactiveViews ?? []).flatMap(v => v.elements as PlanElement[])];
  if (allElements.length > LIMITS.elements) throw new Error("文档元素数量超过上限");
  const ids = new Set<string>();
  let bytes = 0,
    textTotal = documentTextLength(source as unknown as SceneDocument),
    pointTotal = 0;
  for (const element of allElements) {
    if (ids.has(element.id)) throw new Error("元素标识重复");
    ids.add(element.id);
    bytes += imageBytes(element.imageSrc);
    textTotal += elementTextLength(element);
    pointTotal += element.points?.length ?? 0;
  }
  checkTotals(bytes, textTotal, pointTotal);
  return Object.freeze({
    ...source,
    elements: Object.freeze(elements),
    ...(inactiveViews ? { inactiveViews: Object.freeze(inactiveViews) } : {}),
  }) as unknown as SceneDocument;
}
export function cloneDocument(document: SceneDocument): SceneDocument {
  return structuredClone(document);
}
export function createElement(
  assetId: string,
  point: Point,
  patch: ElementPatch = {},
): PlanElement {
  const asset = ASSET_MAP.get(assetId);
  if (!asset) throw new Error("未知素材");
  keys(object(patch, "元素修改"), patchKeys, "元素修改");
  return validateElement({
    id: crypto.randomUUID(),
    kind: "symbol",
    assetId,
    name: asset.name,
    x: point.x,
    y: point.y,
    width: asset.width,
    height: asset.height,
    rotation: 0,
    stroke: asset.stroke,
    fill: asset.fill,
    opacity: 1,
    locked: false,
    visible: true,
    label: patch.name ?? asset.name,
    ...(asset.camera ? { showCone: true, coneOpacity: 0.1, coneAngle: 60, coneLength: 160 } : {}),
    ...patch,
  });
}
function validIds(value: unknown): string[] {
  if (!Array.isArray(value) || !value.length || value.length > LIMITS.elements)
    throw new Error("需要非空元素标识列表");
  value.forEach(identifier);
  if (new Set(value).size !== value.length) throw new Error("元素标识列表重复");
  return value as string[];
}
function applyPatch(element: PlanElement, patchValue: unknown): PlanElement {
  const patch = object(patchValue, "元素修改");
  keys(patch, patchKeys, "元素修改");
  if (
    element.locked &&
    Object.keys(patch).some((key) => key !== "locked" && key !== "visible")
  )
    throw new Error("对象已锁定，请先解锁");
  const next = { ...element, ...patch };
  if (
    (element.kind === "line" || element.kind === "path") &&
    element.points &&
    !Object.hasOwn(patch, "points")
  ) {
    for (const key of ["x", "y"])
      if (Object.hasOwn(patch, key))
        number(patch[key], key, -LIMITS.coordinate, LIMITS.coordinate);
    for (const key of ["width", "height"])
      if (Object.hasOwn(patch, key))
        number(patch[key], key, 0.1, LIMITS.dimension);
    const centerX = next.x as number,
      centerY = next.y as number;
    const scaleX = (next.width as number) / element.width,
      scaleY = (next.height as number) / element.height;
    // Normalize once. Explicit gesture points must not be transformed a second time.
    if (
      centerX !== element.x ||
      centerY !== element.y ||
      scaleX !== 1 ||
      scaleY !== 1
    )
      next.points = element.points.map((point) => ({
        x: centerX + (point.x - element.x) * scaleX,
        y: centerY + (point.y - element.y) * scaleY,
      }));
  }
  return validateElement(next);
}
/** Only touched elements are validated; old immutable elements remain shared across history. */
export function applyCommands(
  document: SceneDocument,
  commandsValue: unknown,
): SceneDocument {
  if (
    !Array.isArray(commandsValue) ||
    !commandsValue.length ||
    commandsValue.length > 1000
  )
    throw new Error("命令批次必须包含 1 到 1000 条命令");
  let current = document;
  let imageTotal = 0,
    textTotal = documentTextLength(document),
    pointTotal = 0;
  // One metadata pass per committed batch. Subsequent commands adjust only touched elements.
  for (const item of allSceneElements(document)) {
    imageTotal += imageBytes(item.imageSrc);
    textTotal += elementTextLength(item);
    pointTotal += item.points?.length ?? 0;
  }
  for (const value of commandsValue) {
    const command = object(value, "命令");
    let elements = current.elements;
    switch (command.type) {
      case "add": {
        keys(command, new Set(["type", "elements"]), "命令");
        if (
          !Array.isArray(command.elements) ||
          !command.elements.length ||
          elements.length + (document.inactiveViews ?? []).reduce((n, v) => n + v.elements.length, 0) + command.elements.length > LIMITS.elements
        )
          throw new Error("新增元素数量不合法");
        const additions = command.elements.map(validateElement);
        const ids = new Set([...elements, ...(document.inactiveViews ?? []).flatMap(v => v.elements)].map((item) => item.id));
        for (const item of additions) {
          if (ids.has(item.id)) throw new Error("元素标识重复");
          ids.add(item.id);
          imageTotal += imageBytes(item.imageSrc);
          textTotal += elementTextLength(item);
          pointTotal += item.points?.length ?? 0;
        }
        elements = [...elements, ...additions];
        break;
      }
      case "update":
      case "updateMany": {
        keys(
          command,
          new Set(
            command.type === "update"
              ? ["type", "ids", "patch"]
              : ["type", "updates"],
          ),
          "命令",
        );
        let updates: { id: string; patch: unknown }[];
        if (command.type === "update")
          updates = validIds(command.ids).map((id) => ({
            id,
            patch: command.patch,
          }));
        else {
          if (
            !Array.isArray(command.updates) ||
            !command.updates.length ||
            command.updates.length > LIMITS.elements
          )
            throw new Error("修改列表不合法");
          updates = command.updates.map((value) => {
            const update = object(value, "修改项");
            keys(update, new Set(["id", "patch"]), "修改项");
            identifier(update.id);
            return { id: update.id as string, patch: update.patch };
          });
          validIds(updates.map((item) => item.id));
        }
        const patches = new Map(updates.map((item) => [item.id, item.patch]));
        const existing = new Set(elements.map((item) => item.id));
        for (const id of patches.keys())
          if (!existing.has(id)) throw new Error(`找不到元素：${id}`);
        elements = elements.map((item) => {
          if (!patches.has(item.id)) return item;
          if (isSceneBackground(current, item)) throw new Error("请在场景设置中移除或切换底图");
          const next = applyPatch(item, patches.get(item.id));
          imageTotal += imageBytes(next.imageSrc) - imageBytes(item.imageSrc);
          textTotal += elementTextLength(next) - elementTextLength(item);
          pointTotal += (next.points?.length ?? 0) - (item.points?.length ?? 0);
          return next;
        });
        break;
      }
      case "remove": {
        keys(command, new Set(["type", "ids"]), "命令");
        const ids = new Set(validIds(command.ids));
        for (const id of ids) {
          const item = elements.find((item) => item.id === id);
          if (!item) throw new Error(`找不到元素：${id}`);
          if (item.locked) throw new Error("对象已锁定，请先解锁");
          imageTotal -= imageBytes(item.imageSrc);
          textTotal -= elementTextLength(item);
          pointTotal -= item.points?.length ?? 0;
        }
        elements = elements.filter((item) => !ids.has(item.id));
        break;
      }
      case "reorder": {
        keys(command, new Set(["type", "ids", "direction"]), "命令");
        const ids = new Set(validIds(command.ids));
        for (const id of ids) {
          const item = elements.find((item) => item.id === id);
          if (!item) throw new Error(`找不到元素：${id}`);
          if (item.locked) throw new Error("对象已锁定，请先解锁");
        }
        if (
          !["front", "back", "forward", "backward"].includes(
            command.direction as string,
          )
        )
          throw new Error("未知图层方向");
        const selected = elements.filter((item) => ids.has(item.id));
        const rest = elements.filter((item) => !ids.has(item.id));
        if (command.direction === "front") elements = [...rest, ...selected];
        else if (command.direction === "back")
          elements = [...selected, ...rest];
        else {
          elements = [...elements];
          if (command.direction === "forward") {
            for (let i = elements.length - 2; i >= 0; i--)
              if (ids.has(elements[i].id) && !ids.has(elements[i + 1].id))
                [elements[i], elements[i + 1]] = [elements[i + 1], elements[i]];
          } else {
            for (let i = 1; i < elements.length; i++)
              if (ids.has(elements[i].id) && !ids.has(elements[i - 1].id))
                [elements[i], elements[i - 1]] = [elements[i - 1], elements[i]];
          }
        }
        break;
      }
      case "document": {
        keys(command, new Set(["type", "patch"]), "命令");
        const patch = object(command.patch, "文档修改");
        keys(patch, documentPatchKeys, "文档修改");
        for (const key of ["title", "sceneCode", "description"])
          if (Object.hasOwn(patch, key)) string(patch[key], key);
        for (const key of ["width", "height"])
          if (Object.hasOwn(patch, key))
            number(patch[key], key, 1, LIMITS.dimension);
        if (Object.hasOwn(patch, "background")) color(patch.background, "背景");
        const next = { ...current, ...(patch as DocumentPatch) };
        for (const key of ["paperScale", "paperScaleX", "paperScaleY", "paperOffsetX", "paperOffsetY"] as const) if (Object.hasOwn(patch, key)) number(patch[key], key, -Number.MAX_VALUE, Number.MAX_VALUE);
        paperBounds(next);
        textTotal += documentTextLength(next) - documentTextLength(current);
        current = next;
        break;
      }
      default:
        throw new Error("未知命令");
    }
    if (elements !== current.elements && current.activeViewId && current.activeViewId !== "original") {
      const background = elements.find(e => isSceneBackground(current, e));
      if (background && elements[0] !== background) elements = [background, ...elements.filter(e => e !== background)];
    }
    checkTotals(imageTotal, textTotal, pointTotal);
    if (elements !== current.elements)
      current = {
        ...current,
        elements: Object.freeze(elements) as unknown as PlanElement[],
      };
  }
  return Object.freeze(current);
}
