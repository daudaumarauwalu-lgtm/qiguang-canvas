import type { PlanElement, SceneDocument } from "./types";
import { createElement } from "./commands";

const uid = () => crypto.randomUUID();
function symbol(
  assetId: string,
  id: string,
  x: number,
  y: number,
  patch: Partial<PlanElement> = {},
): PlanElement {
  return { ...createElement(assetId, { x, y }), id, label: "", ...patch };
}
function line(
  id: string,
  points: { x: number; y: number }[],
  patch: Partial<PlanElement> = {},
): PlanElement {
  const xs = points.map((p) => p.x),
    ys = points.map((p) => p.y);
  return {
    id,
    kind: "line",
    name: "墙体",
    x: (Math.min(...xs) + Math.max(...xs)) / 2,
    y: (Math.min(...ys) + Math.max(...ys)) / 2,
    width: Math.max(1, Math.max(...xs) - Math.min(...xs)),
    height: Math.max(1, Math.max(...ys) - Math.min(...ys)),
    rotation: 0,
    stroke: "#59635c",
    fill: "none",
    opacity: 1,
    locked: false,
    visible: true,
    label: "",
    points,
    strokeWidth: 5,
    ...patch,
  };
}
function text(
  id: string,
  value: string,
  x: number,
  y: number,
  size = 18,
  color = "#90978b",
): PlanElement {
  return {
    id,
    kind: "text",
    name: value,
    label: "",
    text: value,
    x,
    y,
    width: value.length * size,
    height: size * 1.5,
    rotation: 0,
    stroke: color,
    fill: color,
    opacity: 1,
    locked: false,
    visible: true,
    fontSize: size,
  };
}
function base(
  title: string,
  description: string,
  elements: PlanElement[],
  sceneCode = "01",
): SceneDocument {
  return {
    schemaVersion: 1,
    id: uid(),
    title,
    sceneCode,
    description,
    revision: 0,
    width: 1600,
    height: 1120,
    background: "#fffefa",
    elements,
  };
}
function shell(): PlanElement[] {
  return [
    line("wall-top", [
      { x: 250, y: 240 },
      { x: 1350, y: 240 },
    ]),
    line("wall-right", [
      { x: 1350, y: 240 },
      { x: 1350, y: 920 },
    ]),
    line("wall-bottom", [
      { x: 430, y: 920 },
      { x: 1350, y: 920 },
    ]),
    line("wall-left", [
      { x: 250, y: 240 },
      { x: 250, y: 920 },
    ]),
    line("wall-entry", [
      { x: 250, y: 920 },
      { x: 330, y: 920 },
    ]),
    symbol("door", "entry", 380, 880, {
      width: 100,
      height: 100,
      rotation: 180,
      stroke: "#9ea597",
    }),
    text("entry-label", "入口", 380, 988, 17),
    text("plan-title", "场地平面 / 俯瞰", 386, 148, 21, "#4c5950"),
    text("plan-meta", "俯视示意    ·    单位：米", 1170, 148, 15),
  ];
}
export function createCafeTemplate(): SceneDocument {
  return base(
    "咖啡馆的告别",
    "内景 · 街角咖啡馆 · 日\n林夏与陈明相对而坐，机位 A 覆盖双人对话，机位 B 拍摄林夏的反应。",
    [
      ...shell(),
      symbol("window", "window-1", 560, 240, {
        width: 200,
        height: 28,
        stroke: "#9ca99b",
      }),
      symbol("window", "window-2", 920, 240, {
        width: 200,
        height: 28,
        stroke: "#9ca99b",
      }),
      symbol("counter", "counter", 1185, 445, {
        width: 125,
        height: 290,
        rotation: 0,
        fill: "#efeee6",
        stroke: "#9ca28e",
      }),
      text("counter-note", "吧台", 1185, 638, 17),
      symbol("plant", "plant-1", 305, 298, {
        width: 74,
        height: 74,
        stroke: "#879576",
        fill: "#ebf0e4",
      }),
      symbol("plant", "plant-2", 1286, 851, {
        width: 85,
        height: 85,
        stroke: "#879576",
        fill: "#ebf0e4",
      }),
      symbol("sofa", "sofa", 516, 361, {
        width: 236,
        height: 87,
        fill: "#eeede5",
        stroke: "#a4a18d",
      }),
      symbol("table-round", "back-table", 508, 525, {
        width: 110,
        height: 110,
        fill: "#f5f1e7",
        stroke: "#aaa490",
      }),
      symbol("chair", "back-chair", 410, 525, {
        width: 60,
        height: 60,
        rotation: 90,
        stroke: "#aaa490",
      }),
      symbol("table-round", "main-table", 840, 595, {
        width: 136,
        height: 136,
        fill: "#f4f0e6",
        stroke: "#a79d87",
      }),
      symbol("chair", "chair-1", 737, 595, {
        width: 67,
        height: 67,
        rotation: 90,
        stroke: "#aaa490",
      }),
      symbol("chair", "chair-2", 943, 595, {
        width: 67,
        height: 67,
        rotation: -90,
        stroke: "#aaa490",
      }),
      symbol("actor", "actor-1", 733, 595, {
        width: 53,
        height: 53,
        rotation: 90,
        label: "林夏",
        name: "林夏",
        stroke: "#a4583d",
        fill: "#e4b29c",
      }),
      symbol("actor", "actor-2", 945, 595, {
        width: 53,
        height: 53,
        rotation: -90,
        label: "陈明",
        name: "陈明",
        stroke: "#477366",
        fill: "#a8c4b4",
      }),
      symbol("camera", "camera-a", 660, 812, {
        width: 65,
        height: 58,
        rotation: 36,
        label: "A · 双人中景",
        name: "摄影机 A",
        stroke: "#45665b",
        fill: "#e1eae3",
        showCone: true,
        coneAngle: 48,
        coneLength: 410,
        description: "双人中景，固定机位。保留两人的视线关系。",
      }),
      symbol("camera", "camera-b", 1090, 712, {
        width: 61,
        height: 54,
        rotation: -70,
        label: "B · 林夏近景",
        name: "摄影机 B",
        stroke: "#ae754a",
        fill: "#f0e3cb",
        showCone: true,
        coneAngle: 28,
        coneLength: 390,
        description: "林夏的反应近景；位于对话轴线同侧。",
      }),
      symbol("light-softbox", "softbox", 1018, 377, {
        width: 77,
        height: 65,
        rotation: 30,
        stroke: "#b99a5e",
        fill: "#f5eedb",
        label: "柔光",
      }),
      line(
        "axis",
        [
          { x: 630, y: 595 },
          { x: 1045, y: 595 },
        ],
        { name: "对话轴线", stroke: "#bb9275", strokeWidth: 1.5, dashed: true },
      ),
      line(
        "walk",
        [
          { x: 380, y: 915 },
          { x: 380, y: 744 },
          { x: 572, y: 744 },
          { x: 686, y: 627 },
        ],
        {
          kind: "path",
          name: "林夏入场路线",
          stroke: "#ad7357",
          strokeWidth: 2,
          dashed: true,
          arrowEnd: true,
        },
      ),
      text("window-note", "临街窗面", 748, 305, 16),
      text("scene-note", "01  /  咖啡馆对话", 460, 1040, 17, "#657367"),
      text("north", "↑ 北", 1268, 1040, 16),
    ],
    "01A",
  );
}
export function createDiningTemplate(): SceneDocument {
  return base(
    "餐桌上的对话",
    "内景 · 餐厅 · 夜\n两人隔桌交谈，固定双人机位。",
    [
      ...shell(),
      symbol("table-rect", "dining-table", 810, 570, {
        width: 280,
        height: 150,
        fill: "#f0eadd",
      }),
      symbol("chair", "dining-chair-a", 810, 410, { rotation: 180 }),
      symbol("chair", "dining-chair-b", 810, 730),
      symbol("actor", "dining-actor-a", 810, 420, {
        width: 58,
        height: 58,
        rotation: 180,
        name: "人物 A",
        label: "人物 A",
        fill: "#d5b49b",
        stroke: "#9f6d48",
      }),
      symbol("actor", "dining-actor-b", 810, 720, {
        width: 58,
        height: 58,
        name: "人物 B",
        label: "人物 B",
        fill: "#a8c4b4",
        stroke: "#477366",
      }),
      symbol("camera", "camera-a", 1110, 575, {
        name: "摄影机 A",
        label: "A · 双人侧面",
        rotation: -90,
        showCone: true,
        coneAngle: 60,
        coneLength: 420,
      }),
      symbol("plant", "dining-plant", 310, 310, {
        width: 80,
        height: 80,
        stroke: "#879576",
        fill: "#ebf0e4",
      }),
    ],
  );
}
export function createInterviewTemplate(): SceneDocument {
  return base(
    "人物访谈",
    "内景 · 访谈间 · 日\n主机位拍摄受访者，侧机位捕捉表情。",
    [
      ...shell(),
      symbol("sofa", "interview-sofa", 800, 420, {
        width: 260,
        height: 95,
        fill: "#efede4",
      }),
      symbol("actor", "interview-person", 800, 444, {
        name: "受访者",
        label: "受访者",
        rotation: 180,
        fill: "#a8c4b4",
        stroke: "#477366",
      }),
      symbol("camera", "camera-a", 800, 800, {
        name: "摄影机 A",
        label: "A · 正面中景",
        showCone: true,
        coneAngle: 40,
        coneLength: 410,
      }),
      symbol("camera", "camera-side", 1140, 650, {
        name: "摄影机 B",
        label: "B · 侧面近景",
        rotation: -60,
        showCone: true,
        coneAngle: 28,
        coneLength: 410,
        stroke: "#ae754a",
        fill: "#f0e3cb",
      }),
      symbol("light-softbox", "interview-key", 545, 610, {
        rotation: -45,
        width: 90,
        height: 75,
        label: "主光",
        stroke: "#b99a5e",
        fill: "#f5eedb",
      }),
      symbol("light-panel", "interview-back", 1070, 325, {
        rotation: 130,
        width: 85,
        height: 75,
        label: "轮廓光",
        stroke: "#b99a5e",
        fill: "#f5eedb",
      }),
      symbol("plant", "interview-plant", 1120, 430, {
        width: 100,
        height: 100,
        stroke: "#879576",
        fill: "#ebf0e4",
      }),
    ],
  );
}
export function createBlankTemplate(): SceneDocument {
  return base("未命名场景", "", []);
}
export const TEMPLATES = [
  {
    id: "cafe",
    name: "咖啡馆对话",
    detail: "双人 · 两机位 · 入场路线",
    create: createCafeTemplate,
  },
  {
    id: "dining",
    name: "餐桌对话",
    detail: "双人 · 固定侧面机位",
    create: createDiningTemplate,
  },
  {
    id: "interview",
    name: "人物访谈",
    detail: "双机位 · 主光与轮廓光",
    create: createInterviewTemplate,
  },
  {
    id: "blank",
    name: "空白图纸",
    detail: "从你自己的场景开始",
    create: createBlankTemplate,
  },
];
