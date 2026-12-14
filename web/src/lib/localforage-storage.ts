import { canvasDatabaseName } from "#canvas-database-scope";
import localforage from "localforage";
import { canvasDatabaseOpenError } from "./prepare-canvas-database";
import type { StateStorage } from "zustand/middleware";

localforage.config({
    name: canvasDatabaseName(),
    storeName: "app_state",
});

export const localForageStorage: StateStorage = {
    getItem: async (name) => {
        if (typeof window === "undefined") return null;
        try {
            return (await localforage.getItem<string>(name)) || null;
        } catch {
            return window.localStorage.getItem(name);
        }
    },
    setItem: async (name, value) => {
        if (typeof window === "undefined") return;
        try {
            await localforage.setItem(name, value);
        } catch {
            window.localStorage.setItem(name, value);
        }
    },
    removeItem: async (name) => {
        if (typeof window === "undefined") return;
        try {
            await localforage.removeItem(name);
        } catch {
            window.localStorage.removeItem(name);
        }
    },
};

// An empty fallback store cannot establish that the primary canvas library is empty.
async function ensureCanvasStorageDriver(name: string) {
    if (name !== "infinite-canvas:canvas_store") return;
    try {
        await localforage.ready();
    } catch (error) {
        throw canvasDatabaseOpenError || error;
    }
    if (localforage.driver() !== localforage.INDEXEDDB) {
        throw canvasDatabaseOpenError || new DOMException("Canvas IndexedDB unavailable", "UnknownError");
    }
}

export const localForageBusinessStorage: StateStorage & { keys: () => Promise<string[]> } = {
    getItem: async (name) => {
        if (typeof window === "undefined") return null;
        await ensureCanvasStorageDriver(name);
        return (await localforage.getItem<string>(name)) ?? null;
    },
    setItem: async (name, value) => {
        if (typeof window === "undefined") return;
        await ensureCanvasStorageDriver(name);
        await localforage.setItem(name, value);
    },
    removeItem: async (name) => {
        if (typeof window === "undefined") return;
        await ensureCanvasStorageDriver(name);
        await localforage.removeItem(name);
    },
    keys: async () => {
        if (typeof window === "undefined") return [];
        return localforage.keys();
    },
};
