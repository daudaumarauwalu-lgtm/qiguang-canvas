import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv, type Plugin, type ProxyOptions } from "vite";

import { parseChangelog } from "./src/lib/release";

const webDir = dirname(fileURLToPath(import.meta.url));
const localVersion = readFileSync(resolve(webDir, "../VERSION"), "utf8").trim() || "dev";
const localChangelog = readFileSync(resolve(webDir, "../CHANGELOG.md"), "utf8");

export function isLocalViteOrigin(origin?: string) {
    return origin === "http://localhost:3001" || origin === "http://127.0.0.1:3001";
}

function platformProxy(target: string): ProxyOptions {
    return {
        target,
        changeOrigin: true,
        ws: true,
        configure(proxy) {
            proxy.on("proxyReq", (proxyReq, request) => {
                const origin = request.headers.origin;
                if (typeof origin === "string" && isLocalViteOrigin(origin)) proxyReq.setHeader("origin", new URL(target).origin);
            });
        },
    };
}

// Expose /plugins/index.json with local plugin files from public/plugins.
// The frontend can discover and list them when enabled; development reads the directory live, while builds emit a static registry.
function localPluginsManifest(): Plugin {
    const pluginsDir = resolve(webDir, "public/plugins");
    const listLocalPlugins = () => {
        try {
            return readdirSync(pluginsDir)
                .filter((file) => file.endsWith(".js"))
                .sort()
                .map((file) => `/plugins/${file}`);
        } catch {
            return [];
        }
    };
    return {
        name: "local-plugins-manifest",
        configureServer(server) {
            server.middlewares.use("/plugins/index.json", (_req, res) => {
                res.setHeader("Content-Type", "application/json");
                res.end(JSON.stringify(listLocalPlugins()));
            });
        },
        generateBundle() {
            this.emitFile({ type: "asset", fileName: "plugins/index.json", source: JSON.stringify(listLocalPlugins()) });
        },
    };
}

export default defineConfig(({ mode }) => {
    const env = loadEnv(mode, webDir, "");
    const platformTarget = env.VITE_PLATFORM_BACKEND_URL || "http://localhost:3000";
    return {
        base: env.VITE_BASE || "/",
        plugins: [react(), localPluginsManifest()],
        server: {
            proxy: {
                "^/(?:(?:api|admin|login|register|_next|cli/authorize|qiguang-cli|generated|mcp|oauth)(?:/|\\?|$)|\\.well-known/(?:oauth-authorization-server|oauth-protected-resource)(?:\\?|$)|favicon\\.ico(?:\\?|$))": platformProxy(platformTarget),
            },
        },
        resolve: {
            alias: {
                "@": resolve(webDir, "src"),
            },
        },
        build: {
            rollupOptions: {
                output: {
                    manualChunks(id) {
                        if (!id.includes("node_modules")) return undefined;
                        if (id.includes("/antd/") || id.includes("/@ant-design/") || id.includes("/@rc-component/") || id.includes("/rc-")) return "vendor-antd";
                        if (id.includes("/lucide-react/")) return "vendor-icons";
                        if (id.includes("/react/") || id.includes("/react-dom/") || id.includes("/react-router") || id.includes("/scheduler/") || id.includes("/zustand/") || id.includes("/@tanstack/") || id.includes("/react-i18next/") || id.includes("/motion/") || id.includes("/framer-motion/") || id.includes("/radix-ui/") || id.includes("/@radix-ui/")) return "vendor-react";
                        if (id.includes("/axios/") || id.includes("/fflate/") || id.includes("/localforage/") || id.includes("/dayjs/") || id.includes("/i18next/")) return "vendor-utils";
                        return undefined;
                    },
                },
            },
        },
        define: {
            __APP_VERSION__: JSON.stringify(localVersion),
            __APP_RELEASES__: JSON.stringify(parseChangelog(localChangelog)),
        },
    };
});
