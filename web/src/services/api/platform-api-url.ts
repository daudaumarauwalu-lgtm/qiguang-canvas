/** Browser calls always use the current origin; Vite and production proxies own the upstream target. */
export const PLATFORM_API_BASE_URL = "/api/v1";

export function platformApiUrl(path: string) {
    return `${PLATFORM_API_BASE_URL}/${path.replace(/^\/+/, "")}`;
}
