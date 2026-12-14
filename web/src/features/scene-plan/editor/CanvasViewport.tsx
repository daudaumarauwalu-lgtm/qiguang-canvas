import { isSceneBackground } from "../core/backgrounds";
import { paperBounds } from "../core/paper";
import { useEffect, useImperativeHandle, useRef, useState } from "react";
import { PathDraft } from "./path-draft";
import type {
  CanvasViewportProps,
  ElementPatch,
  PlanElement,
  Point,
  Viewport,
} from "../core/types";
import { drawDocument } from "./draw";
import {
  boundsIntersect,
  boundsOfPoints,
  getElementBounds,
  hitTestElement,
  measureTextElement,
  resizeElement as resizeBounds,
  rotatePoint,
  screenToWorld,
  snapPoint,
  translateElement,
  worldToScreen,
  zoomAt,
} from "./geometry";
import "./canvas-viewport.css";

type Gesture =
  | { kind: "pan"; start: Point; viewport: Viewport }
  | { kind: "box"; start: Point; end: Point; initialIds: string[] }
  | { kind: "move"; start: Point; originals: PlanElement[]; revision: number }
  | { kind: "resize"; original: PlanElement; anchor: Point; revision: number }
  | {
      kind: "rotate";
      original: PlanElement;
      startAngle: number;
      revision: number;
    }
  | {
      kind: "line";
      start: Point;
      end: Point;
      measure: boolean;
      revision: number;
    };
type TextEdit = {
  element?: PlanElement;
  point: Point;
  value: string;
  revision: number;
};
const id = () => crypto.randomUUID();
function makeElement(
  kind: PlanElement["kind"],
  point: Point,
  patch: Partial<PlanElement> = {},
): PlanElement {
  return {
    id: id(),
    kind,
    name: kind === "text" ? "文字" : kind === "path" ? "移动路线" : "墙线",
    x: point.x,
    y: point.y,
    width: 100,
    height: 30,
    rotation: 0,
    stroke: "#51463c",
    fill: "#ffffff",
    opacity: 1,
    visible: true,
    locked: false,
    label: "",
    ...patch,
  };
}
function makeLine(points: Point[], measure = false, path = false): PlanElement {
  const b = boundsOfPoints(points);
  return makeElement(
    path ? "path" : "line",
    { x: b.x + b.width / 2, y: b.y + b.height / 2 },
    {
      width: Math.max(b.width, 4),
      height: Math.max(b.height, 4),
      points,
      name: measure ? "量尺" : path ? "移动路线" : "墙线",
      strokeWidth: measure ? 1.5 : path ? 2.5 : 6,
      dashed: measure || path,
      arrowEnd: path,
      description: measure ? "measure" : "",
      stroke: measure ? "#ab7752" : path ? "#4e7c6a" : "#51463c",
    },
  );
}
function corners(e: PlanElement): Point[] {
  return [
    { x: e.x - e.width / 2, y: e.y - e.height / 2 },
    { x: e.x + e.width / 2, y: e.y - e.height / 2 },
    { x: e.x + e.width / 2, y: e.y + e.height / 2 },
    { x: e.x - e.width / 2, y: e.y + e.height / 2 },
  ].map((p) => rotatePoint(p, e, e.rotation));
}
function patchFor(e: PlanElement): ElementPatch {
  return {
    x: e.x,
    y: e.y,
    width: e.width,
    height: e.height,
    rotation: e.rotation,
    ...(e.kind === "text" ? { fontSize: e.fontSize ?? 22 } : {}),
    ...(e.points ? { points: e.points } : {}),
  };
}
function resizeElement(
  e: PlanElement,
  anchor: Point,
  pointer: Point,
): PlanElement {
  const resized = resizeBounds(e, anchor, pointer);
  if (e.kind !== "text") return resized;
  const originalFontSize = e.fontSize ?? 22;
  const fontSize = Math.max(
    1,
    Math.min(1000, (originalFontSize * resized.height) / e.height),
  );
  const scale = fontSize / originalFontSize;
  // Text uses uniform font/bounds scaling, retaining its character width and opposite corner.
  return {
    ...resized,
    x: anchor.x + (e.x - anchor.x) * scale,
    y: anchor.y + (e.y - anchor.y) * scale,
    width: Math.max(0.1, e.width * scale),
    height: Math.max(0.1, e.height * scale),
    fontSize,
  };
}

export function CanvasViewport(props: CanvasViewportProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null),
    containerRef = useRef<HTMLDivElement>(null),
    propsRef = useRef(props);
  propsRef.current = props;
  const viewportRef = useRef(props.viewport),
    gestureRef = useRef<Gesture | null>(null),
    overlayRef = useRef<PlanElement[]>([]);
  const pathRef = useRef(new PathDraft()),
    pathCursorRef = useRef<Point | null>(null),
    spaceRef = useRef(false),
    frameRef = useRef(0),
    initialFitRef = useRef(false);
  const selectedRef = useRef(props.selectedIds),
    sizeRef = useRef({ width: 1, height: 1, ratio: 1 });
  const drawRef = useRef<() => void>(() => {}),
    textRef = useRef<HTMLTextAreaElement>(null);
  const [textEdit, setTextEdit] = useState<TextEdit | null>(null);
  const [drawingStarted, setDrawingStarted] = useState(false);
  const schedule = () => {
    if (!frameRef.current)
      frameRef.current = requestAnimationFrame(() => {
        frameRef.current = 0;
        drawRef.current();
      });
  };
  drawRef.current = () => {
    const canvas = canvasRef.current,
      context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    const current = propsRef.current,
      v = viewportRef.current,
      size = sizeRef.current;
    const overlays = [...overlayRef.current],
      gesture = gestureRef.current;
    if (gesture?.kind === "line")
      overlays.push(makeLine([gesture.start, gesture.end], gesture.measure));
    if (pathRef.current.points.length)
      overlays.push(
        makeLine(
          [
            ...pathRef.current.points,
            ...(pathCursorRef.current ? [pathCursorRef.current] : []),
          ],
          false,
          true,
        ),
      );
    const stats = drawDocument(context, current.document, {
      grid: current.grid,
      showLabels: current.showLabels,
      selectedIds: selectedRef.current,
      viewport: v,
      viewportWidth: size.width,
      viewportHeight: size.height,
      pixelRatio: size.ratio,
      overlayElements: overlays,
      onInvalidate: schedule,
    });
    canvas.dataset.drawMs = stats.durationMs.toFixed(3);
    canvas.dataset.drawCount = String(stats.drawnElements);
    canvas.dataset.culledCount = String(stats.culledElements);
    canvas.dataset.viewport = JSON.stringify(v);
    if (gesture?.kind === "box") {
      const a = worldToScreen(gesture.start, v),
        b = worldToScreen(gesture.end, v);
      context.save();
      context.setTransform(size.ratio, 0, 0, size.ratio, 0, 0);
      context.fillStyle = "rgba(154,91,51,.08)";
      context.strokeStyle = "#9a5b33";
      context.lineWidth = 1;
      context.setLineDash([5, 3]);
      context.fillRect(a.x, a.y, b.x - a.x, b.y - a.y);
      context.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y);
      context.restore();
    }
  };
  useEffect(() => {
    viewportRef.current = props.viewport;
    schedule();
  }, [props.viewport]);
  useEffect(() => {
    selectedRef.current = props.selectedIds;
    schedule();
  }, [props.selectedIds]);
  useEffect(() => {
    schedule();
  }, [props.document, props.grid, props.showLabels]);
  useEffect(() => {
    if (props.tool !== "path") finishPath();
  }, [props.tool]);
  useEffect(() => {
    const container = containerRef.current,
      canvas = canvasRef.current;
    if (!container || !canvas) return;
    const resize = () => {
      const rect = container.getBoundingClientRect(),
        ratio = window.devicePixelRatio || 1;
      sizeRef.current = { width: rect.width, height: rect.height, ratio };
      canvas.width = Math.max(1, Math.round(rect.width * ratio));
      canvas.height = Math.max(1, Math.round(rect.height * ratio));
      if (!initialFitRef.current && rect.width > 0 && rect.height > 0) {
        initialFitRef.current = true;
        const doc = paperBounds(propsRef.current.document),
          scale = Math.max(
            0.1,
            Math.min(
              2,
              Math.min(
                (rect.width - 64) / doc.width,
                (rect.height - 64) / doc.height,
              ),
            ),
          );
        viewportRef.current = {
          x: (rect.width - doc.width * scale) / 2 - doc.x * scale,
          y: (rect.height - doc.height * scale) / 2 - doc.y * scale,
          scale,
        };
        propsRef.current.onViewport(viewportRef.current);
      }
      schedule();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(container);
    window.addEventListener("resize", resize);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", resize);
      cancelAnimationFrame(frameRef.current);
      frameRef.current = 0;
    };
  }, []);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      if (event.ctrlKey || gestureRef.current) return;
      viewportRef.current = zoomAt(
        viewportRef.current,
        screenPoint(event),
        viewportRef.current.scale * Math.exp(-event.deltaY * 0.0015),
      );
      propsRef.current.onViewport(viewportRef.current);
      schedule();
    };
    canvas.addEventListener("wheel", wheel, { passive: false });
    return () => canvas.removeEventListener("wheel", wheel);
  }, []);
  function finishPath() {
    if (!pathRef.current.history.active) return;
    const draft = pathRef.current.finish(), current = propsRef.current;
    pathCursorRef.current = null;
    updateDraft();
    if (draft) {
      const e = makeLine(draft.points, false, true);
      current.onCommit(
        [{ type: "add", elements: [e] }],
        "绘制移动路线",
        draft.revision,
      );
      if (current.document.revision === draft.revision) select([e.id]);
    }
  }
  function updateDraft() {
    setDrawingStarted(pathRef.current.points.length > 0);
    propsRef.current.onDraftHistory?.(pathRef.current.history);
    schedule();
  }
  useImperativeHandle(props.interactionRef, () => ({
    finish: finishPath,
    undo: () => {
      if (!pathRef.current.history.active) return false;
      pathRef.current.undo();
      pathCursorRef.current = null;
      updateDraft();
      return true;
    },
    redo: () => {
      if (!pathRef.current.history.active) return false;
      pathRef.current.redo();
      pathCursorRef.current = null;
      updateDraft();
      return true;
    },
  }));
  useEffect(() => {
    const down = (event: KeyboardEvent) => {
      const container = containerRef.current;
      const scope = container?.closest(".scene-plan-app") ?? container;
      if (
        event.defaultPrevented ||
        !scope ||
        !(event.target instanceof Node) ||
        scope.closest("[inert]") ||
        (!scope.contains(event.target) && !(event.key === "Escape" && scope.closest("[data-scene-plan-editor]") && (event.target === window.document.body || event.target === scope.closest("[data-scene-plan-editor]"))))
      )
        return;
      if (
        (event.target as HTMLElement)?.closest(
          'input, textarea, [contenteditable="true"]',
        )
      )
        return;
      if (event.code === "Space") {
        event.preventDefault();
        spaceRef.current = true;
        if (canvasRef.current) canvasRef.current.style.cursor = "grab";
      }
      if (event.key === "Enter" && pathRef.current.history.active) {
        event.preventDefault();
        finishPath();
      }
      if (event.key === "Escape") {
        if (pathRef.current.history.active || gestureRef.current) event.preventDefault();
        setDrawingStarted(false);
        pathRef.current.clear();
        pathCursorRef.current = null;
        updateDraft();
        overlayRef.current = [];
        const gesture = gestureRef.current;
        if (gesture?.kind === "pan") {
          viewportRef.current = gesture.viewport;
          propsRef.current.onViewport(gesture.viewport);
        }
        gestureRef.current = null;
        schedule();
      }
    };
    const up = (event: KeyboardEvent) => {
      if (event.code === "Space") {
        spaceRef.current = false;
        if (canvasRef.current) canvasRef.current.style.cursor = "";
      }
    };
    const blur = () => {
      spaceRef.current = false;
      if (canvasRef.current) canvasRef.current.style.cursor = "";
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
  }, []);
  useEffect(() => {
    if (textEdit) {
      textRef.current?.focus();
      textRef.current?.select();
    }
  }, [textEdit?.element?.id, !!textEdit]);
  function screenPoint(event: { clientX: number; clientY: number }): Point {
    const rect = canvasRef.current!.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }
  function worldPoint(
    event: { clientX: number; clientY: number },
    snap = false,
  ): Point {
    return snapPoint(
      screenToWorld(screenPoint(event), viewportRef.current),
      snap && propsRef.current.snap,
    );
  }
  function select(ids: string[]) {
    selectedRef.current = ids;
    propsRef.current.onSelect(ids);
    schedule();
  }
  function pointerDown(event: React.PointerEvent<HTMLCanvasElement>) {
    if (event.button !== 0 && event.button !== 1) return;
    canvasRef.current?.focus();
    const p = worldPoint(event),
      current = propsRef.current;
    if (current.tool === "pan" || spaceRef.current || event.button === 1) {
      event.preventDefault();
      gestureRef.current = {
        kind: "pan",
        start: screenPoint(event),
        viewport: { ...viewportRef.current },
      };
    } else if (current.pendingAssetId) {
      current.onPlaceAsset(current.pendingAssetId, snapPoint(p, current.snap));
      return;
    } else if (current.tool === "text") {
      // Suppress the compatibility mousedown focus default after the textarea has mounted and focused.
      event.preventDefault();
      setTextEdit({ point: p, value: "", revision: current.document.revision });
      return;
    } else if (current.tool === "path") {
      if (event.detail < 2) {
        pathRef.current.add(snapPoint(p, current.snap), current.document.revision);
      }
      pathCursorRef.current = p;
      updateDraft();
      return;
    } else if (current.tool === "wall" || current.tool === "measure") {
      setDrawingStarted(true);
      const point = snapPoint(p, current.snap);
      gestureRef.current = {
        kind: "line",
        start: point,
        end: point,
        measure: current.tool === "measure",
        revision: current.document.revision,
      };
    } else {
      const selected = current.document.elements.filter(
        (e) => selectedRef.current.includes(e.id) && e.visible,
      );
      if (selected.length === 1 && !selected[0].locked) {
        const e = selected[0],
          handlePoints = corners(e),
          radius = 9 / viewportRef.current.scale;
        const handle = handlePoints.findIndex(
          (h) => Math.hypot(h.x - p.x, h.y - p.y) <= radius,
        );
        const rotationHandle = rotatePoint(
          { x: e.x, y: e.y - e.height / 2 - 28 / viewportRef.current.scale },
          e,
          e.rotation,
        );
        if (handle >= 0)
          gestureRef.current = {
            kind: "resize",
            original: e,
            anchor: handlePoints[(handle + 2) % 4],
            revision: current.document.revision,
          };
        else if (
          Math.hypot(rotationHandle.x - p.x, rotationHandle.y - p.y) <= radius
        )
          gestureRef.current = {
            kind: "rotate",
            original: e,
            startAngle: (Math.atan2(p.y - e.y, p.x - e.x) * 180) / Math.PI,
            revision: current.document.revision,
          };
      }
      if (!gestureRef.current) {
        const hit = [...current.document.elements]
          .reverse()
          .find((e) => !isSceneBackground(current.document, e) && hitTestElement(e, p, 5 / viewportRef.current.scale));
        if (hit) {
          let ids = selectedRef.current;
          if (event.shiftKey)
            ids = ids.includes(hit.id)
              ? ids.filter((i) => i !== hit.id)
              : [...ids, hit.id];
          else if (!ids.includes(hit.id)) ids = [hit.id];
          select(ids);
          const originals = current.document.elements.filter(
            (e) => ids.includes(e.id) && e.visible && !e.locked,
          );
          if (originals.length && ids.includes(hit.id) && !hit.locked)
            gestureRef.current = {
              kind: "move",
              start: p,
              originals,
              revision: current.document.revision,
            };
        } else {
          const initialIds = event.shiftKey ? [...selectedRef.current] : [];
          select(initialIds);
          gestureRef.current = { kind: "box", start: p, end: p, initialIds };
        }
      }
    }
    if (gestureRef.current) {
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      schedule();
    }
  }
  function pointerMove(event: React.PointerEvent<HTMLCanvasElement>) {
    const p = worldPoint(event),
      g = gestureRef.current,
      current = propsRef.current;
    if (!g) {
      if (pathRef.current.points.length) {
        pathCursorRef.current = snapPoint(p, current.snap);
        schedule();
      }
      current.onCursor?.(p);
      return;
    }
    if (g.kind === "pan") {
      const s = screenPoint(event);
      viewportRef.current = {
        ...g.viewport,
        x: g.viewport.x + s.x - g.start.x,
        y: g.viewport.y + s.y - g.start.y,
      };
    } else if (g.kind === "box") g.end = p;
    else if (g.kind === "line") g.end = snapPoint(p, current.snap);
    else if (g.kind === "move") {
      if (
        Math.hypot(p.x - g.start.x, p.y - g.start.y) <
        2 / viewportRef.current.scale
      )
        return;
      const anchor = g.originals[0],
        target = snapPoint(
          { x: anchor.x + p.x - g.start.x, y: anchor.y + p.y - g.start.y },
          current.snap,
        );
      overlayRef.current = g.originals.map((e) =>
        translateElement(e, target.x - anchor.x, target.y - anchor.y),
      );
    } else if (g.kind === "resize")
      overlayRef.current = [
        resizeElement(g.original, g.anchor, snapPoint(p, current.snap)),
      ];
    else if (g.kind === "rotate") {
      let rotation =
        g.original.rotation +
        (Math.atan2(p.y - g.original.y, p.x - g.original.x) * 180) / Math.PI -
        g.startAngle;
      if (event.shiftKey || current.snap)
        rotation = Math.round(rotation / 15) * 15;
      overlayRef.current = [
        { ...g.original, rotation: ((rotation % 360) + 360) % 360 },
      ];
    }
    schedule();
  }
  function pointerUp(
    event: React.PointerEvent<HTMLCanvasElement>,
    canceled = false,
  ) {
    const g = gestureRef.current;
    if (!g) return;
    const current = propsRef.current;
    try {
      if (!canceled) {
        if (g.kind === "pan") current.onViewport(viewportRef.current);
        else if (g.kind === "box") {
          const box = boundsOfPoints([g.start, g.end]);
          select([
            ...new Set([
              ...g.initialIds,
              ...current.document.elements
                .filter(
                  (e) => !isSceneBackground(current.document, e) && e.visible && boundsIntersect(getElementBounds(e), box),
                )
                .map((e) => e.id),
            ]),
          ]);
        } else if (
          g.kind === "line" &&
          Math.hypot(g.end.x - g.start.x, g.end.y - g.start.y) > 3
        ) {
          const e = makeLine([g.start, g.end], g.measure);
          current.onCommit(
            [{ type: "add", elements: [e] }],
            g.measure ? "添加量尺" : "绘制墙线",
            g.revision,
          );
          if (current.document.revision === g.revision) select([e.id]);
        } else if (
          (g.kind === "move" || g.kind === "resize" || g.kind === "rotate") &&
          overlayRef.current.length
        ) {
          const originals = new Map(
            (g.kind === "move" ? g.originals : [g.original]).map((e) => [
              e.id,
              e,
            ]),
          );
          const updates = overlayRef.current
            .filter((e) => {
              const original = originals.get(e.id);
              return (
                original &&
                (Math.abs(original.x - e.x) > 0.001 ||
                  Math.abs(original.y - e.y) > 0.001 ||
                  Math.abs(original.width - e.width) > 0.001 ||
                  Math.abs(original.height - e.height) > 0.001 ||
                  Math.abs(original.rotation - e.rotation) > 0.001)
              );
            })
            .map((e) => ({ id: e.id, patch: patchFor(e) }));
          if (updates.length)
            current.onCommit(
              [{ type: "updateMany", updates }],
              g.kind === "move"
                ? "移动元素"
                : g.kind === "resize"
                  ? "缩放元素"
                  : "旋转元素",
              g.revision,
            );
        }
      } else if (g.kind === "pan") viewportRef.current = g.viewport;
    } finally {
      setDrawingStarted(false);
      gestureRef.current = null;
      overlayRef.current = [];
      if (event.currentTarget.hasPointerCapture(event.pointerId))
        event.currentTarget.releasePointerCapture(event.pointerId);
      schedule();
    }
  }
  function commitText() {
    if (!textEdit) return;
    const value = textEdit.value.trim();
    // Close the draft even when an external edit causes the revision-checked command to be rejected.
    setTextEdit(null);
    schedule();
    if (value) {
      const fontSize = textEdit.element?.fontSize ?? 22;
      const patch = {
        text: value,
        ...measureTextElement(value, fontSize),
      };
      if (textEdit.element)
        propsRef.current.onCommit(
          [{ type: "update", ids: [textEdit.element.id], patch }],
          "编辑文字",
          textEdit.revision,
        );
      else {
        const e = makeElement("text", textEdit.point, { ...patch, fontSize });
        const current = propsRef.current;
        current.onCommit(
          [{ type: "add", elements: [e] }],
          "添加文字",
          textEdit.revision,
        );
        if (current.document.revision === textEdit.revision) select([e.id]);
      }
    }
  }
  const textScreen = textEdit
    ? worldToScreen(textEdit.point, props.viewport)
    : null;
  return (
    <div className="canvas-viewport" ref={containerRef} data-tool={props.tool}>
      <canvas
        ref={canvasRef}
        data-testid="scene-canvas"
        tabIndex={0}
        aria-label="场景二维调度图，拖动选择，空格移动图纸，滚轮缩放"
        onPointerDown={pointerDown}
        onPointerMove={pointerMove}
        onPointerUp={(event) => pointerUp(event)}
        onPointerCancel={(event) => pointerUp(event, true)}
        onPointerLeave={() => propsRef.current.onCursor?.(null)}
        onDoubleClick={(event) => {
          if (propsRef.current.tool === "path") {
            finishPath();
            return;
          }
          if (propsRef.current.tool !== "select") return;
          const p = worldPoint(event),
            current = propsRef.current,
            e = [...current.document.elements]
              .reverse()
              .find(
                (e) => e.kind === "text" && !e.locked && hitTestElement(e, p),
              );
          if (e)
            setTextEdit({
              element: e,
              point: { x: e.x, y: e.y },
              value: e.text ?? "",
              revision: current.document.revision,
            });
        }}
        onDragOver={(event) => {
          if (event.dataTransfer.types.includes("application/x-scene-asset")) {
            event.preventDefault();
            event.dataTransfer.dropEffect = "copy";
          }
        }}
        onDrop={(event) => {
          const assetId = event.dataTransfer.getData(
            "application/x-scene-asset",
          );
          if (assetId) {
            event.preventDefault();
            propsRef.current.onPlaceAsset(assetId, worldPoint(event, true));
          }
        }}
      />
      {textEdit && textScreen && (
        <div
          className="canvas-text-editor"
          style={{ left: textScreen.x, top: textScreen.y }}
        >
          <textarea
            ref={textRef}
            aria-label="编辑图纸文字"
            value={textEdit.value}
            placeholder="输入文字"
            onChange={(event) =>
              setTextEdit({ ...textEdit, value: event.target.value })
            }
            onBlur={commitText}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === "Escape") {
                setTextEdit(null);
              } else if (
                event.key === "Enter" &&
                !event.shiftKey &&
                !event.nativeEvent.isComposing
              ) {
                event.preventDefault();
                commitText();
              }
            }}
          />
          <span>Enter 确认 · Shift+Enter 换行</span>
        </div>
      )}
      <div
        className="canvas-viewport-hint"
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-testid="tool-hint"
      >
        {textEdit
          ? "输入文字 · Esc 取消 · 回车确定 · Shift+回车换行"
          : props.pendingAssetId
            ? "点击视图放置道具，也可从图形库拖入 · Esc 取消"
            : props.tool === "path"
              ? drawingStarted
                ? "继续点击添加拐点 · 撤销回退拐点 · Esc 取消 · 回车或切换工具确定"
                : "点击视图设置起点，再点击添加路线拐点"
              : props.tool === "wall"
                ? drawingStarted
                  ? "拖动调整墙线 · Esc 取消 · 松开完成"
                  : "在视图中按住并拖动，绘制墙线"
                : props.tool === "measure"
                  ? drawingStarted
                    ? "拖动测量距离 · Esc 取消 · 松开完成"
                    : "在视图中按住并拖动，测量距离"
                  : props.tool === "text"
                    ? "点击视图选择位置，输入文字"
                    : props.tool === "pan"
                      ? "按住并拖动视图 · 滚轮缩放"
                      : "点击选择图形 · 拖动移动 · Shift 多选"}
      </div>
    </div>
  );
}
