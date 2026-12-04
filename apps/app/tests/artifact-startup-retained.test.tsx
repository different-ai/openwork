/** @jsxImportSource react */
import { afterAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { checkArtifactConversationEngine, createArtifactConversation } from "@/react-app/domains/dashboard/artifact-conversation";
import { RetainedArtifactSurface } from "@/react-app/domains/dashboard/retained-artifact-surface";

GlobalRegistrator.register({ url: "https://app.invalid/" });
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
afterAll(() => GlobalRegistrator.unregister());

mock.module("@/react-app/domains/apps/use-apps", () => ({
  useSavedApps: () => ({ scope: [], available: false, query: { isSuccess: true } }),
}));
mock.module("@/react-app/domains/dashboard/built-dashboard-apps", () => ({
  useBuiltDashboardApps: () => ({ apps: [], ids: [], scope: [], cacheScopeKey: "fixture", identityVerified: true, query: { isSuccess: true } }),
}));
mock.module("@/react-app/domains/dashboard/dashboard-apps", () => ({ SavedDashboardApp: () => null }));
mock.module("@/react-app/domains/dashboard/mcp-app-tile", () => ({ McpAppTile: () => null }));
mock.module("@/react-app/domains/apps/built-app-share-button", () => ({ BuiltAppShareDialog: () => null }));
mock.module("@/components/chat/mcp-app-tool-change", () => ({ mcpAppToolRepairPrompt: () => "" }));

const { ArtifactsPage } = await import("@/react-app/domains/dashboard/artifacts-page");

test("the retained Artifacts page clears recovery after a sidebar open and isolates each target's controls", async () => {
  const controller = createArtifactConversation<{ id: string }>();
  const cache = new QueryClient();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const post = Promise.withResolvers<{ id: string }>();
  let posts = 0;
  let writes = 0;
  const attempts: Promise<void>[] = [];
  const render = (targetKey: string, active: boolean) => act(async () => {
    root.render(<QueryClientProvider client={cache}>
      <RetainedArtifactSurface active={active}>
        <ArtifactsPage onCreateApp={async () => { throw new Error("Unexpected legacy create"); }} newArtifact={{
          blocker: null, state: controller.stateFor(targetKey), create: (prompt) => {
            const attempt = controller.start({
              targetKey, blocker: null, prompt, isCurrent: () => true, onStateChange: () => {},
              prepare: async () => () => { posts += 1; return post.promise; },
              hasDraftConflict: () => true,
              saveDraft: () => { writes += 1; return "conflict"; },
              open: () => { throw new Error("Do not navigate with a conflicting draft"); },
            });
            attempts.push(attempt);
            return attempt;
          },
        }} />
      </RetainedArtifactSurface>
    </QueryClientProvider>);
  });
  const label = () => [...host.querySelectorAll("button")].map((button) => button.textContent);
  try {
    await render("one", true);
    const header = [...host.querySelectorAll("button")].find((button) => button.textContent === "New artifact");
    if (!header) throw new Error("Missing New artifact button");
    await act(async () => { header.click(); header.click(); });
    expect(posts).toBe(1);
    expect(attempts).toHaveLength(2);
    await act(async () => { post.resolve({ id: "ses_one" }); await Promise.allSettled(attempts); });
    await render("one", true);
    expect(label().filter((text) => text === "Open conversation")).toHaveLength(2);
    expect(host.querySelectorAll('[role="alert"]')).toHaveLength(1);
    const retained = host.querySelector("[data-retained-artifacts-surface]");
    await render("two", true);
    expect(label()).toContain("New artifact");
    expect(host.querySelector('[role="alert"]')).toBeNull();
    await render("one", false);
    expect(host.querySelector("[data-retained-artifacts-surface]")).toBe(retained);
    expect(retained?.hasAttribute("hidden")).toBe(true);
    expect(controller.confirmOpened("one", ({ id }) => id === "ses_one")).toBe(true);
    await render("one", false);
    await render("one", true);
    expect(host.querySelector("[data-retained-artifacts-surface]")).toBe(retained);
    expect(label()).toContain("New artifact");
    expect(label()).toContain("Create an artifact");
    expect(label()).not.toContain("Open conversation");
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect([posts, writes]).toEqual([1, 1]);
  } finally {
    post.resolve({ id: "ses_one" });
    await Promise.allSettled(attempts);
    await act(async () => root.unmount());
    cache.clear();
    host.remove();
  }
});

test("an already-failed action cannot leave a stale alert on an externally recovered page", async () => {
  const cache = new QueryClient();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const failed = Promise.withResolvers<void>();
  const requested = Promise.withResolvers<void>();
  const render = (state: "idle" | "handoff", active: boolean) => act(async () => {
    root.render(<QueryClientProvider client={cache}>
      <RetainedArtifactSurface active={active}>
        <ArtifactsPage onCreateApp={async () => {}} newArtifact={{ blocker: null, state, create: () => {
          requested.resolve();
          return failed.promise;
        } }} />
      </RetainedArtifactSurface>
    </QueryClientProvider>);
  });
  try {
    await render("idle", true);
    const button = [...host.querySelectorAll("button")].find((entry) => entry.textContent === "New artifact");
    if (!button) throw new Error("Missing New artifact button");
    await act(async () => { button.click(); await requested.promise; });
    await act(async () => {
      failed.reject(new Error("Use Open conversation to open the same conversation."));
      await failed.promise.catch(() => undefined);
    });
    await render("handoff", true);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Open conversation");
    await render("idle", false);
    await render("idle", true);
    expect([...host.querySelectorAll("button")].some((entry) => entry.textContent === "New artifact")).toBe(true);
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(cache.getMutationCache().getAll()).toHaveLength(0);
  } finally {
    failed.resolve();
    await act(async () => root.unmount());
    cache.clear();
    host.remove();
  }
});

function mountArtifactPage(options: {
  prepare?: () => Promise<void>;
  isCurrent?: () => boolean;
  create?: () => Promise<{ id: string }>;
  conflict?: boolean;
}) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const cache = new QueryClient();
  const controller = createArtifactConversation<{ id: string }>();
  let posts = 0;
  function Page({ active, targetKey, blocker }: { active: boolean; targetKey: string; blocker: string | null }) {
    const [, setRevision] = useState(0);
    const refresh = () => setRevision((value) => value + 1);
    const resetFailure = controller.failureResetFor(targetKey);
    const newArtifact = {
      targetKey, blocker, state: controller.stateFor(targetKey),
      clearObsoleteFailure: resetFailure && (() => { if (resetFailure()) refresh(); }),
      create: (prompt: string) => controller.start({
        targetKey, blocker, prompt, onStateChange: refresh, isCurrent: options.isCurrent ?? (() => true),
        prepare: async () => {
          await options.prepare?.();
          return async () => { posts += 1; return options.create ? options.create() : { id: "ses_one" }; };
        },
        hasDraftConflict: () => Boolean(options.conflict),
        saveDraft: () => options.conflict ? "conflict" : "saved", open: () => {},
      }),
    };
    return <QueryClientProvider client={cache}>
      <RetainedArtifactSurface active={active}>
        <ArtifactsPage onCreateApp={async () => {}} newArtifact={newArtifact} />
      </RetainedArtifactSurface>
    </QueryClientProvider>;
  }
  return {
    controller, posts: () => posts,
    render: (targetKey = "one", active = true, blocker: string | null = null) => act(async () => {
      root.render(<Page targetKey={targetKey} active={active} blocker={blocker} />);
    }),
    click: (label = "New artifact") => act(async () => {
      const button = [...host.querySelectorAll("button")].find((entry) => entry.textContent === label);
      if (!button) throw new Error(`Missing button: ${label}`);
      button.click();
    }),
    alert: () => host.querySelector('[role="alert"]')?.textContent ?? null,
    status: () => host.querySelector('[role="status"]')?.textContent ?? null,
    async close() {
      await act(async () => root.unmount());
      cache.clear();
      host.remove();
    },
  };
}

test("a routing mismatch leaves a scoped waiting status and refresh alone never creates", async () => {
  const routed = { baseUrl: "https://workspace.invalid", mountedBaseUrl: "https://workspace.invalid/workspace/one", workspaceId: "one", opencodeBaseUrl: "https://workspace.invalid/workspace/one/opencode2", token: "fixture" };
  let mounted = { ...routed, opencodeBaseUrl: `${routed.mountedBaseUrl}/opencode` };
  let refreshes = 0;
  const f = mountArtifactPage({ isCurrent: () => checkArtifactConversationEngine(routed, mounted, () => { refreshes += 1; }) });
  try {
    await f.render();
    await f.click();
    expect(refreshes).toBe(1);
    expect(f.posts()).toBe(0);
    expect(f.status()).toContain("No conversation was created");
    expect(f.alert()).toBeNull();
    await f.render("two");
    expect(f.status()).toBeNull();
    expect(f.alert()).toBeNull();
    mounted = routed;
    await f.render();
    expect(f.posts()).toBe(0);
    expect(f.status()).toContain("No conversation was created");
    await f.click("Create an artifact");
    expect(f.posts()).toBe(1);
  } finally { await f.close(); }
});

for (const recovery of ["leaving", "readiness"]) test(`an obsolete pre-admission alert clears after ${recovery} on the retained page`, async () => {
  const f = mountArtifactPage({ prepare: async () => { throw new Error("route read failed"); } });
  try {
    await f.render();
    await f.click();
    expect(f.alert()).toContain("No conversation was created");
    await f.render("two");
    expect(f.alert()).toBeNull();
    await f.render();
    expect(f.alert()).toContain("No conversation was created");
    if (recovery === "leaving") await f.render("one", false);
    else await f.render("one", true, "Loading workspace…");
    await f.render();
    expect(f.alert()).toBeNull();
    expect(f.posts()).toBe(0);
  } finally { await f.close(); }
});

test("a fresh pre-admission failure is preserved if it arrives while the page is away or waiting", async () => {
  for (const active of [true, false]) {
    const preparation = Promise.withResolvers<void>();
    const f = mountArtifactPage({ prepare: () => preparation.promise });
    try {
      await f.render();
      await f.click();
      expect(f.controller.stateFor("one")).toBe("creating");
      await f.render("one", active, active ? "Loading workspace…" : null);
      await act(async () => { preparation.reject(new Error("route read failed")); await preparation.promise.catch(() => undefined); });
      await f.render();
      expect(f.alert()).toContain("No conversation was created");
      expect(f.posts()).toBe(0);
    } finally { preparation.resolve(); await f.close(); }
  }
});

for (const conflict of [false, true]) test(`readiness and leaving preserve ${conflict ? "known" : "unknown"} recovery`, async () => {
  const f = mountArtifactPage({ conflict, create: async () => {
    if (!conflict) throw new Error("reply lost after create");
    return { id: "ses_one" };
  } });
  try {
    await f.render();
    await f.click();
    await f.render("one", true, "Loading workspace…");
    await f.render("one", false);
    await f.render();
    expect(f.controller.stateFor("one")).toBe(conflict ? "handoff" : "unknown");
    expect(f.alert()).toContain(conflict ? "Open conversation" : "Check your workspace conversations");
    await f.click(conflict ? "Open conversation" : "New artifact");
    expect(f.posts()).toBe(1);
  } finally { await f.close(); }
});
