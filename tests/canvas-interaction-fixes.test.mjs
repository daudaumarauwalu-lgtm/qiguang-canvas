import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const esbuild = require(path.resolve("plugins/canvas/registry/node_modules/esbuild"));

async function bundleUiModule(entryRelativePath) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qg-interaction-fix-"));
    const stubReactFile = path.join(tmpDir, "stub-react.cjs");
    const stubUiFile = path.join(tmpDir, "stub-ui.cjs");
    fs.writeFileSync(
        stubReactFile,
        `const noop = () => {};
        const createContext = () => ({ Provider: () => null, Consumer: () => null });
        const exportsObj = {
            createContext,
            forwardRef: (fn) => fn,
            memo: (fn) => fn,
            useCallback: (fn) => fn,
            useMemo: (fn) => fn(),
            useState: (v) => [typeof v === "function" ? v() : v, noop],
            useRef: (v) => ({ current: v }),
            useContext: () => null,
            useEffect: noop,
            useLayoutEffect: noop,
            useSyncExternalStore: () => null,
            createPortal: (node) => node,
            Fragment: () => null,
            jsx: () => null,
            jsxs: () => null,
            jsxDEV: () => null,
        };
        exportsObj.default = exportsObj;
        module.exports = exportsObj;`,
        "utf8",
    );
    fs.writeFileSync(
        stubUiFile,
        `const makeProxy = () => {
            const target = function () { return makeProxy(); };
            return new Proxy(target, {
                get: (_target, prop) => {
                    if (prop === "__esModule") return false;
                    if (prop === "default") return makeProxy();
                    if (prop === "initReactI18next") return { type: "3rdParty", init: () => {} };
                    if (prop === "type") return "3rdParty";
                    if (prop === "init" || prop === "use") return () => makeProxy();
                    if (prop === "createPortal") return (node) => node;
                    return makeProxy();
                },
                apply: () => makeProxy(),
            });
        };
        module.exports = makeProxy();`,
        "utf8",
    );
    const outFile = path.join(tmpDir, "bundle.cjs");
    await esbuild.build({
        entryPoints: [path.resolve(entryRelativePath)],
        outfile: outFile,
        bundle: true,
        format: "cjs",
        platform: "node",
        loader: { ".css": "empty" },
        alias: {
            "@": path.resolve("web/src"),
            react: stubReactFile,
            "react/jsx-runtime": stubReactFile,
            "react-dom": stubReactFile,
            "lucide-react": stubUiFile,
            antd: stubUiFile,
            "react-i18next": stubUiFile,
            i18next: stubUiFile,
            zustand: path.resolve("web/node_modules/zustand"),
        },
    });
    const prevLocalStorage = global.localStorage;
    if (typeof global.localStorage === "undefined") {
        global.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {} };
    }
    let loaded;
    try {
        loaded = require(outFile);
    } finally {
        if (prevLocalStorage === undefined) delete global.localStorage;
        else global.localStorage = prevLocalStorage;
    }
    return {
        mod: loaded,
        cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }),
    };
}

test("回归 A1：画布三层世界坐标 SVG 不再使用 1x1 像素画纸，且 Electron 主进程锁定页面缩放为 1.0", () => {
    const projectSrc = fs.readFileSync(path.resolve("web/src/pages/canvas/project.tsx"), "utf8");
    const mainSrc = fs.readFileSync(path.resolve("electron/main.cjs"), "utf8");

    assert.equal(projectSrc.includes("h-px w-px"), false, "project.tsx 不应再残留 1x1 SVG 的 h-px w-px");
    assert.match(projectSrc, /<svg width=\{100\} height=\{100\} className="absolute left-0 top-0 overflow-visible" style=\{\{ pointerEvents: "none", zIndex: 0 \}\}>/);
    assert.match(projectSrc, /<svg width=\{100\} height=\{100\} className="pointer-events-none absolute left-0 top-0 overflow-visible" style=\{\{ zIndex: 55 \}\}>/);
    assert.match(projectSrc, /<svg width=\{100\} height=\{100\} aria-hidden="true" className="pointer-events-none absolute left-0 top-0 overflow-visible" style=\{\{ zIndex: 60 \}\}>/);

    assert.match(mainSrc, /zoomFactor:\s*1\.0/);
    assert.match(mainSrc, /setZoomFactor\(1\)/);
    assert.match(mainSrc, /setVisualZoomLevelLimits\(1,\s*1\)/);
});

test("回归 A2：抓手工具与 Space+拖动在节点/分组上方同样拖动画布，且不破坏 Ctrl+点击多选与输入框编辑", async () => {
    const bundle = await bundleUiModule("web/src/components/canvas/infinite-canvas.tsx");
    try {
        const { shouldStartCanvasPan } = bundle.mod;
        assert.equal(typeof shouldStartCanvasPan, "function");

        // 1. 中键在任意位置都允许拖动画布
        assert.equal(shouldStartCanvasPan({ button: 1, buttons: 4, tool: "select", isSpacePressed: false, ctrlKey: false, isBackgroundClick: false, isEditableTarget: true, isConnectionHandle: true }), true);
        // 2. 抓手模式下左键点在节点/分组/空白上都能拖动画布
        assert.equal(shouldStartCanvasPan({ button: 0, buttons: 1, tool: "pan", isSpacePressed: false, ctrlKey: false, isBackgroundClick: false, isEditableTarget: false, isConnectionHandle: false }), true);
        assert.equal(shouldStartCanvasPan({ button: 0, buttons: 1, tool: "pan", isSpacePressed: false, ctrlKey: false, isBackgroundClick: true, isEditableTarget: false, isConnectionHandle: false }), true);
        // 3. 选择模式下按住 Space 在节点/分组/空白上都能拖动画布
        assert.equal(shouldStartCanvasPan({ button: 0, buttons: 1, tool: "select", isSpacePressed: true, ctrlKey: false, isBackgroundClick: false, isEditableTarget: false, isConnectionHandle: false }), true);
        assert.equal(shouldStartCanvasPan({ button: 0, buttons: 1, tool: "select", isSpacePressed: true, ctrlKey: false, isBackgroundClick: true, isEditableTarget: false, isConnectionHandle: false }), true);
        // 4. 选择模式下 Ctrl+点击节点保留多选，不能变成拖画布；Ctrl+拖空白处仍拖画布
        assert.equal(shouldStartCanvasPan({ button: 0, buttons: 1, tool: "select", isSpacePressed: false, ctrlKey: true, isBackgroundClick: false, isEditableTarget: false, isConnectionHandle: false }), false);
        assert.equal(shouldStartCanvasPan({ button: 0, buttons: 1, tool: "select", isSpacePressed: false, ctrlKey: true, isBackgroundClick: true, isEditableTarget: false, isConnectionHandle: false }), true);
        // 5. 输入框/可编辑目标不触发拖画布
        assert.equal(shouldStartCanvasPan({ button: 0, buttons: 1, tool: "pan", isSpacePressed: false, ctrlKey: false, isBackgroundClick: false, isEditableTarget: true, isConnectionHandle: false }), false);
        // 6. 非显式抓手模式下，连线手柄保留给连线逻辑；显式抓手模式下也可拖画布
        assert.equal(shouldStartCanvasPan({ button: 0, buttons: 1, tool: "select", isSpacePressed: false, ctrlKey: false, isBackgroundClick: false, isEditableTarget: false, isConnectionHandle: true }), false);
        assert.equal(shouldStartCanvasPan({ button: 0, buttons: 1, tool: "pan", isSpacePressed: false, ctrlKey: false, isBackgroundClick: false, isEditableTarget: false, isConnectionHandle: true }), true);
    } finally {
        bundle.cleanup();
    }
});

test("回归 A3：Alt+拖动复制保留图片/视频/文字内容与分组子成员，并重映射 groupId 与换脸引用", async () => {
    const dragSrc = fs.readFileSync(path.resolve("web/src/pages/canvas/hooks/use-canvas-drag-and-selection.ts"), "utf8");
    assert.equal(dragSrc.includes("cloneCanvasNodeForClipboard"), false, "Alt+拖动不应再使用清空内容的模板复制函数");
    assert.match(dragSrc, /cloneCanvasNodeForUser\(/);
    assert.match(dragSrc, /preserveGroupId:\s*Boolean\(node\.metadata\?\.groupId && idMap\.has\(node\.metadata\.groupId\)\)/);
    assert.match(dragSrc, /imageSwapFaceSourceId:\s*idMap\.get\(rawSwapSource\)/);
    assert.equal(dragSrc.includes("!copyPending && node.type === CanvasNodeType.Group"), false, "Alt+拖动分组必须包含子成员");

    const bundle = await bundleUiModule("web/src/lib/canvas/canvas-node-copy.ts");
    try {
        const { cloneCanvasNodeForUser } = bundle.mod;
        const idMap = new Map([["grp-1", "grp-2"], ["img-1", "img-2"]]);
        const copiedGroup = cloneCanvasNodeForUser(
            { id: "grp-1", type: "group", title: "分组", position: { x: 0, y: 0 }, width: 400, height: 300, metadata: {} },
            "grp-2",
            { preserveGroupId: false, idMap },
        );
        const copiedImage = cloneCanvasNodeForUser(
            {
                id: "img-1",
                type: "image",
                title: "主图",
                position: { x: 20, y: 60 },
                width: 200,
                height: 150,
                metadata: { content: "qiguang://media/abc", storageKey: "abc", groupId: "grp-1", status: "success" },
            },
            "img-2",
            { preserveGroupId: true, idMap },
        );
        assert.equal(copiedGroup.id, "grp-2");
        assert.equal(copiedImage.metadata.content, "qiguang://media/abc");
        assert.equal(copiedImage.metadata.storageKey, "abc");
        assert.equal(copiedImage.metadata.groupId, "grp-2");
    } finally {
        bundle.cleanup();
    }
});

test("回归 A4：Ctrl+滚轮/捏合缩放不会劫持裁剪、标注、切图、大图预览弹窗及左侧边栏", async () => {
    const bundle = await bundleUiModule("web/src/components/canvas/use-canvas-wheel-zoom.ts");
    try {
        const { shouldIgnoreCanvasControlWheel } = bundle.mod;
        assert.equal(typeof shouldIgnoreCanvasControlWheel, "function");

        const origElement = global.Element;
        class FakeElement {
            constructor(matches) {
                this._matches = matches;
            }
            closest(selector) {
                return this._matches.some((token) => selector.includes(token)) ? this : null;
            }
        }
        global.Element = FakeElement;
        try {
            const canvasRect = { left: 300, right: 1300, top: 60, bottom: 860 };
            assert.equal(shouldIgnoreCanvasControlWheel(new FakeElement([".ant-modal-root"]), canvasRect, 600, 400), true);
            assert.equal(shouldIgnoreCanvasControlWheel(new FakeElement([".ant-modal"]), canvasRect, 600, 400), true);
            assert.equal(shouldIgnoreCanvasControlWheel(new FakeElement(['[aria-modal="true"]']), canvasRect, 600, 400), true);
            assert.equal(shouldIgnoreCanvasControlWheel(new FakeElement(["[data-canvas-side-panel]"]), canvasRect, 150, 400), true);
            assert.equal(shouldIgnoreCanvasControlWheel(new FakeElement(["[data-canvas-wheel-capture]"]), canvasRect, 600, 400), true);
            assert.equal(shouldIgnoreCanvasControlWheel(new FakeElement([]), canvasRect, 150, 400), true);
            assert.equal(shouldIgnoreCanvasControlWheel(new FakeElement([]), canvasRect, 600, 400), false);
            assert.equal(shouldIgnoreCanvasControlWheel(new FakeElement(["[data-canvas-node-prompt-panel]"]), canvasRect, 600, 400), false);
        } finally {
            global.Element = origElement;
        }
    } finally {
        bundle.cleanup();
    }
});

test("回归 A5：单节点悬浮工具栏限制在画布可视范围内，避免靠近边缘被裁切", async () => {
    const bundle = await bundleUiModule("web/src/components/canvas/canvas-node-hover-toolbar.tsx");
    try {
        const { getCanvasNodeHoverToolbarPosition } = bundle.mod;
        assert.equal(typeof getCanvasNodeHoverToolbarPosition, "function");

        // 正常居中位置不受影响
        assert.deepEqual(
            getCanvasNodeHoverToolbarPosition({ nodeCentre: 600, nodeTop: 300, scale: 1, toolbarWidth: 300, toolbarHeight: 48, viewportSize: { width: 1200, height: 800 } }),
            { left: 600, top: 260 },
        );
        // 靠左上角被钳制到安全边距内
        assert.deepEqual(
            getCanvasNodeHoverToolbarPosition({ nodeCentre: 20, nodeTop: 10, scale: 1, toolbarWidth: 300, toolbarHeight: 48, viewportSize: { width: 1200, height: 800 } }),
            { left: 162, top: 60 },
        );
        // 靠右下角被钳制到安全边距内
        assert.deepEqual(
            getCanvasNodeHoverToolbarPosition({ nodeCentre: 1190, nodeTop: 950, scale: 1, toolbarWidth: 300, toolbarHeight: 48, viewportSize: { width: 1200, height: 800 } }),
            { left: 1038, top: 788 },
        );
        // 极窄视口居中钳制
        assert.deepEqual(
            getCanvasNodeHoverToolbarPosition({ nodeCentre: 20, nodeTop: 10, scale: 1, toolbarWidth: 500, toolbarHeight: 48, viewportSize: { width: 200, height: 100 } }),
            { left: 100, top: 60 },
        );
    } finally {
        bundle.cleanup();
    }
});

test("回归 A6：Esc 真正取消拖动/框选，松开非左键不提交连线或拖动，多选单击收拢为单选", () => {
    const shortcutSrc = fs.readFileSync(path.resolve("web/src/pages/canvas/hooks/use-canvas-keyboard-shortcuts.ts"), "utf8");
    const dragSrc = fs.readFileSync(path.resolve("web/src/pages/canvas/hooks/use-canvas-drag-and-selection.ts"), "utf8");
    const projectSrc = fs.readFileSync(path.resolve("web/src/pages/canvas/project.tsx"), "utf8");

    assert.match(shortcutSrc, /if \(selectionBoxRef\.current\) \{ cancelCanvasSelection\(\); return; \}/);
    assert.match(shortcutSrc, /if \(dragRef\.current\.gesture\.phase !== "idle"\) \{ finishNodeDrag\(undefined, undefined, true, false\); return; \}/);
    assert.match(dragSrc, /const handleGlobalMouseUp = useCallback\(\s*\(event: MouseEvent\) => \{\s*if \(event\.button !== 0\) return;/);
    assert.match(dragSrc, /const handlePointerUp = \(event: PointerEvent\) => \{\s*if \(event\.pointerType === "mouse" && event\.button !== 0\) return;/);
    assert.match(dragSrc, /gestureResult\.intent === "activate-node"/);
    assert.match(projectSrc, /if \(connectingParamsRef\.current \|\| batchConnectingRef\.current \|\| dragRef\.current\.gesture\.phase !== "idle"\) \{\s*event\.preventDefault\(\);\s*return;\s*\}/);
    assert.match(projectSrc, /<CanvasNodeHoverToolbar[\s\S]*?viewportSize=\{size\}/);
});
