import { buildPlugin } from "@infinite-canvas/plugin-sdk/build";
import { createHash } from "node:crypto";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const publicDir = new URL("../../../web/public/plugins/", import.meta.url);
const pkg = JSON.parse(await readFile(new URL("package.json", import.meta.url), "utf8"));

await buildPlugin(import.meta.url, {
    plugins: [{
        name: "panorama-delivery-record",
        setup(builder) {
            builder.onEnd(async (result) => {
                if (result.errors.length) return;
                await copyFile(new URL("node_modules/three/LICENSE", import.meta.url), new URL("three.LICENSE.txt", publicDir));
                // Match the deterministic registry emitted by Vite's production build.
                const index = JSON.parse(await readFile(new URL("index.json", publicDir), "utf8"));
                await writeFile(new URL("index.json", publicDir), JSON.stringify(index.sort()));
                const files = {};
                for (const name of ["panorama.js", "three.LICENSE.txt", "index.json"]) {
                    const bytes = await readFile(new URL(name, publicDir));
                    files[name] = { bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
                }
                await writeFile(new URL("panorama.manifest.json", publicDir), JSON.stringify({
                    id: "panorama", version: pkg.version, dependencies: pkg.dependencies, files,
                }, null, 2) + "\n");
                console.log(`[panorama] delivery record → ${fileURLToPath(publicDir)}`);
            });
        },
    }],
});
