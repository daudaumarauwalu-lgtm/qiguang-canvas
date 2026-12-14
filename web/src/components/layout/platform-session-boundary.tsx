import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Navigate } from "react-router-dom";

import { PLATFORM_SESSION_UNAUTHORIZED_EVENT } from "@/services/api/platform-http-error";
import { platformLoginPath, shouldRedirectToPlatformLogin } from "@/services/api/platform-session";
import { useUserStore } from "@/stores/use-user-store";

type SessionSnapshot = Parameters<typeof shouldRedirectToPlatformLogin>[0];
type SessionLocation = Pick<Location, "pathname" | "search">;

/** Make a single navigation for one anonymous/stale episode, then re-arm after recovery. */
export function createPlatformLoginRedirect(navigate: (path: string) => void, getLocation: () => SessionLocation) {
    let redirected = false;
    return (session: SessionSnapshot, destination?: "/") => {
        if (session.status === "authenticated") {
            redirected = false;
            return false;
        }
        if (!shouldRedirectToPlatformLogin(session) || redirected) return false;
        const path = destination ?? platformLoginPath(getLocation());
        try {
            navigate(path);
        } catch (error) {
            redirected = false;
            throw error;
        }
        redirected = true;
        return true;
    };
}

export function PlatformSessionBoundary({ children, publicHome = false }: { children: ReactNode; publicHome?: boolean }) {
    const { t } = useTranslation();
    const sessionStatus = useUserStore((state) => state.sessionStatus);
    const sessionFailure = useUserStore((state) => state.sessionFailure);
    const user = useUserStore((state) => state.user);
    const hydrateSession = useUserStore((state) => state.hydrateSession);
    const logoutDestination = useUserStore((state) => state.logoutDestination);
    const clearLogoutDestination = useUserStore((state) => state.clearLogoutDestination);
    const [retrying, setRetrying] = useState(false);
    const redirectToLogin = useRef(createPlatformLoginRedirect((path) => window.location.assign(path), () => window.location));

    useEffect(() => {
        void hydrateSession();
        const hydrate = () => { void hydrateSession(); };
        const hydrateWhenVisible = () => {
            if (document.visibilityState === "visible") void hydrateSession();
        };
        window.addEventListener(PLATFORM_SESSION_UNAUTHORIZED_EVENT, hydrate);
        window.addEventListener("focus", hydrate);
        window.addEventListener("online", hydrate);
        document.addEventListener("visibilitychange", hydrateWhenVisible);
        return () => {
            window.removeEventListener(PLATFORM_SESSION_UNAUTHORIZED_EVENT, hydrate);
            window.removeEventListener("focus", hydrate);
            window.removeEventListener("online", hydrate);
            document.removeEventListener("visibilitychange", hydrateWhenVisible);
        };
    }, [hydrateSession]);

    useEffect(() => {
        if (publicHome) {
            if (logoutDestination) clearLogoutDestination();
        } else {
            // Keep the existing full-page exit and its unsaved-content guard.
            redirectToLogin.current({ status: sessionStatus, user }, logoutDestination === "home" ? "/" : undefined);
        }
    }, [sessionStatus, user, publicHome, logoutDestination, clearLogoutDestination]);

    if (sessionStatus === "loading") return <main className="grid h-dvh place-items-center bg-background text-foreground" role="status">正在确认登录状态…</main>;
    if (publicHome && sessionStatus === "authenticated") return <Navigate to="/canvas" replace />;
    if (!publicHome && shouldRedirectToPlatformLogin({ status: sessionStatus, user })) {
        return null;
    }
    if (sessionStatus === "blocked") return <main className="grid h-dvh place-items-center p-6 text-center text-sm text-stone-600 dark:text-stone-300">{t("session.blocked")}</main>;
    const recovery = <div data-canvas-editor-controls className="flex flex-wrap items-center justify-center gap-3" role="status">
        <span>{sessionFailure === "timeout" ? "登录状态检查超时，请重试连接；已保留本机内容。" : t("session.unavailable")}</span>
        <button type="button" className="cursor-pointer underline underline-offset-4 disabled:opacity-50" disabled={retrying} onClick={() => {
            setRetrying(true);
            void hydrateSession().finally(() => setRetrying(false));
        }}>{retrying ? "正在连接…" : "重试连接"}</button>
        <a href={platformLoginPath(window.location)} className="underline underline-offset-4">重新登录</a>
    </div>;
    // An unknown identity must not expose a browser cache as if it were the
    // account's complete inventory. A previously confirmed account stays mounted.
    if (sessionStatus === "unavailable" && (!user || publicHome)) return <main className="grid h-dvh place-content-center gap-4 bg-background p-6 text-center text-sm text-foreground">
        <p>{publicHome ? "暂时无法确认登录状态，请重试。" : "暂时无法连接账号服务，项目列表尚未加载。"}</p>
        {recovery}
    </main>;
    return <>
        {sessionStatus === "unavailable" ? <div className="fixed bottom-4 right-4 z-50 max-w-[calc(100vw-2rem)] rounded-lg bg-background p-3 text-center text-xs text-foreground shadow-sm">{recovery}</div> : null}
        {children}
    </>;
}
