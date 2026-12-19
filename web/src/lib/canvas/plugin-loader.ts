import { registerNodeDefinitions, unregisterPluginNodes } from "@/lib/canvas/node-registry";
import { getPluginRuntime } from "@/lib/canvas/plugin-runtime";
import { usePluginStore, type InstalledPlugin } from "@/stores/canvas/use-plugin-store";
import type { CanvasPlugin } from "@/types/canvas-plugin";
import i18n from "@/i18n";

const cleanups = new Map<string, () => void>();
export type PluginLoadState = { phase: "loading" | "ready" | "error"; error?: string };
let pluginLoadState: PluginLoadState = { phase: "loading" };
const pluginLoadListeners = new Set<() => void>();

function publishPluginLoadState(next: PluginLoadState) {
    pluginLoadState = next;
    pluginLoadListeners.forEach((listener) => listener());
}

export function getPluginLoadState() {
    return pluginLoadState;
}

export function subscribePluginLoadState(listener: () => void) {
    pluginLoadListeners.add(listener);
    return () => pluginLoadListeners.delete(listener);
}

// A remote plugin may export CanvasPlugin directly or a factory that receives runtime and returns CanvasPlugin.
// The factory uses runtime.React so the bundle does not need its own React copy.
async function evaluatePluginSource(source: string): Promise<CanvasPlugin> {
    const blob = new Blob([source], { type: "text/javascript" });
    const url = URL.createObjectURL(blob);
    try {
        const mod = (await import(/* @vite-ignore */ url)) as { default?: unknown; plugin?: unknown };
        const exported = mod.default ?? mod.plugin;
        const plugin = typeof exported === "function" ? (exported as (runtime: unknown) => unknown)(getPluginRuntime()) : exported;
        assertPlugin(plugin);
        return plugin;
    } finally {
        URL.revokeObjectURL(url);
    }
}

function assertPlugin(plugin: unknown): asserts plugin is CanvasPlugin {
    const value = plugin as Partial<CanvasPlugin> | null;
    if (!value || typeof value !== "object") throw new Error(i18n.t("canvas.pluginErrors.invalidExport"));
    if (!value.id || !Array.isArray(value.nodes) || !value.nodes.length) throw new Error(i18n.t("canvas.pluginErrors.missingFields"));
}

export function activatePlugin(plugin: CanvasPlugin) {
    // Retry and reload can reach an already active id. Dispose the old setup and
    // CSS before replacing it so listeners and styles never accumulate.
    deactivatePlugin(plugin.id);
    registerNodeDefinitions(plugin.nodes, plugin.id);
    const runtime = getPluginRuntime();
    const disposers: Array<() => void> = [];
    try {
        // Inject declared styles when enabled and remove them when disabled or uninstalled.
        if (plugin.css) disposers.push(runtime.injectCSS(plugin.css, plugin.id));
        const cleanup = plugin.setup?.(runtime);
        if (typeof cleanup === "function") disposers.push(cleanup);
        if (disposers.length) cleanups.set(plugin.id, () => disposePluginResources(plugin.id, disposers));
    } catch (error) {
        // A setup failure must not leave a half-active node definition or stylesheet.
        disposePluginResources(plugin.id, disposers);
        unregisterPluginNodes(plugin.id);
        throw error;
    }
}

export function deactivatePlugin(pluginId: string) {
    const cleanup = cleanups.get(pluginId);
    cleanups.delete(pluginId);
    try {
        cleanup?.();
    } finally {
        unregisterPluginNodes(pluginId);
    }
}

function disposePluginResources(pluginId: string, disposers: Array<() => void>) {
    for (const dispose of [...disposers].reverse()) {
        try {
            dispose();
        } catch (error) {
            console.error(`[plugin] Failed to clean up: ${pluginId}`, error);
        }
    }
}

async function fetchPluginSource(url: string) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(i18n.t("canvas.pluginErrors.downloadFailed", { status: response.status }));
    return response.text();
}

// Add a cache-busting parameter so watch builds load the latest output.
function withCacheBust(url: string) {
    return `${url}${url.includes("?") ? "&" : "?"}t=${Date.now()}`;
}

// Install or replace a plugin from a URL and enable it immediately.
// bustCache bypasses HTTP/CDN caches during upgrades while persisting a clean URL without the timestamp query.
export async function installPluginFromUrl(url: string, opts?: { official?: boolean; bustCache?: boolean }) {
    const source = await fetchPluginSource(opts?.bustCache ? withCacheBust(url) : url);
    const plugin = await evaluatePluginSource(source);
    deactivatePlugin(plugin.id); // Replace the previous version.
    usePluginStore.getState().upsert({ id: plugin.id, name: plugin.name || plugin.id, version: plugin.version || "0.0.0", description: plugin.description, url, source, enabled: true, official: opts?.official });
    activatePlugin(plugin);
    return plugin;
}

export async function updatePlugin(record: InstalledPlugin) {
    // Upgrades must fetch the latest output and therefore always bypass caches.
    return installPluginFromUrl(record.url, { official: record.official, bustCache: true });
}

export async function setPluginEnabled(record: InstalledPlugin, enabled: boolean) {
    usePluginStore.getState().setEnabled(record.id, enabled);
    if (!enabled) {
        deactivatePlugin(record.id);
        return;
    }
    // Reload local plugins from their URL when enabled because the cached source may be stale.
    const source = record.local ? await fetchPluginSource(withCacheBust(record.url)) : record.source;
    const plugin = await evaluatePluginSource(source);
    activatePlugin(plugin);
}

export function uninstallPlugin(id: string) {
    deactivatePlugin(id);
    usePluginStore.getState().remove(id);
}

let loaded = false;
let loadPromise: Promise<void> | null = null;

// Load installed and enabled plugins at application startup.
export async function ensurePluginsLoaded() {
    if (loadPromise) return loadPromise;
    if (loaded) return;
    loaded = true;
    publishPluginLoadState({ phase: "loading" });
    loadPromise = (async () => {
        let failure: unknown = null;
        try {
            await usePluginStore.persist.rehydrate();
            const { failures: localFailures, evaluated } = await loadLocalPlugins(); // Discover shipped plugins first, then activate enabled records without double-evaluating.
            failure ||= localFailures[0];
            const records = usePluginStore.getState().plugins.filter((record) => record.enabled);
            await Promise.all(
                records.map(async (record) => {
                    try {
                        // Reuse already-evaluated plugin instance from discovery instead of parsing a 726KB bundle twice.
                        const plugin = evaluated.get(record.id) ?? await evaluatePluginSource(record.source);
                        activatePlugin(plugin);
                    } catch (error) {
                        failure ||= error;
                        console.error(`[plugin] Failed to load: ${record.id}`, error);
                    }
                }),
            );
            failure ||= (await loadDevPlugins())[0];
        } catch (error) {
            failure = error;
            console.error("[plugin] Failed to initialize", error);
        }
        publishPluginLoadState(failure ? { phase: "error", error: "插件加载失败，请重试" } : { phase: "ready" });
    })().finally(() => {
        loadPromise = null;
    });
    return loadPromise;
}

export async function retryPluginsLoading() {
    loaded = false;
    return ensurePluginsLoaded();
}

// Discover plugins from web/public/plugins. Only the shipped panorama is enabled on first discovery.
// Batch-persist once instead of N disk writes, and skip evaluating unchanged disabled plugins on startup.
async function loadLocalPlugins(): Promise<{ failures: unknown[]; evaluated: Map<string, CanvasPlugin> }> {
    const evaluated = new Map<string, CanvasPlugin>();
    let urls: unknown;
    try {
        const response = await fetch("/plugins/index.json");
        if (!response.ok) throw new Error(i18n.t("canvas.pluginErrors.downloadFailed", { status: response.status }));
        urls = await response.json();
    } catch (error) {
        // A shipped plugin manifest failing to load is retryable; never present it as
        // a permanent missing-node state during a refresh or a network outage.
        console.error("[plugin] Failed to load bundled plugin manifest", error);
        return { failures: [error], evaluated };
    }
    if (!Array.isArray(urls) || !urls.length) return { failures: [], evaluated };
    const store = usePluginStore.getState();
    const failures: unknown[] = [];
    const batchToUpsert: Array<Omit<InstalledPlugin, "installedAt"> & { installedAt?: string }> = [];

    await Promise.all(
        urls.map(async (url: string) => {
            try {
                const source = await fetchPluginSource(withCacheBust(url));
                const existingByUrl = store.plugins.find((item) => item.local && item.url === url);
                if (existingByUrl && existingByUrl.source === source && !existingByUrl.enabled) {
                    // Unchanged disabled local plugin: skip evaluating JS module on cold start
                    return;
                }
                const plugin = await evaluatePluginSource(source);
                evaluated.set(plugin.id, plugin);
                const existing = store.plugins.find((item) => item.id === plugin.id);
                batchToUpsert.push({
                    id: plugin.id,
                    name: plugin.name || plugin.id,
                    version: plugin.version || "0.0.0",
                    description: plugin.description,
                    url,
                    source,
                    // The shipped panorama has no separate setup step; retain every existing choice.
                    enabled: existing?.enabled ?? (url === "/plugins/panorama.js" && plugin.id === "panorama"),
                    local: true,
                });
            } catch (error) {
                failures.push(error);
                console.error(`[plugin] Failed to discover local plugin: ${url}`, error);
            }
        }),
    );

    if (batchToUpsert.length) {
        usePluginStore.getState().upsertMany(batchToUpsert);
    }
    return { failures, evaluated };
}

// During local development, refetch VITE_DEV_PLUGINS URLs without caching or persistence on every startup.
// Together with watch builds, refreshing the page loads code changes without reinstalling the plugin.
async function loadDevPlugins(): Promise<unknown[]> {
    const raw = import.meta.env.VITE_DEV_PLUGINS;
    if (!raw) return [];
    const urls = raw.split(",").map((item) => item.trim()).filter(Boolean);
    const failures: unknown[] = [];
    await Promise.all(
        urls.map(async (url) => {
            try {
                const source = await fetchPluginSource(withCacheBust(url));
                const plugin = await evaluatePluginSource(source);
                activatePlugin(plugin);
                console.info(`[plugin] Dev plugin loaded: ${plugin.id} (${url})`);
            } catch (error) {
                failures.push(error);
                console.error(`[plugin] Failed to load dev plugin: ${url}`, error);
            }
        }),
    );
    return failures;
}
