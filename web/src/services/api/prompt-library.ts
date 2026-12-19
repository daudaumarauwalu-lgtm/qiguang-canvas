import localforage from "localforage";
import { canvasDatabaseName } from "#canvas-database-scope";
import { mirrorDesktopStateJson, readDesktopStateJson } from "@/services/desktop-state-mirror";

export type PromptLibraryItem = {
    id: string;
    title: string;
    content: string;
    sortOrder: number;
    revision: string;
    source?: "system";
    modified?: boolean;
    stateRevision?: string;
};

const promptStore = localforage.createInstance({
    name: canvasDatabaseName(),
    storeName: "local_prompt_library",
});

const INITIALIZED_KEY = "__initialized__";
const ITEMS_KEY = "items";

const DEFAULT_PROMPTS: PromptLibraryItem[] = [
    {
        id: "preset-cinematic-portrait",
        title: "电影感人物特写",
        content: "电影质感镜头，黄昏逆光暖色调，柔和景深虚化，细腻皮肤纹理，85mm 定焦镜头，胶片颗粒感，高画质",
        sortOrder: 0,
        revision: "1",
    },
    {
        id: "preset-product-studio",
        title: "极简商业产品摄影",
        content: "极简工业设计产品摄影，浅米色哑光背景，柔和漫反射棚拍主光，微距质感细节，干净高级构图",
        sortOrder: 1,
        revision: "1",
    },
    {
        id: "preset-anime-scene",
        title: "新海诚风治愈场景",
        content: "日系动画电影背景美术，通透湛蓝天空与积雨云，阳光透过树叶的光斑，微风吹拂的街道，色彩明快细腻",
        sortOrder: 2,
        revision: "1",
    },
    {
        id: "preset-video-camera",
        title: "视频运镜参考词",
        content: "缓慢推进的中景镜头，主体稳定居中，背景光线随风轻微晃动，自然真实的物理动态与连贯光影变化",
        sortOrder: 3,
        revision: "1",
    },
];

async function readLocalItems(): Promise<PromptLibraryItem[]> {
    const initialized = await promptStore.getItem<boolean>(INITIALIZED_KEY);
    const saved = await promptStore.getItem<PromptLibraryItem[]>(ITEMS_KEY);
    if (!initialized && (!Array.isArray(saved) || saved.length === 0)) {
        const disk = await readDesktopStateJson<{ items?: PromptLibraryItem[] }>("prompt-library");
        if (disk && Array.isArray(disk.items)) {
            await promptStore.setItem(ITEMS_KEY, disk.items);
            await promptStore.setItem(INITIALIZED_KEY, true);
            return disk.items.map((item) => ({ ...item }));
        }
        await promptStore.setItem(ITEMS_KEY, DEFAULT_PROMPTS);
        await promptStore.setItem(INITIALIZED_KEY, true);
        void mirrorDesktopStateJson("prompt-library", { schemaVersion: 1, initialized: true, items: DEFAULT_PROMPTS });
        return DEFAULT_PROMPTS.map((item) => ({ ...item }));
    }
    return Array.isArray(saved) ? saved.map((item) => ({ ...item })) : [];
}

async function writeLocalItems(items: PromptLibraryItem[]): Promise<void> {
    await promptStore.setItem(INITIALIZED_KEY, true);
    await promptStore.setItem(ITEMS_KEY, items);
    void mirrorDesktopStateJson("prompt-library", { schemaVersion: 1, initialized: true, items });
}

export function decodeItem(value: unknown): PromptLibraryItem {
    const item = (value || {}) as PromptLibraryItem;
    return {
        id: String(item.id || ""),
        title: String(item.title || ""),
        content: String(item.content || ""),
        sortOrder: Number.isInteger(item.sortOrder) ? item.sortOrder : 0,
        revision: String(item.revision || "1"),
    };
}

export async function listPromptLibrary(_signal?: AbortSignal): Promise<PromptLibraryItem[]> {
    const items = await readLocalItems();
    return items.sort((a, b) => a.sortOrder - b.sortOrder);
}

export async function savePromptLibraryItem(
    item: PromptLibraryItem,
    expected: PromptLibraryItem | null,
    _expectedAccountId: string,
    _signal?: AbortSignal,
): Promise<PromptLibraryItem> {
    const items = await readLocalItems();
    const nextRevision = String((Number(expected?.revision || item.revision || 0) || 0) + 1);
    const saved: PromptLibraryItem = {
        ...item,
        revision: nextRevision,
    };
    const index = items.findIndex((entry) => entry.id === item.id);
    if (index >= 0) {
        items[index] = { ...items[index], ...saved };
    } else {
        saved.sortOrder = items.length;
        items.push(saved);
    }
    await writeLocalItems(items);
    return saved;
}

export async function deletePromptLibraryItem(
    item: PromptLibraryItem,
    _expectedAccountId: string,
    _signal?: AbortSignal,
): Promise<void> {
    const items = await readLocalItems();
    const next = items
        .filter((entry) => entry.id !== item.id)
        .map((entry, idx) => ({ ...entry, sortOrder: idx }));
    await writeLocalItems(next);
}

export async function savePromptLibraryOrder(
    _expectedIds: string[],
    orderedIds: string[],
    _expectedAccountId: string,
    _signal?: AbortSignal,
): Promise<void> {
    const items = await readLocalItems();
    const byId = new Map(items.map((item) => [item.id, item]));
    const reordered: PromptLibraryItem[] = [];
    orderedIds.forEach((id, idx) => {
        const found = byId.get(id);
        if (found) {
            reordered.push({ ...found, sortOrder: idx });
            byId.delete(id);
        }
    });
    for (const rest of byId.values()) {
        reordered.push({ ...rest, sortOrder: reordered.length });
    }
    await writeLocalItems(reordered);
}

export function mergePromptLibraryRead(before: PromptLibraryItem[], current: PromptLibraryItem[], latest: PromptLibraryItem[]) {
    const started = new Map(before.map((item) => [item.id, item]));
    const now = new Map(current.map((item) => [item.id, item]));
    const remoteIds = new Set(latest.map((item) => item.id));
    const merged = latest.flatMap((item) => {
        const local = now.get(item.id);
        if (!local && started.has(item.id)) return [];
        return [local && local !== started.get(item.id) ? { ...local, sortOrder: item.sortOrder } : item];
    });
    for (const item of current) if (!remoteIds.has(item.id) && !started.has(item.id)) merged.push(item);
    return merged;
}

export async function listSystemPrompts(_signal?: AbortSignal, version?: string): Promise<{ items?: PromptLibraryItem[]; version: string; unchanged?: boolean }> {
    return { version: version || "local", unchanged: true, items: [] };
}

export async function writeSystemPrompt(
    item: PromptLibraryItem,
    _base: PromptLibraryItem,
    _accountId: string,
    _kind: "save" | "reset",
    _operationId: string,
    _signal?: AbortSignal,
) {
    return item;
}
