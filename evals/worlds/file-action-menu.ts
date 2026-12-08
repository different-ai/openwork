import { mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { callFunctionOnSurface, connect, type Surface } from "@openwork/cdp";
import type { Seed } from "@openwork/env";
import { configureProvider } from "./chat.ts";
import { enableOrganizationCapabilities } from "./organization-capabilities.ts";
import { denForAppWeb, signedInAppWeb } from "./signed-in-app-web.ts";

export const fileName = "00-project-brief.txt";
export const fileLink = "Project brief file";
export const namedEditor = "Unavailable proof editor";
export const prompt = "Show the link to the project brief.";
const source = Buffer.from("Quarterly project brief\r\nRésumé and next steps\n");

async function readIfPresent(path: string) {
  return readFile(path).catch(() => null);
}

const providerId = "file-action-proof";
const modelId = "brief-fixture";

function modelMocks(seed: Seed) {
  return { model: seed.mock({ agentWorkloads: [{
    promptMarker: prompt, latestUserTurn: true, finalReply: `| Workspace handoff |\n| ---: |\n| [${fileLink}](${fileName}) |`, steps: [],
  }] }) };
}

async function configureBriefModel(seed: Seed, app: Surface, workspaceId: string, baseUrl: string) {
  await configureProvider(seed, app, workspaceId, providerId, modelId, { provider: {
    [providerId]: { npm: "@ai-sdk/openai-compatible", name: "File action proof model",
      options: { baseURL: `${baseUrl}/v1`, apiKey: "fixture-only" }, models: { [modelId]: { name: "File action proof model" } },
    },
  } });
}

async function captureBriefDownload(app: Surface, downloads: string) {
  const origin = new URL(app.handle.cdpUrl);
  if (!["127.0.0.1", "localhost"].includes(origin.hostname)) throw new Error("The copy destination needs an owned local browser.");
  const response = await fetch(new URL("/json/version", origin), { signal: AbortSignal.timeout(5000) });
  const version: unknown = await response.json();
  if (!version || typeof version !== "object" || !("webSocketDebuggerUrl" in version) || typeof version.webSocketDebuggerUrl !== "string") {
    throw new Error("The browser did not report its debugger socket.");
  }
  const socket = new URL(version.webSocketDebuggerUrl);
  if (socket.host !== origin.host) throw new Error("The browser reported a different debugger host.");
  const browser = await connect(socket.href);
  try {
    await browser.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloads });
  } catch (error) {
    browser.close();
    throw error;
  }
  return {
    async readCopy() {
      const copy = await readIfPresent(join(downloads, fileName));
      return copy ? { bytes: copy.length, identical: copy.equals(source) } : null;
    },
    async [Symbol.asyncDispose]() { browser.close(); },
  };
}

export async function fileActionMenuWorld(seed: Seed) {
  const folder = seed.tmpPath("file-action-menu");
  const requestedWorkspace = join(folder, "workspace");
  const dataHome = join(folder, "data");
  const configHome = join(folder, "config");
  const applications = join(dataHome, "applications");
  const commands = join(folder, "commands");
  const downloads = join(folder, "copies");
  await Promise.all([requestedWorkspace, applications, configHome, commands, downloads].map(path => mkdir(path, { recursive: true })));
  const workspacePath = await realpath(requestedWorkspace);
  const fallback = join(folder, "unexpected-fallback");
  const named = join(folder, "named-app-attempt");
  const namedBinary = join(commands, "proof-editor");
  const browserUrl = "about:blank";
  const fallbackCommand = `#!/bin/sh\nprintf '%s\\n' "$*" >> ${JSON.stringify(fallback)}\n`;
  const desktopEntry = (name: string, exec: string, mime: string) => `[Desktop Entry]\nType=Application\nName=${name}\nExec=${exec} %f\nMimeType=${mime};\n`;
  await Promise.all([
    writeFile(join(workspacePath, fileName), source),
    ...Array.from({ length: 120 }, (_, i) => writeFile(join(workspacePath, `fixture-${String(i + 1).padStart(3, "0")}.txt`), `Fixture file ${i + 1}\n`)),
    writeFile(join(applications, "proof-editor.desktop"), desktopEntry(namedEditor, namedBinary, "text/plain")),
    writeFile(namedBinary, "#!/bin/sh\nexit 0\n", { mode: 0o700 }),
    writeFile(join(applications, "proof-default.desktop"), desktopEntry("Default proof editor", join(commands, "xdg-open"), "text/plain;inode/directory")),
    writeFile(join(configHome, "mimeapps.list"), "[Default Applications]\ntext/plain=proof-default.desktop;\ninode/directory=proof-default.desktop;\n[Added Associations]\ntext/plain=proof-editor.desktop;proof-default.desktop;\n"),
    writeFile(join(commands, "xdg-open"), fallbackCommand, { mode: 0o700 }),
    writeFile(join(commands, "gio"), `#!/bin/sh\nif [ "$1" = launch ]; then printf '%s\\n' "$*" >> ${JSON.stringify(named)}; fi\nexec /usr/bin/gio "$@"\n`, { mode: 0o700 }),
  ]);
  const den = await seed.den({ mocks: modelMocks(seed) });
  const model = den.mocks.model;
  if (!model) throw new Error("The file-action proof needs a fixture model.");
  await enableOrganizationCapabilities(seed, den.admin, { unifiedFileActions: true });
  const app = await seed.desktop({ name: "file-action-menu", den, as: "admin", model: `${providerId}/${modelId}`, workspacePath,
    env: { XDG_DATA_HOME: dataHome, XDG_CONFIG_HOME: configHome, PATH: `${commands}:${process.env.PATH ?? "/usr/bin:/bin"}` },
  });
  const workspace = await seed.workspace(app, workspacePath);
  await configureBriefModel(seed, app, workspace.workspaceId, model.url);
  const session = await seed.session(app, { title: "Review the project brief" });
  const download = await captureBriefDownload(app, downloads);

  const menuOverlap = () => callFunctionOnSurface(app, () => {
    const pane = document.querySelector('[data-browser-shortcut-tab].h-full.overflow-hidden');
    const bounds = pane?.getBoundingClientRect();
    if (!bounds) return [];
    return Array.from(document.querySelectorAll('[role="menu"][data-open]')).map(menu => {
      const rect = menu.getBoundingClientRect();
      return Math.max(0, Math.min(rect.right, bounds.right) - Math.max(rect.left, bounds.left)) *
        Math.max(0, Math.min(rect.bottom, bounds.bottom) - Math.max(rect.top, bounds.top));
    });
  }, []);
  const treeFocus = () => callFunctionOnSurface(app, (name) => {
    const shadow = document.querySelector('[data-workspace-file-tree] file-tree-container')?.shadowRoot;
    const row = shadow?.querySelector(`[data-item-path="${CSS.escape(name)}"]`);
    const scroll = shadow?.querySelector("[data-file-tree-virtualized-scroll]");
    const rect = scroll?.getBoundingClientRect();
    const rowRect = row?.getBoundingClientRect();
    return { active: Boolean(row && shadow?.activeElement === row), tabIndex: row?.getAttribute("tabindex"), scrollTop: scroll?.scrollTop,
      rowPoint: rowRect && rowRect.height > 0 ? { x: rowRect.x + rowRect.width / 2, y: rowRect.y + rowRect.height / 2 } : null,
      wheel: rect ? { x: rect.x + rect.width / 2, y: rect.y + rect.height * 0.75 } : null };
  }, [fileName]);

  return { app, session, browserUrl, menuOverlap, treeFocus, ...download,
    removeNamedEditor: () => rm(namedBinary),
    async readLaunches() {
      const [attempts, other] = await Promise.all([readIfPresent(named), readIfPresent(fallback)]);
      return { named: attempts?.toString().trim().split("\n") ?? [], fallbacks: other?.toString().trim().split("\n") ?? [] };
    },
  };
}

export async function remoteFileActionMenuWorld(seed: Seed) {
  const folder = seed.tmpPath("remote-file-action-menu");
  const workspacePath = join(folder, "workspace");
  const downloads = join(folder, "downloads");
  await Promise.all([workspacePath, downloads].map(path => mkdir(path, { recursive: true })));
  await writeFile(join(workspacePath, fileName), source);
  const { den, webPort } = await denForAppWeb(seed, { mocks: modelMocks(seed) });
  const model = den.mocks.model;
  if (!model) throw new Error("The remote file-action proof needs a fixture model.");
  await enableOrganizationCapabilities(seed, den.admin, { unifiedFileActions: true });
  const { app, workspace } = await signedInAppWeb(seed, { name: "remote-file-action-menu", workspacePath, den, webPort });
  await configureBriefModel(seed, app, workspace.workspaceId, model.url);
  const session = await seed.session(app, { title: "Download the hosted project brief" });
  return { app, session, ...await captureBriefDownload(app, downloads) };
}
