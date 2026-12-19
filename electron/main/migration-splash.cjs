const { BrowserWindow } = require("electron");
const {
    clearPendingDataDirMigration,
    ensureInitialConfigFiles,
    migrateDataDirAsync,
    writeJsonSafe,
} = require("../config-storage.cjs");

function formatBytesForSplash(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
    if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
    if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function buildMigrationSplashHtml(targetDir) {
    const safeTarget = String(targetDir || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");
    return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<style>
* { box-sizing: border-box; user-select: none; }
html, body {
  margin: 0; padding: 0; width: 100%; height: 100%;
  background: #141414; color: #f5f5f4;
  font-family: "Microsoft YaHei UI", "PingFang SC", system-ui, sans-serif;
  display: flex; align-items: center; justify-content: center;
  border: 1px solid rgba(255,255,255,0.1);
}
.card { width: 100%; padding: 24px 28px; }
.title { font-size: 16px; font-weight: 600; margin-bottom: 6px; }
.sub { font-size: 12px; color: #a8a29e; margin-bottom: 16px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.track { width: 100%; height: 8px; border-radius: 999px; background: rgba(255,255,255,0.1); overflow: hidden; }
.bar { width: 0%; height: 100%; border-radius: 999px; background: linear-gradient(90deg, #f59e0b, #fbbf24); transition: width 0.12s ease-out; }
.meta { margin-top: 12px; display: flex; justify-content: space-between; font-size: 12px; color: #d6d3d1; }
.tip { margin-top: 10px; font-size: 11px; color: #78716c; }
</style>
</head>
<body>
  <div class="card">
    <div class="title">正在搬迁画布和素材文件…</div>
    <div class="sub">新目录：${safeTarget}</div>
    <div class="track"><div class="bar" id="bar"></div></div>
    <div class="meta"><span id="stats">正在统计文件数量…</span><span id="pct">0%</span></div>
    <div class="tip">文件较多时需要一点时间，请勿强制关闭软件，搬迁完会自动打开画布。</div>
  </div>
  <script>
    window.__setMigrationProgress = function(percent, stats) {
      var bar = document.getElementById("bar");
      var pct = document.getElementById("pct");
      var st = document.getElementById("stats");
      if (bar) bar.style.width = percent + "%";
      if (pct) pct.textContent = percent + "%";
      if (st) st.textContent = stats;
    };
  </script>
</body>
</html>`;
}

async function runStartupMigrationWithSplash(pendingMigration, ctx) {
    if (!pendingMigration) return;
    const {
        isAutomationRun,
        appDataDir,
        dataDir,
        bundledRoot,
        resolveAppWindowIcon,
        setMigrationSplashWindow,
    } = ctx;
    let splashWin = null;
    let splashReady = false;
    let latestProgress = null;
    let finished = false;
    const hideWindow = isAutomationRun || process.env.QIGUANG_HIDE_WINDOW === "1";

    const pushProgressToSplash = () => {
        if (!splashWin || splashWin.isDestroyed() || !splashReady || !latestProgress) return;
        const { copiedFiles, totalFiles, copiedBytes, totalBytes } = latestProgress;
        const percent = totalBytes > 0
            ? Math.min(100, Math.round((copiedBytes / totalBytes) * 100))
            : totalFiles > 0
                ? Math.min(100, Math.round((copiedFiles / totalFiles) * 100))
                : 100;
        const stats = totalFiles > 0
            ? `已搬迁 ${copiedFiles} / ${totalFiles} 个文件（${formatBytesForSplash(copiedBytes)} / ${formatBytesForSplash(totalBytes)}）`
            : "正在完成目录切换…";
        void splashWin.webContents.executeJavaScript(
            `window.__setMigrationProgress && window.__setMigrationProgress(${percent}, ${JSON.stringify(stats)})`,
            true,
        ).catch(() => {});
    };

    const showTimer = hideWindow ? null : setTimeout(() => {
        if (finished) return;
        splashWin = new BrowserWindow({
            width: 460,
            height: 196,
            frame: false,
            resizable: false,
            minimizable: false,
            maximizable: false,
            closable: false,
            alwaysOnTop: true,
            center: true,
            show: false,
            backgroundColor: "#141414",
            icon: resolveAppWindowIcon(),
            title: "栖光画境 - 正在搬迁数据",
            webPreferences: {
                partition: "inmemory-migration",
                contextIsolation: true,
                nodeIntegration: false,
                sandbox: true,
            },
        });
        setMigrationSplashWindow(splashWin);
        splashWin.webContents.once("did-finish-load", () => {
            splashReady = true;
            pushProgressToSplash();
            if (!finished && splashWin && !splashWin.isDestroyed()) {
                splashWin.show();
            }
        });
        void splashWin.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(buildMigrationSplashHtml(pendingMigration.targetDir))}`);
    }, 200);

    try {
        const result = await migrateDataDirAsync(pendingMigration.sourceDir, pendingMigration.targetDir, {
            onProgress: (progress) => {
                latestProgress = progress;
                pushProgressToSplash();
            },
        });
        const shouldClearMarker = !result || ((result.failedFiles || 0) === 0);
        if (shouldClearMarker) {
            if (pendingMigration.isLegacyRescue && pendingMigration.rescueMarker) {
                writeJsonSafe(pendingMigration.rescueMarker, {
                    sourceDir: pendingMigration.sourceDir,
                    rescuedAt: new Date().toISOString(),
                    skippedReason: result?.skippedReason || undefined,
                });
            } else {
                clearPendingDataDirMigration(appDataDir);
            }
        }
        ensureInitialConfigFiles(dataDir, bundledRoot);
    } catch {
        // Keep pending marker intact so migration can retry cleanly on next launch
    } finally {
        finished = true;
        if (showTimer) clearTimeout(showTimer);
        if (splashWin && !splashWin.isDestroyed()) {
            splashWin.destroy();
        }
        setMigrationSplashWindow(null);
    }
}

module.exports = {
    formatBytesForSplash,
    buildMigrationSplashHtml,
    runStartupMigrationWithSplash,
};
