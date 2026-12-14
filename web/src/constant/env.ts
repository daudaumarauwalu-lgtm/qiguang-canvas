export const APP_VERSION = __APP_VERSION__ || "v1.0.0";

export const DOCS_URL = import.meta.env.VITE_DOC_URL || "";

// Bundled local official plugins manifest inside web/public/plugins/
export const PLUGIN_REGISTRY_URL = import.meta.env.VITE_PLUGIN_REGISTRY_URL || "/plugins/official-plugins.json";
