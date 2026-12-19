import { createBrowserRouter, Outlet, redirect } from "react-router-dom";

import UserLayout from "@/layouts/user-layout";
import NotFound from "@/pages/not-found";

export const router = createBrowserRouter([
    {
        path: "/",
        loader: () => redirect("/canvas"),
    },
    { path: "/projects/*", loader: ({ request }) => redirect(`/canvas${new URL(request.url).search}`) },
    {
        element: (
            <UserLayout>
                <Outlet />
            </UserLayout>
        ),
        children: [
            { path: "/image", lazy: async () => ({ Component: (await import("@/pages/image")).default }) },
            { path: "/video", lazy: async () => ({ Component: (await import("@/pages/video")).default }) },
            { path: "/assets", lazy: async () => ({ Component: (await import("@/pages/assets")).default }) },
            { path: "/canvas", lazy: async () => ({ Component: (await import("@/pages/canvas")).default }) },
            { path: "/canvas/:id", lazy: async () => ({ Component: (await import("@/pages/canvas/project")).default }) },
            { path: "/config", loader: () => redirect("/canvas") },
        ],
    },
    { path: "*", element: <NotFound /> },
]);
