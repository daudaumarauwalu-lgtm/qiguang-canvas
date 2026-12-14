import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = dirname(fileURLToPath(import.meta.url));
const require = createRequire(new URL("../sdk/package.json", import.meta.url));
const { build } = require("esbuild");

let bundledModulePromise;
let componentScopeId = 0;
function bundlePanorama() {
    bundledModulePromise ||= build({
        entryPoints: [join(root, "src/index.tsx")],
        outfile: "panorama.js", bundle: true, write: false, metafile: true,
        format: "esm", platform: "browser", target: "es2020",
        jsx: "automatic", jsxImportSource: "@infinite-canvas/plugin-sdk",
        external: ["react", "react-dom"], minify: true,
    }).then(async (result) => ({
        result,
        module: await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}`),
    }));
    return bundledModulePromise;
}

function sameDependencies(left, right) {
    return Boolean(left && right && left.length === right.length && left.every((value, index) => Object.is(value, right[index])));
}

function createHookHarness(Component, initialProps, portalTarget = {}) {
    const hooks = [];
    let props = initialProps;
    let cursor = 0;
    let pendingEffects = [];
    let output;
    let effectRuns = 0;
    const Fragment = Symbol("fragment");
    const React = {
        Fragment,
        createElement(type, config) { return { type, props: config || {} }; },
        useState(initial) {
            const index = cursor++;
            hooks[index] ||= { value: typeof initial === "function" ? initial() : initial };
            return [hooks[index].value, (next) => { hooks[index].value = typeof next === "function" ? next(hooks[index].value) : next; }];
        },
        useRef(initial) {
            const index = cursor++;
            hooks[index] ||= { value: { current: initial } };
            return hooks[index].value;
        },
        useEffect(effect, dependencies) {
            const index = cursor++;
            const previous = hooks[index];
            pendingEffects.push({ index, effect, dependencies, changed: !previous || !sameDependencies(previous.dependencies, dependencies) });
        },
        useLayoutEffect(effect, dependencies) { return React.useEffect(effect, dependencies); },
        useCallback(callback, dependencies) {
            const index = cursor++;
            const previous = hooks[index];
            if (!previous || !sameDependencies(previous.dependencies, dependencies)) hooks[index] = { value: callback, dependencies };
            return hooks[index].value;
        },
        useMemo(factory, dependencies) {
            const index = cursor++;
            const previous = hooks[index];
            if (!previous || !sameDependencies(previous.dependencies, dependencies)) hooks[index] = { value: factory(), dependencies };
            return hooks[index].value;
        },
    };
    const runtime = {
        React,
        jsx: React.createElement,
        Fragment,
        createPortal: (children, container) => ({ portal: true, children, container }),
        version: "test",
        emit() {}, on() { return () => {}; }, injectCSS() { return () => {}; },
    };
    const selectRuntime = () => { globalThis.InfiniteCanvasRuntime = runtime; };
    return {
        render(nextProps = props) {
            selectRuntime();
            props = nextProps;
            cursor = 0;
            pendingEffects = [];
            output = Component(props);
            return output;
        },
        commit() {
            selectRuntime();
            for (const pending of pendingEffects) {
                if (!pending.changed) continue;
                hooks[pending.index]?.cleanup?.();
                effectRuns += 1;
                hooks[pending.index] = { dependencies: pending.dependencies, cleanup: pending.effect() };
            }
            pendingEffects = [];
        },
        unmount() { selectRuntime(); for (const hook of hooks) hook?.cleanup?.(); },
        get effectRuns() { return effectRuns; },
        portalTarget,
    };
}

function findTree(node, predicate, found = []) {
    if (Array.isArray(node)) {
        node.forEach((child) => findTree(child, predicate, found));
        return found;
    }
    if (!node || typeof node !== "object") return found;
    if (predicate(node)) found.push(node);
    if (node.portal) findTree(node.children, predicate, found);
    else findTree(node.props?.children, predicate, found);
    return found;
}

function panoramaScope(id, projectId = "project-a", accountId = "account-a") {
    const controller = new AbortController();
    return { controller, scope: { id, projectId, accountId, signal: controller.signal } };
}

function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((onResolve, onReject) => {
        resolve = onResolve;
        reject = onReject;
    });
    return { promise, resolve, reject };
}

function captureOptions(scope, overrides = {}) {
    let node = 0;
    return {
        pageScope: scope,
        nodeId: "panorama-test",
        sourceIdentity: "image:panorama-source",
        settings: { baseView: { longitude: 25, latitude: -7, fov: 61 }, captureRatio: "4:3", verticalFraction: 0.75 },
        capture: async () => new Blob(["capture"], { type: "image/png" }),
        addImageNode: async () => ({ id: `image-node-${++node}`, storageKey: `image:capture-${node}` }),
        ...overrides,
    };
}

test("panorama bundle loads as a host plugin without remote runtime imports", async () => {
    const { result, module } = await bundlePanorama();
    const imports = Object.values(result.metafile.outputs).flatMap((output) => output.imports);
    assert.deepEqual(imports, [], "the shipped viewer must not fetch JavaScript from a CDN");
    const plugin = module.default;
    assert.equal(plugin.id, "panorama");
    assert.equal(plugin.version, "1.3.0");
    assert.equal(plugin.nodes.length, 1);
    assert.equal(plugin.nodes[0].useBuiltinPanel.mode, "image");
    assert.equal(plugin.nodes[0].useBuiltinPanel.writeBackToSelf, true);
    assert.equal(typeof plugin.nodes[0].onDoubleClick, "function", "the panorama node opens the immersive viewer on double click");
    assert(plugin.nodes[0].toolbar({ node: { id: "panorama-test", metadata: { content: "image:test" } } }).some((item) => item.id === "panorama-preview"), "the toolbar exposes a reliable preview entry point");
});

test("capture presets keep their real aspect ratio at a 2048 pixel long edge", async () => {
    const { module } = await bundlePanorama();
    const expected = {
        "16:9": [2048, 1152],
        "9:16": [1152, 2048],
        "1:1": [2048, 2048],
        "4:3": [2048, 1536],
        "3:4": [1536, 2048],
        "2:1": [2048, 1024],
    };
    assert.deepEqual(Object.fromEntries(Object.keys(expected).map((ratio) => [ratio, module.panoramaCapturePixelSize(ratio)])), expected);
});

test("cardinal captures use stable horizon directions while current capture keeps the live view", async () => {
    const { module } = await bundlePanorama();
    const current = { longitude: 37, latitude: -18, fov: 55 };
    assert.deepEqual(module.panoramaCaptureView("current", current), current);
    assert.deepEqual(module.panoramaCaptureView("front", current), { longitude: 37, latitude: 0, fov: 55 });
    assert.deepEqual(module.panoramaCaptureView("back", current), { longitude: -143, latitude: 0, fov: 55 });
    assert.deepEqual(module.panoramaCaptureView("left", current), { longitude: -53, latitude: 0, fov: 55 });
    assert.deepEqual(module.panoramaCaptureView("right", current), { longitude: 127, latitude: 0, fov: 55 });
});

test("capture frame size changes the real camera field of view", async () => {
    const { module } = await bundlePanorama();
    assert.equal(module.panoramaCaptureFov(70, 1), 70);
    const halfFrameFov = module.panoramaCaptureFov(70, 0.5);
    assert(halfFrameFov > 38 && halfFrameFov < 70, "a smaller frame captures a narrower real view");
    assert(Math.abs(halfFrameFov - 38.58) < 0.02);
});

test("release inertia ignores precise slow drags and decays fast throws independent of frame rate", async () => {
    const { module } = await bundlePanorama();
    assert.equal(module.startPanoramaInertia({ longitude: 18, latitude: 8 }), null, "a slow release stays exactly where the pointer stopped");
    const initial = module.startPanoramaInertia({ longitude: 180, latitude: -70 });
    assert(initial, "a fast release starts inertia");
    const simulate = (frameMs) => {
        let state = { view: { longitude: 10, latitude: 5, fov: 70 }, velocity: initial, active: true };
        for (let elapsed = 0; elapsed < 3000 && state.active; elapsed += frameMs) state = module.stepPanoramaInertia(state.view, state.velocity, frameMs);
        return state;
    };
    const at60 = simulate(1000 / 60);
    const at30 = simulate(1000 / 30);
    const at4 = simulate(250);
    assert.equal(at60.active, false);
    assert.equal(at30.active, false);
    assert.equal(at4.active, false, "low frame rates still finish in real elapsed time");
    assert(Math.abs(at60.view.longitude - at30.view.longitude) < 2, "the throw distance stays stable across frame rates");
    assert(Math.abs(at60.view.latitude - at30.view.latitude) < 2, "vertical inertia stays stable across frame rates");
    assert(Math.abs(at60.view.longitude - at4.view.longitude) < 2, "low frame rates keep the same throw distance");
    const lowFrame = module.stepPanoramaInertia({ longitude: 0, latitude: 0, fov: 70 }, initial, 250);
    let smoothFrame = { view: { longitude: 0, latitude: 0, fov: 70 }, velocity: initial, active: true };
    for (let index = 0; index < 15; index += 1) smoothFrame = module.stepPanoramaInertia(smoothFrame.view, smoothFrame.velocity, 250 / 15);
    assert(Math.abs(lowFrame.view.longitude - smoothFrame.view.longitude) < 0.5, "a throttled frame consumes the same wall-clock time as smooth frames");
});

test("preview capture renders offscreen at the selected ratio and delegates durable node creation to the host", async () => {
    const source = await readFile(join(root, "src/index.tsx"), "utf8");
    assert.match(source, /new THREE\.WebGLRenderTarget\(/, "capture should reuse the live renderer without mounting a second viewer");
    assert.match(source, /readRenderTargetPixels\(/, "capture should read the camera render rather than stretching a DOM screenshot");
    assert.match(source, /ctx\.addImageNode\(blob,/, "the plugin must hand a Blob to the host media pipeline");
    assert.match(source, /aria-label="截图比例"/, "the preview toolbar exposes the six aspect presets");
    assert.match(source, /aria-label="截图框大小"/, "the preview toolbar exposes a visible frame-size control");
    assert.match(source, /panoramaCaptureFov\(captureView\.fov, verticalFraction\)/, "the frame size must affect the offscreen camera instead of only shrinking CSS");
    assert.match(source, /captureCardinalViews/, "one compact action creates front, back, left, and right captures");
});

test("live view snapshots are refs and cannot restart the mounted WebGL effect", async () => {
    const source = await readFile(join(root, "src/index.tsx"), "utf8");
    assert.match(source, /initialViewRef\.current = normalizeView\(initialView\)/, "rerenders refresh the next-mount snapshot through a ref");
    assert.match(source, /\}, \[attempt, src\]\);/, "only a changed image or an explicit retry may recreate WebGL");
    assert.doesNotMatch(source, /\[attempt, initialView, src\]/, "a live view object must never be an effect dependency");
});

test("full preview portals one viewer, flushes the latest view, handles Escape, and restores focus", async () => {
    const previousWindow = globalThis.window;
    const previousDocument = globalThis.document;
    const previousCustomEvent = globalThis.CustomEvent;
    const previousHTMLElement = globalThis.HTMLElement;
    const fakeWindow = new EventTarget();
    fakeWindow.setTimeout = setTimeout;
    fakeWindow.clearTimeout = clearTimeout;
    fakeWindow.requestAnimationFrame = (callback) => { callback(); return 1; };
    fakeWindow.cancelAnimationFrame = () => {};
    class FixtureHTMLElement {}
    const body = { style: { overflow: "" } };
    const opener = Object.assign(new FixtureHTMLElement(), { focusCount: 0, focus() { this.focusCount += 1; fakeDocument.activeElement = this; } });
    const closeButton = Object.assign(new FixtureHTMLElement(), { focusCount: 0, focus() { this.focusCount += 1; fakeDocument.activeElement = this; } });
    const fakeDocument = { body, activeElement: opener };
    class FixtureCustomEvent extends Event { constructor(type, init) { super(type); this.detail = init?.detail; } }
    globalThis.window = fakeWindow;
    globalThis.document = fakeDocument;
    globalThis.CustomEvent = FixtureCustomEvent;
    globalThis.HTMLElement = FixtureHTMLElement;
    try {
        const { module } = await bundlePanorama();
        const plugin = module.default;
        const ctx = panoramaContext();
        const parent = createHookHarness(plugin.nodes[0].Content, { ctx }, body);
        parent.render();
        parent.commit();

        plugin.nodes[0].onDoubleClick(ctx);
        let tree = parent.render();
        const portal = findTree(tree, (node) => node.portal)[0];
        const button = findTree(tree, (node) => node.type === "button")[0];
        button.props.ref.current = closeButton;
        parent.commit();
        assert.equal(portal.container, body);
        assert.equal(findTree(tree, (node) => typeof node.type === "function").length, 1, "preview keeps only one viewer mounted");
        assert.equal(closeButton.focusCount, 1, "preview moves keyboard focus to its close control");

        const viewer = findTree(tree, (node) => typeof node.type === "function")[0];
        const latest = { longitude: 91, latitude: -22, fov: 49 };
        viewer.props.onViewChange(latest);
        viewer.props.flushRef.current = () => viewer.props.onViewCommit(latest);
        button.props.onClick();
        assert.deepEqual(ctx.saved.at(-1), { panoramaView: { longitude: 91, latitude: -22, fov: 49 } });
        tree = parent.render();
        parent.commit();
        assert.equal(findTree(tree, (node) => node.portal).length, 0);
        assert.equal(opener.focusCount, 1, "closing restores focus to the opener");

        plugin.nodes[0].onDoubleClick(ctx);
        tree = parent.render();
        findTree(tree, (node) => node.type === "button")[0].props.ref.current = closeButton;
        parent.commit();
        const escape = new Event("keydown", { cancelable: true });
        Object.defineProperty(escape, "key", { value: "Escape" });
        fakeWindow.dispatchEvent(escape);
        tree = parent.render();
        parent.commit();
        assert.equal(escape.defaultPrevented, true);
        assert.equal(findTree(tree, (node) => node.portal).length, 0);
        assert.equal(opener.focusCount, 2, "Escape restores focus too");
        parent.unmount();
    } finally {
        globalThis.window = previousWindow;
        globalThis.document = previousDocument;
        globalThis.CustomEvent = previousCustomEvent;
        globalThis.HTMLElement = previousHTMLElement;
        delete globalThis.InfiniteCanvasRuntime;
    }
});

function panoramaContext() {
    const saved = [];
    return {
        saved,
        node: { id: "panorama-test", metadata: { content: "/fixture-panorama.png", panoramaView: { longitude: 0, latitude: 0, fov: 70 } } },
        pageScope: panoramaScope(`scope-component-${++componentScopeId}`).scope,
        theme: { node: { placeholder: "#888", fill: "#222", stroke: "#444", text: "#fff" }, toolbar: { panel: "#111", activeBg: "#09f", activeText: "#fff" } },
        getUpstream: () => [],
        updateMetadata: (patch) => saved.push(patch),
        openPanel() {},
    };
}


test("preview lifecycle keeps the final view, runs as a body portal, and blocks canvas shortcuts", async () => {
    const source = await readFile(join(root, "src/index.tsx"), "utf8");
    assert.match(source, /window\.clearTimeout\(commitTimer\);[\s\S]{0,240}flush\(\);/, "unmount must flush a pending wheel view and any active inertia");
    assert.match(source, /createPortal\([\s\S]*document\.body/, "the immersive preview must escape transformed canvas ancestors");
    assert.match(source, /!previewOpen \? viewer : null/, "opening preview must unmount the inline WebGL viewer");
    assert.match(source, /\}, \[attempt, src\]\);/, "view snapshots must not recreate the WebGL renderer");
    assert.doesNotMatch(source, /lon \+=/, "the viewer must stay where the user leaves it instead of drifting every frame");
    assert.match(source, /data-canvas-shortcuts-ignore/, "preview focus must block canvas Delete and save shortcuts");
    assert.match(source, /event\.key === "Escape"[\s\S]{0,180}closePreview\(\)/, "Escape closes the preview");
    assert.match(source, /returnFocusRef\.current\?\.focus\(\)/, "closing restores the invoking control focus");
});

test("cardinal session keeps two committed receipts and resumes only the missing directions with frozen settings", async () => {
    const { module } = await bundlePanorama();
    const { scope } = panoramaScope("scope-partial");
    const captureCalls = [];
    const committed = [];
    let failLeft = true;
    const options = captureOptions(scope, {
        capture: async (direction, settings) => {
            captureCalls.push({ direction, settings });
            if (direction === "left" && failLeft) {
                failLeft = false;
                throw new Error("左侧截图失败");
            }
            return new Blob([direction]);
        },
        addImageNode: async (_blob, options) => {
            const direction = captureCalls.at(-1).direction;
            const receipt = { id: `node-${direction}`, storageKey: `image:${direction}` };
            committed.push({ direction, signal: options.signal, receipt });
            return receipt;
        },
    });

    const first = await module.runPanoramaCardinalCapture(options);
    assert.equal(first.status, "failed");
    assert.equal(first.completedCount, 2);
    assert.equal(first.remainingCount, 2);
    assert.deepEqual(captureCalls.map((call) => call.direction), ["front", "back", "left"]);

    const resumed = await module.runPanoramaCardinalCapture({
        ...options,
        settings: { baseView: { longitude: 99, latitude: 40, fov: 80 }, captureRatio: "1:1", verticalFraction: 0.2 },
    });
    assert.equal(resumed.status, "complete");
    assert.deepEqual(captureCalls.map((call) => call.direction), ["front", "back", "left", "left", "right"]);
    assert.deepEqual(captureCalls.at(-1).settings, options.settings, "resume must reuse the original view and framing settings");
    assert.deepEqual(Object.fromEntries(Object.entries(resumed.completed).map(([direction, receipt]) => [direction, receipt.nodeId])), {
        front: "node-front",
        back: "node-back",
        left: "node-left",
        right: "node-right",
    });
    assert(committed.every((entry) => entry.signal instanceof AbortSignal), "every host write receives the operation signal");
    assert.equal(module.getPanoramaCardinalProgress(scope, "panorama-test", options.sourceIdentity).completedCount, 0, "a completed operation leaves no resumable task");
});

test("unmount interruption stops the current attempt and never starts a later direction automatically", async () => {
    const { module } = await bundlePanorama();
    const { scope } = panoramaScope("scope-unmount");
    const firstCapture = deferred();
    const captureCalls = [];
    let addCalls = 0;
    const options = captureOptions(scope, {
        capture: async (direction, _settings, signal) => {
            captureCalls.push({ direction, signal });
            return firstCapture.promise;
        },
        addImageNode: async () => {
            addCalls += 1;
            return { id: "should-not-commit" };
        },
    });

    const running = module.runPanoramaCardinalCapture(options);
    await new Promise((resolve) => setImmediate(resolve));
    const remountedProgress = [];
    const unsubscribe = module.subscribePanoramaCardinalProgress(scope, "panorama-test", options.sourceIdentity, (progress) => remountedProgress.push(progress));
    module.interruptPanoramaCardinalCapture(scope, "panorama-test", options.sourceIdentity);
    assert.equal(captureCalls[0].signal.aborted, true);
    firstCapture.resolve(new Blob(["late pixels"]));
    const interrupted = await running;

    assert.equal(interrupted.status, "interrupted");
    assert.equal(interrupted.completedCount, 0);
    assert.equal(addCalls, 0);
    assert.deepEqual(captureCalls.map((call) => call.direction), ["front"]);
    assert.equal(module.getPanoramaCardinalProgress(scope, "panorama-test", options.sourceIdentity).running, false);
    assert.equal(remountedProgress.at(-1).running, false, "a remounted viewer must observe the old attempt settling");
    unsubscribe();
});

test("a host receipt returned after cancellation is committed to its original direction before resume", async () => {
    const { module } = await bundlePanorama();
    const { scope } = panoramaScope("scope-late-receipt");
    const lateReceipt = deferred();
    const captures = [];
    const options = captureOptions(scope, {
        capture: async (direction) => {
            captures.push(direction);
            return new Blob([direction]);
        },
        addImageNode: async () => lateReceipt.promise,
    });

    const running = module.runPanoramaCardinalCapture(options);
    await new Promise((resolve) => setImmediate(resolve));
    module.interruptPanoramaCardinalCapture(scope, "panorama-test", options.sourceIdentity);
    lateReceipt.resolve({ id: "committed-front", storageKey: "image:committed-front" });
    const interrupted = await running;
    assert.equal(interrupted.completed.front.nodeId, "committed-front");
    assert.equal(interrupted.completedCount, 1);
    assert.deepEqual(captures, ["front"]);

    let resumedNode = 0;
    const resumed = await module.runPanoramaCardinalCapture({
        ...options,
        addImageNode: async () => ({ id: `resumed-${++resumedNode}` }),
    });
    assert.equal(resumed.status, "complete");
    assert.deepEqual(captures, ["front", "back", "left", "right"], "the committed front direction must not be inserted twice");
});

test("source and page scope changes isolate progress while scope abort removes the old session", async () => {
    const { module } = await bundlePanorama();
    const first = panoramaScope("scope-identity", "project-a", "account-a");
    const options = captureOptions(first.scope, {
        capture: async (direction) => {
            if (direction === "back") throw new Error("stop after front");
            return new Blob([direction]);
        },
        addImageNode: async () => ({ id: "front-node", storageKey: "image:front" }),
    });
    assert.equal((await module.runPanoramaCardinalCapture(options)).completedCount, 1);
    assert.equal(module.getPanoramaCardinalProgress(first.scope, "panorama-test", options.sourceIdentity).completedCount, 1);
    assert.equal(module.getPanoramaCardinalProgress(first.scope, "panorama-test", "image:new-source").completedCount, 0);

    const second = panoramaScope("scope-identity", "project-b", "account-b");
    assert.equal(module.getPanoramaCardinalProgress(second.scope, "panorama-test", options.sourceIdentity).completedCount, 0);
    await module.runPanoramaCardinalCapture({
        ...captureOptions(second.scope),
        capture: async (direction) => {
            if (direction === "back") throw new Error("keep one receipt");
            return new Blob([direction]);
        },
    });
    assert.equal(module.getPanoramaCardinalProgress(second.scope, "panorama-test", options.sourceIdentity).completedCount, 1);
    second.controller.abort();
    assert.equal(module.getPanoramaCardinalProgress(second.scope, "panorama-test", options.sourceIdentity).completedCount, 0);
});

test("an invalidated source drops a late host receipt without publishing old progress", async () => {
    const { module } = await bundlePanorama();
    const { scope } = panoramaScope("scope-source-race");
    const receipt = deferred();
    const observed = [];
    const options = captureOptions(scope, {
        addImageNode: async () => receipt.promise,
        onProgress: (progress) => observed.push(progress),
    });

    const running = module.runPanoramaCardinalCapture(options);
    await new Promise((resolve) => setImmediate(resolve));
    module.getPanoramaCardinalProgress(scope, "panorama-test", "image:replacement-source");
    const publicationsAtInvalidation = observed.length;
    receipt.resolve({ id: "old-source-node", storageKey: "image:old-source-node" });
    await running;

    assert.equal(observed.length, publicationsAtInvalidation, "the old attempt cannot publish into the replacement source UI");
    assert.equal(module.getPanoramaCardinalProgress(scope, "panorama-test", options.sourceIdentity).completedCount, 0);
});
