import { ASSET_MAP } from "../assets/catalog";
import { cloneDocument, createElement, LIMITS } from "./commands";
import type { EditorCommand, SceneEditor } from "./types";

/** In-process API: embedding hosts own authentication, origins and transport. */
export function createAgentApi(editor: SceneEditor) {
  return Object.freeze({
    getDocument: () => cloneDocument(editor.getSnapshot().document),
    listAssets: () => structuredClone([...ASSET_MAP.values()]),
    getCapabilities: () => ({
      apiVersion: 1,
      schemaVersion: 1,
      commands: [
        "add",
        "update",
        "updateMany",
        "remove",
        "reorder",
        "document",
      ],
      reorderDirections: ["front", "back", "forward", "backward"],
      limits: { ...LIMITS },
      coordinates:
        "元素中心是世界坐标；线条 points 是绝对世界坐标；角度使用度数",
      concurrency:
        "通过 expectedRevision 检查并发修改；undo/redo/loadDocument 也会增加修订号",
      atomic: true,
      doors: {
        hinged: {
          assets: ["door", "door-double"],
          doorAngle: "0..180，默认90；0关闭",
          doorHinge: "left | right（单开门），默认left",
          doorSwing: "in | out，默认in",
        },
        sliding: {
          assets: ["door-sliding"],
          doorOpen: "0..100，默认50；0关闭，100打开",
        },
        example: {
          type: "update",
          ids: ["door-id"],
          patch: { doorAngle: 45, doorSwing: "in" },
        },
      },
      examples: {
        move: {
          commands: [
            { type: "update", ids: ["element-id"], patch: { x: 100, y: 200 } },
          ],
          expectedRevision: 0,
        },
        add: '调用 createElement(assetId, {x: 100, y: 200}) 构造元素，然后 execute({commands: [{type: "add", elements: [element]}]})',
        duplicate: "克隆 getDocument() 中的元素，更换 id 和位置，使用 add 提交",
      },
    }),
    createElement,
    execute(request: {
      commands: EditorCommand[];
      expectedRevision?: number;
      label?: string;
    }) {
      if (
        !request ||
        typeof request !== "object" ||
        Array.isArray(request) ||
        Object.keys(request).some(
          (key) => !["commands", "expectedRevision", "label"].includes(key),
        ) ||
        (request.label !== undefined &&
          (typeof request.label !== "string" || request.label.length > 200))
      )
        return {
          ok: false as const,
          error: "智能体请求格式不合法",
          revision: editor.getSnapshot().document.revision,
        };
      return editor.execute(
        request.commands,
        request.label ?? "智能体修改",
        request.expectedRevision,
      );
    },
    undo: () => editor.undo(),
    redo: () => editor.redo(),
    loadDocument: (document: unknown) =>
      editor.replace(document, "智能体载入场景"),
  });
}
export type SceneAgentApi = ReturnType<typeof createAgentApi>;
