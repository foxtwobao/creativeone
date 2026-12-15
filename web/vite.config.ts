import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv, type Plugin } from "vite";

import { parseChangelog } from "./src/lib/release";

const webDir = dirname(fileURLToPath(import.meta.url));
const localVersion = readFileSync(resolve(webDir, "../VERSION"), "utf8").trim() || "dev";
const localChangelog = readFileSync(resolve(webDir, "../CHANGELOG.md"), "utf8");

// Adapted from Infinite Canvas v1.0.0 plugins/director-desk/build.mjs (MIT).
// Keep the editor and its CSS in an isolated document, downloaded only when opened.
function directorStudio(): Plugin {
    const id = "virtual:director-studio";
    return {
        name: "director-studio",
        resolveId(source) {
            if (source === id) return "\0" + id;
        },
        async load(source) {
            if (source !== "\0" + id) return;
            const { build } = await import("esbuild");
            const result = await build({
                absWorkingDir: webDir,
                entryPoints: ["src/components/canvas/director-desk/studio/main.tsx"],
                bundle: true, write: false, metafile: true, minify: true, format: "iife",
                jsx: "automatic", outfile: "studio.js", define: { "process.env.NODE_ENV": '"production"' },
            });
            for (const file of Object.keys(result.metafile.inputs)) this.addWatchFile(resolve(webDir, file));
            const js = result.outputFiles.find(file => file.path.endsWith(".js"))!.text;
            const css = result.outputFiles.find(file => file.path.endsWith(".css"))!.text;
            const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline'; img-src data: blob:; connect-src data: blob:; worker-src blob:"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><body><div id="root">正在打开导演台…</div><script>${js.replace(/<(\/script|script|!--)/gi, "\\x3C$1")}</script></body></html>`;
            return "export default " + JSON.stringify(html);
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
        return {
        server: {
            allowedHosts: ["creative.lab.home.arpa", "creativeccpg.lab.home.arpa"],
            proxy: { "/api": { target: env.VITE_API_PROXY_TARGET || "http://127.0.0.1:4011", changeOrigin: false } },
        },
        base: process.env.VITE_BASE || "/",
        plugins: [react(), directorStudio(), localPluginsManifest(), {
            name: "watch-shared",
            configureServer(server) {
                server.watcher.add(resolve(webDir, "../shared"));
            },
        }],
        resolve: {
            alias: {
                "@": resolve(webDir, "src"),
            },
        },
        define: {
            __APP_VERSION__: JSON.stringify(localVersion),
            __APP_RELEASES__: JSON.stringify(parseChangelog(localChangelog)),
        },
    };
});
