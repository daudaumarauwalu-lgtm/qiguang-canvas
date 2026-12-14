export type Point = { x: number; y: number };
export type Viewport = { x: number; y: number; scale: number };
export type Tool = "select" | "pan" | "wall" | "path" | "text" | "measure";
export type ElementKind = "symbol" | "vector" | "line" | "path" | "text" | "image";

/** Position is the center, dimensions are world units; path points are absolute world coordinates. */
export type PlanElement = {
  id: string;
  kind: ElementKind;
  assetId?: string;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  stroke: string;
  fill: string;
  opacity: number;
  coneOpacity?: number;
  paths?: GlyphPath[];
  locked: boolean;
  visible: boolean;
  label: string;
  points?: Point[];
  text?: string;
  fontSize?: number;
  strokeWidth?: number;
  dashed?: boolean;
  arrowStart?: boolean;
  arrowEnd?: boolean;
  showCone?: boolean;
  coneAngle?: number;
  coneLength?: number;
  doorAngle?: number;
  doorOpen?: number;
  doorHinge?: "left" | "right";
  doorSwing?: "in" | "out";
  imageSrc?: string;
  description?: string;
};
export type SceneDocument = {
  activeViewId?: string;
  inactiveViews?: SceneView[];
  schemaVersion: 1;
  id: string;
  title: string;
  sceneCode: string;
  description: string;
  revision: number;
  width: number;
  height: number;
  background: string;
  paperScale?: number;
  paperScaleX?: number;
  paperScaleY?: number;
  paperOffsetX?: number;
  paperOffsetY?: number;
  elements: PlanElement[];
};
export type ElementPatch = Partial<Omit<PlanElement, "id" | "kind">>;
export type DocumentPatch = Partial<
  Pick<
    SceneDocument,
    "title" | "sceneCode" | "description" | "width" | "height" | "background" | "paperScale" | "paperScaleX" | "paperScaleY" | "paperOffsetX" | "paperOffsetY"
  >
>;
export type EditorCommand =
  | { type: "add"; elements: PlanElement[] }
  | { type: "update"; ids: string[]; patch: ElementPatch }
  | { type: "updateMany"; updates: { id: string; patch: ElementPatch }[] }
  | { type: "remove"; ids: string[] }
  | {
      type: "reorder";
      ids: string[];
      direction: "front" | "back" | "forward" | "backward";
    }
  | { type: "document"; patch: DocumentPatch };
export type CommandResult =
  | { ok: true; revision: number }
  | { ok: false; error: string; revision: number };
export type EditorSnapshot = {
  document: SceneDocument;
  canUndo: boolean;
  canRedo: boolean;
  lastAction: string;
};
export type SceneEditor = {
  getSnapshot: () => EditorSnapshot;
  subscribe: (listener: () => void) => () => void;
  execute: (
    commands: EditorCommand[],
    label?: string,
    expectedRevision?: number,
  ) => CommandResult;
  undo: () => CommandResult;
  redo: () => CommandResult;
  replace: (document: unknown, label?: string) => CommandResult;
};
export type GlyphPath = {
  d: string;
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
  opacity?: number;
};
export type AssetDefinition = {
  id: string;
  name: string;
  category: string;
  tags: string[];
  width: number;
  height: number;
  stroke: string;
  fill: string;
  paths: GlyphPath[];
  camera?: boolean;
};
export type AssetCategory = { id: string; name: string; icon: string };
/** Glyph paths use a 100×100 viewBox; 'fill' and 'stroke' tokens resolve to element colors. */
export type CanvasViewportProps = {
  interactionRef?: import("react").Ref<CanvasDrawingControls>;
  onDraftHistory?: (history: { active: boolean; canUndo: boolean; canRedo: boolean }) => void;
  document: SceneDocument;
  selectedIds: string[];
  tool: Tool;
  viewport: Viewport;
  grid: boolean;
  snap: boolean;
  showLabels: boolean;
  pendingAssetId: string | null;
  onCommit: (
    commands: EditorCommand[],
    label: string,
    expectedRevision?: number,
  ) => void;
  onSelect: (ids: string[]) => void;
  onViewport: (viewport: Viewport) => void;
  onPlaceAsset: (assetId: string, point: Point) => void;
  onCursor?: (point: Point | null) => void;
};
export type CanvasDrawingControls = {
  finish: () => void;
  undo: () => boolean;
  redo: () => boolean;
};

export type SceneView = Pick<SceneDocument, "width" | "height" | "background" | "paperScale" | "paperScaleX" | "paperScaleY" | "paperOffsetX" | "paperOffsetY" | "elements"> & { id: string };
