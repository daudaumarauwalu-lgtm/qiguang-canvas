import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const esbuild = require(path.resolve("plugins/canvas/registry/node_modules/esbuild"));

function installStorageMock() {
    const map = new Map();
    const memStorage = {
        getItem: (k) => (map.has(String(k)) ? map.get(String(k)) : null),
        setItem: (k, v) => {
            map.set(String(k), String(v));
        },
        removeItem: (k) => {
            map.delete(String(k));
        },
        clear: () => {
            map.clear();
        },
    };
    Object.defineProperty(globalThis, "localStorage", { value: memStorage, configurable: true, writable: true });
    Object.defineProperty(globalThis, "sessionStorage", { value: memStorage, configurable: true, writable: true });
}

async function bundleTsModule(entryRelPath, prefix) {
    installStorageMock();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    const outFile = path.join(tmpDir, "bundle.cjs");
    await esbuild.build({
        entryPoints: [path.resolve(entryRelPath)],
        outfile: outFile,
        bundle: true,
        format: "cjs",
        platform: "node",
        alias: {
            "@": path.resolve("web/src"),
            "#canvas-database-scope": path.resolve("web/src/lib/canvas-database-scope.ts"),
            "#platform-api-url": path.resolve("web/src/services/api/platform-api-url.ts"),
        },
        define: {
            __APP_VERSION__: '"v1.0.0"',
            __APP_RELEASES__: "[]",
        },
    });
    const mod = require(outFile);
    return { mod, cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }) };
}

test("parseQiguangPricingResponse 提取结构化定价并保留已有勾选顺序", async () => {
    const { mod, cleanup } = await bundleTsModule("web/src/lib/qiguang-relay-preset.ts", "qg-pricing-");
    try {
        const parsed = mod.parseQiguangPricingResponse(
            {
                success: true,
                pricing_version: "v2",
                recharge_wechat: "wx_custom_sync_01",
                group_ratio: { 稳定: 1, 特惠: 2 },
                usable_group: { 稳定: "稳定", 特惠: "特惠" },
                data: [
                    {
                        model_name: "gemini-3-pro-image-preview",
                        media_kind: "image",
                        quota_type: 1,
                        model_price: 0.18,
                        enable_groups: ["稳定"],
                    },
                    {
                        model_name: "seedance2.5-A",
                        media_kind: "video",
                        quota_type: 0,
                        billing_mode: "tiered_expr",
                        resolution_prices: { "480p": 0.25, "720p": 0.47, "1080p": 0.81, "4k": 1.96 },
                        enable_groups: ["稳定", "特惠"],
                    },
                    {
                        model_name: "happywan-fixed-nv",
                        media_kind: "video",
                        quota_type: 1,
                        model_price: 3.9,
                        resolution_prices: { "480p": 3.9, "720p": 8.87, "1080p": 16.56 },
                        enable_groups: ["稳定"],
                    },
                ],
            },
            [
                {
                    id: "gemini-3-pro-image-preview@稳定",
                    name: "gemini-3-pro-image-preview",
                    capability: "image",
                    group: "稳定",
                    selected: true,
                    selectionOrder: 3,
                },
            ],
        );

        assert.equal(parsed.rechargeWechat, "wx_custom_sync_01");

        const img = parsed.models.find((m) => m.id === "gemini-3-pro-image-preview@稳定");
        assert.equal(img.selected, true);
        assert.equal(img.selectionOrder, 3);
        assert.deepEqual(img.pricing, { quotaType: 1, modelPrice: 0.18, groupRatio: 1 });

        const vidPromo = parsed.models.find((m) => m.id === "seedance2.5-A@特惠");
        assert.equal(vidPromo.selected, false);
        assert.equal(vidPromo.selectionOrder, undefined);
        assert.deepEqual(vidPromo.pricing, {
            quotaType: 0,
            billingMode: "tiered_expr",
            resolutionPrices: { "480p": 0.25, "720p": 0.47, "1080p": 0.81, "4k": 1.96 },
            groupRatio: 2,
        });

        const fixedVid = parsed.models.find((m) => m.id === "happywan-fixed-nv@稳定");
        assert.deepEqual(fixedVid.pricing, {
            quotaType: 1,
            modelPrice: 3.9,
            resolutionPrices: { "480p": 3.9, "720p": 8.87, "1080p": 16.56 },
            groupRatio: 1,
        });
    } finally {
        cleanup();
    }
});

test("estimateQiguangModelPrice 正确计算图片多张、阶梯视频、固定按条视频、音频及对话模型", async () => {
    const { mod, cleanup } = await bundleTsModule("web/src/lib/qiguang-relay-preset.ts", "qg-estimate-");
    try {
        const imageModel = {
            id: "gemini-3-pro-image-preview@稳定",
            name: "gemini-3-pro-image-preview",
            capability: "image",
            pricing: { quotaType: 1, modelPrice: 0.18, groupRatio: 1 },
        };
        assert.equal(mod.estimateQiguangModelPrice(imageModel, { mode: "image", count: 1 }).amount, 0.18);
        assert.equal(mod.estimateQiguangModelPrice(imageModel, { mode: "image", count: 4 }).amount, 0.72);
        assert.equal(mod.formatQiguangPrice(0.18), "¥0.18");

        const videoModel = {
            id: "seedance2.5-A@稳定",
            name: "seedance2.5-A",
            capability: "video",
            pricing: {
                quotaType: 0,
                billingMode: "tiered_expr",
                resolutionPrices: { "480p": 0.25, "720p": 0.47, "1080p": 0.81, "4k": 1.96 },
                groupRatio: 1,
            },
        };
        assert.equal(mod.estimateQiguangModelPrice(videoModel, { mode: "video", vquality: "480", videoSeconds: 6 }).amount, 1.5);
        assert.equal(mod.estimateQiguangModelPrice(videoModel, { mode: "video", vquality: "720", videoSeconds: 6 }).amount, 2.82);
        assert.equal(mod.estimateQiguangModelPrice(videoModel, { mode: "video", vquality: "1080", videoSeconds: 10 }).amount, 8.1);
        assert.equal(mod.estimateQiguangModelPrice(videoModel, { mode: "video", vquality: "4k", videoSeconds: 5 }).amount, 9.8);
        // Seconds > 30 clamped to 30 for seedance2.5-A
        assert.equal(mod.estimateQiguangModelPrice(videoModel, { mode: "video", vquality: "480", videoSeconds: 99 }).amount, 7.5);

        const promoVideoModel = {
            ...videoModel,
            pricing: { ...videoModel.pricing, groupRatio: 2 },
        };
        assert.equal(mod.estimateQiguangModelPrice(promoVideoModel, { mode: "video", vquality: "480", videoSeconds: 4 }).amount, 2);

        const fixedVideoModel = {
            id: "happywan-fixed-nv@稳定",
            name: "happywan-fixed-nv",
            capability: "video",
            pricing: {
                quotaType: 1,
                modelPrice: 3.9,
                resolutionPrices: { "480p": 3.9, "720p": 8.87, "1080p": 16.56 },
                groupRatio: 1,
            },
        };
        assert.equal(mod.estimateQiguangModelPrice(fixedVideoModel, { mode: "video", vquality: "480", videoSeconds: 20 }).amount, 3.9);
        assert.equal(mod.estimateQiguangModelPrice(fixedVideoModel, { mode: "video", vquality: "720", videoSeconds: 20 }).amount, 8.87);
        assert.equal(mod.estimateQiguangModelPrice(fixedVideoModel, { mode: "video", vquality: "1080", videoSeconds: 45 }).amount, 16.56);

        const audioModel = {
            id: "seed-audio-1.5@稳定",
            name: "seed-audio-1.5",
            capability: "audio",
            pricing: { quotaType: 1, modelPrice: 2.09, groupRatio: 1 },
        };
        assert.equal(mod.estimateQiguangModelPrice(audioModel, { mode: "audio" }).amount, 2.09);

        const textModel = {
            id: "gpt-4o@稳定",
            name: "gpt-4o",
            capability: "text",
        };
        assert.equal(mod.estimateQiguangModelPrice(textModel, { mode: "text" }), null);

        // Fallback description parsing when pricing object is missing
        const legacyDescModel = {
            id: "custom-legacy-video@稳定",
            name: "custom-legacy-video",
            capability: "video",
            groupTag: "x1.5",
            description: "栖光售价：480p 0.2元/秒，720p 0.4元/秒。",
        };
        assert.equal(mod.estimateQiguangModelPrice(legacyDescModel, { mode: "video", vquality: "720", videoSeconds: 5 }).amount, 3);
    } finally {
        cleanup();
    }
});

test("parseQiguangBalancePayload 正确换算 New API 令牌与用户余额", async () => {
    const { mod, cleanup } = await bundleTsModule("web/src/stores/use-qiguang-balance-store.ts", "qg-balance-");
    try {
        const parsed = mod.parseQiguangBalancePayload(
            {
                code: true,
                message: "ok",
                data: {
                    object: "token_usage",
                    name: "默认密钥",
                    total_available: 98890000,
                    unlimited_quota: true,
                },
            },
            { quotaPerUnit: 500000, exchangeRate: 1, currencySymbol: "¥" },
        );
        assert.deepEqual(parsed, {
            balance: 197.78,
            currencySymbol: "¥",
            unlimitedQuota: true,
            tokenName: "默认密钥",
            balanceSource: "token",
        });

        // 无限额度且允许查询用户额度 -> 返回用户账号真实余额
        assert.deepEqual(
            mod.parseQiguangBalancePayload(
                {
                    code: true,
                    data: {
                        name: "画布专用",
                        total_available: 0,
                        unlimited_quota: true,
                        user_quota: { total_available: 25000000 },
                    },
                },
                { quotaPerUnit: 500000, exchangeRate: 1, currencySymbol: "¥" },
            ),
            {
                balance: 50,
                currencySymbol: "¥",
                unlimitedQuota: true,
                tokenName: "画布专用",
                balanceSource: "user",
            },
        );

        // 有限额度且同时返回用户额度 -> 取两者最小值
        assert.deepEqual(
            mod.parseQiguangBalancePayload(
                {
                    code: true,
                    data: {
                        name: "限额密钥",
                        total_available: 10000000,
                        unlimited_quota: false,
                        user_quota: { total_available: 25000000 },
                    },
                },
                { quotaPerUnit: 500000, exchangeRate: 1, currencySymbol: "¥" },
            ),
            {
                balance: 20,
                currencySymbol: "¥",
                unlimitedQuota: false,
                tokenName: "限额密钥",
                balanceSource: "token",
            },
        );

        // 无限额度且无 user_quota、total_available=0 -> balance 为 null，不误报 ¥0.00
        assert.deepEqual(
            mod.parseQiguangBalancePayload(
                {
                    code: true,
                    data: {
                        name: "默认无限",
                        total_available: 0,
                        unlimited_quota: true,
                    },
                },
                { quotaPerUnit: 500000, exchangeRate: 1, currencySymbol: "¥" },
            ),
            {
                balance: null,
                currencySymbol: "¥",
                unlimitedQuota: true,
                tokenName: "默认无限",
                balanceSource: "token",
            },
        );

        // 账单接口 CUSTOM 模式计算真实余额
        assert.deepEqual(
            mod.parseQiguangBalancePayload(
                { hard_limit_usd: 170, total_usage: 12000 },
                { quotaPerUnit: 500000, exchangeRate: 1, currencySymbol: "¥", quotaDisplayType: "CUSTOM" },
            ),
            {
                balance: 50,
                currencySymbol: "¥",
                unlimitedQuota: false,
                tokenName: "",
                balanceSource: "billing",
            },
        );

        // 账单接口 100000000 占位值 -> 识别为无限额度，不显示一亿元
        assert.deepEqual(
            mod.parseQiguangBalancePayload(
                { hard_limit_usd: 100000000, total_usage: 0 },
                { quotaPerUnit: 500000, exchangeRate: 1, currencySymbol: "¥", quotaDisplayType: "CUSTOM" },
            ),
            {
                balance: null,
                currencySymbol: "¥",
                unlimitedQuota: true,
                tokenName: "",
                balanceSource: "billing",
            },
        );
    } finally {
        cleanup();
    }
});

test("fetchQiguangBalance 在无限额度令牌下回退账单接口并过滤 1 亿占位值", async () => {
    const { mod, cleanup } = await bundleTsModule("web/src/stores/use-qiguang-balance-store.ts", "qg-balance-fetch-");
    const origFetch = globalThis.fetch;
    const makeJsonRes = (body, status = 200) => ({
        ok: status >= 200 && status < 300,
        status,
        text: async () => JSON.stringify(body),
        json: async () => body,
    });

    try {
        // 场景 A：账单接口返回真实用户余额 50
        globalThis.fetch = async (url) => {
            const u = String(url);
            if (u.endsWith("/api/status")) {
                return makeJsonRes({
                    success: true,
                    data: {
                        quota_per_unit: 500000,
                        custom_currency_exchange_rate: 1,
                        custom_currency_symbol: "¥",
                        quota_display_type: "CUSTOM",
                    },
                });
            }
            if (u.endsWith("/api/usage/token/")) {
                return makeJsonRes({
                    code: true,
                    data: { name: "无限密钥A", total_available: 0, unlimited_quota: true },
                });
            }
            if (u.endsWith("/v1/dashboard/billing/subscription")) {
                return makeJsonRes({ hard_limit_usd: 170 });
            }
            if (u.endsWith("/v1/dashboard/billing/usage")) {
                return makeJsonRes({ total_usage: 12000 });
            }
            return makeJsonRes({ error: "unexpected" }, 404);
        };

        const resA = await mod.fetchQiguangBalance("https://mock-a.qiguang.test", "sk-test-a");
        assert.deepEqual(resA, {
            balance: 50,
            currencySymbol: "¥",
            unlimitedQuota: true,
            tokenName: "无限密钥A",
            balanceSource: "billing",
        });

        // 场景 B：账单接口返回 100000000 占位值
        globalThis.fetch = async (url) => {
            const u = String(url);
            if (u.endsWith("/api/status")) {
                return makeJsonRes({
                    success: true,
                    data: {
                        quota_per_unit: 500000,
                        custom_currency_exchange_rate: 1,
                        custom_currency_symbol: "¥",
                        quota_display_type: "CUSTOM",
                    },
                });
            }
            if (u.endsWith("/api/usage/token/")) {
                return makeJsonRes({
                    code: true,
                    data: { name: "无限密钥B", total_available: 0, unlimited_quota: true },
                });
            }
            if (u.endsWith("/v1/dashboard/billing/subscription")) {
                return makeJsonRes({ hard_limit_usd: 100000000 });
            }
            if (u.endsWith("/v1/dashboard/billing/usage")) {
                return makeJsonRes({ total_usage: 500 });
            }
            return makeJsonRes({ error: "unexpected" }, 404);
        };

        const resB = await mod.fetchQiguangBalance("https://mock-b.qiguang.test", "sk-test-b");
        assert.deepEqual(resB, {
            balance: null,
            currencySymbol: "¥",
            unlimitedQuota: true,
            tokenName: "无限密钥B",
            balanceSource: "token",
        });
    } finally {
        globalThis.fetch = origFetch;
        cleanup();
    }
});

test("模型勾选顺序递增重排与画布下拉列表排序一致", async () => {
    const { mod, cleanup } = await bundleTsModule("web/src/stores/use-config-store.ts", "qg-order-");
    try {
        let channels = [
            {
                id: "qiguang-official",
                name: "栖光中转站",
                enabled: true,
                baseUrl: "https://qiguanghuajing.org",
                apiKey: "sk-1",
                apiFormat: "openai",
                models: [
                    { id: "m-a", name: "m-a", capability: "image", selected: false },
                    { id: "m-b", name: "m-b", capability: "image", selected: false },
                ],
            },
            {
                id: "third-party",
                name: "第三方",
                enabled: true,
                baseUrl: "https://third.example.com",
                apiKey: "sk-2",
                apiFormat: "openai",
                models: [
                    { id: "m-c", name: "m-c", capability: "image", selected: false },
                    { id: "m-d", name: "m-d", capability: "video", selected: false },
                ],
            },
        ];

        // 1. No built-in models selected yet: third-party models start cleanly at 1, 2 in click order
        let thirdOnly = mod.toggleChannelModelSelection(channels, "third-party", "m-c");
        let orderMap = mod.getModelSelectionOrderMap(thirdOnly);
        assert.equal(orderMap.get("third-party::m-c"), 1);

        // 2. Select built-in models m-a, m-b -> built-in models ALWAYS rank before third-party models
        channels = mod.toggleChannelModelSelection(thirdOnly, "qiguang-official", "m-a");
        channels = mod.toggleChannelModelSelection(channels, "qiguang-official", "m-b");

        orderMap = mod.getModelSelectionOrderMap(channels);
        assert.equal(orderMap.get("qiguang-official::m-a"), 1);
        assert.equal(orderMap.get("qiguang-official::m-b"), 2);
        assert.equal(orderMap.get("third-party::m-c"), 3);
        assert.deepEqual(mod.selectableModelsByCapability({ ...mod.defaultConfig, channels }, "image"), [
            "qiguang-official::m-a",
            "qiguang-official::m-b",
            "third-party::m-c",
        ]);

        // 3. Uncheck #1 (m-a) -> remaining compact to 1 (m-b), 2 (m-c)
        channels = mod.toggleChannelModelSelection(channels, "qiguang-official", "m-a");
        orderMap = mod.getModelSelectionOrderMap(channels);
        assert.equal(orderMap.get("qiguang-official::m-a"), undefined);
        assert.equal(orderMap.get("qiguang-official::m-b"), 1);
        assert.equal(orderMap.get("third-party::m-c"), 2);

        // 4. Re-check m-a -> becomes #2 (end of built-in tier), third-party m-c shifts to #3
        channels = mod.toggleChannelModelSelection(channels, "qiguang-official", "m-a");
        const cfg = { ...mod.defaultConfig, channels };
        orderMap = mod.getModelSelectionOrderMap(channels);
        assert.equal(orderMap.get("qiguang-official::m-b"), 1);
        assert.equal(orderMap.get("qiguang-official::m-a"), 2);
        assert.equal(orderMap.get("third-party::m-c"), 3);
        assert.deepEqual(mod.selectableModelsByCapability(cfg, "image"), [
            "qiguang-official::m-b",
            "qiguang-official::m-a",
            "third-party::m-c",
        ]);

        // 5. Group/batch select m-d (video) on third-party -> becomes #4, below built-in and after m-c
        channels = mod.setChannelModelsSelection(channels, "third-party", (m) => m.capability === "video", true);
        orderMap = mod.getModelSelectionOrderMap(channels);
        assert.equal(orderMap.get("third-party::m-d"), 4);
    } finally {
        cleanup();
    }
});

test("配置单导出导入完整保留 pricing 与 selectionOrder", async () => {
    const { mod, cleanup } = await bundleTsModule("web/src/lib/channel-config-manifest.ts", "qg-manifest-pricing-");
    try {
        const exported = mod.exportDesensitizedManifest([
            {
                id: "qiguang-official",
                name: "栖光中转站",
                builtIn: true,
                enabled: true,
                baseUrl: "https://qiguanghuajing.org",
                apiKey: "sk-secret",
                apiFormat: "openai",
                models: [
                    {
                        id: "gemini-3-pro-image-preview@稳定",
                        name: "gemini-3-pro-image-preview",
                        capability: "image",
                        selected: true,
                        selectionOrder: 2,
                        pricing: { quotaType: 1, modelPrice: 0.18, groupRatio: 1 },
                    },
                ],
            },
        ]);
        assert.equal(exported.channels[0].apiKey, "");
        assert.equal(exported.channels[0].models[0].selectionOrder, 2);
        assert.deepEqual(exported.channels[0].models[0].pricing, { quotaType: 1, modelPrice: 0.18, groupRatio: 1 });

        const merged = mod.mergeImportedManifest({ channels: [] }, JSON.stringify(exported));
        assert.equal(merged.manifest.channels[0].models[0].selectionOrder, 2);
        assert.deepEqual(merged.manifest.channels[0].models[0].pricing, { quotaType: 1, modelPrice: 0.18, groupRatio: 1 });
    } finally {
        cleanup();
    }
});

test("parseQiguangPricingResponse 同步后台展示名称 display_name 与 buildChannelRequestHeaders 自动标识画布来源", async () => {
    const { mod: presetMod, cleanup: cleanupPreset } = await bundleTsModule("web/src/lib/qiguang-relay-preset.ts", "qg-disp-");
    const { mod: cfgMod, cleanup: cleanupCfg } = await bundleTsModule("web/src/stores/use-config-store.ts", "qg-hdr-");
    try {
        const parsed = presetMod.parseQiguangPricingResponse({
            success: true,
            data: [
                {
                    model_name: "nano-banana-3",
                    display_name: "Nano Banana 3（超清特惠）",
                    media_kind: "image",
                    enable_groups: ["便宜"],
                },
            ],
        });
        assert.equal(parsed.models[0].name, "nano-banana-3");
        assert.equal(parsed.models[0].displayName, "Nano Banana 3（超清特惠）");

        const qgHeaders = cfgMod.buildChannelRequestHeaders({
            id: "qiguang-official",
            baseUrl: "https://qiguanghuajing.org",
        });
        assert.equal(qgHeaders["X-Qiguang-Client"], "qiguang-canvas");

        const thirdHeaders = cfgMod.buildChannelRequestHeaders({
            id: "third-party",
            baseUrl: "https://third.example.com",
        });
        assert.equal(thirdHeaders["X-Qiguang-Client"], undefined);
    } finally {
        cleanupPreset();
        cleanupCfg();
    }
});
