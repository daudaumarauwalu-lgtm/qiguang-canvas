import assert from "node:assert/strict";
import test from "node:test";

Object.defineProperty(globalThis, "localStorage", { value: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined }, configurable: true });
const { stageAgentGeneratedImages } = await import("./agent-generated-image-stage");

const sources = [
    { blob: new Blob(["a"], { type: "image/png" }), name: "a.png" },
    { blob: new Blob(["b"], { type: "image/png" }), name: "b.png" },
];

test("discard removes only the new uncommitted Agent image keys once", async () => {
    const removed: string[][] = [];
    let index = 0;
    const stage = await stageAgentGeneratedImages(sources, new AbortController().signal, {
        upload: async () => ({ storageKey: `image:stage-${++index}`, bytes: 1, mimeType: "image/png" }),
        remove: async (keys) => { removed.push(Array.from(keys)); },
    });

    await stage.discard();
    await stage.discard();
    assert.deepEqual(removed, [["image:stage-1", "image:stage-2"]]);
});

test("commit transfers ownership and prevents stage cleanup", async () => {
    const removed: string[][] = [];
    const stage = await stageAgentGeneratedImages([sources[0]], new AbortController().signal, {
        upload: async () => ({ storageKey: "image:committed", bytes: 1, mimeType: "image/png" }),
        remove: async (keys) => { removed.push(Array.from(keys)); },
    });

    stage.commit();
    await stage.discard();
    assert.deepEqual(removed, []);
});

test("a partial staging failure cleans only keys created earlier in the same batch", async () => {
    const removed: string[][] = [];
    let index = 0;
    await assert.rejects(stageAgentGeneratedImages(sources, new AbortController().signal, {
        upload: async () => {
            index += 1;
            if (index === 2) throw new Error("cancelled");
            return { storageKey: "image:first", bytes: 1, mimeType: "image/png" };
        },
        remove: async (keys) => { removed.push(Array.from(keys)); },
    }), /cancelled/);
    assert.deepEqual(removed, [["image:first"]]);
});
