import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, type ReactNode } from "react";
import { MemoryRouter, useLocation } from "react-router";
import { compose, createPartHost, PublicParts, type ClientExports } from "@openwork/ui/modules";
import { ACTIVITY_REFRESH_EVENT, activityScopeKey, type ActivityContext, type ActivityResource } from "../src/react-app/kernel/activity-types";

const ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined";
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
beforeAll(() => {
  if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  if (ownsDom) await GlobalRegistrator.unregister();
});

const app = { id: "office", name: "Office", version: "1" };
const scope = activityScopeKey({ baseUrl: "https://example.invalid", organizationId: "private-org", memberId: "private-user" });
const skill: ActivityResource = {
  id: "private-id", label: "private-skill", kind: "skill", revision: null, href: "/extensions/private-skill",
  skillSlug: "private-slug", capability: "private-capability", pluginName: "private-plugin",
};
function feed(): ActivityContext {
  const observedAt = Date.now() - 60_000;
  return {
    entries: [
      { id: "private-entry", resource: skill, change: "available", observedAt },
      { id: "private-update", resource: { id: "private-pack", kind: "plugin", label: "private-pack", revision: null, href: "/extensions/private-pack" }, change: "updated", observedAt },
      { id: "private-removed", resource: { id: "private-connection", kind: "connection", label: "private-connection", revision: null, href: "/settings" }, change: "unavailable", observedAt },
      { id: "private-invalid", resource: { id: "private-provider", kind: "provider", label: "private-provider", revision: null, href: "//example.invalid" }, change: "available", observedAt },
    ],
    verifiedAt: observedAt, snapshots: {}, seenAt: null, baseline: { observedAt: observedAt - 60_000, labels: ["private-baseline"] },
  };
}

function Location() {
  return <output>{useLocation().pathname}</output>;
}

async function mount(view: "empty" | "page" | "bell", context?: ActivityContext) {
  const { createRoot } = await import("react-dom/client");
  const { ShellConfigProvider } = await import("../src/react-app/shell/shell-config");
  const { NotificationBell } = await import("../src/react-app/shell/notification-center");
  const { ActivityEmpty } = await import("../src/react-app/domains/activity/activity-empty");
  const { ActivityPage } = await import("../src/react-app/domains/activity/activity-page");
  const { useActivityStore } = await import("../src/react-app/kernel/activity-store");
  const { useNotificationStore } = await import("../src/react-app/kernel/notification-store");
  const { t } = await import("../src/i18n");
  const previous = useActivityStore.getState();
  const previousNotifications = useNotificationStore.getState();
  const now = Date.now();
  useActivityStore.setState({ activeScopeKey: scope, contexts: context ? { [scope]: context } : {}, refreshState: "idle" });
  useNotificationStore.setState({ notifications: [{
    id: "private-note", title: "private-title", body: "private-body", kind: "system", severity: "info",
    count: 1, createdAt: now, updatedAt: now, readAt: null,
  }] });
  const tried = mock((_resource: ActivityResource) => {});
  const host = createPartHost();
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const views: Record<typeof view, ReactNode> = {
    page: <ActivityPage onTrySkill={tried} />, bell: <NotificationBell />, empty: <ActivityEmpty />,
  };
  await act(async () => root.render(
    <MemoryRouter initialEntries={["/home"]}>
      <ShellConfigProvider>
        <PublicParts environment={{ host }}>{views[view]}</PublicParts>
        <Location />
      </ShellConfigProvider>
    </MemoryRouter>,
  ));
  const apply = async (ui: ClientExports = {}) => {
    const { parts, report } = compose({
      ...app, sources: [{ ...app, entry: "ui.tsx", digest: "fixture", files: [], permissions: [], features: { activity: { ui } } }],
    }, { app, workspaceId: "demo", recording: false });
    expect(report.features.some(feature => feature.error)).toBe(false);
    await act(async () => host.commit(parts));
    return report;
  };
  const close = async () => {
    await act(async () => root.unmount());
    container.remove();
    useActivityStore.setState(previous, true);
    useNotificationStore.setState(previousNotifications, true);
  };
  return { apply, close, host, tried, t, useActivityStore, useNotificationStore };
}

function element(selector: string) {
  const node = document.querySelector<HTMLElement>(selector);
  if (!node) throw new Error("Missing " + selector);
  return node;
}

test("empty-state edits preserve a focused native action, allow a compact view and restore independently", async () => {
  const { apply, close, t } = await mount("empty");
  const browse = mock(() => {});
  try {
    const button = element("[data-activity-empty] button");
    await act(async () => button.focus());
    await apply({ activity: { empty: {
      heading: { label: "Updates" }, mark: { icon: () => <span data-mark /> },
      description: { wrap: ({ children }) => <aside>{children}</aside> },
      browse: { label: "Find tools", action: () => browse(), before: [{ id: "hint", render: () => "Hint" }] },
    } } });
    expect(document.activeElement).toBe(button);
    expect(button.textContent).toBe("Find tools");
    expect(element("[data-slot=empty-title]").textContent).toBe("Updates");
    expect(element("aside [data-slot=empty-description]").textContent).toBe(t("activity.empty_description"));
    expect(element("[data-slot=empty-icon] [data-mark]")).toBeTruthy();
    await act(async () => button.click());
    expect(browse).toHaveBeenCalledTimes(1);
    expect(element("output").textContent).toBe("/home");
    await apply({ activity: { empty: { heading: { label: "Updates" } } } });
    expect(document.activeElement).toBe(button);
    expect(element("[data-slot=empty-title]").textContent).toBe("Updates");
    expect(button.textContent).toBe(t("activity.browse_library"));
    expect(document.querySelector("[data-mark]")).toBeNull();
    await apply({ activity: { empty: { compact: true } } });
    expect(document.querySelector("[data-activity-empty] button")).toBeNull();
    await apply();
    expect(element("[data-slot=empty-title]").textContent).toBe(t("activity.empty"));
    await act(async () => element("[data-activity-empty] button").click());
    expect(element("output").textContent).toBe("/extensions");
    expect(browse).toHaveBeenCalledTimes(1);
  } finally { await close(); }
});

test("activity rows expose safe state, keep destinations and unavailable guards, and retain the selected filter", async () => {
  const { apply, close, host, tried, t } = await mount("page", feed());
  const rows: object[] = [];
  try {
    const report = await apply({ activity: {
      page: { label: "Team activity" }, filters: { label: "Filter feed", skills: { label: "Skills only" } },
      row: {
        after: [{ id: "note", render: props => { rows.push(props); return props.unavailable ? <span data-unavailable-note /> : null; } }],
        mark: { icon: () => <span data-mark /> }, trySkill: { label: "Use skill" }, openResource: { label: "Details" },
        openLibrary: { label: "Explore" }, askAdmin: { label: "Ask your team" },
      },
    } });
    expect(element("[data-activity-page]").getAttribute("aria-label")).toBe("Team activity");
    expect(element("h1").textContent).toBe("Team activity");
    expect(element("[data-slot=toggle-group]").getAttribute("aria-label")).toBe("Filter feed");
    expect(document.querySelectorAll("[role=listitem]")).toHaveLength(5);
    expect(document.querySelectorAll("[data-mark]")).toHaveLength(5);
    expect(document.querySelectorAll("[data-unavailable-note]")).toHaveLength(1);
    expect(element("[data-activity-kind=connection] [data-activity-ask-admin]").tabIndex).toBe(0);
    expect(element("[data-activity-ask-admin]").textContent).toBe("Ask your team");
    expect(document.querySelector("[data-activity-kind=connection] a, [data-activity-kind=provider] a")).toBeNull();
    expect(element("[data-activity-kind=plugin] a").getAttribute("href")).toBe("/extensions/private-pack");
    expect(element("[data-activity-kind=plugin] a").textContent).toBe("Details");
    expect(element("[data-activity-kind=baseline] a").textContent).toBe("Explore");
    expect(element("[data-activity-kind=baseline]").textContent).toContain("private-baseline");
    expect(element("[data-activity-kind=skill] time").tabIndex).toBe(0);
    expect(rows).toContainEqual({ kind: "skill", change: "available", surface: "page", unread: true, unavailable: false });
    expect(JSON.stringify([report, rows, host.samples("activity.row", 10)])).not.toContain("private-");
    const launch = element("[data-activity-kind=skill] button");
    expect(launch.textContent).toBe("Use skill");
    await act(async () => launch.click());
    expect(tried).toHaveBeenCalledTimes(1);
    expect(tried).toHaveBeenCalledWith(skill);
    const filter = element("[data-slot=toggle-group-item]:nth-child(2)");
    expect(filter.textContent).toBe("Skills only");
    await act(async () => filter.focus());
    await act(async () => filter.click());
    expect(document.querySelectorAll("[role=listitem]")).toHaveLength(1);
    expect(filter.getAttribute("aria-pressed")).toBe("true");
    await apply();
    expect(document.activeElement).toBe(filter);
    expect(filter.getAttribute("aria-pressed")).toBe("true");
    expect(filter.textContent).toBe(t("activity.filter_skills"));
    expect(element("[data-activity-kind=skill] button").textContent).toBe(t("activity.try_it"));
  } finally { await close(); }
});

test("status controls preserve busy and live-region semantics and route a delegated retry once", async () => {
  const { apply, close, useActivityStore, t } = await mount("page");
  const refresh = mock(() => {});
  window.addEventListener(ACTIVITY_REFRESH_EVENT, refresh);
  try {
    await apply({ activity: { status: {
      noMatches: { label: "No updates", showAll: { label: "Reset" } },
      loading: { label: "Checking activity" },
      refreshError: { icon: () => <span data-offline />, retry: { label: "Reconnect", action: ({ invoke }) => { invoke(); invoke(); } } },
      nothingShared: { label: "No shared tools", browse: { label: "Find tools" } },
    } } });
    await act(async () => element("[data-slot=toggle-group-item]:nth-child(3)").click());
    expect(element("[data-activity-no-matches]").textContent).toBe("No updatesReset");
    await act(async () => element("[data-activity-no-matches] button").click());
    expect(element("[data-slot=toggle-group-item]").getAttribute("aria-pressed")).toBe("true");
    await act(async () => useActivityStore.setState({ refreshState: "refreshing" }));
    expect(element("[data-activity-loading]").getAttribute("aria-busy")).toBe("true");
    expect(element("[data-activity-loading]").getAttribute("aria-label")).toBe("Checking activity");
    await act(async () => useActivityStore.setState({ refreshState: "error" }));
    expect(element("[role=status]").textContent).toContain(t("activity.refresh_failed"));
    expect(element("[role=status] [data-offline]")).toBeTruthy();
    expect(element("[role=status] button").textContent).toBe("Reconnect");
    expect(document.querySelector("[data-activity-empty]")).toBeNull();
    await act(async () => element("[role=status] button").click());
    expect(refresh).toHaveBeenCalledTimes(1);
    await act(async () => useActivityStore.setState({ contexts: { [scope]: feed() } }));
    expect(element("[role=status]").textContent).not.toBe(t("activity.refresh_failed") + "Reconnect");
    expect(document.querySelectorAll("[role=listitem]")).toHaveLength(5);
    await apply();
    expect(element("[role=status] button").textContent).toBe(t("activity.retry"));
    await act(async () => element("[role=status] button").click());
    expect(refresh).toHaveBeenCalledTimes(2);
    const baseline = { observedAt: Date.now(), labels: [] };
    await act(async () => useActivityStore.setState({
      refreshState: "idle", contexts: { [scope]: { entries: [], snapshots: {}, verifiedAt: null, baseline } },
    }));
    await apply({ activity: { status: { nothingShared: { label: "No shared tools", browse: { label: "Find tools" } } } } });
    expect(element("[data-activity-nothing-shared]").textContent).toBe("No shared toolsFind tools");
    await act(async () => element("[data-activity-nothing-shared] a").click());
    expect(element("output").textContent).toBe("/extensions");
  } finally {
    window.removeEventListener(ACTIVITY_REFRESH_EVENT, refresh);
    await close();
  }
});

test("bell and panel edits preserve popover focus, unread semantics, View all navigation and notification privacy", async () => {
  const { apply, close, useActivityStore, useNotificationStore, host, t } = await mount("bell", feed());
  const observed: object[] = [];
  const capture = (props: object) => { observed.push(props); return null; };
  try {
    const bell = element("[data-notification-bell]");
    const notification = useNotificationStore.getState().notifications[0];
    await act(async () => bell.focus());
    const report = await apply({ notifications: {
      bell: { title: "Feed", icon: () => <span data-bell-mark />, after: [{ id: "state", render: capture }] },
      panel: { heading: { label: "New updates" }, viewAll: { label: "See updates" }, after: [{ id: "state", render: capture }] },
    }, activity: { row: { unread: { label: "New" }, panelLink: { after: [{ id: "state", render: capture }] } } } });
    expect(document.activeElement).toBe(bell);
    expect(bell.getAttribute("title")).toBe("Feed");
    expect(bell.getAttribute("aria-label")).toBe(t("activity.bell_unread", { count: 4 }));
    expect(element("[data-bell-mark]")).toBeTruthy();
    expect(element("[data-notification-unread]").getAttribute("aria-hidden")).toBe("true");
    await act(async () => bell.click());
    expect(bell.getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelector("[data-notification-unread]")).toBeNull();
    expect(element("[data-slot=popover-title]").textContent).toBe("New updates");
    expect(document.querySelectorAll("[data-notification-panel] [role=listitem]")).toHaveLength(5);
    expect(element("[data-activity-unread]").getAttribute("aria-label")).toBe("New");
    expect(element("[data-activity-kind=skill] a").getAttribute("href")).toBe(skill.href);
    expect(document.querySelector("[data-activity-kind=connection] a, [data-activity-kind=provider] a")).toBeNull();
    expect(observed).toContainEqual({ empty: false, unread: true, loading: false });
    expect(observed).toContainEqual({ kind: "skill" });
    expect(JSON.stringify([report, observed, host.samples("notifications.panel", 10)])).not.toContain("private-");
    expect(document.body.textContent).not.toContain("private-title");
    expect(document.body.textContent).not.toContain("private-body");
    const viewAll = element("[data-notification-panel] button");
    expect(viewAll.textContent).toBe("See updates");
    await act(async () => viewAll.focus());
    await apply();
    expect(viewAll.textContent).toBe(t("activity.view_all"));
    expect(document.activeElement).toBe(viewAll);
    expect(bell.getAttribute("aria-expanded")).toBe("true");
    expect(useActivityStore.getState().contexts[scope].seenAt).toBeNull();
    await act(async () => viewAll.click());
    expect(element("output").textContent).toBe("/activity");
    expect(bell.getAttribute("aria-current")).toBe("page");
    expect(bell.getAttribute("aria-expanded")).toBe("false");
    expect(useActivityStore.getState().contexts[scope].seenAt).toBeGreaterThan(0);
    expect(useNotificationStore.getState().notifications[0]).toBe(notification);
    expect(notification.readAt).toBeNull();
    expect(bell.getAttribute("aria-label")).toBe(t("activity.title"));
    await apply({ notifications: { panel: { earlier: { label: "Recent" } } }, activity: { status: { caughtUp: { label: "Up to date" } } } });
    const { openNotificationCenter } = await import("../src/react-app/shell/notifications");
    await act(async () => openNotificationCenter());
    expect(element("[data-activity-caught-up]").textContent).toBe("Up to date");
    expect(element("[data-notification-panel] p").textContent).toBe("Recent");
    expect(document.querySelectorAll("[data-notification-panel] [role=listitem]")).toHaveLength(3);
    expect(document.querySelector("[data-activity-unread]")).toBeNull();
  } finally { await close(); }
});

test("a member change while open replaces prior rows and marks only the active scope when following a link", async () => {
  const { apply, close, useActivityStore, host } = await mount("bell", feed());
  const next = activityScopeKey({ baseUrl: "https://example.invalid", organizationId: "other", memberId: "second" });
  try {
    await apply({ activity: { row: { after: [{ id: "tag", render: ({ kind }) => <span data-kind={kind} /> }] } } });
    await act(async () => element("[data-notification-bell]").click());
    expect(host.count("activity.row")).toBe(5);
    const original = useActivityStore.getState().contexts[scope];
    const observedAt = Date.now() - 1_000;
    const other: ActivityContext = {
      entries: [{ id: "next", change: "updated", observedAt, resource: {
        kind: "plugin", id: "next-plugin", label: "Another plugin", href: "/extensions/next", revision: null,
      } }], snapshots: {}, verifiedAt: observedAt, seenAt: null,
    };
    await act(async () => useActivityStore.setState({ activeScopeKey: next, contexts: { [scope]: original, [next]: other } }));
    expect(host.count("activity.row")).toBe(1);
    expect(element("[data-notification-panel]").textContent).not.toContain("private-");
    expect(element("[data-kind]").getAttribute("data-kind")).toBe("plugin");
    expect(element("[data-notification-panel] a").getAttribute("href")).toBe("/extensions/next");
    await act(async () => element("[data-notification-panel] a").click());
    expect(element("output").textContent).toBe("/extensions/next");
    expect(useActivityStore.getState().contexts[scope].seenAt).toBeNull();
    expect(useActivityStore.getState().contexts[next].seenAt).toBeGreaterThan(0);
  } finally { await close(); }
});

test("an unsupported bell replacement fails closed and compact empty-state navigation still closes the panel", async () => {
  const { apply, close, host, t } = await mount("bell");
  try {
    const replacement = mock(() => null);
    const unsupported = { title: "Unreviewed title", render: replacement };
    const { parts, report } = compose({
      ...app, sources: [{
        ...app, entry: "ui.tsx", digest: "fixture", files: [], permissions: [],
        features: { attempt: { ui: { notifications: { bell: unsupported } } } },
      }],
    }, { app, workspaceId: "demo", recording: false });
    expect(report.features.some(feature => feature.error)).toBe(true);
    await act(async () => host.commit(parts));
    const bell = element("[data-notification-bell]");
    expect(bell.getAttribute("title")).toBe(t("activity.title"));
    expect(replacement).not.toHaveBeenCalled();
    await act(async () => bell.click());
    expect(element("[data-activity-empty]").querySelector("button")).toBeNull();
    await apply({ activity: { empty: { compact: false, browse: { label: "Explore" } } } });
    const browse = element("[data-activity-empty] button");
    expect(browse.textContent).toBe("Explore");
    await act(async () => browse.click());
    expect(element("output").textContent).toBe("/extensions");
    expect(bell.getAttribute("aria-expanded")).toBe("false");
  } finally { await close(); }
});

test("the shell notification switch prevents both activity surfaces and their additions from mounting", async () => {
  const key = "openwork.shell-config";
  const previous = localStorage.getItem(key);
  localStorage.setItem(key, JSON.stringify({ notifications: false }));
  const extra = mock(() => "Extra");
  try {
    for (const view of ["page", "bell"] as const) {
      const { apply, close, host, useActivityStore } = await mount(view, feed());
      try {
        await apply({
          activity: { page: { after: [{ id: "extra", render: extra }] } },
          notifications: { bell: { after: [{ id: "extra", render: extra }] } },
        });
        const { openNotificationCenter } = await import("../src/react-app/shell/notifications");
        await act(async () => openNotificationCenter());
        expect(document.querySelector("[data-notification-bell], [data-notification-panel], [data-activity-page]")).toBeNull();
        expect(host.count("notifications.bell") + host.count("activity.page")).toBe(0);
        expect(useActivityStore.getState().contexts[scope].seenAt).toBeNull();
        expect(extra).not.toHaveBeenCalled();
      } finally { await close(); }
    }
  } finally {
    if (previous === null) localStorage.removeItem(key);
    else localStorage.setItem(key, previous);
  }
});
