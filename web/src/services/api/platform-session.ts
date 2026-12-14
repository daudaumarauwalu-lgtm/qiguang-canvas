import axios from "axios";

import { platformApiUrl } from "#platform-api-url";
import { platformRequestError, type PlatformHttpError } from "./platform-http-error";
import { boundedRequestSignal } from "./bounded-request-signal";

export type PlatformSessionStatus = "loading" | "authenticated" | "anonymous" | "stale" | "blocked" | "unavailable";

export type PlatformSessionUser = {
    id: string;
    name: string | null;
    email: string | null;
    role: string;
    credits: number;
    image?: string | null;
    canOpenAdmin?: boolean;
};

export type PlatformSession = {
    status: PlatformSessionStatus;
    user: PlatformSessionUser | null;
    failure?: "timeout";
};

type SessionLocation = Pick<Location, "pathname" | "search">;
type SessionPayload = { user?: unknown };

const sessionUser = (value: unknown): PlatformSessionUser | null => {
    if (!value || typeof value !== "object") return null;
    const user = value as Record<string, unknown>;
    if (typeof user.id !== "string" || (typeof user.name !== "string" && user.name !== null) || (typeof user.email !== "string" && user.email !== null) || typeof user.role !== "string" || !Number.isFinite(user.credits)) return null;
    return {
        id: user.id, name: user.name, email: user.email, role: user.role, credits: user.credits as number,
        ...(typeof user.image === "string" || user.image === null ? { image: user.image as string | null } : {}),
        ...(typeof user.canOpenAdmin === "boolean" ? { canOpenAdmin: user.canOpenAdmin } : {}),
    };
};

export const loadingPlatformSession = (): PlatformSession => ({ status: "loading", user: null });

export function sessionStateFromPayload(payload: SessionPayload): PlatformSession {
    const user = sessionUser(payload.user);
    return user ? { status: "authenticated", user } : { status: "unavailable", user: null };
}

export function sessionStateFromHttpError(error: Pick<PlatformHttpError, "status" | "code">): PlatformSession {
    if (error.status === 401 && error.code === "AUTH_SESSION_INVALID") return { status: "stale", user: null };
    if (error.status === 401 && error.code === "AUTH_REQUIRED") return { status: "anonymous", user: null };
    if (error.status === 403) return { status: "blocked", user: null };
    return { status: "unavailable", user: null };
}

export function platformLoginPath(location: SessionLocation) {
    const pathname = location.pathname.startsWith("/") ? location.pathname : "/";
    return `/login?callbackUrl=${encodeURIComponent(`${pathname}${location.search}`)}`;
}

export const shouldRedirectToPlatformLogin = (session: PlatformSession) => session.status === "anonymous" || session.status === "stale";

export async function readPlatformSession(): Promise<PlatformSession> {
    // Same 10s transport budget as an editor check. Abort the underlying read so
    // the shared account request can finish and the next reconnect can retry.
    const signal = boundedRequestSignal(undefined, 10_000);
    try {
        const response = await axios.get<SessionPayload>(platformApiUrl("session"), { withCredentials: true, signal });
        signal.throwIfAborted();
        return sessionStateFromPayload(response.data);
    } catch (error) {
        // A known account denial stays authoritative even if the deadline also fired.
        if (signal.aborted && !(axios.isAxiosError(error) && [401, 403].includes(error.response?.status || 0)))
            return { status: "unavailable", user: null, failure: "timeout" };
        if (axios.isAxiosError(error)) return sessionStateFromHttpError(platformRequestError(error.response?.data, "session request failed", error.response?.status, false));
        return { status: "unavailable", user: null };
    }
}

export async function logoutPlatformSession() {
    try {
        const response = await axios.post(platformApiUrl("session/logout"), undefined, { withCredentials: true });
        if (response.status !== 204) throw platformRequestError({ code: "SESSION_LOGOUT_INVALID_RESPONSE" }, "logout failed", response.status);
    } catch (error) {
        if (axios.isAxiosError(error)) throw platformRequestError(error.response?.data, "logout failed", error.response?.status);
        throw error;
    }
}
