import type { AssetCategory, AssetDefinition, GlyphPath } from "../core/types";
import { EXTRA_ASSETS } from "./catalog-extra";

/** Original drafting symbols. Each drawing is composed in a 100 × 100 square. */
const outline = (d: string, strokeWidth = 2): GlyphPath => ({
  d,
  fill: "none",
  stroke: "stroke",
  strokeWidth,
});
const body = (d: string, strokeWidth = 2): GlyphPath => ({
  d,
  fill: "fill",
  stroke: "stroke",
  strokeWidth,
});
const solid = (d: string): GlyphPath => ({ d, fill: "stroke", stroke: "none" });
const circle = (x: number, y: number, r: number) =>
  `M ${x - r} ${y} a ${r} ${r} 0 1 0 ${r * 2} 0 a ${r} ${r} 0 1 0 ${-r * 2} 0 Z`;
const box = (x: number, y: number, w: number, h: number) =>
  `M ${x} ${y} h ${w} v ${h} h ${-w} Z`;
type Entry = [
  id: string,
  name: string,
  paths: GlyphPath[],
  width?: number,
  height?: number,
  tags?: string[],
  camera?: boolean,
];
const category = (categoryId: string, entries: Entry[]): AssetDefinition[] =>
  entries.map(
    ([
      id,
      name,
      paths,
      width = 64,
      height = 64,
      tags = [],
      camera = false,
    ]) => ({
      id,
      name,
      category: categoryId,
      tags,
      width,
      height,
      stroke: "#39483f",
      fill: "#fffefa",
      paths,
      ...(camera ? { camera: true } : {}),
    }),
  );

export const CATEGORIES: AssetCategory[] = [
  { id: "people", name: "人物", icon: "actor" },
  { id: "camera", name: "摄影", icon: "camera" },
  { id: "lighting", name: "灯光", icon: "spotlight" },
  { id: "architecture", name: "建筑", icon: "door" },
  { id: "furniture", name: "家具", icon: "chair" },
  { id: "transport", name: "交通", icon: "car" },
  { id: "environment", name: "景观环境", icon: "tree" },
  { id: "equipment", name: "现场设备", icon: "monitor" },
  { id: "marks", name: "调度标记", icon: "position-mark" },
  { id: "props", name: "生活道具", icon: "equipment-case" },
  { id: "sports", name: "文体器材", icon: "position-mark" },
];

const head = body(circle(50, 34, 13));
const nose = body("M 45 22 L 50 15 L 55 22");
const actor = [
  body(
    "M 23 50 Q 21 42 32 39 L 40 38 Q 50 43 60 38 L 68 39 Q 79 42 77 50 L 72 65 Q 50 74 28 65 Z",
  ),
  head,
  nose,
  outline("M 33 56 Q 50 62 67 56"),
];

export const ASSETS: AssetDefinition[] = [
  ...category("people", [
    ["actor", "演员", actor, 56, 56, ["人物", "主演", "人"]],
    [
      "actor-female",
      "长发演员",
      [
        body("M 29 39 Q 22 47 24 66 Q 50 76 76 66 Q 78 47 71 39 Z"),
        body("M 34 33 Q 31 10 50 12 Q 69 10 66 33 L 70 51 L 30 51 Z"),
        head,
        nose,
        outline("M 30 61 Q 50 68 70 61"),
      ],
      46,
      46,
      ["女性", "人物"],
    ],
    [
      "actor-hat",
      "戴帽人物",
      [
        actor[0],
        head,
        body("M 28 24 Q 50 10 72 24 L 75 32 Q 50 40 25 32 Z"),
        outline("M 35 27 Q 50 20 65 27"),
        actor[3],
      ],
      46,
      46,
      ["帽子", "人物"],
    ],
    [
      "child",
      "儿童",
      [
        body("M 31 49 Q 50 37 69 49 L 66 62 Q 50 72 34 62 Z"),
        body(circle(50, 34, 12)),
        body("M 46 23 L 50 17 L 54 23"),
        outline("M 41 62 L 38 74 M 59 62 L 62 74"),
      ],
      34,
      34,
      ["小孩", "人物"],
    ],
    [
      "extra",
      "群演",
      [
        body("M 26 48 Q 50 35 74 48 L 70 68 L 30 68 Z"),
        head,
        nose,
        outline("M 35 52 L 35 60 M 65 52 L 65 60"),
      ],
      42,
      42,
      ["背景", "人物"],
    ],
    [
      "crowd",
      "三人群组",
      [
        body("M 8 53 Q 24 39 40 53 L 37 72 L 11 72 Z"),
        body(circle(24, 40, 9)),
        outline("M 21 31 L 24 26 L 27 31"),
        body("M 60 53 Q 76 39 92 53 L 89 72 L 63 72 Z"),
        body(circle(76, 40, 9)),
        outline("M 73 31 L 76 26 L 79 31"),
        body("M 32 40 Q 50 28 68 40 L 64 61 L 36 61 Z"),
        body(circle(50, 27, 10)),
        outline("M 47 17 L 50 12 L 53 17"),
      ],
      90,
      70,
      ["群演", "人群"],
    ],
    [
      "seated-actor",
      "坐姿人物",
      [
        body("M 26 49 L 21 74 L 38 79 L 43 58 M 74 49 L 79 74 L 62 79 L 57 58"),
        body("M 26 43 Q 50 34 74 43 L 69 59 Q 50 67 31 59 Z"),
        head,
        nose,
        outline("M 28 43 L 18 57 M 72 43 L 82 57"),
      ],
      46,
      58,
      ["坐下", "人物"],
    ],
    [
      "lying-actor",
      "躺姿人物",
      [
        body(
          "M 37 39 L 34 62 L 36 88 L 46 88 L 50 61 L 54 88 L 64 88 L 66 62 L 63 39 Z",
        ),
        body(
          "M 37 40 L 24 55 L 21 72 L 28 74 L 34 57 M 63 40 L 76 55 L 79 72 L 72 74 L 66 57",
        ),
        body(circle(50, 25, 12)),
        outline("M 43 19 L 57 19 M 50 23 L 50 29"),
      ],
      46,
      100,
      ["卧姿", "躺下"],
    ],
    [
      "wheelchair-person",
      "轮椅人物",
      [
        body("M 25 24 H 75 V 80 H 25 Z"),
        outline(
          "M 18 31 V 81 M 82 31 V 81 M 16 31 H 21 M 79 31 H 84 M 35 80 V 91 H 45 M 65 80 V 91 H 55",
        ),
        body("M 29 52 Q 50 40 71 52 L 67 69 H 33 Z"),
        head,
        nose,
      ],
      56,
      68,
      ["轮椅", "人物"],
    ],
    [
      "crew",
      "工作人员",
      [
        actor[0],
        head,
        nose,
        outline("M 31 49 L 42 66 M 69 49 L 58 66 M 42 66 L 50 60 L 58 66"),
        body(box(44, 52, 12, 9)),
      ],
      46,
      46,
      ["剧组", "人员"],
    ],
  ]),
  ...category("camera", [
    [
      "camera",
      "摄影机",
      [
        body("M 29 39 H 71 V 78 H 29 Z"),
        body("M 39 39 V 23 H 61 V 39 M 34 23 L 29 10 H 71 L 66 23 Z"),
        outline("M 36 48 H 64 M 36 55 H 64 M 35 67 H 47 M 54 67 H 64"),
        body(box(71, 48, 11, 21)),
        outline("M 82 53 H 88 V 64 H 82"),
      ],
      72,
      64,
      ["机位", "镜头"],
      true,
    ],
    [
      "camera-tripod",
      "三脚架机位",
      [
        outline("M 50 46 L 19 87 M 50 46 L 81 87 M 50 46 V 91", 3),
        body("M 29 38 H 71 V 64 H 29 Z"),
        body("M 39 38 V 23 H 61 V 38 M 34 23 L 29 10 H 71 L 66 23 Z"),
        outline("M 35 47 H 65 M 41 57 H 59"),
        body(box(71, 43, 10, 16)),
      ],
      60,
      70,
      ["固定", "三脚架"],
      true,
    ],
    [
      "camera-dolly",
      "摄影移动车",
      [
        body("M 20 39 H 80 V 83 H 20 Z"),
        body(box(13, 46, 7, 13)),
        body(box(80, 46, 7, 13)),
        body(box(13, 66, 7, 13)),
        body(box(80, 66, 7, 13)),
        body(box(32, 35, 36, 30)),
        body("M 40 35 V 22 H 60 V 35 M 35 22 L 29 10 H 71 L 65 22 Z"),
        outline("M 30 74 H 70 M 25 40 V 83 M 75 40 V 83"),
      ],
      66,
      74,
      ["移动车", "轨道车"],
      true,
    ],
    [
      "handheld-camera",
      "手持摄影机",
      [
        body("M 29 42 L 25 67 L 42 78 H 65 L 72 65 V 42 Z"),
        body("M 38 42 V 26 H 62 V 42 M 34 26 L 29 14 H 71 L 66 26 Z"),
        body("M 39 78 V 91 H 56 L 58 78"),
        outline("M 28 57 H 70 M 42 49 H 60"),
        outline("M 72 46 H 83 V 65 H 72"),
      ],
      48,
      62,
      ["手持", "摄影"],
      true,
    ],
    [
      "jib",
      "摇臂",
      [
        outline("M 50 76 L 15 92 M 50 76 L 85 92 M 50 76 V 94", 3),
        body(circle(50, 76, 10)),
        body("M 45 72 L 41 24 H 59 L 55 72 Z"),
        body(box(30, 58, 40, 9)),
        body(box(33, 19, 34, 24)),
        body("M 39 19 V 10 H 61 V 19"),
        outline("M 47 47 V 58 M 53 47 V 58"),
      ],
      75,
      120,
      ["摄影", "升降"],
      true,
    ],
    [
      "slider",
      "摄影滑轨",
      [
        body(box(8, 40, 84, 21)),
        outline("M 12 45 H 88 M 12 56 H 88"),
        body(box(14, 33, 8, 36)),
        body(box(78, 33, 8, 36)),
        body(box(36, 35, 28, 32)),
        body("M 42 35 V 23 H 58 V 35 M 37 23 L 32 13 H 68 L 63 23 Z"),
      ],
      110,
      50,
      ["横移", "滑轨"],
      true,
    ],
    [
      "track-straight",
      "直轨",
      [
        outline("M 20 5 V 95 M 80 5 V 95", 3),
        outline(
          "M 13 15 H 87 M 13 29 H 87 M 13 43 H 87 M 13 57 H 87 M 13 71 H 87 M 13 85 H 87",
        ),
      ],
      70,
      150,
      ["轨道", "摄影"],
    ],
    [
      "track-curve",
      "弧形轨道",
      [
        outline("M 15 90 A 75 75 0 0 1 90 15 M 35 90 A 55 55 0 0 1 90 35", 3),
        outline(
          "M 9 75 L 42 80 M 15 54 L 47 66 M 28 35 L 56 53 M 46 19 L 68 43 M 66 10 L 82 37",
        ),
      ],
      130,
      130,
      ["弯轨", "摄影"],
    ],
    [
      "drone",
      "航拍无人机",
      [
        outline(
          "M 36 35 L 20 20 M 64 35 L 80 20 M 36 65 L 20 80 M 64 65 L 80 80",
          5,
        ),
        body(circle(20, 20, 15)),
        body(circle(80, 20, 15)),
        body(circle(20, 80, 15)),
        body(circle(80, 80, 15)),
        outline("M 10 20 H 30 M 70 20 H 90 M 10 80 H 30 M 70 80 H 90"),
        body("M 38 27 H 62 L 67 48 L 62 73 H 38 L 33 48 Z"),
        body(box(43, 18, 14, 12)),
        outline("M 43 39 H 57 M 43 62 H 57"),
      ],
      65,
      65,
      ["航拍", "无人机"],
      true,
    ],
    [
      "photo-camera",
      "照相机",
      [
        body("M 19 33 H 81 V 70 H 19 Z"),
        body("M 35 33 V 24 H 65 V 33"),
        body("M 34 24 L 29 11 H 71 L 66 24 Z"),
        outline("M 25 43 H 39 M 57 43 H 74 M 27 63 H 73"),
        body(circle(69, 39, 3)),
        outline("M 81 40 H 88 V 62 H 81"),
      ],
      52,
      46,
      ["相机", "摄影"],
      true,
    ],
  ]),
  ...category("lighting", [
    [
      "spotlight",
      "聚光灯",
      [
        body("M 30 39 H 70 L 65 78 H 35 Z"),
        body("M 28 39 L 22 22 H 78 L 72 39 Z"),
        outline(
          "M 36 22 V 12 M 64 22 V 12 M 30 49 H 70 M 30 57 H 70 M 42 68 H 58 M 50 78 V 90",
        ),
        outline("M 21 39 L 15 56 L 30 57 M 79 39 L 85 56 L 70 57"),
      ],
      46,
      50,
      ["灯具", "菲涅尔"],
    ],
    [
      "light-softbox",
      "矩形柔光箱",
      [
        body("M 20 22 H 80 V 75 H 20 Z"),
        outline(
          "M 20 22 L 33 35 H 67 L 80 22 M 20 75 L 33 62 H 67 L 80 75 M 33 35 V 62 M 67 35 V 62",
        ),
        outline("M 50 75 V 90 M 38 90 H 62"),
      ],
      80,
      66,
      ["柔光", "灯具"],
    ],
    [
      "octabox",
      "八角柔光箱",
      [
        body("M 33 8 H 67 L 92 33 V 67 L 67 92 H 33 L 8 67 V 33 Z"),
        outline(
          "M 33 8 L 50 50 L 67 8 M 92 33 L 50 50 L 92 67 M 67 92 L 50 50 L 33 92 M 8 67 L 50 50 L 8 33",
        ),
        body(circle(50, 50, 9)),
      ],
      80,
      80,
      ["八角", "柔光"],
    ],
    [
      "light-panel",
      "平板灯",
      [
        body(box(17, 22, 66, 49)),
        outline(
          "M 25 31 H 75 M 25 40 H 75 M 25 49 H 75 M 25 58 H 75 M 33 26 V 66 M 50 26 V 66 M 67 26 V 66",
        ),
        outline("M 12 39 V 78 H 88 V 39 M 50 78 V 92 M 37 92 H 63"),
      ],
      68,
      48,
      ["LED", "面板"],
    ],
    [
      "tube-light",
      "灯管",
      [
        body("M 16 43 H 84 V 57 H 16 Z"),
        body(box(9, 40, 7, 20)),
        body(box(84, 40, 7, 20)),
        outline("M 21 48 H 79 M 21 53 H 79 M 33 57 V 68 M 67 57 V 68"),
      ],
      120,
      25,
      ["长条", "灯具"],
    ],
    [
      "ring-light",
      "环形灯",
      [
        body(circle(50, 45, 32)),
        body(circle(50, 45, 22)),
        outline(
          "M 50 77 V 92 M 36 92 H 64 M 50 13 V 23 M 18 45 H 28 M 72 45 H 82",
        ),
      ],
      60,
      70,
      ["圆环", "灯具"],
    ],
    [
      "reflector",
      "反光板",
      [
        body(
          "M 20 24 Q 50 10 80 24 Q 93 48 80 75 Q 50 88 20 75 Q 8 48 20 24 Z",
        ),
        outline(
          "M 24 29 Q 50 18 76 29 Q 86 49 76 70 Q 50 81 24 70 Q 14 49 24 29 M 31 60 L 60 31 M 42 69 L 70 41",
        ),
      ],
      84,
      84,
      ["补光", "板"],
    ],
    [
      "flag",
      "遮光旗",
      [
        body(box(19, 18, 62, 55)),
        outline("M 24 24 H 76 V 67 H 24 Z M 29 62 L 68 29 M 40 66 L 73 33"),
        outline("M 50 73 V 93 M 37 93 H 63"),
      ],
      70,
      80,
      ["黑旗", "遮光"],
    ],
    [
      "c-stand",
      "C 型灯架",
      [
        body(circle(50, 50, 9)),
        outline(
          "M 50 50 L 20 18 M 50 50 L 86 51 M 50 50 L 31 86 M 50 50 L 72 18",
          3,
        ),
        body(circle(72, 18, 4)),
        outline("M 68 13 L 80 13 M 15 18 H 25 M 26 86 H 36 M 86 46 V 56"),
      ],
      60,
      60,
      ["支架", "灯架"],
    ],
    [
      "practical-lamp",
      "落地实景灯",
      [
        body(circle(50, 49, 31)),
        body(circle(50, 49, 18)),
        body(circle(50, 49, 5)),
        outline(
          "M 50 18 V 31 M 19 49 H 32 M 68 49 H 81 M 50 67 V 80 M 30 26 L 38 35 M 70 26 L 62 35 M 30 72 L 38 63 M 70 72 L 62 63",
        ),
        outline("M 72 72 Q 87 83 82 95"),
      ],
      50,
      50,
      ["台灯", "实景"],
    ],
  ]),
  ...category("architecture", [
    [
      "wall",
      "墙体",
      [
        body(box(5, 38, 90, 24)),
        outline(
          "M 8 59 L 29 38 M 26 62 L 50 38 M 47 62 L 71 38 M 68 62 L 92 38",
        ),
      ],
      200,
      20,
      ["墙", "房间"],
    ],
    [
      "door",
      "单开门",
      [
        body(box(10, 12, 7, 78)),
        outline("M 17 88 H 90 M 17 88 V 15 M 90 88 A 73 73 0 0 0 17 15", 1.8),
        solid(circle(81, 88, 2.5)),
      ],
      90,
      90,
      ["入口", "门"],
    ],
    [
      "door-double",
      "双开门",
      [
        body(box(6, 76, 6, 16)),
        body(box(88, 76, 6, 16)),
        outline(
          "M 12 84 V 45 M 88 84 V 45 M 12 84 H 50 M 88 84 H 50 M 12 45 A 39 39 0 0 1 51 84 M 88 45 A 39 39 0 0 0 49 84",
        ),
      ],
      160,
      75,
      ["双门", "入口"],
    ],
    [
      "door-sliding",
      "推拉门",
      [
        outline("M 7 29 H 93 M 7 71 H 93"),
        body(box(9, 37, 47, 10)),
        body(box(44, 53, 47, 10)),
        outline(
          "M 52 47 V 53 M 48 53 V 47 M 12 81 H 40 L 34 76 M 40 81 L 34 86 M 88 19 H 60 L 66 14 M 60 19 L 66 24",
        ),
      ],
      160,
      40,
      ["滑门", "入口"],
    ],
    [
      "window",
      "窗户",
      [
        body(box(7, 31, 86, 38)),
        outline(
          "M 7 40 H 93 M 7 60 H 93 M 12 49 H 88 M 49 31 V 69 M 53 31 V 69",
        ),
      ],
      140,
      24,
      ["窗", "玻璃"],
    ],
    [
      "stairs",
      "直楼梯",
      [
        body(box(20, 8, 60, 84)),
        outline(
          "M 20 20 H 80 M 20 32 H 80 M 20 44 H 80 M 20 56 H 80 M 20 68 H 80 M 20 80 H 80 M 50 86 V 15 L 44 23 M 50 15 L 56 23",
        ),
      ],
      100,
      160,
      ["台阶", "建筑"],
    ],
    [
      "spiral-stairs",
      "旋转楼梯",
      [
        body(circle(50, 50, 42)),
        outline(
          "M 50 8 V 38 M 80 20 L 58 42 M 92 50 H 62 M 80 80 L 58 58 M 50 92 V 62 M 20 80 L 42 58 M 8 50 H 38 M 20 20 L 42 42",
        ),
        body(circle(50, 50, 12)),
        outline("M 32 17 Q 12 40 24 66 L 20 60 M 24 66 L 29 58"),
      ],
      120,
      120,
      ["螺旋", "楼梯"],
    ],
    [
      "column",
      "圆柱",
      [
        body(circle(50, 50, 32)),
        outline(circle(50, 50, 26)),
        outline("M 28 72 L 72 28 M 35 78 L 78 35 M 22 65 L 65 22"),
      ],
      60,
      60,
      ["承重", "柱子"],
    ],
    [
      "room",
      "空房间",
      [
        body(
          "M 10 10 H 90 V 90 H 60 V 82 H 82 V 18 H 18 V 82 H 32 V 90 H 10 Z",
        ),
        outline("M 32 86 V 58 M 32 58 A 28 28 0 0 1 60 86"),
        outline("M 38 10 V 18 M 65 10 V 18 M 38 14 H 65"),
      ],
      300,
      260,
      ["房间", "建筑"],
    ],
    [
      "stage",
      "舞台",
      [
        body("M 10 18 H 90 V 70 Q 50 93 10 70 Z"),
        outline(
          "M 17 25 H 83 V 64 Q 50 83 17 64 Z M 10 18 L 17 25 M 90 18 L 83 25 M 10 70 L 17 64 M 90 70 L 83 64",
        ),
        outline("M 37 84 V 93 H 63 V 84 M 37 88 H 63"),
      ],
      250,
      180,
      ["演出", "平台"],
    ],
  ]),
  ...category("furniture", [
    [
      "chair",
      "椅子",
      [
        body("M 25 27 Q 50 20 75 27 V 39 H 25 Z"),
        body("M 29 43 H 71 V 78 Q 50 85 29 78 Z"),
        outline("M 25 39 V 80 M 75 39 V 80 M 31 48 H 69"),
      ],
      44,
      50,
      ["座椅", "凳"],
    ],
    [
      "armchair",
      "扶手椅",
      [
        body("M 20 18 Q 50 10 80 18 V 78 H 20 Z"),
        body("M 27 31 H 73 V 68 H 27 Z"),
        body(box(17, 31, 13, 49)),
        body(box(70, 31, 13, 49)),
        outline("M 30 41 H 70 M 30 66 H 70"),
      ],
      68,
      68,
      ["单人沙发", "座椅"],
    ],
    [
      "stool",
      "圆凳",
      [
        body(circle(50, 50, 28)),
        outline(circle(50, 50, 21)),
        outline(
          "M 29 29 L 23 23 M 71 29 L 77 23 M 29 71 L 23 77 M 71 71 L 77 77",
        ),
      ],
      38,
      38,
      ["凳子", "座椅"],
    ],
    [
      "bench",
      "长凳",
      [
        body(box(10, 24, 80, 51)),
        outline(
          "M 10 38 H 90 M 10 52 H 90 M 10 66 H 90 M 21 20 V 80 M 79 20 V 80",
        ),
      ],
      140,
      45,
      ["座椅", "户外"],
    ],
    [
      "sofa",
      "双人沙发",
      [
        body("M 12 18 Q 50 12 88 18 V 80 H 12 Z"),
        body(box(23, 35, 27, 38)),
        body(box(50, 35, 27, 38)),
        body(box(9, 31, 14, 50)),
        body(box(77, 31, 14, 50)),
        outline("M 24 28 H 76 M 26 66 H 47 M 53 66 H 74"),
      ],
      180,
      80,
      ["客厅", "沙发"],
    ],
    [
      "sofa-corner",
      "转角沙发",
      [
        body("M 12 12 H 88 V 88 H 58 V 45 H 12 Z"),
        body("M 23 26 H 76 V 76 H 63 V 39 H 23 Z"),
        outline("M 48 26 V 39 M 63 49 H 76 M 63 63 H 76"),
        body(box(10, 25, 13, 22)),
        body(box(58, 76, 30, 13)),
      ],
      150,
      150,
      ["L形", "客厅"],
    ],
    [
      "table-round",
      "圆桌",
      [
        body(circle(50, 50, 39)),
        outline(circle(50, 50, 33)),
        outline(
          "M 25 25 L 29 29 M 75 25 L 71 29 M 25 75 L 29 71 M 75 75 L 71 71",
        ),
      ],
      110,
      110,
      ["桌子", "餐桌"],
    ],
    [
      "table-square",
      "方桌",
      [
        body(box(14, 14, 72, 72)),
        outline(box(20, 20, 60, 60)),
        outline(
          "M 20 20 L 27 27 M 80 20 L 73 27 M 20 80 L 27 73 M 80 80 L 73 73",
        ),
      ],
      80,
      80,
      ["桌子", "餐桌"],
    ],
    [
      "table-rect",
      "长桌",
      [
        body(box(8, 24, 84, 52)),
        outline(box(14, 30, 72, 40)),
        outline(
          "M 15 31 L 23 39 M 85 31 L 77 39 M 15 69 L 23 61 M 85 69 L 77 61",
        ),
      ],
      140,
      75,
      ["会议", "桌子"],
    ],
    [
      "desk",
      "书桌",
      [
        body(box(10, 24, 80, 55)),
        outline("M 14 30 H 86 M 66 30 V 75 M 70 43 H 83 M 70 59 H 83"),
        body(box(27, 32, 25, 18)),
        outline("M 32 55 H 55 M 34 61 H 51"),
        body(circle(59, 36, 3)),
      ],
      130,
      65,
      ["办公", "电脑桌"],
    ],
    [
      "bed-single",
      "单人床",
      [
        body(box(22, 8, 56, 84)),
        body(box(26, 12, 48, 13)),
        body("M 27 32 Q 50 28 73 32 V 47 Q 50 52 27 47 Z"),
        outline("M 25 54 H 75 M 25 58 V 85 H 75 V 58 M 67 63 V 81"),
      ],
      90,
      180,
      ["床", "卧室"],
    ],
    [
      "bed",
      "双人床",
      [
        body(box(10, 8, 80, 84)),
        body(box(14, 12, 72, 12)),
        body("M 17 31 Q 32 27 47 31 V 46 Q 32 50 17 46 Z"),
        body("M 53 31 Q 68 27 83 31 V 46 Q 68 50 53 46 Z"),
        outline("M 14 54 H 86 M 14 59 V 85 H 86 V 59 M 78 65 V 81"),
      ],
      150,
      180,
      ["床", "卧室"],
    ],
    [
      "wardrobe",
      "衣柜",
      [
        body(box(11, 24, 78, 52)),
        outline(
          "M 17 30 H 83 V 70 H 17 Z M 50 30 V 70 M 43 47 V 57 M 57 47 V 57 M 11 76 L 16 81 M 89 76 L 84 81",
        ),
      ],
      150,
      60,
      ["储物", "柜子"],
    ],
    [
      "bookshelf",
      "书架",
      [
        body(box(8, 31, 84, 38)),
        outline(
          "M 14 38 H 86 V 62 H 14 Z M 25 38 V 62 M 31 38 V 62 M 39 38 V 62 M 48 39 L 54 61 M 59 38 V 62 M 65 38 V 62 M 74 38 V 62 M 81 38 V 62",
        ),
      ],
      130,
      35,
      ["书柜", "柜子"],
    ],
    [
      "counter",
      "厨房操作台",
      [
        body(box(7, 20, 86, 60)),
        body(box(14, 28, 30, 42)),
        outline("M 19 33 H 39 V 65 H 19 Z M 28 23 V 36 Q 28 42 34 42"),
        body(circle(61, 37, 9)),
        body(circle(81, 37, 7)),
        body(circle(61, 61, 7)),
        body(circle(81, 61, 9)),
      ],
      180,
      70,
      ["厨房", "水槽", "炉灶"],
    ],
    [
      "sink",
      "洗手台",
      [
        body(box(14, 18, 72, 66)),
        body(
          "M 29 34 H 71 Q 77 34 77 40 V 64 Q 77 71 70 71 H 30 Q 23 71 23 64 V 40 Q 23 34 29 34 Z",
        ),
        body(circle(50, 59, 3)),
        outline("M 44 22 V 39 H 56 M 32 27 H 39 M 61 27 H 68 M 20 78 H 80"),
      ],
      65,
      55,
      ["水槽", "浴室"],
    ],
    [
      "bathtub",
      "浴缸",
      [
        body(
          "M 27 8 H 73 Q 87 8 87 22 V 78 Q 87 92 73 92 H 27 Q 13 92 13 78 V 22 Q 13 8 27 8 Z",
        ),
        outline(
          "M 31 18 H 69 Q 77 18 77 27 V 72 Q 77 82 67 82 H 33 Q 23 82 23 72 V 27 Q 23 18 31 18 Z",
        ),
        body(circle(50, 29, 3)),
        outline("M 40 9 V 21 H 46 M 60 9 V 17"),
      ],
      75,
      160,
      ["浴室", "家具"],
    ],
  ]),
  ...category("transport", [
    [
      "car",
      "小汽车",
      [
        body(
          "M 27 8 Q 50 2 73 8 L 80 28 V 76 L 73 93 Q 50 98 27 93 L 20 76 V 28 Z",
        ),
        body("M 29 28 Q 50 20 71 28 L 68 42 H 32 Z"),
        body("M 32 64 H 68 L 72 79 Q 50 86 28 79 Z"),
        outline(
          "M 28 47 V 59 M 72 47 V 59 M 29 15 H 37 M 63 15 H 71 M 28 89 H 37 M 63 89 H 72",
        ),
        body(box(13, 34, 8, 9)),
        body(box(79, 34, 8, 9)),
      ],
      80,
      160,
      ["轿车", "车辆"],
    ],
    [
      "suv",
      "越野车",
      [
        body("M 23 7 H 77 L 82 21 V 83 L 76 93 H 24 L 18 83 V 21 Z"),
        body("M 26 27 H 74 L 69 43 H 31 Z"),
        body(box(29, 48, 42, 25)),
        outline(
          "M 26 78 H 74 V 86 H 26 Z M 33 15 H 67 M 25 29 V 70 M 75 29 V 70",
        ),
        body(box(12, 34, 6, 12)),
        body(box(82, 34, 6, 12)),
        body(circle(50, 88, 7)),
      ],
      85,
      170,
      ["车辆", "SUV"],
    ],
    [
      "van",
      "厢式货车",
      [
        body("M 22 8 Q 50 3 78 8 V 93 H 22 Z"),
        body("M 28 19 H 72 V 34 H 28 Z"),
        outline(
          "M 28 40 H 72 V 85 H 28 Z M 50 40 V 85 M 22 36 H 78 M 32 12 H 40 M 60 12 H 68 M 28 89 H 35 M 65 89 H 72",
        ),
        body(box(14, 25, 8, 11)),
        body(box(78, 25, 8, 11)),
      ],
      90,
      180,
      ["面包车", "车辆"],
    ],
    [
      "truck",
      "卡车",
      [
        body(box(23, 8, 54, 26)),
        body("M 29 16 H 71 V 27 H 29 Z"),
        body(box(19, 40, 62, 52)),
        outline(
          "M 25 46 H 75 V 86 H 25 Z M 34 46 V 86 M 50 46 V 86 M 66 46 V 86 M 35 34 V 40 M 65 34 V 40",
        ),
        body(box(12, 17, 11, 12)),
        body(box(77, 17, 11, 12)),
        body(box(13, 65, 6, 16)),
        body(box(81, 65, 6, 16)),
      ],
      100,
      240,
      ["货车", "车辆"],
    ],
    [
      "bus",
      "巴士",
      [
        body(
          "M 27 5 H 73 Q 80 5 80 14 V 89 Q 80 96 73 96 H 27 Q 20 96 20 89 V 14 Q 20 5 27 5 Z",
        ),
        body(box(28, 12, 44, 15)),
        outline(
          "M 27 32 H 73 V 84 H 27 Z M 27 43 H 73 M 27 54 H 73 M 27 65 H 73 M 27 76 H 73 M 50 32 V 84",
        ),
        body(box(13, 16, 7, 8)),
        body(box(80, 16, 7, 8)),
        outline("M 29 90 H 39 M 61 90 H 71"),
      ],
      100,
      260,
      ["公交", "车辆"],
    ],
    [
      "motorcycle",
      "摩托车",
      [
        body("M 44 5 H 56 V 29 H 44 Z"),
        outline("M 24 26 Q 50 15 76 26 M 24 26 V 33 M 76 26 V 33", 3),
        body("M 39 30 Q 50 22 61 30 L 66 52 L 60 76 H 40 L 34 52 Z"),
        body("M 41 50 H 59 L 58 69 H 42 Z"),
        body(box(43, 77, 14, 19)),
        outline("M 39 76 L 30 89 M 61 76 L 70 89"),
      ],
      40,
      90,
      ["机车", "车辆"],
    ],
    [
      "bicycle",
      "自行车",
      [
        body("M 46 5 H 54 V 31 H 46 Z"),
        body("M 46 69 H 54 V 95 H 46 Z"),
        outline(
          "M 28 24 H 72 M 28 24 L 26 32 M 72 24 L 74 32 M 50 31 V 68 M 36 53 H 64 M 36 53 V 60 M 64 53 V 46",
          3,
        ),
        body("M 38 63 Q 50 54 62 63 L 55 75 H 45 Z"),
      ],
      36,
      85,
      ["单车", "车辆"],
    ],
    [
      "boat",
      "小船",
      [
        body("M 50 4 Q 90 32 80 76 Q 76 93 50 96 Q 24 93 20 76 Q 10 32 50 4 Z"),
        outline(
          "M 50 15 Q 79 36 71 72 Q 66 85 50 86 Q 34 85 29 72 Q 21 36 50 15 Z M 27 45 H 73 M 25 62 H 75 M 29 75 H 71",
        ),
        outline("M 13 58 L 4 86 M 87 58 L 96 86", 3),
      ],
      90,
      160,
      ["船", "交通"],
    ],
    [
      "helicopter",
      "直升机",
      [
        outline("M 7 49 H 93 M 50 6 V 92", 4),
        body("M 41 63 L 46 89 H 54 L 59 63 Z"),
        outline("M 35 87 H 65", 3),
        body("M 35 27 Q 50 9 65 27 L 69 51 Q 67 70 50 72 Q 33 70 31 51 Z"),
        body("M 39 27 Q 50 18 61 27 L 63 39 H 37 Z"),
        outline("M 26 37 V 66 M 74 37 V 66"),
        body(circle(50, 49, 5)),
      ],
      180,
      180,
      ["航空", "交通"],
    ],
    [
      "traffic-cone",
      "路锥",
      [
        body("M 20 20 H 80 V 80 H 20 Z"),
        body(circle(50, 50, 26)),
        outline(circle(50, 50, 17)),
        body(circle(50, 50, 8)),
        outline(
          "M 20 20 L 31 31 M 80 20 L 69 31 M 20 80 L 31 69 M 80 80 L 69 69",
        ),
      ],
      32,
      32,
      ["锥桶", "道路"],
    ],
  ]),
  ...category("environment", [
    [
      "tree",
      "阔叶树",
      [
        body(
          "M 26 19 Q 34 7 48 15 Q 64 5 73 21 Q 91 20 87 38 Q 100 51 85 64 Q 90 80 73 82 Q 62 97 48 87 Q 30 96 24 80 Q 6 80 13 62 Q 0 48 15 36 Q 9 21 26 19 Z",
        ),
        outline(
          "M 26 39 Q 38 25 52 34 Q 68 23 78 41 M 22 60 Q 33 76 48 67 Q 64 81 77 62",
        ),
        body(circle(50, 50, 6)),
      ],
      125,
      125,
      ["树木", "绿化"],
    ],
    [
      "palm",
      "棕榈树",
      [
        body(
          "M 50 50 Q 22 9 11 24 Q 17 42 50 50 Q 18 41 7 59 Q 26 70 50 50 Q 18 70 32 90 Q 51 81 50 50 Q 44 86 64 95 Q 77 77 50 50 Q 82 84 94 65 Q 87 47 50 50 Q 91 52 94 30 Q 73 25 50 50 Q 79 20 62 5 Q 46 16 50 50 Z",
        ),
        outline(
          "M 19 29 L 50 50 L 17 58 M 36 80 L 50 50 L 64 85 M 84 65 L 50 50 L 85 35 M 61 15 L 50 50",
        ),
        body(circle(50, 50, 5)),
      ],
      130,
      130,
      ["椰子树", "植物"],
    ],
    [
      "pine",
      "针叶树",
      [
        body(
          "M 50 6 L 61 24 L 81 18 L 76 37 L 95 49 L 77 61 L 82 82 L 61 76 L 50 95 L 39 76 L 18 82 L 24 61 L 5 49 L 24 37 L 19 18 L 39 24 Z",
        ),
        outline("M 50 17 V 83 M 17 49 H 83 M 28 28 L 72 72 M 72 28 L 28 72"),
        body(circle(50, 49, 6)),
      ],
      100,
      100,
      ["松树", "植物"],
    ],
    [
      "shrub",
      "灌木",
      [
        body(
          "M 18 30 Q 24 12 41 22 Q 53 8 67 24 Q 91 19 86 40 Q 101 55 82 68 Q 79 90 60 80 Q 42 96 31 78 Q 9 83 14 62 Q 0 45 18 30 Z",
        ),
        outline(
          "M 28 37 Q 36 28 45 39 M 56 31 Q 75 34 70 48 M 25 59 Q 37 72 46 63 M 57 63 Q 68 74 77 61",
        ),
      ],
      60,
      60,
      ["灌丛", "植物"],
    ],
    [
      "hedge",
      "绿篱",
      [
        body(
          "M 8 28 Q 12 17 24 25 Q 36 16 46 24 Q 60 15 70 24 Q 85 18 92 30 V 67 Q 86 80 72 73 Q 59 82 48 73 Q 36 82 24 74 Q 8 80 8 67 Z",
        ),
        outline(
          "M 18 38 Q 26 30 34 40 M 45 35 Q 55 29 62 40 M 74 40 L 83 33 M 20 61 L 29 55 M 44 62 Q 54 71 63 59 M 74 62 L 83 56",
        ),
      ],
      150,
      45,
      ["围篱", "植物"],
    ],
    [
      "plant",
      "盆栽",
      [
        body(circle(50, 50, 30)),
        outline(circle(50, 50, 24)),
        body(
          "M 50 50 Q 20 24 26 18 Q 43 14 50 50 Q 53 12 68 19 Q 75 36 50 50 Q 87 33 85 50 Q 76 65 50 50 Q 72 81 57 84 Q 42 75 50 50 Q 19 79 16 63 Q 25 48 50 50 Z",
        ),
        outline(
          "M 30 24 L 50 50 L 65 25 M 79 51 L 50 50 L 55 78 M 22 63 L 50 50",
        ),
      ],
      45,
      45,
      ["绿植", "花盆"],
    ],
    [
      "rock",
      "岩石",
      [
        body(
          "M 27 16 L 67 10 L 86 34 L 91 66 L 70 87 L 36 91 L 12 71 L 8 41 Z",
        ),
        outline(
          "M 27 16 L 34 35 L 16 50 M 34 35 L 61 25 L 67 10 M 61 25 L 75 52 L 91 66 M 34 35 L 31 64 L 36 91 M 31 64 L 58 74 L 70 87 M 58 74 L 75 52",
        ),
      ],
      70,
      60,
      ["石头", "环境"],
    ],
    [
      "pond",
      "池塘",
      [
        body(
          "M 22 14 Q 51 4 70 22 Q 96 26 86 48 Q 94 76 70 88 Q 52 95 37 80 Q 8 82 10 56 Q 2 31 22 14 Z",
        ),
        outline(
          "M 24 25 Q 46 15 66 31 Q 80 34 75 49 Q 83 68 66 77 Q 50 82 40 70 Q 21 74 21 55 Q 14 37 24 25 M 33 43 Q 43 38 53 43 M 44 59 Q 54 54 64 59",
        ),
      ],
      200,
      150,
      ["水池", "水景"],
    ],
    [
      "fence",
      "栅栏",
      [
        outline("M 5 40 H 95 M 5 60 H 95", 3),
        body(box(9, 28, 6, 44)),
        body(box(27, 28, 6, 44)),
        body(box(47, 28, 6, 44)),
        body(box(67, 28, 6, 44)),
        body(box(85, 28, 6, 44)),
      ],
      180,
      18,
      ["围栏", "环境"],
    ],
    [
      "camp-tent",
      "帐篷",
      [
        body("M 10 14 H 90 V 86 H 10 Z"),
        outline("M 10 14 L 50 50 L 90 14 M 10 86 L 50 50 L 90 86 M 50 14 V 86"),
        body("M 32 86 L 50 57 L 68 86 Z"),
        outline("M 10 14 L 4 7 M 90 14 L 96 7 M 10 86 L 4 94 M 90 86 L 96 94"),
      ],
      160,
      160,
      ["户外", "露营"],
    ],
  ]),
  ...category("equipment", [
    [
      "monitor",
      "导演监视器",
      [
        body(box(12, 20, 76, 51)),
        body(box(19, 27, 62, 34)),
        outline(
          "M 25 54 L 40 41 L 52 51 L 69 35 M 43 71 V 82 H 57 V 71 M 29 86 H 71",
        ),
        solid(circle(78, 66, 2)),
        outline("M 20 66 H 39"),
      ],
      65,
      46,
      ["屏幕", "导演"],
    ],
    [
      "boom-mic",
      "吊杆麦克风",
      [
        outline("M 19 83 L 69 30", 4),
        body(
          "M 62 13 Q 68 7 74 13 L 89 28 Q 95 34 89 40 Q 83 46 77 40 L 62 25 Q 56 19 62 13 Z",
        ),
        outline("M 64 20 L 82 38 M 69 15 L 88 33 M 14 85 L 18 92 L 25 89"),
      ],
      140,
      35,
      ["录音", "话筒"],
    ],
    [
      "speaker",
      "音箱",
      [
        body(box(21, 10, 58, 80)),
        body(circle(50, 33, 13)),
        outline(circle(50, 33, 6)),
        body(circle(50, 66, 20)),
        outline(circle(50, 66, 12)),
        outline("M 28 16 H 72 M 28 85 H 72"),
      ],
      45,
      70,
      ["声音", "扬声器"],
    ],
    [
      "generator",
      "发电机",
      [
        body(box(10, 20, 80, 61)),
        outline(
          "M 18 28 H 82 V 73 H 18 Z M 21 43 H 49 M 21 51 H 49 M 21 59 H 49 M 21 67 H 49",
        ),
        body(box(55, 33, 20, 25)),
        solid(circle(60, 64, 3)),
        solid(circle(72, 64, 3)),
        outline("M 30 20 V 12 H 70 V 20"),
        body(box(7, 34, 3, 34)),
        body(box(90, 34, 3, 34)),
      ],
      85,
      60,
      ["电源", "设备"],
    ],
    [
      "equipment-case",
      "器材箱",
      [
        body(box(12, 20, 76, 62)),
        outline(
          "M 12 31 H 88 M 12 71 H 88 M 24 20 V 82 M 76 20 V 82 M 34 20 V 12 H 66 V 20",
        ),
        body(box(41, 25, 18, 10)),
        body(box(41, 67, 18, 10)),
        outline(
          "M 12 20 L 20 28 M 88 20 L 80 28 M 12 82 L 20 74 M 88 82 L 80 74",
        ),
      ],
      75,
      60,
      ["箱子", "道具"],
    ],
    [
      "cart",
      "器材推车",
      [
        body(box(20, 25, 60, 56)),
        outline(
          "M 26 31 H 74 V 75 H 26 Z M 31 25 V 14 H 69 V 25 M 41 31 V 75 M 59 31 V 75",
        ),
        body(box(13, 34, 7, 13)),
        body(box(80, 34, 7, 13)),
        body(box(13, 65, 7, 13)),
        body(box(80, 65, 7, 13)),
      ],
      68,
      90,
      ["运输", "手推车"],
    ],
    [
      "clapperboard",
      "场记板",
      [
        body(box(13, 33, 74, 52)),
        body("M 13 26 L 81 8 L 85 24 L 17 42 Z"),
        outline(
          "M 27 22 L 41 35 M 46 17 L 60 30 M 65 12 L 79 25 M 21 53 H 79 M 21 65 H 79 M 42 53 V 77 M 62 53 V 77",
        ),
      ],
      50,
      50,
      ["场记", "拍摄"],
    ],
    [
      "sandbag",
      "沙袋",
      [
        body(
          "M 21 18 Q 50 25 79 18 Q 72 50 79 82 Q 50 76 21 82 Q 28 50 21 18 Z",
        ),
        outline(
          "M 28 24 Q 50 30 72 24 M 28 76 Q 50 70 72 76 M 35 35 L 65 65 M 65 35 L 35 65 M 50 30 V 70",
        ),
      ],
      35,
      50,
      ["配重", "设备"],
    ],
    [
      "green-screen",
      "绿幕",
      [
        body(box(8, 22, 84, 54)),
        outline(
          "M 14 28 H 86 V 70 H 14 Z M 26 28 V 70 M 42 28 V 70 M 58 28 V 70 M 74 28 V 70 M 12 76 V 90 M 5 90 H 19 M 88 76 V 90 M 81 90 H 95",
        ),
      ],
      200,
      35,
      ["背景", "幕布"],
    ],
    [
      "umbrella",
      "摄影伞",
      [
        body(circle(50, 50, 41)),
        outline("M 50 9 V 91 M 9 50 H 91 M 21 21 L 79 79 M 21 79 L 79 21"),
        outline(
          "M 50 9 Q 33 31 50 50 Q 67 31 50 9 M 91 50 Q 69 33 50 50 Q 69 67 91 50 M 50 91 Q 67 69 50 50 Q 33 69 50 91 M 9 50 Q 31 67 50 50 Q 31 33 9 50",
        ),
        body(circle(50, 50, 4)),
      ],
      75,
      75,
      ["柔光", "伞"],
    ],
  ]),
  ...category("marks", [
    [
      "position-mark",
      "站位十字",
      [outline("M 50 12 V 88 M 12 50 H 88", 2.4), outline(circle(50, 50, 23))],
      30,
      30,
      ["位置", "标记"],
    ],
    [
      "t-mark",
      "演员 T 标",
      [body("M 12 24 H 88 V 36 H 56 V 85 H 44 V 36 H 12 Z")],
      30,
      30,
      ["走位", "胶带"],
    ],
    [
      "arrow",
      "方向箭头",
      [body("M 50 8 L 82 42 H 59 V 92 H 41 V 42 H 18 Z")],
      28,
      65,
      ["方向", "运动"],
    ],
    [
      "curved-arrow",
      "转弯箭头",
      [
        outline("M 19 87 V 60 Q 19 31 50 31 H 80", 5),
        body("M 68 16 L 89 31 L 68 46 Z"),
      ],
      60,
      60,
      ["转向", "运动"],
    ],
    [
      "north",
      "北向标",
      [
        body("M 50 18 L 73 78 L 50 63 L 27 78 Z"),
        outline("M 50 18 V 63"),
        outline("M 42 12 V 3 L 58 12 V 3"),
      ],
      32,
      50,
      ["方向", "北"],
    ],
    [
      "target",
      "瞄准标",
      [
        outline(circle(50, 50, 31)),
        outline(circle(50, 50, 15)),
        outline("M 50 8 V 31 M 50 69 V 92 M 8 50 H 31 M 69 50 H 92"),
        solid(circle(50, 50, 3)),
      ],
      35,
      35,
      ["对焦", "目标"],
    ],
    [
      "number-tag",
      "编号圆签",
      [
        body(circle(50, 50, 36)),
        outline("M 39 39 L 51 28 V 72 M 39 72 H 64", 3),
      ],
      32,
      32,
      ["编号", "机位"],
    ],
    [
      "danger-zone",
      "注意区域",
      [
        body("M 50 10 L 94 86 H 6 Z"),
        outline("M 50 32 V 59", 3),
        solid(circle(50, 72, 3.5)),
      ],
      46,
      46,
      ["警示", "范围"],
    ],
    [
      "entrance",
      "入口指示",
      [
        outline("M 39 17 H 82 V 83 H 39 M 68 25 V 75"),
        outline("M 9 50 H 58 M 46 37 L 59 50 L 46 63", 3),
      ],
      45,
      45,
      ["进场", "出口"],
    ],
    [
      "focus-area",
      "表演范围",
      [
        outline(
          "M 33 12 H 12 V 33 M 67 12 H 88 V 33 M 12 67 V 88 H 33 M 88 67 V 88 H 67",
          2.4,
        ),
        outline("M 50 31 V 69 M 31 50 H 69"),
      ],
      100,
      100,
      ["范围", "区域"],
    ],
  ]),
];

ASSETS.push(...EXTRA_ASSETS);

export const ASSET_MAP = new Map<string, AssetDefinition>(
  ASSETS.map((asset) => [asset.id, asset]),
);
