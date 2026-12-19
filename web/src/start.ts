import { prepareCanvasDatabase } from "./lib/prepare-canvas-database";
import { restoreDesktopStateBeforeBoot } from "./services/desktop-state-mirror";

const root = document.getElementById("root")!;
function showBlocked() {
    root.textContent = "正在更新本机草稿存储，请稍候…";
}

async function start() {
    try {
        await prepareCanvasDatabase(showBlocked);
    } catch (error) {
        console.warn("canvas_database_prepare_failed", error instanceof Error ? error.name : "unknown");
    }
    try {
        await restoreDesktopStateBeforeBoot();
    } catch (error) {
        console.warn("desktop_state_restore_failed", error instanceof Error ? error.name : "unknown");
    }
    await import("./main");
}

void start();
