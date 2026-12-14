import type { CanvasProject } from "@/stores/canvas/use-canvas-store";
import { canvasSaveContentFingerprint } from "@/services/canvas-save-content";

// Explicit owner instruction, 2026-10-03: discard these nine legacy bodies,
// without another backup. This is NOT proof of cloud coverage. Keep the small
// digest manifest while old browsers can reintroduce the same bodies. No titles,
// media, account identifiers or document contents are shipped in this manifest.
const retiredBodies = new Set([
    "9a12ce27fe7057c3699286865d18d2bb70dc9e9fbc30090d0fe8a203475982ba",
    "023aaa28e22d072c7948514ed87fae3eb322a6440923215ea255ea222a5f41c6",
    "e2342ff916a4f91a7f159dfeb5cdc825e9e9f5cfa54a586ff90b0ce745a17090",
    "c9db473b3d2af3d095a2a5a64adbe9678ff854c5aeabc5ac0b06590d1dfed366",
    "bcaad74c8a401d329165fcbfb2fae396e18e2b42dab33fda31f8d2cfd8a473b6",
    "e2c7594286570eacbc96ef6c1f7cece97db6cf8418cb39fec69a63525b23b162",
    "ac5d2a1cbbfab788ce590d4f2d1f4507fca7d6815380eb2cecc212499ed87203",
    "7cfdfbde0953f1d2c2b996fd6f3976201c059e44f961f15e97b9662e42d33287",
    "015cf79d31289a2b40c625cf96ead74fc03abe18bf5d329b939ffdd3dce09659",
]);

/** Whole project, including owner/cloud identity, edits and local conversations.
 * Ignore only the copy wrapper (page ID/reason/copy time), never project fields.
 * Called on recovery creation/checking, never normal node movement or saving. */
export async function isRetiredCanvasRecoveryProject(project: CanvasProject, approved: ReadonlySet<string> = retiredBodies) {
    if (!globalThis.crypto?.subtle) return false;
    const body = JSON.stringify(project, (_key, value) => value && typeof value === "object" && !Array.isArray(value)
        ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
    return approved.has(await canvasSaveContentFingerprint(body));
}
