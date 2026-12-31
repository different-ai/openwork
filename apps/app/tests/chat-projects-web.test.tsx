/** @jsxImportSource react */
import { afterAll, afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { WorkspaceWire } from "@openwork/types/workspace";
import type { ChatProjects } from "../src/react-app/domains/session/sidebar/chat-projects";

const ownsDom = typeof window === "undefined";
if (ownsDom) GlobalRegistrator.register({ url: "https://web.example.test/" });
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

const denAuth = await import("../src/react-app/domains/cloud/den-auth-provider");
mock.module("@/react-app/domains/cloud/den-auth-provider", () => ({ ...denAuth, useDenAuth: () => ({ status: "signed_out", isSignedIn: false, verifiedIdentity: null, user: null }) }));
const desktopConfig = await import("../src/react-app/domains/cloud/desktop-config-provider");
mock.module("@/react-app/domains/cloud/desktop-config-provider", () => ({ ...desktopConfig, useCheckDesktopRestriction: () => () => false }));
const features = await import("../src/react-app/domains/session/status/use-desktop-feature");
let flag = true;
mock.module("@/react-app/domains/session/status/use-desktop-feature", () => ({ ...features, useDesktopFeature: (key: string) => key === "chatAndProjects" && flag }));

const { createOpenworkServerClient } = await import("../src/app/lib/openwork-server");
const { setHostedWebRuntimeSource } = await import("../src/react-app/kernel/hosted-web-runtime");
const { useChatProjects } = await import("../src/react-app/shell/use-chat-projects");

const folder: WorkspaceWire = { id: "main", name: "Workspace", path: "/workspace", preset: "starter", workspaceType: "local" };
const home: WorkspaceWire = { ...folder, id: "home", name: "OpenWork Chat", path: "/data/chat-homes/chat-1", chatHome: true };

let root: Root | undefined;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  flag = true;
  setHostedWebRuntimeSource(null);
  Reflect.deleteProperty(window, "__OPENWORK_GATEWAY__");
  window.localStorage.clear();
});
afterAll(async () => {
  mock.restore();
  if (ownsDom) await GlobalRegistrator.unregister();
});

async function openWeb(runtime: "workspace" | "pending" | "cloud", savedChatHome = true, workspace = folder) {
  window.__OPENWORK_GATEWAY__ = { version: 1 };
  setHostedWebRuntimeSource({ read: () => runtime, subscribe: () => () => undefined });
  const seen: { projects?: ChatProjects; workspaces: WorkspaceWire[]; created: number } = { workspaces: [workspace], created: 0 };
  const client = {
    ...createOpenworkServerClient({ baseUrl: "https://web.example.test", token: "token" }),
    capabilities: async () => ({
      skills: { read: true, write: true, source: "openwork" as const }, plugins: { read: true, write: true },
      mcp: { read: true, write: true }, commands: { read: true, write: true }, config: { read: true, write: true },
      ...(savedChatHome ? { savedChatHome } : {}),
    }),
    createLocalWorkspace: async () => {
      seen.created += 1;
      seen.workspaces = [folder, home];
      return { activeId: home.id, workspaces: seen.workspaces };
    },
  };
  function Probe() {
    seen.projects = useChatProjects(seen.workspaces, client, async () => undefined);
    return null;
  }
  root = createRoot(document.createElement("div"));
  await act(async () => root?.render(<Probe />));
  return seen;
}

test("someone on the web is offered Projects, switches with their workspace kept, and can go back", async () => {
  const seen = await openWeb("workspace");
  expect(seen.projects).toMatchObject({ available: true, offer: true, active: false });
  await act(async () => seen.projects?.switchLayout(true));
  expect(seen.created).toBe(1);
  expect(seen.projects).toMatchObject({ active: true, homeId: home.id });
  await act(async () => seen.projects?.switchLayout(false));
  expect(seen.projects).toMatchObject({ available: true, active: false, offer: false });
  await act(async () => seen.projects?.switchLayout(true));
  expect(seen.created).toBe(1);
});

test("a web workspace that would forget its chat location on restart stays in Classic", async () => {
  const seen = await openWeb("workspace", false);
  await act(async () => seen.projects?.switchLayout(true));
  expect(seen.created).toBe(0);
  expect(seen.projects?.active).toBe(false);
});

test.each(["pending", "cloud"] as const)("web without a workspace server (%s) does not offer Projects", async (runtime) => {
  const seen = await openWeb(runtime);
  expect(seen.projects).toMatchObject({ available: false, offer: false, active: false });
});

test("the flag still turns Projects off on the web", async () => {
  flag = false;
  expect((await openWeb("workspace")).projects).toMatchObject({ available: false, offer: false });
});

test("Cloud uses its existing chat home through Projects and Classic without creating a folder", async () => {
  const workspace = { ...home, id: "cloud:org", path: "" };
  const seen = await openWeb("cloud", true, workspace);
  expect(seen.projects).toMatchObject({ available: true, active: false, homeId: workspace.id });
  await act(async () => seen.projects?.switchLayout(true));
  expect(seen.projects?.active).toBe(true);
  await act(async () => seen.projects?.switchLayout(false));
  expect(seen.projects?.active).toBe(false);
  expect(seen.created).toBe(0);
  flag = false;
  await act(async () => root?.unmount());
  root = undefined;
  expect((await openWeb("cloud", true, workspace)).projects?.available).toBe(false);
});
