import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { compose, type ClientApp, type UI } from "@openwork/ui/modules";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { DashboardParts } from "../app/(den)/dashboard/_providers/dashboard-parts";
import { permissionsQueryKeys } from "../app/(den)/dashboard/_components/permissions-query-keys";
import type { useOrgDashboard } from "../app/(den)/dashboard/_providers/org-dashboard-provider";

const ownsDom = !GlobalRegistrator.isRegistered;
const actMode = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
beforeAll(() => {
  if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/dashboard" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", actMode);
  if (ownsDom) await GlobalRegistrator.unregister();
});

const pin = { organization: "sample", digest: "reviewed", app: "desk" };
const session = {
  changing: false, activeOrg: pin.organization, organization: pin.organization,
  user: "viewer", member: { id: "viewer-member", userId: "viewer" },
};
type Members = NonNullable<UI["dashboard"]>["members"];
function directory(members: Members): ClientApp {
  return {
    id: pin.app, name: "Desk", version: "1.0.0", sources: [{
      id: "directory", name: "Directory", version: "1.0.0", digest: "example", files: [], permissions: [], entry: "directory.ts",
      features: { people: { ui: { dashboard: { members } } } },
    }],
  };
}

function org(permissions: string[] = ["teams.view"], managed = false) {
  const organization = { id: pin.organization, slug: "private-slug" };
  return {
    orgId: organization.id, activeOrg: organization, orgSlug: organization.slug,
    orgContext: {
      organization, features: {}, capabilities: {}, deploymentCapabilities: { deployment: "cloud" },
      currentMember: { ...session.member, role: "member", isOwner: false, permissions },
      teams: [{ id: "private-team", name: "Private group", managedByScim: managed, grantsOrganizationAdmin: false, memberIds: [] }],
      members: Array.from({ length: 51 }, (_, i) => ({
        id: `private-${i}`, role: "member", effectiveRole: "member", isOwner: false, adminTeams: [],
        joinedAt: "2026-01-01T12:00:00Z", user: { name: `Person ${i}`, email: `private-${i}@example.test` },
      })),
    },
  } as unknown as ReturnType<typeof useOrgDashboard>;
}

async function setup(members: Members, organization = org()) {
  const { createRoot } = await import("react-dom/client");
  const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime");
  const { SearchParamsContext } = await import("next/dist/shared/lib/hooks-client-context.shared-runtime");
  const dashboard = await import("../app/(den)/dashboard/_providers/org-dashboard-provider");
  const context = spyOn(dashboard, "useOrgDashboard").mockReturnValue(organization);
  const cache = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  cache.setQueryData(permissionsQueryKeys.sets(pin.organization), []);
  const key = ["dashboard-ui", pin.digest, pin.app, pin.organization, session.member.id, session.user];
  const app = directory(members);
  const setDefaults = (defaults: ClientApp["defaults"]) => cache.setQueryData(key, { ...app, defaults });
  setDefaults(undefined);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const router = { bfcacheId: "test", push() {}, replace() {}, back() {}, forward() {}, refresh() {}, prefetch() {} };
  const location = window.location.href;
  const draw = (children: ReactNode, enabled = true) => act(async () => {
    root.render(
      <QueryClientProvider client={cache}>
        <AppRouterContext.Provider value={router}>
          <SearchParamsContext.Provider value={new URLSearchParams()}>
            <DashboardParts session={{ ...session, enabled }} pin={pin}>{children}</DashboardParts>
          </SearchParamsContext.Provider>
        </AppRouterContext.Provider>
      </QueryClientProvider>,
    );
  });
  const close = async () => {
    await act(async () => root.unmount());
    context.mockRestore();
    cache.clear();
    container.remove();
    window.history.replaceState(null, "", location);
  };
  return { container, context, draw, setDefaults, close };
}

async function filter(input: HTMLInputElement, text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

test("directory pagination, search and focus survive customization and revocation without disclosing queries or rows", async () => {
  const { ManageMembersScreen } = await import("../app/(den)/dashboard/_components/manage-members-screen");
  const samples: object[] = [];
  let advances = 0;
  const { container, draw, setDefaults, close } = await setup({
    heading: { title: "People" }, joinedHeading: { label: "Since" },
    actions: { after: [{ id: "help", render: (props) => { samples.push(props); return <small>Directory help</small>; } }] },
    filter: { placeholder: "Find people", after: [{ id: "filtered", render: (props) => {
      samples.push(props);
      return props.filtered ? <small>Filtered</small> : null;
    } }] },
    pagination: {
      previous: { label: "Back" },
      next: { label: "Forward", action: ({ invoke }) => { advances++; invoke(); invoke(); } },
    },
    empty: { render: ({ filtered, native }) => filtered ? "No results" : native },
  });
  const screen = <ManageMembersScreen section="members" />;
  const button = (label: string) => Array.from(container.querySelectorAll("button")).find(el => el.textContent === label);
  try {
    await draw(screen);
    expect(container.querySelector("h1")?.textContent).toBe("People");
    expect(container.textContent).toContain("Since");
    expect(container.textContent).toContain("Directory help");
    expect(button("Add member")?.disabled).toBe(true);
    expect(button("Back")?.disabled).toBe(true);
    expect(button("Forward")?.type).toBe("button");
    await act(async () => button("Forward")?.click());
    expect(container.textContent).toContain("Page 2 of 2");
    expect(button("Forward")?.disabled).toBe(true);
    await act(async () => button("Forward")?.click());
    expect(advances).toBe(1);
    const input = container.querySelector<HTMLInputElement>('[aria-label="Find people"]');
    if (!input) throw new Error("Expected the native member search input");
    input.focus();
    await filter(input, "private-4@");
    expect(container.querySelectorAll('[data-testid="member-row"]')).toHaveLength(1);
    expect(container.textContent).toContain("Person 4");
    expect(container.textContent).toContain("Filtered");
    await filter(input, "private-no-results");
    expect(container.querySelector('[role="status"]')?.textContent).toBe("No results");
    expect(samples.at(-1)).toEqual({ collection: "members", filtered: true, placeholder: "Find people" });
    expect(JSON.stringify(samples)).not.toContain("private");
    setDefaults({ choose: { "dashboard.members.empty.render": "openwork" } });
    await draw(screen);
    expect(container.querySelector('[role="status"]')?.textContent).toBe("No members match your filter.");
    expect(container.querySelector("h1")?.textContent).toBe("People");
    expect(input.placeholder).toBe("Find people");
    expect(document.activeElement).toBe(input);
    await draw(screen, false);
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("private-no-results");
    expect(input.placeholder).toBe("Filter members");
    expect(container.querySelector("h1")?.textContent).toBe("Members");
    expect(container.textContent).not.toContain("Directory help");
    expect(container.querySelector('[role="status"]')?.textContent).toBe("No members match your filter.");
    await filter(input, "");
    expect(container.textContent).toContain("Page 1 of 2");
  } finally {
    await close();
  }
});

test("directory state additions never receive the native error or a member snapshot", async () => {
  const { ManageMembersScreen } = await import("../app/(den)/dashboard/_components/manage-members-screen");
  const samples: object[] = [];
  const original = org();
  const { container, context, draw, close } = await setup({
    loading: { after: [{ id: "progress", render: (props) => { samples.push(props); return <small>One moment</small>; } }] },
    unavailable: { after: [{ id: "help", render: (props) => { samples.push(props); return <small>Directory help</small>; } }] },
  }, { ...original, orgContext: null, orgBusy: true });
  try {
    await draw(<ManageMembersScreen section="roles" />);
    expect(container.textContent).toContain("One moment");
    expect(samples.at(-1)).toEqual({ collection: "roles" });
    context.mockReturnValue({ ...original, orgContext: null, orgBusy: false, orgError: "Private service error" });
    await draw(<ManageMembersScreen section="members" />);
    expect(container.textContent).toContain("Private service error");
    expect(container.textContent).toContain("Directory help");
    expect(samples.at(-1)).toEqual({ collection: "members" });
    expect(JSON.stringify(samples)).not.toContain("Private");
  } finally {
    await close();
  }
});

test("team search, open link and create lock stay native, including filtered empty results", async () => {
  const { ManageMembersScreen } = await import("../app/(den)/dashboard/_components/manage-members-screen");
  const { container, draw, close } = await setup({
    teams: {
      membersHeading: { label: "People" },
      create: { label: "New team" }, open: { label: "View", icon: () => <i data-view /> },
      empty: { render: ({ filtered, native }) => filtered ? "Try a different filter" : native },
    },
  }, org(["teams.view", "desktop_policies.view"]));
  try {
    await draw(<ManageMembersScreen section="teams" />);
    const create = Array.from(container.querySelectorAll("button")).find(el => el.textContent === "New team");
    expect(create?.disabled).toBe(true);
    expect(create?.title).toContain("permission");
    const everyone = container.querySelector('[aria-label="View Everyone"]');
    expect(everyone?.getAttribute("href")).toBe("/dashboard/members/teams/everyone");
    expect(everyone?.querySelector("[data-view]")).toBeTruthy();
    expect(container.textContent).toContain("People");
    const input = container.querySelector<HTMLInputElement>('[aria-label="Filter teams"]');
    if (!input) throw new Error("Expected the native team filter");
    await filter(input, "missing");
    expect(container.querySelector('[role="status"]')?.textContent).toBe("Try a different filter");
    expect(container.querySelector('[data-testid="team-row-everyone"]')).toBeNull();
    await filter(input, "private");
    expect(container.querySelector('[data-testid="team-row-name"]')?.textContent).toBe("Private group");
  } finally {
    await close();
  }
});

test("host controls available tabs and team editing, including identity-provider locks and native restore", async () => {
  const { TeamDetailScreen } = await import("../app/(den)/dashboard/_components/team-detail-screen");
  const samples: object[] = [];
  const { container, context, draw, close } = await setup({
    detail: {
      back: { label: "All teams" }, edit: { label: "Change team" }, empty: { label: "No people" },
      tabs: { after: [{ id: "selection", render: (props) => { samples.push(props); return <small>{props.selected}</small>; } }] },
    },
  }, org(["teams.view", "teams.manage"], true));
  const screen = <TeamDetailScreen teamId="private-team" initialTab="models" />;
  try {
    await draw(screen);
    expect(container.querySelector("a")?.textContent).toContain("All teams");
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe("Role");
    expect(samples.at(-1)).toEqual({ selected: "role" });
    const locked = container.querySelector<HTMLButtonElement>('[data-testid="team-edit-locked"]');
    expect(locked?.disabled).toBe(true);
    expect(locked?.title).toContain("identity provider");
    expect(container.querySelector('[data-testid="team-edit"]')).toBeNull();
    const overview = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(tab => tab.textContent === "Members");
    if (!overview) throw new Error("Missing Members tab");
    await act(async () => overview.click());
    expect(samples.at(-1)).toEqual({ selected: "overview" });
    expect(window.location.search).toBe("?tab=overview");
    expect(container.querySelector('[role="tabpanel"]')?.textContent).toBe("No people");
    context.mockReturnValue(org(["teams.view", "teams.manage"]));
    await draw(<TeamDetailScreen teamId="private-team" />);
    const edit = container.querySelector('[data-testid="team-edit"]');
    expect(edit?.textContent).toBe("Change team");
    expect(edit?.getAttribute("href")).toBe("/dashboard/members/teams?editTeam=private-team");
    await draw(screen, false);
    expect(container.querySelector('[role="tab"][aria-selected="true"]')).toBe(overview);
    expect(container.querySelector('[role="tabpanel"]')?.textContent).toBe("This team has no members yet.");
    expect(container.querySelector('[data-testid="team-edit"]')?.textContent).toBe("Edit team");
    expect(JSON.stringify(samples)).not.toContain("private");
  } finally {
    await close();
  }
});

test("a reviewed feature cannot replace a directory control or get an edit, invite or policy action", () => {
  for (const patch of [
    { filter: { render: () => null } }, { actions: { action: () => {} } }, { teams: { create: { action: () => {} } } },
    { detail: { edit: { action: () => {} } } }, { detail: { tabs: { visible: false } } },
    { unavailable: { wrap: () => null } }, { heading: { render: () => null } },
  ]) {
    const members = {};
    Object.assign(members, patch);
    const app = directory(members);
    const result = compose(app, { app, workspaceId: pin.organization, recording: false });
    expect(result.parts.size).toBe(0);
    expect(result.report.features[0]?.error).toBeTruthy();
  }
});
