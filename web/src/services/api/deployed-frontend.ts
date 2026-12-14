import { boundedRequestSignal } from "./bounded-request-signal";

/** Compare this deployment's hashed entry, not the upstream project's version.
 * Parsing HTML is inert: no scripts from the response are executed. */
export function frontendEntry(html: Document, origin: string) {
    const source = html.querySelector<HTMLScriptElement>('script[type="module"][src]')?.getAttribute("src");
    if (!source) return null;
    const url = new URL(source, origin);
    return url.origin === new URL(origin).origin && /\/assets\/index-[\w-]+\.js$/.test(url.pathname) ? url.pathname : null;
}

export async function getDeployedFrontendEntry(signal?: AbortSignal) {
    const response = await fetch("/", { credentials: "same-origin", cache: "no-store", signal: boundedRequestSignal(signal, 10_000) });
    if (!response.ok || !response.headers.get("content-type")?.includes("text/html")) return null;
    return frontendEntry(new DOMParser().parseFromString(await response.text(), "text/html"), location.origin);
}
