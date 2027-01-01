/** @jsxImportSource react */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";

import type { WorkspaceSessionGroup } from "../src/app/types";
import type { SidebarContextValue } from "../src/react-app/domains/session/sidebar/app-sidebar-provider";
import { chatHistoryStatus, type ChatHistoryStatus, type SessionFeed } from "../src/react-app/domains/session/sidebar/session-feed";

const ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined";
const actEnvironment = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
beforeAll(() => {
  if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", actEnvironment);
  if (ownsDom) await GlobalRegistrator.unregister();
});

const noop = () => {};
const EMPTY_PROJECTS = "Your first chat will appear here";

function group(id: string, workspaceType: "local" | "remote", status: WorkspaceSessionGroup["status"]): WorkspaceSessionGroup {
  return { workspace: { id, name: id, path: `/tmp/${id}`, preset: "starter", workspaceType }, sessions: [], status };
}

function status(groups: WorkspaceSessionGroup[], workspacesLoading = false) {
  return chatHistoryStatus(groups, { selectedWorkspaceId: "selected", workspacesLoading });
}

test("history is ready only once every expected workspace has answered", () => {
  expect(status([], true)).toBe("loading");
  expect(status([])).toBe("ready");
  expect(chatHistoryStatus([], { selectedWorkspaceId: "", workspacesLoading: false, workspacesFailed: true })).toBe("failed");
  expect(status([group("selected", "local", "ready"), group("other", "local", "loading")])).toBe("loading");
  expect(status([group("selected", "remote", "loading")])).toBe("loading");
  expect(status([group("selected", "local", "ready"), group("other", "remote", "loading")])).toBe("ready");
  expect(status([group("selected", "local", "ready"), group("other", "local", "error")])).toBe("failed");
  expect(status([group("selected", "local", "ready"), group("other", "local", "ready")])).toBe("ready");
});

async function renderFeed(input: {
  status: ChatHistoryStatus;
  sections?: SessionFeed["sections"];
  hasOtherChats?: boolean;
  onRetry?: () => void;
}) {
  const { createRoot } = await import("react-dom/client");
  const { SessionFeedList } = await import("../src/react-app/domains/session/sidebar/app-sidebar");
  const { SidebarContext } = await import("../src/react-app/domains/session/sidebar/app-sidebar-provider");
  const { createDefaultPlatform, PlatformProvider } = await import("../src/react-app/kernel/platform");
  const context = {
    projects: true,
    selectedWorkspaceId: "selected",
    selectedSessionId: null,
    developerMode: false,
    newTaskDisabled: false,
    connectingWorkspaceId: null,
    workspaceConnectionStateById: {},
    onSelectWorkspace: noop,
    onOpenSession: noop,
    onCreateTaskInWorkspace: noop,
    onCreateSplitTaskInWorkspace: noop,
    onOpenRenameWorkspace: noop,
    onRevealWorkspace: noop,
    onForgetWorkspace: noop,
    isSessionArchived: () => false,
    expandWorkspace: noop,
    toggleWorkspaceExpanded: noop,
    expandedWorkspaceIds: new Set<string>(),
    sessionNumberShortcutOs: "macos",
    sessionNumberShortcutByTarget: new Map<string, number>(),
  } satisfies SidebarContextValue;
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const feed: SessionFeed = { folders: [], filed: [], sections: input.sections ?? [], sortKeyById: new Map(), reorderable: false };
  await act(async () => root.render(
    <PlatformProvider value={createDefaultPlatform()}>
      <SidebarContext.Provider value={context}>
        <div data-sidebar="content">
          <SessionFeedList feed={feed} historyStatus={input.status} hasOtherChats={input.hasOtherChats} onRetryHistory={input.onRetry} />
        </div>
      </SidebarContext.Provider>
    </PlatformProvider>,
  ));
  return { container, unmount: async () => { await act(async () => root.unmount()); container.remove(); } };
}

test("loading history shows placeholders, not the first-chat message", async () => {
  const view = await renderFeed({ status: "loading" });
  expect(view.container.querySelector('[role="status"]')?.getAttribute("aria-label")).toBe("Loading chats");
  expect(view.container.textContent).not.toContain(EMPTY_PROJECTS);
  await view.unmount();
});

test("confirmed empty history shows the first-chat message unless other chats are listed", async () => {
  const view = await renderFeed({ status: "ready" });
  expect(view.container.textContent).toContain(EMPTY_PROJECTS);
  await view.unmount();
  const pinned = await renderFeed({ status: "ready", hasOtherChats: true });
  expect(pinned.container.textContent).not.toContain(EMPTY_PROJECTS);
  await pinned.unmount();
});

test("failed history says so and offers Retry", async () => {
  let retries = 0;
  const view = await renderFeed({ status: "failed", onRetry: () => { retries += 1; } });
  const alert = view.container.querySelector('[role="alert"]');
  expect(alert?.textContent).toContain("Couldn't load your chats.");
  expect(view.container.textContent).not.toContain(EMPTY_PROJECTS);
  await act(async () => alert?.querySelector("button")?.click());
  expect(retries).toBe(1);
  await view.unmount();
});

test("loaded chats replace every placeholder, even while another workspace loads", async () => {
  const entry = { group: group("selected", "local", "ready"), session: { id: "ses_1", title: "Existing chat" } };
  const view = await renderFeed({ status: "loading", sections: [{ section: "all", entries: [entry] }] });
  expect(view.container.querySelector('[data-sidebar-feed-section="all"]')).not.toBeNull();
  expect(view.container.querySelector("[data-chat-history-loading], [data-chat-history-failed]")).toBeNull();
  expect(view.container.textContent).not.toContain(EMPTY_PROJECTS);
  await view.unmount();
});
