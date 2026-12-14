import { useScenePreferences } from "./use-scene-preferences";
import { BackgroundTray, type BackgroundCandidate } from "./components/BackgroundTray";
import { switchSceneView, createBackgroundView, isSceneBackground } from "./core/backgrounds";
import { paperBounds } from "./core/paper";
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  Aperture,
  ArrowDownToLine,
  ArrowUpFromLine,
  Check,
  CheckCheck,
  ChevronDown,
  Copy,
  Grid2X2,
  LayoutTemplate,
  Magnet,
  Hand,
  HelpCircle,
  ImagePlus,
  Layers,
  Maximize,
  Minus,
  MousePointer2,
  Plus,
  Redo2,
  Route,
  Ruler,
  Save,
  ScanLine,
  Settings2,
  Type,
  Undo2,
  X,
} from "lucide-react";
import { AssetLibrary } from "./components/AssetLibrary";
import { LayerList } from "./components/LayerList";
import { PropertyInspector } from "./components/PropertyInspector";
import { CanvasViewport } from "./editor/CanvasViewport";
import { zoomAt, translateElement } from "./editor/geometry";
import { createSceneEditor } from "./core/editor";
import { createAgentApi } from "./core/agent";
import { createElement, LIMITS } from "./core/commands";
import { loadDocument, saveDocument } from "./core/persistence";
import {
  downloadFile,
  exportPng,
  exportSvg,
  safeFilename,
} from "./core/exports";
import { createCafeTemplate, TEMPLATES } from "./core/templates";
import { ASSETS, ASSET_MAP } from "./assets/catalog";
import type {
  CanvasDrawingControls,
  DocumentPatch,
  ElementPatch,
  EditorCommand,
  Point,
  SceneDocument,
  SceneEditor,
  Tool,
  Viewport,
} from "./core/types";
import "./styles.css";

const Library = memo(AssetLibrary),
  Inspector = memo(PropertyInspector),
  LayerPanel = memo(LayerList);
export type ScenePlanAppProps = {
  backgroundImages?: ReadonlyMap<string, string>;
  backgroundCandidates?: BackgroundCandidate[];
  onBackgroundImage?: (source: string, key: string) => void;
  editor?: SceneEditor;
  localPersistence?: boolean;
  hostActions?: { save: () => void; close: () => void; saving: boolean; label: string };
  onReady?: (editor: SceneEditor) => void;
  onDocumentChange?: (document: SceneDocument) => void;
};
type SaveState = "loading" | "saving" | "saved" | "failed" | "local";
const TOOLS: {
  id: Tool;
  name: string;
  key: string;
  icon: typeof MousePointer2;
}[] = [
  { id: "select", name: "选择", key: "V", icon: MousePointer2 },
  { id: "pan", name: "移动图纸", key: "H", icon: Hand },
  { id: "wall", name: "画墙线", key: "W", icon: ScanLine },
  { id: "path", name: "走位路线", key: "P", icon: Route },
  { id: "text", name: "文字", key: "T", icon: Type },
  { id: "measure", name: "量尺", key: "M", icon: Ruler },
];

export function ScenePlanApp({
  backgroundImages,
  backgroundCandidates = [],
  onBackgroundImage,
  editor: provided,
  localPersistence = true,
  onReady,
  onDocumentChange,
  hostActions,
}: ScenePlanAppProps) {
  const [fallbackEditor] = useState(
    () => provided ?? createSceneEditor(createCafeTemplate()),
  );
  const editor = provided ?? fallbackEditor;
  const { coneOpacity, rememberConeOpacity, preferenceError } = useScenePreferences();
  const rootRef = useRef<HTMLDivElement>(null);
  const [backgroundBusy, setBackgroundBusy] = useState(false);
  const backgroundBusyRef = useRef(false);
  const backgroundBusyChanged = (busy: boolean) => { backgroundBusyRef.current = busy; setBackgroundBusy(busy); };
  const hostActionsRef = useRef(hostActions);
  hostActionsRef.current = hostActions;
  const snapshot = useSyncExternalStore(
      editor.subscribe,
      editor.getSnapshot,
      editor.getSnapshot,
    ),
    doc = snapshot.document;
  const editableElements = useMemo(() => doc.elements.filter(e => !isSceneBackground(doc, e)), [doc.elements, doc.activeViewId]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]),
    [tool, setTool] = useState<Tool>("select"),
    [pendingAssetId, setPendingAssetId] = useState<string | null>(null);
  const [paperPreview, setPaperPreview] = useState<DocumentPatch>();
  const [elementPreview, setElementPreview] = useState<ElementPatch>();
  const previewDocument = useMemo(() => {
    if (!paperPreview && !elementPreview) return doc;
    const ids = new Set(selectedIds);
    return { ...doc, ...paperPreview, elements: elementPreview ? doc.elements.map(e => ids.has(e.id) && !e.locked ? { ...e, ...elementPreview } : e) : doc.elements };
  }, [doc, paperPreview, elementPreview, selectedIds]);
  useEffect(() => setElementPreview(undefined), [doc, selectedIds]);
  useEffect(() => setPaperPreview(undefined), [doc]);
  const [viewport, setViewport] = useState<Viewport>({
      x: 0,
      y: 0,
      scale: 0.5,
    }),
    [grid, setGrid] = useState(true),
    [snap, setSnap] = useState(true),
    [labels, setLabels] = useState(true);
  const [tab, setTab] = useState<"assets" | "layers">("assets"),
    [dialog, setDialog] = useState<"templates" | "help" | null>(null),
    [exportMenu, setExportMenu] = useState(false),
    [viewMenu, setViewMenu] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>(
      localPersistence ? "loading" : "local",
    ),
    [hydrated, setHydrated] = useState(!localPersistence),
    [toast, setToast] = useState(""),
    [exporting, setExporting] = useState(false);
  const [rename, setRename] = useState(false),
    [titleDraft, setTitleDraft] = useState(doc.title);
  const cursorRef = useRef<HTMLSpanElement>(null);
  const drawingRef = useRef<CanvasDrawingControls>(null);
  const [draftHistory, setDraftHistory] = useState({ active: false, canUndo: false, canRedo: false });
  const showCursor = useCallback((point: Point | null) => {
    if (cursorRef.current)
      cursorRef.current.textContent = point
        ? `${(point.x / 100).toFixed(2)}, ${(point.y / 100).toFixed(2)} m`
        : "";
  }, []);
  const fileRef = useRef<HTMLInputElement>(null),
    imageRef = useRef<HTMLInputElement>(null),
    stageRef = useRef<HTMLDivElement>(null),
    toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const selection = useMemo(
    () => doc.elements.filter((e) => selectedIds.includes(e.id)),
    [doc.elements, selectedIds],
  );
  const notify = useCallback((message: string) => {
    setToast(message);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(""), 3200);
  }, []);
  const commit = useCallback(
    (commands: EditorCommand[], label: string, expectedRevision?: number) => {
      const result = editor.execute(commands, label, expectedRevision);
      if (!result.ok) {
        notify(result.error);
        return;
      }
      const added = commands.flatMap((c) =>
        c.type === "add" ? c.elements.map((e) => e.id) : [],
      );
      if (added.length) setSelectedIds(added);
    },
    [editor, notify],
  );
  const chooseAsset = useCallback((assetId: string) => {
    drawingRef.current?.finish();
    setPendingAssetId((current) => (current === assetId ? null : assetId));
    setTool("select");
  }, []);
  const chooseTool = useCallback((next: Tool) => {
    drawingRef.current?.finish();
    setTool(next);
    setPendingAssetId(null);
  }, []);
  const placeAsset = useCallback(
    (assetId: string, point: Point) => {
      drawingRef.current?.finish();
      const asset = ASSET_MAP.get(assetId);
      if (!asset) return;
      const current = editor.getSnapshot().document,
        number =
          current.elements.filter((e) => e.assetId === assetId).length + 1;
      const camera = asset.camera,
        actor = asset.category === "people";
      const name = camera
        ? `摄影机 ${String.fromCharCode(64 + Math.min(number, 26))}`
        : actor
          ? `人物 ${number}`
          : asset.name;
      const e = createElement(assetId, point, {
        name,
        label: name,
        ...(camera ? { showCone: true, coneOpacity, coneAngle: 45, coneLength: 280 } : {}),
        ...(actor ? { fill: "#bdd2c2", stroke: "#477366" } : {}),
      });
      commit([{ type: "add", elements: [e] }], "添加图形");
      setPendingAssetId(null);
      setTool("select");
    },
    [editor, commit, coneOpacity],
  );
  const remove = useCallback(() => {
    if (!selectedIds.length) return;
    commit([{ type: "remove", ids: selectedIds }], "删除图形");
  }, [selectedIds, commit]);
  const duplicate = useCallback(() => {
    const items = editor
      .getSnapshot()
      .document.elements.filter((e) => selectedIds.includes(e.id));
    if (!items.length) return;
    const elements = items.map((e) => ({
      ...translateElement(e, 25, 25),
      id: crypto.randomUUID(),
      name: e.name + " 副本",
      locked: false,
    }));
    commit([{ type: "add", elements }], "复制图形");
    notify(`已复制 ${elements.length} 个图形`);
  }, [selectedIds, editor, commit, notify]);
  const undo = useCallback(() => {
    if (drawingRef.current?.undo()) return;
    const r = editor.undo();
    if (!r.ok) notify(r.error);
  }, [editor, notify]);
  const redo = useCallback(() => {
    if (drawingRef.current?.redo()) return;
    const r = editor.redo();
    if (!r.ok) notify(r.error);
  }, [editor, notify]);
  const fit = useCallback(() => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) return;
    const current = paperBounds(editor.getSnapshot().document);
    const scale = Math.max(
      0.1,
      Math.min(
        2,
        Math.min(
          (rect.width - 72) / current.width,
          (rect.height - 72) / current.height,
        ),
      ),
    );
    setViewport({
      x: (rect.width - current.width * scale) / 2 - current.x * scale,
      y: (rect.height - current.height * scale) / 2 - current.y * scale,
      scale,
    });
  }, [editor]);
  const zoom = useCallback((factor: number) => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (rect)
      setViewport((v) =>
        zoomAt(v, { x: rect.width / 2, y: rect.height / 2 }, v.scale * factor),
      );
  }, []);

  useEffect(() => {
    if (localPersistence && !hydrated) return;
    onReady?.(editor);
  }, [editor, onReady, localPersistence, hydrated]);
  useEffect(() => {
    let active = true;
    const revision = editor.getSnapshot().document.revision;
    if (!localPersistence) {
      setHydrated(true);
      return;
    }
    loadDocument()
      .then((saved) => {
        if (!active) return;
        if (saved && editor.getSnapshot().document.revision !== revision) {
          setSaveState("failed");
          notify(
            "读取期间场景已变化，自动保存已暂停。请导出当前图纸后刷新，恢复原有草稿。",
          );
          return;
        }
        if (saved) {
          const r = editor.replace(saved, "恢复本机场景");
          if (!r.ok) throw new Error(r.error);
          setSelectedIds([]);
          requestAnimationFrame(fit);
        }
        setHydrated(true);
        setSaveState("saved");
      })
      .catch((e) => {
        if (active) {
          setSaveState("failed");
          notify(`本机草稿读取失败：${e.message}。请先导出文件保留修改。`);
        }
      });
    return () => {
      active = false;
    };
  }, [editor, localPersistence, notify, fit]);
  useEffect(() => {
    if (localPersistence && !hydrated) return;
    onDocumentChange?.(doc);
    if (!localPersistence || !hydrated) return;
    setSaveState("saving");
    let active = true;
    const timer = setTimeout(() => {
      saveDocument(doc)
        .then(() => {
          if (active) setSaveState("saved");
        })
        .catch((e) => {
          if (active) {
            setSaveState("failed");
            notify(`自动保存失败：${e.message}。可通过导出保留场景。`);
          }
        });
    }, 550);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [doc, hydrated, localPersistence, notify, onDocumentChange]);
  useEffect(() => {
    setSelectedIds((ids) =>
      ids.filter((id) => doc.elements.some((e) => e.id === id)),
    );
  }, [doc.elements]);
  useEffect(
    () => () => {
      if (toastTimer.current) clearTimeout(toastTimer.current);
    },
    [],
  );
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        saveState === "loading" ||
        !(event.target instanceof Node) ||
        rootRef.current?.closest("[inert]") ||
        (!rootRef.current?.contains(event.target) && !(event.key === "Escape" && hostActionsRef.current && (event.target === document.body || event.target === rootRef.current?.closest("[data-scene-plan-editor]"))))
      )
        return;
      if (
        (event.target as HTMLElement)?.closest(
          "input,textarea,select,[contenteditable=true]",
        )
      )
        return;
      const cmd = event.ctrlKey || event.metaKey,
        key = event.key.toLowerCase();
      if (cmd && key === "z") {
        event.preventDefault();
        event.shiftKey ? redo() : undo();
        return;
      }
      if (cmd && key === "y") {
        event.preventDefault();
        redo();
        return;
      }
      if (cmd && key === "d") {
        event.preventDefault();
        duplicate();
        return;
      }
      if (cmd && key === "a") {
        event.preventDefault();
        setSelectedIds(
          editor
            .getSnapshot()
            .document.elements.filter((e) => e.visible && !e.locked)
            .map((e) => e.id),
        );
        return;
      }
      if (cmd && key === "s") {
        drawingRef.current?.finish();
        if (hostActionsRef.current) { event.preventDefault(); if (!backgroundBusyRef.current) hostActionsRef.current.save(); return; }
        event.preventDefault();
        const current = editor.getSnapshot().document;
        downloadFile(
          new Blob([JSON.stringify(current, null, 2)], {
            type: "application/json",
          }),
          safeFilename(current.title) + ".scene.json",
        );
        notify("场景文件已导出");
        return;
      }
      if (event.key === "Delete" || event.key === "Backspace") {
        event.preventDefault();
        remove();
        return;
      }
      if (event.key === "Escape") {
        if (hostActionsRef.current && !pendingAssetId && !dialog && !exportMenu && !viewMenu) {
          event.preventDefault();
          hostActionsRef.current.close();
          return;
        }
        setPendingAssetId(null);
        setDialog(null);
        setExportMenu(false);
        setViewMenu(false);
        if (tool !== "path") setSelectedIds([]);
        return;
      }
      if (event.key === "0") {
        event.preventDefault();
        fit();
        return;
      }
      const t = TOOLS.find((t) => t.key.toLowerCase() === key);
      if (t && !cmd && !event.altKey) {
        event.preventDefault();
        chooseTool(t.id);
        return;
      }
      if (event.key.startsWith("Arrow") && selectedIds.length) {
        event.preventDefault();
        const distance = event.shiftKey ? 10 : 1,
          dx =
            event.key === "ArrowLeft"
              ? -distance
              : event.key === "ArrowRight"
                ? distance
                : 0,
          dy =
            event.key === "ArrowUp"
              ? -distance
              : event.key === "ArrowDown"
                ? distance
                : 0;
        const current = editor
          .getSnapshot()
          .document.elements.filter(
            (e) => selectedIds.includes(e.id) && !e.locked,
          );
        commit(
          [
            {
              type: "updateMany",
              updates: current.map((e) => {
                const moved = translateElement(e, dx, dy);
                return {
                  id: e.id,
                  patch: {
                    x: moved.x,
                    y: moved.y,
                    ...(moved.points ? { points: moved.points } : {}),
                  },
                };
              }),
            },
          ],
          "微调位置",
        );
      }
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, [
    chooseTool,
    commit,
    duplicate,
    editor,
    fit,
    notify,
    redo,
    remove,
    selectedIds,
    tool,
    undo,
    saveState,
    pendingAssetId,
    dialog,
    exportMenu,
    viewMenu,
  ]);
  const switchTemplate = (index: number) => {
    drawingRef.current?.finish();
    const r = editor.replace(TEMPLATES[index].create(), "切换场景");
    if (!r.ok) {
      notify(r.error);
      return;
    }
    setSelectedIds([]);
    setDialog(null);
    setHydrated(true);
    setPendingAssetId(null);
    setTool("select");
    requestAnimationFrame(fit);
    notify("已打开场景，可撤销返回上一张图纸");
  };
  const importScene = async (file: File) => {
    try {
      if (file.size > LIMITS.sceneFileBytes)
        throw new Error("场景文件超过 64 MB");
      const imported = JSON.parse(await file.text());
      drawingRef.current?.finish();
      const result = editor.replace(imported, "导入场景");
      if (!result.ok) throw new Error(result.error);
      setSelectedIds([]);
      setPendingAssetId(null);
      setHydrated(true);
      requestAnimationFrame(fit);
      notify("场景已导入，可撤销恢复上一张图纸");
    } catch (e) {
      notify(`导入失败：${(e as Error).message}`);
    }
  };
  const importImage = async (file: File) => {
    if (backgroundBusyRef.current) return;
    backgroundBusyChanged(true);
    try {
      if (
        !["image/png", "image/jpeg", "image/webp"].includes(file.type) ||
        file.size > 12 * 1024 * 1024
      )
        throw new Error("请选择 12 MB 以内的 PNG、JPG 或 WebP 图片");
      const bitmap = await createImageBitmap(file),
        scale = Math.min(1, 2400 / Math.max(bitmap.width, bitmap.height)),
        c = document.createElement("canvas");
      c.width = Math.round(bitmap.width * scale);
      c.height = Math.round(bitmap.height * scale);
      c.getContext("2d")!.drawImage(bitmap, 0, 0, c.width, c.height);
      bitmap.close();
      drawingRef.current?.finish();
      const current = editor.getSnapshot().document;
      const id = "background:" + crypto.randomUUID();
      const result = editor.replace(switchSceneView(current, id, createBackgroundView(id, file.name, c.toDataURL("image/webp", 0.9), c.width, c.height)), "导入场地底图");
      if (!result.ok) throw new Error(result.error);
      backgroundChanged();
      notify("已使用底图，原场景已保留");
    } catch (e) {
      notify((e as Error).message);
    } finally { backgroundBusyChanged(false); }
  };
  const exportFile = async (kind: "png" | "svg" | "json") => {
    setExportMenu(false);
    setExporting(true);
    try {
      const current = editor.getSnapshot().document,
        name = safeFilename(current.title);
      if (kind === "png") downloadFile(await exportPng(current), name + ".png");
      else if (kind === "svg")
        downloadFile(
          new Blob([exportSvg(current)], {
            type: "image/svg+xml;charset=utf-8",
          }),
          name + ".svg",
        );
      else
        downloadFile(
          new Blob([JSON.stringify(current, null, 2)], {
            type: "application/json",
          }),
          name + ".scene.json",
        );
      notify(kind === "json" ? "已导出可继续编辑的场景文件" : "调度图已导出");
    } catch (e) {
      notify(`导出失败：${(e as Error).message}`);
    } finally {
      setExporting(false);
    }
  };
  const backgroundChanged = () => {
    setSelectedIds([]); setPendingAssetId(null); setTool("select");
    fit();
  };
  const removeBackground = () => {
    drawingRef.current?.finish();
    const result = editor.replace(switchSceneView(editor.getSnapshot().document, "original"), "移除底图");
    if (!result.ok) notify(result.error); else backgroundChanged();
  };
  const titleCommit = () => {
    setRename(false);
    if (titleDraft.trim() && titleDraft !== doc.title)
      commit(
        [{ type: "document", patch: { title: titleDraft.trim() } }],
        "修改场景名称",
      );
  };
  const activeAsset = pendingAssetId ? ASSET_MAP.get(pendingAssetId) : null,
    toolText = activeAsset
      ? `点击图纸放置「${activeAsset.name}」`
      : tool === "path"
        ? "点击添加转折点，双击或 Enter 完成路线"
        : tool === "wall"
          ? "按住拖动绘制墙线"
          : tool === "text"
            ? "点击图纸添加文字"
            : tool === "measure"
              ? "按住拖动测量距离"
              : "拖动图形调整位置 · 滚轮缩放 · 空格拖动图纸";

  return (
    <div className="scene-plan-app" data-testid="scene-plan-app" ref={rootRef}>
      {preferenceError && <div role="status" className="px-3 text-xs">{preferenceError}</div>}
      {saveState === "loading" && (
        <div className="load-cover" role="status" aria-label="读取本机场景">
          <span className="brand-mark">
            <Aperture size={21} />
          </span>
          <p>正在读取本机草稿</p>
        </div>
      )}
      <header className="app-header">
        <div className="app-brand">
          <span className="brand-mark">
            <Aperture size={21} strokeWidth={1.5} />
          </span>
          <span>
            场记<small>场面调度</small>
          </span>
        </div>
        <div className="header-separator" />
        <div className="document-heading">
          <span className="document-code">{doc.sceneCode}</span>
          {rename ? (
            <input
              autoFocus
              aria-label="修改场景名称"
              value={titleDraft}
              onChange={(e) => setTitleDraft(e.target.value)}
              onBlur={titleCommit}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
                if (e.key === "Escape") {
                  setRename(false);
                  setTitleDraft(doc.title);
                }
              }}
            />
          ) : (
            <button
              title="点击修改场景名称"
              onClick={() => {
                setTitleDraft(doc.title);
                setRename(true);
              }}
            >
              {doc.title}
              <ChevronDown size={12} />
            </button>
          )}
          <span className="document-subtitle">二维调度图</span>
        </div>
        <div className="header-actions">
          <span className={`save-indicator ${saveState}`}>
            <i />
            {saveState === "loading"
              ? "读取草稿"
              : saveState === "saving"
                ? "保存中"
                : saveState === "failed"
                  ? "保存未完成"
                  : saveState === "local"
                    ? hostActions ? "编辑草稿" : "独立编辑"
                    : "已保存到本机"}
          </span>
          <button
            className="header-button"
            onClick={() => fileRef.current?.click()}
          >
            <ArrowUpFromLine size={15} />
            <span>导入</span>
          </button>
          {hostActions ? <><button className="export-button" disabled={hostActions.saving || backgroundBusy} onClick={() => { drawingRef.current?.finish(); hostActions.save(); }}>{hostActions.saving ? "保存中…" : hostActions.label}</button><button className="header-button" onClick={() => { drawingRef.current?.finish(); hostActions.close(); }}>关闭</button></> : <div className="menu-anchor">
            <button
              className="export-button"
              disabled={exporting}
              aria-expanded={exportMenu}
              onClick={() => {
                setExportMenu(!exportMenu);
                setViewMenu(false);
              }}
            >
              <ArrowDownToLine size={15} />
              {exporting ? "保存中" : "保存到画布"}
              <ChevronDown size={12} />
            </button>
            {exportMenu && (
              <div className="popover-menu export-menu">
                <button onClick={() => exportFile("png")}>
                  PNG 图片<small>高清调度图</small>
                </button>
                <button onClick={() => exportFile("svg")}>
                  SVG 矢量图<small>放大依然清晰</small>
                </button>
                <button onClick={() => exportFile("json")}>
                  场景文件<small>保留全部可编辑内容</small>
                </button>
              </div>
            )}
          </div>}
          <button
            className="help-button"
            title="使用帮助"
            aria-label="使用帮助"
            onClick={() => setDialog("help")}
          >
            <HelpCircle size={17} />
          </button>
        </div>
      </header>
      <div className="editor-layout">
        <aside className="library-panel">
          <div className="library-tabs">
            <button
              className={tab === "assets" ? "active" : ""}
              onClick={() => setTab("assets")}
            >
              图形库<span>{ASSETS.length}</span>
            </button>
            <button
              className={tab === "layers" ? "active" : ""}
              onClick={() => setTab("layers")}
            >
              图层<span>{editableElements.length}</span>
            </button>
          </div>
          {tab === "assets" ? (
            <Library pendingAssetId={pendingAssetId} onPick={chooseAsset} />
          ) : (
            <LayerPanel
              elements={editableElements}
              selectedIds={selectedIds}
              onSelect={setSelectedIds}
              onCommit={commit}
            />
          )}
          <button
            className="background-button"
            onClick={() => imageRef.current?.click()}
          >
            <ImagePlus size={15} />
            <span>导入场地底图</span>
            <Plus size={13} />
          </button>
        </aside>
        <main className="workspace">
          <div className="workspace-bar">
            <div className="history-controls">
              <button
                title="撤销 Ctrl+Z"
                aria-label="撤销"
                disabled={draftHistory.active ? !draftHistory.canUndo : !snapshot.canUndo}
                onClick={undo}
              >
                <Undo2 size={16} />
              </button>
              <button
                title="重做 Ctrl+Shift+Z"
                aria-label="重做"
                disabled={draftHistory.active ? !draftHistory.canRedo : !snapshot.canRedo}
                onClick={redo}
              >
                <Redo2 size={16} />
              </button>
              <span className="toolbar-divider" />
              <button
                title="复制 Ctrl+D"
                aria-label="复制选中图形"
                disabled={!selection.length}
                onClick={duplicate}
              >
                <Copy size={15} />
              </button>
            </div>
            <span className="workspace-caption">
              俯瞰视图<span>静态调度</span>
            </span>
            <div className="view-controls">
              <button onClick={() => setDialog("templates")} title="选择场景模板"><LayoutTemplate size={16} /><span>场景</span></button>
              <button
                className={grid ? "enabled" : ""}
                title="切换网格"
                aria-label="切换网格"
                onClick={() => setGrid(!grid)}
              >
                <Grid2X2 size={15} />
                <span>网格</span>
              </button>
              <button
                className={snap ? "enabled" : ""}
                title="切换网格吸附"
                aria-label="切换网格吸附"
                onClick={() => setSnap(!snap)}
              >
                <Magnet size={16} />
                <span>吸附</span>
              </button>
              <div className="menu-anchor">
                <button
                  title="显示设置"
                  aria-label="显示设置"
                  onClick={() => {
                    setViewMenu(!viewMenu);
                    setExportMenu(false);
                  }}
                >
                  <Settings2 size={15} />
                  <span>显示设置</span>
                </button>
                {viewMenu && (
                  <div className="popover-menu view-menu">
                    <label>
                      <input
                        type="checkbox"
                        checked={grid}
                        onChange={(e) => setGrid(e.target.checked)}
                      />
                      显示网格
                    </label>
                    <label>
                      <input
                        type="checkbox"
                        checked={snap}
                        onChange={(e) => setSnap(e.target.checked)}
                      />
                      吸附网格
                    </label>
                    <label>
                      <input
                        type="checkbox"
                        checked={labels}
                        onChange={(e) => setLabels(e.target.checked)}
                      />
                      显示图形标注
                    </label>
                  </div>
                )}
              </div>
            </div>
          </div>
          <div ref={stageRef} className="stage">
            <BackgroundTray disabled={backgroundBusy} onBusyChange={backgroundBusyChanged} images={backgroundImages} candidates={backgroundCandidates} document={doc} editor={editor} onBeforeSwitch={() => drawingRef.current?.finish()} onSwitch={backgroundChanged} onImage={onBackgroundImage} />
            <CanvasViewport
              interactionRef={drawingRef}
              onDraftHistory={setDraftHistory}
              document={previewDocument}
              selectedIds={selectedIds}
              tool={tool}
              viewport={viewport}
              grid={grid}
              snap={snap}
              showLabels={labels}
              pendingAssetId={pendingAssetId}
              onCommit={commit}
              onSelect={setSelectedIds}
              onViewport={setViewport}
              onPlaceAsset={placeAsset}
              onCursor={showCursor}
            />
            <div className="tool-dock">
              {TOOLS.map(({ id, name, key, icon: Icon }) => (
                <button
                  key={id}
                  className={tool === id && !pendingAssetId ? "active" : ""}
                  title={`${name} (${key})`}
                  aria-label={name}
                  onClick={() => chooseTool(id)}
                >
                  <Icon size={18} strokeWidth={1.6} />
                  <span>{name}</span>
                  <kbd>{key}</kbd>
                </button>
              ))}
            </div>
            <div className="zoom-controls">
              <button
                title="缩小"
                aria-label="缩小"
                onClick={() => zoom(1 / 1.2)}
              >
                <Minus size={14} />
              </button>
              <button className="zoom-value" title="适应图纸" onClick={fit}>
                {Math.round(viewport.scale * 100)}%
              </button>
              <button title="放大" aria-label="放大" onClick={() => zoom(1.2)}>
                <Plus size={14} />
              </button>
              <span />
              <button title="适应图纸 (0)" aria-label="适应图纸" onClick={fit}>
                <Maximize size={14} />
              </button>
            </div>
            {toast && (
              <div role="status" className="toast-message">
                <Check size={14} />
                {toast}
              </div>
            )}
          </div>
          <footer className="status-bar">
            <span className={pendingAssetId ? "placement-hint" : ""}>
              {toolText}
            </span>
            <div>
              <span>
                {selectedIds.length
                  ? `已选 ${selectedIds.length} 项`
                  : `${editableElements.length} 个图形`}
              </span>
              <span className="cursor-coordinate" ref={cursorRef} />
              <span>
                {(paperBounds(doc).width / 100).toFixed(1)} × {(paperBounds(doc).height / 100).toFixed(1)}{" "}
                m
              </span>
            </div>
          </footer>
        </main>
        <Inspector
          onRemoveBackground={doc.activeViewId && doc.activeViewId !== "original" ? removeBackground : undefined}
          onConeOpacityChange={rememberConeOpacity}
          onElementPreview={setElementPreview}
          document={doc}
          onPaperPreview={setPaperPreview}
          selection={selection}
          onCommit={commit}
          onDuplicate={duplicate}
          onDelete={remove}
        />
      </div>
      <input
        ref={fileRef}
        className="file-input"
        type="file"
        accept=".json,.scene.json"
        aria-label="导入场景文件"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void importScene(f);
          e.target.value = "";
        }}
      />
      <input
        ref={imageRef}
        className="file-input"
        type="file"
        accept="image/png,image/jpeg,image/webp"
        aria-label="导入场地底图文件"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void importImage(f);
          e.target.value = "";
        }}
      />
      {dialog && (
        <div
          className="modal-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) setDialog(null);
          }}
        >
          <section
            className="dialog"
            role="dialog"
            aria-modal="true"
            aria-label={dialog === "templates" ? "选择场景" : "使用帮助"}
          >
            <button
              className="dialog-close"
              aria-label="关闭弹窗"
              onClick={() => setDialog(null)}
            >
              <X size={18} />
            </button>
            {dialog === "templates" ? (
              <>
                <span className="dialog-eyebrow">一个场景，一张清楚的图</span>
                <h2>从这里开始</h2>
                <p>使用一个常见布局，或从空白图纸开始。</p>
                <div className="template-grid">
                  {TEMPLATES.map((t, i) => (
                    <button key={t.id} onClick={() => switchTemplate(i)}>
                      <div className={`template-miniature template-${t.id}`}>
                        <div className="mini-room">
                          {i !== 3 && (
                            <>
                              <i className="mini-table" />
                              <i className="mini-actor a" />
                              <i className="mini-actor b" />
                              <i className="mini-camera" />
                            </>
                          )}
                        </div>
                        {i === 3 && <Plus size={24} />}
                      </div>
                      <strong>{t.name}</strong>
                      <span>{t.detail}</span>
                    </button>
                  ))}
                </div>
                <p className="dialog-note">
                  {hostActions ? "切换后，可用撤销返回当前场景。保存后会更新画布中的调度图。" : "切换后，可用撤销返回当前场景。重要作品建议导出场景文件。"}
                </p>
              </>
            ) : (
              <>
                <span className="dialog-eyebrow">场记 / 使用指南</span>
                <h2>把场面讲清楚</h2>
                <p>从左边选择图形，点击图纸放置，或直接拖入。</p>
                <div className="help-steps">
                  <div>
                    <span>01</span>
                    <p>
                      <strong>摆人物与机位</strong>
                      拖动调整位置，转动上方手柄改变朝向。
                    </p>
                  </div>
                  <div>
                    <span>02</span>
                    <p>
                      <strong>画墙与走位</strong>
                      墙线按住拖动；路线逐点点击，双击结束。
                    </p>
                  </div>
                  <div>
                    <span>03</span>
                    <p>
                      <strong>标注并导出</strong>
                      在右边修改名字和备注，导出图片或场景文件。
                    </p>
                  </div>
                </div>
                <div className="shortcut-grid">
                  <span>
                    撤销 / 重做<kbd>Ctrl Z / Shift Z</kbd>
                  </span>
                  <span>
                    复制<kbd>Ctrl D</kbd>
                  </span>
                  <span>
                    多选<kbd>Shift 点击</kbd>
                  </span>
                  <span>
                    移动图纸<kbd>空格 + 拖动</kbd>
                  </span>
                  <span>
                    适应图纸<kbd>0</kbd>
                  </span>
                  <span>
                    微调位置<kbd>方向键</kbd>
                  </span>
                </div>
              </>
            )}
          </section>
        </div>
      )}
    </div>
  );
}

export function createStandaloneApi(editor: SceneEditor) {
  return Object.freeze({
    ...createAgentApi(editor),
    exportSvg: () => exportSvg(editor.getSnapshot().document),
    exportPng: () => exportPng(editor.getSnapshot().document),
  });
}
