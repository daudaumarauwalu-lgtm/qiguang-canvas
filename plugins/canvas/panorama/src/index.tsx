// 3D 全景节点:等距柱状(equirectangular)360° 全景查看器。
// 三种取图方式:① 从上游图片节点自动取图 ② 本地上传 ③ AI 生成(复用宿主内置生成面板)。
// three.js 使用锁定版本随插件打包。AI 生成通过 useBuiltinPanel 声明,结果写回本节点。
import { createPortal, definePlugin, useCallback, useEffect, useRef, useState } from "@infinite-canvas/plugin-sdk";
import type { CanvasNodeContentProps, CanvasNodeContext } from "@infinite-canvas/plugin-sdk";
import {
    getPanoramaCardinalProgress,
    interruptPanoramaCardinalCapture,
    runPanoramaCardinalCapture,
    subscribePanoramaCardinalProgress,
} from "./capture-session";
import type { PanoramaCaptureProgress, PanoramaCaptureRatio, PanoramaCardinalDirection, PanoramaView } from "./capture-session";

export { getPanoramaCardinalProgress, interruptPanoramaCardinalCapture, runPanoramaCardinalCapture, subscribePanoramaCardinalProgress } from "./capture-session";

let threePromise: Promise<any> | undefined;
function loadThree(): Promise<any> {
    if (!threePromise) threePromise = import("three");
    return threePromise;
}

const PANORAMA_SYSTEM_PROMPT =
    "A seamless 360-degree equirectangular panorama, 2:1 aspect ratio, full spherical VR photo, " +
    "horizontally wrapping seamlessly at the left and right edges, no visible seam, no distortion artifacts, " +
    "even horizon, no text, no watermark. Scene: ";

type PanoramaVelocity = { longitude: number; latitude: number };
type PanoramaCaptureDirection = "current" | PanoramaCardinalDirection;
const DEFAULT_VIEW: PanoramaView = { longitude: 0, latitude: 0, fov: 70 };
const PREVIEW_EVENT = "canvas-panorama-open-preview";
const INERTIA_START_SPEED = 32;
const INERTIA_STOP_SPEED = 4;
const INERTIA_DAMPING = 5.2;
const CAPTURE_RATIOS: PanoramaCaptureRatio[] = ["16:9", "9:16", "1:1", "4:3", "3:4", "2:1"];
const CAPTURE_DIRECTION_LABELS: Record<PanoramaCaptureDirection, string> = { current: "当前", front: "前", back: "后", left: "左", right: "右" };

function finite(value: unknown, fallback: number) {
    return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function normalizeView(value: unknown): PanoramaView {
    const input = value as Partial<PanoramaView> | undefined;
    const longitude = finite(input?.longitude, DEFAULT_VIEW.longitude);
    return {
        longitude: ((longitude + 180) % 360 + 360) % 360 - 180,
        latitude: Math.max(-84, Math.min(84, finite(input?.latitude, DEFAULT_VIEW.latitude))),
        fov: Math.max(38, Math.min(86, finite(input?.fov, DEFAULT_VIEW.fov))),
    };
}

export function panoramaCapturePixelSize(ratio: PanoramaCaptureRatio, longEdge = 2048): [number, number] {
    const [widthRatio, heightRatio] = ratio.split(":").map(Number);
    return widthRatio >= heightRatio
        ? [longEdge, Math.round((longEdge * heightRatio) / widthRatio)]
        : [Math.round((longEdge * widthRatio) / heightRatio), longEdge];
}

export function panoramaCaptureView(direction: PanoramaCaptureDirection, current: PanoramaView): PanoramaView {
    if (direction === "current") return normalizeView(current);
    const offset = direction === "front" ? 0 : direction === "back" ? 180 : direction === "left" ? -90 : 90;
    const longitude = current.longitude + offset;
    return normalizeView({ longitude, latitude: 0, fov: current.fov });
}

export function panoramaCaptureFov(baseFov: number, verticalFraction: number) {
    const normalizedBase = normalizeView({ ...DEFAULT_VIEW, fov: baseFov }).fov;
    const fraction = Math.max(0.01, Math.min(1, finite(verticalFraction, 1)));
    return (Math.atan(Math.tan((normalizedBase * Math.PI) / 360) * fraction) * 360) / Math.PI;
}

export function startPanoramaInertia(velocity: PanoramaVelocity): PanoramaVelocity | null {
    if (Math.hypot(velocity.longitude, velocity.latitude) < INERTIA_START_SPEED) return null;
    const scale = Math.min(1, 360 / Math.max(Math.abs(velocity.longitude), Math.abs(velocity.latitude)));
    return { longitude: velocity.longitude * scale, latitude: velocity.latitude * scale };
}

export function stepPanoramaInertia(view: PanoramaView, velocity: PanoramaVelocity, elapsedMs: number) {
    const elapsedSeconds = Math.max(0, finite(elapsedMs, 0)) / 1000;
    const decay = Math.exp(-INERTIA_DAMPING * elapsedSeconds);
    const travel = (1 - decay) / INERTIA_DAMPING;
    const unclampedLatitude = view.latitude + velocity.latitude * travel;
    const nextView = normalizeView({
        ...view,
        longitude: view.longitude + velocity.longitude * travel,
        latitude: unclampedLatitude,
    });
    const nextVelocity = {
        longitude: velocity.longitude * decay,
        latitude: Math.abs(unclampedLatitude) > 84 ? 0 : velocity.latitude * decay,
    };
    const active = Math.hypot(nextVelocity.longitude, nextVelocity.latitude) >= INERTIA_STOP_SPEED;
    return { view: nextView, velocity: active ? nextVelocity : { longitude: 0, latitude: 0 }, active };
}

type PanoramaViewerProps = {
    src: string;
    onDisplayState?: CanvasNodeContentProps["onDisplayState"];
    ctx: CanvasNodeContext;
    initialView: PanoramaView;
    flushRef?: { current: (() => void) | null };
    captureRef?: { current: ((view: PanoramaView, ratio: PanoramaCaptureRatio, verticalFraction: number, signal?: AbortSignal) => Promise<Blob>) | null };
    onViewChange?: (view: PanoramaView) => void;
    onViewCommit?: (view: PanoramaView) => void;
};

function PanoramaViewer({ src, onDisplayState, ctx, initialView, flushRef, captureRef, onViewChange, onViewCommit }: PanoramaViewerProps) {
    const mountRef = useRef<HTMLDivElement>(null);
    const [attempt, setAttempt] = useState(0);
    const [display, setDisplay] = useState<{ src: string; attempt: number; state: "ready" | "error" }>();
    const status = display?.src === src && display.attempt === attempt ? display.state : "loading";
    useEffect(() => { onDisplayState?.(status); }, [onDisplayState, status, src, attempt]);
    const initialViewRef = useRef(normalizeView(initialView));
    const changeRef = useRef(onViewChange);
    const commitRef = useRef(onViewCommit);
    initialViewRef.current = normalizeView(initialView);
    changeRef.current = onViewChange;
    commitRef.current = onViewCommit;

    useEffect(() => {
        const mount = mountRef.current;
        if (!mount || !src) return;
        let disposed = false;
        let frame = 0;
        let renderer: any = null;
        let geometry: any = null;
        let material: any = null;
        let texture: any = null;
        let resizeObserver: ResizeObserver | null = null;
        let cleanupEvents = () => {};
        let image: HTMLImageElement | null = null;
        let latest = initialViewRef.current;

        setDisplay(undefined);
        let presented = false;
        const report = (state: "ready" | "error") => {
            if (!disposed) setDisplay({ src, attempt, state });
        };
        loadThree()
            .then((THREE: any) => {
                if (disposed || !mountRef.current) return;
                const scene = new THREE.Scene();
                const camera = new THREE.PerspectiveCamera(latest.fov, 1, 1, 1100);
                const target = new THREE.Vector3();
                // The opaque inside sphere fills the viewport; MSAA adds no
                // silhouette quality here and stalls repeated node mounting.
                renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: "high-performance" });
                renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
                renderer.setClearColor(0x000000, 1);
                const canvas: HTMLCanvasElement = renderer.domElement;
                canvas.style.width = "100%";
                canvas.style.height = "100%";
                canvas.style.display = "block";
                canvas.style.cursor = "grab";
                mount.appendChild(canvas);
                const maxTextureSide = Math.min(renderer.capabilities.maxTextureSize || 4096, 4096);
                geometry = new THREE.SphereGeometry(500, 96, 64);
                geometry.scale(-1, 1, 1);
                material = new THREE.MeshBasicMaterial({ color: 0xffffff });
                scene.add(new THREE.Mesh(geometry, material));

                const aimCamera = (view: PanoramaView, aspect: number) => {
                    camera.aspect = aspect;
                    camera.fov = view.fov;
                    camera.updateProjectionMatrix();
                    const phi = THREE.MathUtils.degToRad(90 - view.latitude);
                    const theta = THREE.MathUtils.degToRad(view.longitude);
                    target.set(500 * Math.sin(phi) * Math.cos(theta), 500 * Math.cos(phi), 500 * Math.sin(phi) * Math.sin(theta));
                    camera.lookAt(target);
                };

                let lon = latest.longitude;
                let lat = latest.latitude;
                let fov = latest.fov;
                let dragging = false;
                let inertia: PanoramaVelocity | null = null;
                let dirty = false;
                let commitTimer = 0;
                let lastFrameTime = performance.now();
                let lastMoveTime = 0;
                let lastMoveLon = lon;
                let lastMoveLat = lat;
                let releaseVelocity: PanoramaVelocity = { longitude: 0, latitude: 0 };
                let startX = 0;
                let startY = 0;
                let startLon = 0;
                let startLat = 0;
                const currentView = () => normalizeView({ longitude: lon, latitude: lat, fov });
                function requestRender() {
                    if (!frame && !disposed) frame = requestAnimationFrame(render);
                }
                const reportView = () => {
                    latest = currentView();
                    changeRef.current?.(latest);
                    return latest;
                };
                const commit = () => {
                    if (!dirty) return;
                    dirty = false;
                    commitRef.current?.(reportView());
                };
                const flush = () => {
                    inertia = null;
                    commit();
                };
                if (flushRef) flushRef.current = flush;
                const onDown = (event: PointerEvent) => {
                    dragging = true;
                    inertia = null;
                    startX = event.clientX;
                    startY = event.clientY;
                    startLon = lon;
                    startLat = lat;
                    lastMoveTime = event.timeStamp || performance.now();
                    lastMoveLon = lon;
                    lastMoveLat = lat;
                    releaseVelocity = { longitude: 0, latitude: 0 };
                    canvas.style.cursor = "grabbing";
                    canvas.setPointerCapture?.(event.pointerId);
                };
                const onMove = (event: PointerEvent) => {
                    if (!dragging) return;
                    lon = startLon - (event.clientX - startX) * 0.12;
                    lat = Math.max(-84, Math.min(84, startLat + (event.clientY - startY) * 0.12));
                    const now = event.timeStamp || performance.now();
                    const elapsedSeconds = (now - lastMoveTime) / 1000;
                    if (elapsedSeconds > 0 && elapsedSeconds < 0.15) {
                        const instant = { longitude: (lon - lastMoveLon) / elapsedSeconds, latitude: (lat - lastMoveLat) / elapsedSeconds };
                        releaseVelocity = {
                            longitude: releaseVelocity.longitude * 0.55 + instant.longitude * 0.45,
                            latitude: releaseVelocity.latitude * 0.55 + instant.latitude * 0.45,
                        };
                    }
                    lastMoveTime = now;
                    lastMoveLon = lon;
                    lastMoveLat = lat;
                    dirty = true;
                    reportView();
                    requestRender();
                };
                const finishPointer = (event: PointerEvent, allowInertia: boolean) => {
                    if (!dragging) return;
                    dragging = false;
                    canvas.style.cursor = "grab";
                    if (canvas.hasPointerCapture?.(event.pointerId)) canvas.releasePointerCapture?.(event.pointerId);
                    const releasedPromptly = (event.timeStamp || performance.now()) - lastMoveTime < 100;
                    inertia = allowInertia && releasedPromptly ? startPanoramaInertia(releaseVelocity) : null;
                    if (!inertia) commit();
                    else {
                        lastFrameTime = performance.now();
                        requestRender();
                    }
                };
                const onUp = (event: PointerEvent) => finishPointer(event, true);
                const onCancel = (event: PointerEvent) => finishPointer(event, false);
                const onWheel = (event: WheelEvent) => {
                    event.preventDefault();
                    inertia = null;
                    fov = Math.max(38, Math.min(86, fov + event.deltaY * 0.035));
                    dirty = true;
                    reportView();
                    requestRender();
                    window.clearTimeout(commitTimer);
                    commitTimer = window.setTimeout(commit, 180);
                };
                canvas.addEventListener("pointerdown", onDown);
                canvas.addEventListener("pointermove", onMove);
                canvas.addEventListener("pointerup", onUp);
                canvas.addEventListener("pointercancel", onCancel);
                canvas.addEventListener("wheel", onWheel, { passive: false });
                cleanupEvents = () => {
                    window.clearTimeout(commitTimer);
                    // Closing or replacing the source can happen before the wheel debounce fires.
                    // Flush only an actual user change, avoiding metadata writes during ordinary rerenders.
                    flush();
                    canvas.removeEventListener("pointerdown", onDown);
                    canvas.removeEventListener("pointermove", onMove);
                    canvas.removeEventListener("pointerup", onUp);
                    canvas.removeEventListener("pointercancel", onCancel);
                    canvas.removeEventListener("wheel", onWheel);
                };

                const resize = () => {
                    if (!renderer || !mountRef.current) return;
                    const width = Math.max(1, mountRef.current.clientWidth);
                    const height = Math.max(1, mountRef.current.clientHeight);
                    renderer.setSize(width, height, false);
                    camera.aspect = width / height;
                    camera.updateProjectionMatrix();
                    requestRender();
                };
                resizeObserver = new ResizeObserver(resize);
                resizeObserver.observe(mount);
                resize();

                function render(time = performance.now()) {
                    frame = 0;
                    // The loading placeholder already covers an absent image.
                    // Avoid compiling a second, untextured shader for that frame.
                    if (disposed || !renderer || !material?.map || !mount) return;
                    const elapsedMs = time - lastFrameTime;
                    lastFrameTime = time;
                    if (!dragging && inertia) {
                        const next = stepPanoramaInertia(currentView(), inertia, elapsedMs);
                        lon = next.view.longitude;
                        lat = next.view.latitude;
                        inertia = next.active ? next.velocity : null;
                        dirty = true;
                        reportView();
                        if (!inertia) commit();
                    }
                    const view = currentView();
                    aimCamera(view, Math.max(1, mount.clientWidth) / Math.max(1, mount.clientHeight));
                    try {
                        renderer.render(scene, camera);
                    } catch {
                        report("error");
                        return;
                    }
                    if (!presented) {
                        presented = true;
                        report("ready");
                    }
                    if (inertia) requestRender();
                }

                image = new Image();
                image.crossOrigin = "anonymous";
                image.onload = () => {
                    if (disposed || !material) return;
                    try {
                        const loadedImage = image;
                        if (!loadedImage) return;
                        const w = loadedImage.naturalWidth || loadedImage.width;
                        const h = loadedImage.naturalHeight || loadedImage.height;
                        const scale = Math.min(1, maxTextureSide / w, maxTextureSide / h);
                        let source: HTMLImageElement | HTMLCanvasElement = loadedImage;
                        if (scale < 1) {
                            const canvasSource = document.createElement("canvas");
                            canvasSource.width = Math.max(1, Math.round(w * scale));
                            canvasSource.height = Math.max(1, Math.round(h * scale));
                            canvasSource.getContext("2d")?.drawImage(loadedImage, 0, 0, canvasSource.width, canvasSource.height);
                            source = canvasSource;
                        }
                        texture = source instanceof HTMLCanvasElement ? new THREE.CanvasTexture(source) : new THREE.Texture(source);
                        texture.colorSpace = THREE.SRGBColorSpace;
                        texture.minFilter = THREE.LinearFilter;
                        texture.needsUpdate = true;
                        material.map = texture;
                        material.needsUpdate = true;
                        requestRender();
                        if (captureRef) {
                            captureRef.current = async (captureView, ratio, verticalFraction, signal) => {
                                if (disposed || !renderer || !material?.map) throw new Error("全景尚未加载完成");
                                throwIfCaptureAborted(signal);
                                const [width, height] = panoramaCapturePixelSize(ratio);
                                const renderTarget = new THREE.WebGLRenderTarget(width, height, { depthBuffer: true, stencilBuffer: false });
                                renderTarget.texture.colorSpace = THREE.SRGBColorSpace;
                                const pixels = new Uint8Array(width * height * 4);
                                try {
                                    renderer.setRenderTarget(renderTarget);
                                    const framedView = { ...normalizeView(captureView), fov: panoramaCaptureFov(captureView.fov, verticalFraction) };
                                    aimCamera(framedView, width / height);
                                    renderer.render(scene, camera);
                                    renderer.readRenderTargetPixels(renderTarget, 0, 0, width, height, pixels);
                                    throwIfCaptureAborted(signal);
                                } finally {
                                    renderer.setRenderTarget(null);
                                    renderTarget.dispose();
                                    resize();
                                    aimCamera(currentView(), Math.max(1, mount.clientWidth) / Math.max(1, mount.clientHeight));
                                    renderer.render(scene, camera);
                                }
                                throwIfCaptureAborted(signal);
                                const output = document.createElement("canvas");
                                output.width = width;
                                output.height = height;
                                const context = output.getContext("2d");
                                if (!context) throw new Error("浏览器无法创建截图");
                                const imageData = context.createImageData(width, height);
                                const rowBytes = width * 4;
                                for (let row = 0; row < height; row += 1) {
                                    const sourceStart = (height - row - 1) * rowBytes;
                                    imageData.data.set(pixels.subarray(sourceStart, sourceStart + rowBytes), row * rowBytes);
                                }
                                context.putImageData(imageData, 0, 0);
                                throwIfCaptureAborted(signal);
                                return new Promise<Blob>((resolve, reject) =>
                                    output.toBlob((blob) => {
                                        try {
                                            throwIfCaptureAborted(signal);
                                            blob ? resolve(blob) : reject(new Error("截图编码失败"));
                                        } catch (error) {
                                            reject(error);
                                        }
                                    }, "image/png"),
                                );
                            };
                        }
                    } catch {
                        report("error");
                    }
                };
                image.onerror = () => report("error");
                image.src = src;
            })
            .catch(() => report("error"));

        return () => {
            disposed = true;
            cleanupEvents();
            if (flushRef) flushRef.current = null;
            if (captureRef) captureRef.current = null;
            if (image) {
                image.onload = null;
                image.onerror = null;
            }
            resizeObserver?.disconnect();
            if (frame) cancelAnimationFrame(frame);
            texture?.dispose?.();
            material?.dispose?.();
            geometry?.dispose?.();
            if (renderer) {
                renderer.domElement?.remove?.();
                renderer.dispose?.();
                renderer.forceContextLoss?.();
            }
        };
    }, [attempt, src]);

    return (
        <div style={{ position: "relative", height: "100%", width: "100%", overflow: "hidden", borderRadius: 16, background: "#000" }}>
            <div key="panorama-mount" data-panorama-display={status} ref={mountRef} data-canvas-no-zoom onMouseDown={(event) => event.stopPropagation()} onWheel={(event) => event.stopPropagation()} style={{ position: "absolute", inset: 0 }} />
            {status !== "ready" ? (
                <div key="panorama-status" style={{ position: "absolute", inset: 0, display: "grid", placeItems: "center", pointerEvents: "none", color: ctx.theme.node.placeholder, fontSize: 13, background: status === "error" ? "rgba(0,0,0,0.6)" : `linear-gradient(135deg, ${ctx.theme.node.fill}, #000)` }}>
                    {status === "error" ? <div style={{ display: "grid", gap: 10, placeItems: "center", pointerEvents: "auto" }}><span>全景图读取失败，请换 2:1 的 JPG/PNG 全景图</span><button type="button" onClick={() => setAttempt((value) => value + 1)} style={{ border: `1px solid ${ctx.theme.node.stroke}`, borderRadius: 8, padding: "5px 10px", background: ctx.theme.toolbar.panel, color: ctx.theme.node.text }}>重试</button></div> : "正在加载全景…"}
                </div>
            ) : null}
        </div>
    );
}

function throwIfCaptureAborted(signal?: AbortSignal) {
    if (signal?.aborted) throw new DOMException("操作已取消", "AbortError");
}

function PanoramaEmpty({ ctx }: { ctx: CanvasNodeContext }) {
    const fileRef = useRef<HTMLInputElement>(null);
    const onPick = useCallback(async (file: File | undefined) => {
        if (!file) return;
        const storeImage = (ctx as { storeImage?: (input: Blob) => Promise<{ storageKey?: string; url?: string; width?: number; height?: number; bytes?: number; mimeType?: string }> }).storeImage;
        if (typeof storeImage === "function") {
            try {
                const stored = await storeImage(file);
                ctx.updateMetadata({
                    content: stored.url || "",
                    storageKey: stored.storageKey,
                    naturalWidth: stored.width,
                    naturalHeight: stored.height,
                    bytes: stored.bytes,
                    mimeType: stored.mimeType,
                    status: "success",
                });
                return;
            } catch {
                // Fall back to Data URL if host storeImage is unavailable
            }
        }
        const reader = new FileReader();
        reader.onload = () => ctx.updateMetadata({
            content: String(reader.result || ""),
            storageKey: undefined,
            bytes: file.size,
            mimeType: file.type || undefined,
            status: "success",
        });
        reader.readAsDataURL(file);
    }, [ctx]);
    const t = ctx.theme;
    const baseBtn = { display: "inline-flex", alignItems: "center", gap: 6, cursor: "pointer", borderRadius: 999, padding: "9px 18px", fontSize: 13, fontWeight: 600, border: `1px solid ${t.node.stroke}`, background: t.node.fill, color: t.node.text } as const;
    return (
        <div style={{ height: "100%", width: "100%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 14, padding: 20, borderRadius: 16, boxSizing: "border-box", background: t.node.fill }}>
            <span style={{ fontSize: 34 }}>🌐</span>
            <div data-canvas-no-zoom onMouseDown={(event) => event.stopPropagation()} style={{ display: "flex", gap: 10 }}>
                <input ref={fileRef} type="file" accept="image/*" style={{ display: "none" }} onChange={(event) => onPick(event.target.files?.[0])} />
                <button type="button" style={baseBtn} onClick={() => fileRef.current?.click()}>🖼 上传全景图</button>
            </div>
            <span style={{ fontSize: 12, color: t.node.placeholder, textAlign: "center" }}>支持 2:1 等距柱状全景图</span>
        </div>
    );
}

function PanoramaContent({ ctx, onDisplayState }: CanvasNodeContentProps) {
    const pageScope = ctx.pageScope;
    const [previewOpen, setPreviewOpen] = useState(false);
    const [captureRatio, setCaptureRatio] = useState<PanoramaCaptureRatio>("16:9");
    const [captureFrameScale, setCaptureFrameScale] = useState(88);
    const [capturing, setCapturing] = useState(false);
    const [captureMessage, setCaptureMessage] = useState("");
    const upstreamImage = ctx.getUpstream().find((node) => Boolean(node.metadata?.content || node.metadata?.storageKey));
    const ownSource = typeof ctx.node.metadata?.content === "string" ? ctx.node.metadata.content : "";
    const upstreamSource = typeof upstreamImage?.metadata?.content === "string" ? upstreamImage.metadata.content : "";
    const source = ownSource || upstreamSource;
    const sourceIdentity = String(ctx.node.metadata?.storageKey || ownSource || upstreamImage?.metadata?.storageKey || upstreamSource || "");
    const captureIdentity = JSON.stringify([pageScope.id, pageScope.projectId, pageScope.accountId, ctx.node.id, sourceIdentity]);
    const [captureProgress, setCaptureProgress] = useState<PanoramaCaptureProgress>(() => getPanoramaCardinalProgress(pageScope, ctx.node.id, sourceIdentity));
    const savedView = normalizeView((ctx.node.metadata as { panoramaView?: PanoramaView } | undefined)?.panoramaView);
    const latestViewRef = useRef(savedView);
    const previewDialogRef = useRef<HTMLDivElement>(null);
    const closeButtonRef = useRef<HTMLButtonElement>(null);
    const returnFocusRef = useRef<HTMLElement | null>(null);
    const flushViewRef = useRef<(() => void) | null>(null);
    const previewViewportRef = useRef<HTMLDivElement>(null);
    const captureFrameRef = useRef<HTMLDivElement>(null);
    const captureRef = useRef<((view: PanoramaView, ratio: PanoramaCaptureRatio, verticalFraction: number, signal?: AbortSignal) => Promise<Blob>) | null>(null);
    const singleCaptureControllerRef = useRef<AbortController | null>(null);
    const mountedRef = useRef(true);
    const captureIdentityRef = useRef(captureIdentity);
    captureIdentityRef.current = captureIdentity;
    const saveView = useCallback((view: PanoramaView) => ctx.updateMetadata({ panoramaView: normalizeView(view) } as Parameters<typeof ctx.updateMetadata>[0]), [ctx]);
    const trackView = useCallback((view: PanoramaView) => { latestViewRef.current = normalizeView(view); }, []);
    const interruptCapture = useCallback(() => {
        singleCaptureControllerRef.current?.abort();
        singleCaptureControllerRef.current = null;
        const progress = interruptPanoramaCardinalCapture(pageScope, ctx.node.id, sourceIdentity);
        setCaptureProgress(progress);
        setCapturing(false);
        if (progress.completedCount) setCaptureMessage(`已完成 ${progress.completedCount}/4，继续剩余 ${progress.remainingCount} 张`);
    }, [ctx.node.id, pageScope, sourceIdentity]);
    const closePreview = useCallback(() => {
        interruptCapture();
        flushViewRef.current?.();
        setPreviewOpen(false);
    }, [interruptCapture]);
    const captureCurrentView = async () => {
        flushViewRef.current?.();
        const capture = captureRef.current;
        if (!capture) {
            setCaptureMessage("全景尚未加载完成");
            return;
        }
        const controller = new AbortController();
        const startedIdentity = captureIdentity;
        singleCaptureControllerRef.current = controller;
        setCapturing(true);
        setCaptureMessage("正在截取当前视角…");
        try {
            const baseView = latestViewRef.current;
            const viewportHeight = previewViewportRef.current?.getBoundingClientRect().height || 1;
            const frameHeight = captureFrameRef.current?.getBoundingClientRect().height || viewportHeight;
            const verticalFraction = Math.max(0.01, Math.min(1, frameHeight / viewportHeight));
            const blob = await capture(panoramaCaptureView("current", baseView), captureRatio, verticalFraction, controller.signal);
            throwIfCaptureAborted(controller.signal);
            await ctx.addImageNode(blob, { title: `全景截图-${CAPTURE_DIRECTION_LABELS.current}-${captureRatio.replace(":", "×")}`, signal: controller.signal });
            if (mountedRef.current && captureIdentityRef.current === startedIdentity) setCaptureMessage("截图已添加到画布");
        } catch (error) {
            if (mountedRef.current && captureIdentityRef.current === startedIdentity) setCaptureMessage(controller.signal.aborted ? "截图已停止" : error instanceof Error ? error.message : "截图失败，请重试");
        } finally {
            if (singleCaptureControllerRef.current === controller) singleCaptureControllerRef.current = null;
            if (mountedRef.current && captureIdentityRef.current === startedIdentity) setCapturing(false);
        }
    };
    const captureCardinalViews = async () => {
        flushViewRef.current?.();
        const capture = captureRef.current;
        if (!capture) {
            setCaptureMessage("全景尚未加载完成");
            return;
        }
        const viewportHeight = previewViewportRef.current?.getBoundingClientRect().height || 1;
        const frameHeight = captureFrameRef.current?.getBoundingClientRect().height || viewportHeight;
        const verticalFraction = Math.max(0.01, Math.min(1, frameHeight / viewportHeight));
        const startedIdentity = captureIdentity;
        setCapturing(true);
        const progress = await runPanoramaCardinalCapture({
            pageScope,
            nodeId: ctx.node.id,
            sourceIdentity,
            settings: { baseView: latestViewRef.current, captureRatio, verticalFraction },
            capture: (direction, settings, signal) => capture(panoramaCaptureView(direction, settings.baseView), settings.captureRatio, settings.verticalFraction, signal),
            addImageNode: (blob, options) => ctx.addImageNode(blob, options),
            title: (direction, ratio) => `全景截图-${CAPTURE_DIRECTION_LABELS[direction]}-${ratio.replace(":", "×")}`,
            onProgress: (next) => mountedRef.current && captureIdentityRef.current === startedIdentity && setCaptureProgress(next),
        });
        if (!mountedRef.current || captureIdentityRef.current !== startedIdentity) return;
        setCaptureProgress(progress);
        setCapturing(false);
        setCaptureMessage(
            progress.status === "complete"
                ? "四张截图已添加到画布"
                : progress.completedCount
                  ? `已完成 ${progress.completedCount}/4，继续剩余 ${progress.remainingCount} 张`
                  : progress.status === "interrupted"
                    ? "截图已停止"
                    : progress.error || "截图失败，请重试",
        );
    };

    useEffect(() => { latestViewRef.current = savedView; }, [source]);
    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);
    useEffect(() => {
        const progress = getPanoramaCardinalProgress(pageScope, ctx.node.id, sourceIdentity);
        setCaptureProgress(progress);
        if (progress.completedCount) setCaptureMessage(`已完成 ${progress.completedCount}/4，继续剩余 ${progress.remainingCount} 张`);
        const observedIdentity = captureIdentity;
        const unsubscribe = subscribePanoramaCardinalProgress(pageScope, ctx.node.id, sourceIdentity, (next) => mountedRef.current && captureIdentityRef.current === observedIdentity && setCaptureProgress(next));
        return () => {
            unsubscribe();
            singleCaptureControllerRef.current?.abort();
            interruptPanoramaCardinalCapture(pageScope, ctx.node.id, sourceIdentity);
        };
    }, [ctx.node.id, pageScope.accountId, pageScope.id, pageScope.projectId, pageScope.signal, sourceIdentity]);
    useEffect(() => {
        if (!previewOpen || typeof document === "undefined") return;
        returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        const previousBodyOverflow = document.body.style.overflow;
        document.body.style.overflow = "hidden";
        const frame = window.requestAnimationFrame(() => closeButtonRef.current?.focus());
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            closePreview();
        };
        window.addEventListener("keydown", onKeyDown, true);
        return () => {
            window.cancelAnimationFrame(frame);
            window.removeEventListener("keydown", onKeyDown, true);
            document.body.style.overflow = previousBodyOverflow;
            returnFocusRef.current?.focus();
        };
    }, [closePreview, previewOpen]);
    useEffect(() => {
        const open = (event: Event) => {
            if ((event as CustomEvent<string>).detail === ctx.node.id) setPreviewOpen(true);
        };
        window.addEventListener(PREVIEW_EVENT, open);
        return () => window.removeEventListener(PREVIEW_EVENT, open);
    }, [ctx.node.id]);

    if (!source) return <PanoramaEmpty ctx={ctx} />;
    const viewer = <PanoramaViewer key={previewOpen ? "preview-viewer" : "inline-viewer"} src={source} onDisplayState={ownSource ? onDisplayState : undefined} ctx={ctx} initialView={latestViewRef.current} flushRef={flushViewRef} captureRef={previewOpen ? captureRef : undefined} onViewChange={trackView} onViewCommit={saveView} />;
    const [frameWidthRatio, frameHeightRatio] = captureRatio.split(":").map(Number);
    const toolbarControlStyle = { height: 34, border: `1px solid ${ctx.theme.toolbar.border}`, borderRadius: 9, background: ctx.theme.toolbar.panel, color: ctx.theme.node.text, fontSize: 12 } as const;
    return <>
        {!previewOpen ? viewer : null}
        {previewOpen && typeof document !== "undefined" ? createPortal(
            <div ref={previewDialogRef} role="dialog" aria-modal="true" aria-label="360° 全景预览" tabIndex={-1} data-canvas-no-zoom data-canvas-shortcuts-ignore data-canvas-wheel-capture onMouseDown={(event) => event.stopPropagation()} onKeyDown={(event) => {
                if (event.key === "Escape") {
                    event.preventDefault();
                    event.stopPropagation();
                    closePreview();
                }
            }} style={{ position: "fixed", inset: 0, zIndex: 2147483000, boxSizing: "border-box", background: "#08090b" }}>
                <div ref={previewViewportRef} style={{ position: "absolute", inset: "20px 20px 86px", overflow: "hidden", borderRadius: 18, background: "#000", boxShadow: "0 22px 70px rgba(0,0,0,.45)" }}>
                    {viewer}
                    <div ref={captureFrameRef} data-testid="panorama-capture-frame" aria-hidden style={{ position: "absolute", left: "50%", top: "50%", width: `min(${captureFrameScale}%, calc((100vh - 126px) * ${frameWidthRatio / frameHeightRatio} * ${captureFrameScale / 100}))`, aspectRatio: `${frameWidthRatio} / ${frameHeightRatio}`, transform: "translate(-50%, -50%)", pointerEvents: "none", border: "2px solid rgba(255,255,255,.94)", borderRadius: 10, boxSizing: "border-box", boxShadow: "0 0 0 9999px rgba(0,0,0,.38), 0 0 0 1px rgba(0,0,0,.3), 0 8px 32px rgba(0,0,0,.34)" }} />
                </div>
                <button key="panorama-close" ref={closeButtonRef} type="button" onClick={closePreview} aria-label="关闭全景预览" style={{ position: "absolute", top: 18, right: 18, zIndex: 2, width: 38, height: 38, border: 0, borderRadius: 12, background: ctx.theme.toolbar.panel, color: ctx.theme.node.text, cursor: "pointer", fontSize: 18 }}>×</button>
                <div data-canvas-wheel-capture onMouseDown={(event) => event.stopPropagation()} style={{ position: "absolute", left: "50%", bottom: 18, transform: "translateX(-50%)", display: "flex", alignItems: "center", gap: 8, maxWidth: "calc(100% - 32px)", minHeight: 48, padding: "7px 9px", overflowX: "auto", border: `1px solid ${ctx.theme.toolbar.border}`, borderRadius: 15, background: ctx.theme.toolbar.panel, color: ctx.theme.node.text, boxShadow: "0 12px 36px rgba(0,0,0,.32)", whiteSpace: "nowrap" }}>
                    <select aria-label="截图比例" value={captureRatio} disabled={capturing} onChange={(event) => setCaptureRatio(event.target.value as PanoramaCaptureRatio)} style={{ ...toolbarControlStyle, padding: "0 9px" }}>
                        {CAPTURE_RATIOS.map((ratio) => <option key={ratio} value={ratio}>{ratio}</option>)}
                    </select>
                    <label style={{ display: "flex", alignItems: "center", gap: 7, padding: "0 4px", fontSize: 12 }}>
                        <span>取景框</span>
                        <input aria-label="截图框大小" type="range" min={55} max={100} step={1} value={captureFrameScale} disabled={capturing} onChange={(event) => setCaptureFrameScale(Number(event.target.value))} style={{ width: 92, accentColor: ctx.theme.toolbar.activeBg }} />
                        <span style={{ width: 34, opacity: 0.72 }}>{captureFrameScale}%</span>
                    </label>
                    <span aria-hidden style={{ width: 1, height: 24, background: ctx.theme.toolbar.border }} />
                    <button type="button" disabled={capturing || captureProgress.running} onClick={() => void captureCurrentView()} style={{ ...toolbarControlStyle, padding: "0 12px", cursor: capturing || captureProgress.running ? "wait" : "pointer" }}>截当前</button>
                    <button type="button" disabled={capturing || captureProgress.running} onClick={() => void captureCardinalViews()} style={{ ...toolbarControlStyle, padding: "0 12px", cursor: capturing || captureProgress.running ? "wait" : "pointer", background: ctx.theme.toolbar.activeBg, color: ctx.theme.toolbar.activeText, borderColor: "transparent" }}>{captureProgress.completedCount > 0 && captureProgress.remainingCount > 0 ? `继续剩余 ${captureProgress.remainingCount} 张` : "前后左右"}</button>
                    {capturing || captureProgress.running ? <button type="button" onClick={interruptCapture} style={{ ...toolbarControlStyle, padding: "0 12px", cursor: "pointer" }}>停止</button> : null}
                    <span title="以当前朝向为前方" style={{ fontSize: 11, opacity: 0.62 }}>当前朝向为前</span>
                    {captureMessage ? <span role="status" style={{ maxWidth: 150, overflow: "hidden", textOverflow: "ellipsis", fontSize: 12, opacity: 0.78 }}>{captureMessage}</span> : null}
                </div>
            </div>,
            document.body,
            `panorama-preview-${ctx.node.id}`,
        ) : null}
    </>;
}

export default definePlugin({
    id: "panorama",
    name: "3D 全景节点",
    version: "1.3.0",
    description: "查看 360° 等距柱状全景图,支持上传与 AI 生成,可从上游图片节点取图",
    nodes: [
        {
            type: "panorama:viewer",
            title: "3D 全景",
            icon: "🌐",
            description: "360° 全景查看器(上传 / AI 生成)",
            defaultSize: { width: 480, height: 300 },
            defaultMetadata: {},
            minimapColor: "#0ea5e9",
            // 宿主自动提供「交互 ⇄ 移动」开关:默认移动(拖动节点),切到交互后可转全景视角
            interactionToggle: true,
            // 复用宿主内置生成面板(模型选择和设置一致),生成结果写回本节点。
            // 前缀约束模型产出可用于球面贴图的 equirectangular 全景图。
            useBuiltinPanel: { mode: "image", promptPrefix: PANORAMA_SYSTEM_PROMPT, writeBackToSelf: true },
            // 作为上游被消费时,输出自身全景图,供下游节点引用
            resource: (node) => {
                const content = node.metadata?.content;
                return content || node.metadata?.storageKey ? { kind: "image", url: typeof content === "string" ? content : "" } : null;
            },
            Content: PanoramaContent,
            onDoubleClick: (ctx) => {
                window.dispatchEvent(new CustomEvent(PREVIEW_EVENT, { detail: ctx.node.id }));
                return true;
            },
            // 预览始终可用；有图时额外提供「换图」。生成仍走画布连线与内置面板。
            toolbar: (ctx) => {
                const hasOwnContent = Boolean(ctx.node.metadata?.content || ctx.node.metadata?.storageKey);
                return [
                    {
                        id: "panorama-preview",
                        title: "打开 360° 全景预览",
                        label: "预览",
                        icon: "👁",
                        onClick: () => window.dispatchEvent(new CustomEvent(PREVIEW_EVENT, { detail: ctx.node.id })),
                    },
                    ...(hasOwnContent
                        ? [
                              {
                                  id: "panorama-reset",
                                  title: "清空当前全景图,重新上传",
                                  label: "换图",
                                  icon: "🔄",
                                  onClick: () => ctx.updateMetadata({
                                      content: "",
                                      storageKey: undefined,
                                      bytes: undefined,
                                      mimeType: undefined,
                                      naturalWidth: undefined,
                                      naturalHeight: undefined,
                                  }),
                              },
                          ]
                        : []),
                ];
            },
        },
    ],
});
