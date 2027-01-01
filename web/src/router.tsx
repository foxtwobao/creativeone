import { lazy, Suspense } from "react";
import { createBrowserRouter, Navigate, Outlet } from "react-router-dom";
import { features } from "@/constant/features";

import { AnalyticsTracker } from "@/components/layout/analytics-tracker";
import UserLayout from "@/layouts/user-layout";
import { lazyWithReload } from "@/lib/lazy-with-reload";

const McpAuthorizePage = lazyWithReload(() => import("@/pages/mcp-authorize"));
const AssetsPage = lazyWithReload(() => import("@/pages/assets"));
const CanvasPage = lazyWithReload(() => import("@/pages/canvas"));
const CanvasProjectPage = lazyWithReload(() => import("@/pages/canvas/project"));
const ConfigPage = lazyWithReload(() => import("@/pages/config"));
const CreatePage = lazyWithReload(() => import("@/pages/create"));
const HomePage = lazyWithReload(() => import("@/pages/home"));
const NotFound = lazyWithReload(() => import("@/pages/not-found"));
const PromptsPage = lazyWithReload(() => import("@/pages/prompts"));
const UsagePage = lazyWithReload(() => import("@/pages/usage"));
const ImagePresetsPage = lazyWithReload(() => import("@/pages/admin/image-presets"));
const VideoPresetsPage = lazyWithReload(() => import("@/pages/admin/video-presets"));
const ChannelsPage = lazyWithReload(() => import("@/pages/admin/channels"));
const AdminTasksPage = lazyWithReload(() => import("@/pages/admin/tasks"));
const AdminAgentPage = lazyWithReload(() => import("@/pages/admin/agent"));
const PricingPage = lazyWithReload(() => import("@/pages/pricing"));

export const router = createBrowserRouter([
    { path: "/mcp-authorize", element: <Suspense fallback={<div className="p-6">加载中…</div>}><McpAuthorizePage /></Suspense> },
    {
        element: (
            <UserLayout>
                <AnalyticsTracker />
                <Suspense fallback={<div className="p-6">加载中…</div>}><Outlet /></Suspense>
            </UserLayout>
        ),
        children: [
            { path: "/", element: <HomePage /> },
            { path: "/create", element: <HomePage key="create" /> },
            { path: "/create/:id", element: <CreatePage /> },
            { path: "/image", element: <HomePage key="image" initialMode="image" /> },
            { path: "/studio", element: <HomePage key="studio" initialMode="image" /> },
            { path: "/audio", element: <HomePage key="audio" initialMode="audio" /> },
            { path: "/video", element: features.video ? <HomePage key="video" initialMode="video" /> : <Navigate to="/studio" replace /> },
            { path: "/usage", element: <UsagePage /> },
            { path: "/assets", element: <AssetsPage /> },
            { path: "/prompts", element: <PromptsPage /> },
            { path: "/canvas", element: features.canvas ? <CanvasPage /> : <Navigate to="/studio" replace /> },
            { path: "/canvas/:id", element: features.canvas ? <CanvasProjectPage /> : <Navigate to="/studio" replace /> },
            { path: "/config", element: <ConfigPage /> },
            { path: "/pricing", element: <PricingPage /> },
            { path: "/admin", element: <Navigate to="/admin/channels" replace /> },
            { path: "/admin/channels", element: <ChannelsPage /> },
            { path: "/admin/image-presets", element: <ImagePresetsPage /> },
            { path: "/admin/video-presets", element: <VideoPresetsPage /> },
            { path: "/admin/tasks", element: <AdminTasksPage /> },
            { path: "/admin/agent", element: <AdminAgentPage /> },
            { path: "/tasks", element: <Navigate to="/assets?view=tasks" replace /> },
        ],
    },
    { path: "*", element: <Suspense fallback={<div className="p-6">加载中…</div>}><NotFound /></Suspense> },
]);
