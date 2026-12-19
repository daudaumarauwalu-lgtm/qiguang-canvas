const fs = require("node:fs");
const path = require("node:path");
const { app } = require("electron");

async function runBatchImportZips(win, rawTarget, { dataDir }) {
    win.webContents.once("did-finish-load", async () => {
        const results = [];
        let attached = false;
        try {
            const resolved = path.resolve(rawTarget);
            const zipPaths = fs.statSync(resolved).isDirectory()
                ? fs.readdirSync(resolved)
                    .filter((name) => name.toLowerCase().endsWith(".zip"))
                    .map((name) => path.join(resolved, name))
                    .sort((a, b) => fs.statSync(a).size - fs.statSync(b).size)
                : [resolved];

            if (!zipPaths.length) {
                throw new Error(`未找到可导入的 ZIP 画布包：${resolved}`);
            }

            let hydrated = false;
            for (let i = 0; i < 60; i += 1) {
                await new Promise((r) => setTimeout(r, 250));
                const state = await win.webContents.executeJavaScript(`(() => {
                    const main = document.querySelector("main[data-canvas-local-read]");
                    const input = document.querySelector('input[type="file"][accept*="zip"]');
                    return main && input ? {
                        localRead: main.getAttribute("data-canvas-local-read"),
                        count: Number(main.getAttribute("data-canvas-project-count") || "0"),
                        busy: main.getAttribute("data-canvas-import-busy")
                    } : null;
                })()`, true);
                if (state && state.localRead === "ready") {
                    hydrated = true;
                    break;
                }
            }
            if (!hydrated) throw new Error("画布列表未能完成本地初始化");

            win.webContents.debugger.attach("1.3");
            attached = true;
            await win.webContents.debugger.sendCommand("DOM.enable");

            for (const zipPath of zipPaths) {
                const { root } = await win.webContents.debugger.sendCommand("DOM.getDocument", { depth: -1 });
                const { nodeId } = await win.webContents.debugger.sendCommand("DOM.querySelector", {
                    nodeId: root.nodeId,
                    selector: 'input[type="file"][accept*="zip"]',
                });
                if (!nodeId) throw new Error("未找到导入文件输入框");

                const before = await win.webContents.executeJavaScript(`(() => {
                    const main = document.querySelector("main[data-canvas-local-read]");
                    return { count: Number(main?.getAttribute("data-canvas-project-count") || "0") };
                })()`, true);

                await win.webContents.debugger.sendCommand("DOM.setFileInputFiles", {
                    nodeId,
                    files: [zipPath],
                });

                const deadline = Date.now() + 240_000;
                let sawBusy = false;
                let finalState = null;
                while (Date.now() < deadline) {
                    await new Promise((r) => setTimeout(r, 250));
                    const cur = await win.webContents.executeJavaScript(`(() => {
                        const main = document.querySelector("main[data-canvas-local-read]");
                        return {
                            busy: main?.getAttribute("data-canvas-import-busy") || "0",
                            count: Number(main?.getAttribute("data-canvas-project-count") || "0"),
                            error: main?.getAttribute("data-canvas-last-import-error") || ""
                        };
                    })()`, true);
                    if (cur.busy === "1") sawBusy = true;
                    if ((sawBusy || cur.count > before.count || cur.error) && cur.busy === "0") {
                        finalState = cur;
                        break;
                    }
                }
                if (!finalState) throw new Error(`导入超时（>240秒）：${path.basename(zipPath)}`);
                results.push({
                    file: path.basename(zipPath),
                    beforeCount: before.count,
                    afterCount: finalState.count,
                    error: finalState.error,
                    ok: finalState.count > before.count && !finalState.error,
                });
            }

            await new Promise((r) => setTimeout(r, 1200));
            const allOk = results.every((item) => item.ok);
            console.log("BATCH_IMPORT_RESULT=" + JSON.stringify({ dataDir, results, allOk }));
            app.exit(allOk ? 0 : 1);
        } catch (error) {
            console.error("BATCH_IMPORT_FAILED", error);
            app.exit(1);
        } finally {
            if (attached) {
                try {
                    win.webContents.debugger.detach();
                } catch {}
            }
        }
    });
}

async function runSmokeCheck(win, { dataDir, channelsFile, getProxyInfo, getAgentMcpManager }) {
    win.webContents.once("did-finish-load", async () => {
        try {
            let probe = null;
            for (let i = 0; i < 30; i += 1) {
                await new Promise((r) => setTimeout(r, 300));
                probe = await win.webContents.executeJavaScript(`(() => ({
                    href: location.href,
                    title: document.title,
                    hasDesktopApi: Boolean(window.desktopApi && window.desktopApi.isDesktop),
                    bodyLength: (document.body.innerText || "").trim().length,
                    bodyPreview: (document.body.innerText || "").trim().slice(0, 160)
                }))()`);
                if (probe && probe.bodyLength > 0) break;
            }
            const bodyPreview = String(probe?.bodyPreview || "");
            const mcpManager = getAgentMcpManager();
            const mcpStatus = mcpManager ? mcpManager.getStatus() : null;
            const proxyInfo = getProxyInfo();
            const report = {
                ...probe,
                dataDir,
                configFileExists: fs.existsSync(channelsFile),
                hasNoLoginBlock: !bodyPreview.includes("暂时无法确认登录状态") && !bodyPreview.includes("暂时无法连接账号服务"),
                proxyBaseUrl: proxyInfo?.proxyBaseUrl || "",
                agentMcpUrl: mcpStatus?.mcpUrl || "",
                agentMcpRunning: Boolean(mcpStatus?.running),
            };
            if (process.env.QIGUANG_SMOKE_OUT) {
                fs.writeFileSync(process.env.QIGUANG_SMOKE_OUT, JSON.stringify(report, null, 2), "utf8");
            }
            console.log("SMOKE_TEST_RESULT=" + JSON.stringify(report));
            app.exit(report.hasDesktopApi && report.bodyLength > 0 && report.configFileExists && report.hasNoLoginBlock ? 0 : 1);
        } catch (error) {
            if (process.env.QIGUANG_SMOKE_OUT) {
                fs.writeFileSync(process.env.QIGUANG_SMOKE_OUT, JSON.stringify({ error: String(error) }), "utf8");
            }
            console.error("SMOKE_TEST_FAILED", error);
            app.exit(1);
        }
    });
}

async function runStorageSmokeWrite(win) {
    win.webContents.once("did-finish-load", async () => {
        try {
            let ready = false;
            for (let i = 0; i < 60; i += 1) {
                await new Promise((r) => setTimeout(r, 250));
                ready = await win.webContents.executeJavaScript("Boolean(window.__qiguangAutomationDiag && window.__qiguangAutomationDiag.isReady())", true);
                if (ready) break;
            }
            if (!ready) throw new Error("前端数据存储尚未初始化完成");

            const report = await win.webContents.executeJavaScript(`window.__qiguangAutomationDiag.runWritePhase()`, true);
            if (process.env.QIGUANG_SMOKE_OUT) {
                fs.writeFileSync(process.env.QIGUANG_SMOKE_OUT, JSON.stringify(report, null, 2), "utf8");
            }
            app.exit(report && report.ok ? 0 : 1);
        } catch (error) {
            if (process.env.QIGUANG_SMOKE_OUT) {
                fs.writeFileSync(process.env.QIGUANG_SMOKE_OUT, JSON.stringify({ ok: false, error: String(error) }, null, 2), "utf8");
            }
            console.error("STORAGE_SMOKE_WRITE_FAILED", error);
            app.exit(1);
        }
    });
}

async function runStorageSmokeVerify(win) {
    win.webContents.once("did-finish-load", async () => {
        try {
            let ready = false;
            for (let i = 0; i < 60; i += 1) {
                await new Promise((r) => setTimeout(r, 250));
                ready = await win.webContents.executeJavaScript("Boolean(window.__qiguangAutomationDiag && window.__qiguangAutomationDiag.isReady())", true);
                if (ready) break;
            }
            if (!ready) throw new Error("重启后前端数据存储尚未初始化完成");

            const expectedPath = process.env.QIGUANG_SMOKE_EXPECT || "";
            const expected = expectedPath && fs.existsSync(expectedPath)
                ? JSON.parse(fs.readFileSync(expectedPath, "utf8"))
                : {};
            const report = await win.webContents.executeJavaScript(
                `window.__qiguangAutomationDiag.runVerifyPhase(${JSON.stringify(expected)})`,
                true,
            );
            if (process.env.QIGUANG_SMOKE_OUT) {
                fs.writeFileSync(process.env.QIGUANG_SMOKE_OUT, JSON.stringify(report, null, 2), "utf8");
            }
            app.exit(report && report.ok ? 0 : 1);
        } catch (error) {
            if (process.env.QIGUANG_SMOKE_OUT) {
                fs.writeFileSync(process.env.QIGUANG_SMOKE_OUT, JSON.stringify({ ok: false, error: String(error) }, null, 2), "utf8");
            }
            console.error("STORAGE_SMOKE_VERIFY_FAILED", error);
            app.exit(1);
        }
    });
}

module.exports = {
    runBatchImportZips,
    runSmokeCheck,
    runStorageSmokeWrite,
    runStorageSmokeVerify,
};
