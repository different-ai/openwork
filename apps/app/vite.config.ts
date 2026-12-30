import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { readRelease } from "../../packages/module-host/source/release.mjs";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { devOpenworkProxy } from "./dev-openwork-proxy";
import { devUiData } from "./dev-ui-data";
import { devDenProxy } from "./dev-den-proxy";
import { MCP_APP_SANDBOX_PROXY_VERSION } from "../server/src/mcp-app-sandbox";

const portValue = Number.parseInt(process.env.PORT ?? "", 10);
const devPort = Number.isFinite(portValue) && portValue > 0 ? portValue : 5173;
const allowedHosts = new Set<string>();
const envAllowedHosts = process.env.VITE_ALLOWED_HOSTS ?? "";

const addHost = (value?: string | null) => {
  const trimmed = value?.trim();
  if (!trimmed) return;
  allowedHosts.add(trimmed);
};

envAllowedHosts.split(",").forEach(addHost);
addHost(process.env.OPENWORK_PUBLIC_HOST ?? null);
const hostname = os.hostname();
addHost(hostname);
const shortHostname = hostname.split(".")[0];
if (shortHostname && shortHostname !== hostname) {
  addHost(shortHostname);
}
const appRoot = resolve(fileURLToPath(new URL(".", import.meta.url)));
const appPackagePath = resolve(appRoot, "package.json");
const desktopPackagePath = resolve(appRoot, "..", "desktop", "package.json");

function firstNonEmpty(values: Array<string | null | undefined>): string | null {
  for (const value of values) {
    const trimmed = value?.trim();
    if (trimmed) return trimmed;
  }

  return null;
}

function readLocalGitSha(): string | null {
  try {
    const output = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: appRoot,
      encoding: "utf8",
      stdio: "pipe",
    });
    return output.trim() || null;
  } catch {
    return null;
  }
}

function readPackageVersion(packagePath: string): string | null {
  if (!existsSync(packagePath)) return null;

  const parsed = JSON.parse(readFileSync(packagePath, "utf8")) as { version?: string };
  return parsed.version?.trim() || null;
}

const buildAppVersion =
  process.env.VITE_OPENWORK_APP_VERSION?.trim() ||
  readPackageVersion(desktopPackagePath) ||
  readPackageVersion(appPackagePath) ||
  "0.0.0";
const buildSha = firstNonEmpty([
  process.env.VITE_OPENWORK_BUILD_SHA,
  process.env.OPENWORK_GIT_SHA,
  process.env.VERCEL_GIT_COMMIT_SHA,
  process.env.GITHUB_SHA,
]) ?? readLocalGitSha();
const shortBuildSha = buildSha ? buildSha.slice(0, 7) : "";

const isElectronPackagedBuild = process.env.OPENWORK_ELECTRON_BUILD === "1";

export default defineConfig(({ command, isPreview }) => {
  const release = process.env.OPENWORK_UI_RELEASE
    ? readRelease(resolve(process.env.OPENWORK_UI_RELEASE), process.env.OPENWORK_UI_DIGEST) : null;
  const uiData = command === "serve" && !isPreview && process.env.VITE_OPENWORK_MODULES_DEV === "1"
    && !process.env.VITE_OPENWORK_MODULES_ACCOUNT && process.env.OPENWORK_UI_DATA;
  const denProxy = devDenProxy(command === "serve" && !isPreview ? process.env : {});
  const openworkProxy = devOpenworkProxy(command === "serve" && !isPreview ? process.env : {});
  const headlessBrowserHostSuffix = Object.keys(openworkProxy).length > 0
    ? process.env.OPENWORK_DEV_BROWSER_HOST_SUFFIX
    : undefined;
  if (headlessBrowserHostSuffix && !/^\.[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(headlessBrowserHostSuffix)) {
    throw new Error("Invalid development browser host suffix.");
  }
  return {
    base: isElectronPackagedBuild ? "./" : "/",
    ...(process.env.OPENWORK_VITE_CACHE_DIR ? { cacheDir: process.env.OPENWORK_VITE_CACHE_DIR } : {}),
    define: {
      "import.meta.env.OPENWORK_UI_DATA_ENABLED": JSON.stringify(uiData ? "1" : ""),
      "import.meta.env.OPENWORK_UI_ORGANIZATION": JSON.stringify(release?.review.organizationId ?? ""),
      "import.meta.env.OPENWORK_UI_DIGEST": JSON.stringify(release?.digest ?? ""),
      "import.meta.env.VITE_OPENWORK_APP_VERSION": JSON.stringify(buildAppVersion),
      "import.meta.env.VITE_OPENWORK_BUILD_SHA": JSON.stringify(shortBuildSha),
      "import.meta.env.VITE_OPENWORK_MCP_APP_SANDBOX_VERSION": JSON.stringify(MCP_APP_SANDBOX_PROXY_VERSION),
    },
    optimizeDeps: { include: ["react/compiler-runtime", "@openwork/codemode/local"], esbuildOptions: { target: "esnext" } },
    plugins: [
      uiData ? devUiData(resolve(uiData)) : false,
      {
        name: "reviewed-openwork-ui",
        enforce: "pre",
        load(id) {
          if (release && id.split("?")[0] === resolve(appRoot, "src/react-app/kernel/modules/reviewed.ts")) return release.client;
        },
      },
      {
        name: "openwork-dev-server-id",
        configureServer(server) {
          server.middlewares.use("/__openwork_dev_server_id", (_req, res) => {
            res.setHeader("Content-Type", "application/json");
            res.end(JSON.stringify({ appRoot }));
          });
        },
      },
      {
        name: "organization-settings-browser-adapters",
        enforce: "pre",
        resolveId(source, importer) {
          if (source === "@openwork-ee/utils") return resolve(appRoot, "../../ee/packages/utils/src/index.ts");
          if (source === "@openwork-ee/utils/typeid") return resolve(appRoot, "../../ee/packages/utils/src/typeid.ts");
          if (!importer?.includes("/ee/apps/den-web/")) return;
          if (source === "next/dynamic") return resolve(appRoot, "../../ee/packages/organization-settings/src/dynamic.ts");
          if (source === "next/navigation" || source === "next/link" || source.endsWith("/_providers/den-flow-provider")) {
            return resolve(appRoot, "../../ee/packages/organization-settings/src/navigation.tsx");
          }
          if (source.startsWith("next/") || source === "server-only") this.error("Server module in organization settings: " + source);
        },
      },
      tailwindcss(),
      react({
        babel: {
          plugins: [[createRequire(import.meta.url).resolve("babel-plugin-react-compiler"), { compilationMode: "annotation" }]],
        },
      }),
    ],
    server: {
      port: devPort,
      strictPort: true,
      ...(allowedHosts.size > 0 || headlessBrowserHostSuffix
        ? { allowedHosts: [...allowedHosts, ...(headlessBrowserHostSuffix ? [headlessBrowserHostSuffix] : [])] }
        : {}),
      proxy: {
        ...denProxy,
        ...openworkProxy,
      },
    },
    build: {
      target: "esnext",
      rollupOptions: {
        input: {
          app: resolve(appRoot, "index.html"),
        },
      },
    },
    resolve: {
      dedupe: ["react", "react-dom", "@tanstack/react-query"],
      alias: {
        "@": resolve(appRoot, "src"),
      },
    },
  };
});
