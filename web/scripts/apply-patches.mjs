import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const webDir = dirname(fileURLToPath(import.meta.url));
const portalTargets = [
    resolve(webDir, "../node_modules/@rc-component/portal/es/Portal.js"),
    resolve(webDir, "../node_modules/@rc-component/portal/lib/Portal.js"),
];

const oldSnippet = `  React.useEffect(() => {
    const customizeContainer = getPortalContainer(getContainer);

    // Tell component that we check this in effect which is safe to be \`null\`
    setInnerContainer(() =>
    // React do the state update even the value is the same,
    // Use function call to force React to compare update
    customizeContainer ?? null);
  });`;

const newSnippet = `  React.useEffect(() => {
    const customizeContainer = getPortalContainer(getContainer) ?? null;
    if (innerContainer !== customizeContainer) {
      setInnerContainer(() => customizeContainer);
    }
  });`;

for (const filePath of portalTargets) {
    if (!existsSync(filePath)) continue;
    const raw = readFileSync(filePath, "utf8");
    const normalized = raw.replace(/\r\n/g, "\n");
    if (normalized.includes("if (innerContainer !== customizeContainer)")) {
        continue;
    }
    if (!normalized.includes(oldSnippet)) {
        console.warn(`[apply-patches] Skip ${filePath}: expected snippet not found`);
        continue;
    }
    const updated = normalized.replace(oldSnippet, newSnippet);
    writeFileSync(filePath, updated, "utf8");
    console.log(`[apply-patches] Patched ${filePath}`);
}
