import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { localForageStorage } from "@/lib/localforage-storage";
import { mirrorDesktopStateJson } from "@/services/desktop-state-mirror";

export type InstalledPlugin = {
    id: string;
    name: string;
    version: string;
    description?: string;
    url: string; // Installation source used for updates.
    source: string; // Cached plugin source for offline use and pinned versions.
    enabled: boolean;
    local?: boolean; // Discovered in web/public/plugins; bundled panorama defaults on, other plugins off; refetched when enabled.
    official?: boolean; // Installed from the official registry and grouped accordingly in the manager.
    installedAt: string;
};

type PluginStore = {
    plugins: InstalledPlugin[];
    upsert: (plugin: Omit<InstalledPlugin, "installedAt"> & { installedAt?: string }) => void;
    upsertMany: (plugins: Array<Omit<InstalledPlugin, "installedAt"> & { installedAt?: string }>) => void;
    setEnabled: (id: string, enabled: boolean) => void;
    remove: (id: string) => void;
};

function isSamePluginRecord(a: InstalledPlugin, b: Omit<InstalledPlugin, "installedAt"> & { installedAt?: string }) {
    return (
        a.id === b.id
        && a.name === b.name
        && a.version === b.version
        && a.description === b.description
        && a.url === b.url
        && a.source === b.source
        && a.enabled === b.enabled
        && Boolean(a.local) === Boolean(b.local)
        && Boolean(a.official) === Boolean(b.official)
    );
}

export const usePluginStore = create<PluginStore>()(
    persist(
        (set) => ({
            plugins: [],
            upsert: (plugin) =>
                set((state) => {
                    const existing = state.plugins.find((item) => item.id === plugin.id);
                    if (existing && isSamePluginRecord(existing, plugin)) return state;
                    const installedAt = plugin.installedAt || existing?.installedAt || new Date().toISOString();
                    const next = { ...plugin, installedAt };
                    return { plugins: existing ? state.plugins.map((item) => (item.id === plugin.id ? next : item)) : [next, ...state.plugins] };
                }),
            upsertMany: (incoming) =>
                set((state) => {
                    if (!incoming.length) return state;
                    let changed = false;
                    let nextPlugins = state.plugins;
                    for (const plugin of incoming) {
                        const existing = nextPlugins.find((item) => item.id === plugin.id);
                        if (existing && isSamePluginRecord(existing, plugin)) continue;
                        changed = true;
                        const installedAt = plugin.installedAt || existing?.installedAt || new Date().toISOString();
                        const next = { ...plugin, installedAt };
                        nextPlugins = existing
                            ? nextPlugins.map((item) => (item.id === plugin.id ? next : item))
                            : [next, ...nextPlugins];
                    }
                    return changed ? { plugins: nextPlugins } : state;
                }),
            setEnabled: (id, enabled) => set((state) => ({ plugins: state.plugins.map((item) => (item.id === id ? { ...item, enabled } : item)) })),
            remove: (id) => set((state) => ({ plugins: state.plugins.filter((item) => item.id !== id) })),
        }),
        {
            name: "infinite-canvas:plugin_store",
            storage: createJSONStorage(() => localForageStorage),
            onRehydrateStorage: () => () => {
                pluginStoreHydrated = true;
            },
        },
    ),
);

let pluginStoreHydrated = false;
usePluginStore.subscribe((state, prevState) => {
    if (!pluginStoreHydrated || state.plugins === prevState.plugins) return;
    void mirrorDesktopStateJson("plugins", { version: 0, plugins: state.plugins });
});
