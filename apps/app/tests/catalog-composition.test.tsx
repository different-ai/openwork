import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { act, type ReactNode } from "react";
import type { Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { compose, createPartHost, PublicParts, type ClientApp, type UI } from "@openwork/ui/modules";
import type { SavedAppSummary } from "@openwork/types/workflows";

const ownedDom = !GlobalRegistrator.isRegistered;
if (ownedDom) GlobalRegistrator.register({ url: "http://localhost/" });
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
const { createRoot } = await import("react-dom/client");
const den = await import("../src/app/lib/den");
const auth = await import("../src/react-app/domains/apps/use-apps");
const { BuiltAppPublicSharing } = await import("../src/react-app/domains/apps/built-app-public-sharing");
const { ShareDashboardButton } = await import("../src/react-app/domains/dashboard/share-dashboard-button");
const { LocalTrackerDetail } = await import("../src/react-app/domains/dashboard/local-tracker-detail");
const { DashboardTileShell } = await import("../src/react-app/domains/dashboard/dashboard-tile-shell");
const { WorkspaceProvider } = await import("../src/react-app/shell/workspace-provider");
const { McpAppTile } = await import("../src/react-app/domains/dashboard/mcp-app-tile");
const { BuiltAppPicker, useBuiltDashboardApps } = await import("../src/react-app/domains/dashboard/built-dashboard-apps");

let root: Root;
let container: HTMLDivElement;
let queries: QueryClient;
beforeEach(() => {
  queries = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected request"));
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  queries.clear();
  mock.restore();
});
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  if (ownedDom) await GlobalRegistrator.unregister();
});

function composition(catalog: UI["catalog"]) {
  const app: ClientApp = {
    id: "office", name: "Office", version: "1",
    sources: [{ id: "reviewed", name: "Reviewed", version: "1", digest: "test", entry: "client.tsx",
      permissions: [], files: [], features: { views: { ui: { catalog } } } }],
  };
  return compose(app, { app, workspaceId: "workspace", recording: false });
}

async function mount(children: ReactNode) {
  const host = createPartHost();
  await act(async () => root.render(<PublicParts environment={{ host }}>
    <QueryClientProvider client={queries}>{children}</QueryClientProvider>
  </PublicParts>));
  return {
    host,
    async apply(catalog: UI["catalog"]) {
      const result = composition(catalog);
      expect(result.report.features[0]?.error).toBeUndefined();
      await act(async () => host.commit(result.parts));
    },
    restore: () => act(async () => host.commit(new Map())),
  };
}

function get<T extends HTMLElement = HTMLElement>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error("Missing " + selector);
  return element;
}

async function enter(input: HTMLInputElement, value: string) {
  await act(async () => {
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

test("tracker count replacement and filter additions preserve focus, selection and private cells on restore", async () => {
  const seen: unknown[] = [];
  const { apply, restore } = await mount(<LocalTrackerDetail tracker={{
    id: "private-id", title: "Private title", origin: "local",
    columns: ["Name", "Status"], rows: [["Private name", "Open"], ["Other", "Closed"]],
  }} />);
  const input = get<HTMLInputElement>('[aria-label="Search tracker rows"]');
  await enter(input, "Private");
  input.setSelectionRange(2, 5);
  await apply({ tracker: {
    search: { placeholder: "Find a row", after: [{ id: "hint", render: props => { seen.push(props); return props.searching ? <b>Filtered</b> : null; } }] },
    count: { render: ({ count, total }) => <output>{count}/{total}</output> },
    table: { after: [{ id: "totals", render: props => { seen.push(props); return null; } }] },
  } });
  expect(input.placeholder).toBe("Find a row");
  expect(get("b").textContent).toBe("Filtered");
  expect(get("output").textContent).toBe("1/2");
  expect(get("tbody").textContent).toContain("Private name");
  expect(JSON.stringify(seen)).not.toContain("Private");
  await restore();
  expect(get('[aria-label="Search tracker rows"]')).toBe(input);
  expect(document.activeElement).toBe(input);
  expect(input.placeholder).toBe("Search rows");
  expect(input.value).toBe("Private");
  expect([input.selectionStart, input.selectionEnd]).toEqual([2, 5]);
  expect(get('[role="status"]').textContent).toBe("1 of 2 rows");
});

test("published link additions see status only and the native copy control retains its URL on restore", async () => {
  const client = den.createDenClient({ baseUrl: "https://den.example.test", token: "private-token" });
  const publicUrl = "https://den.example.test/artifacts/private-link";
  const read = spyOn(client, "getBuiltMcpAppPublicSharing").mockResolvedValue({
    revisionId: "private-revision", publicUrl, canPublish: true, blockedBy: null,
  });
  const publish = spyOn(client, "setBuiltMcpAppPublicSharing");
  const copy = spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  const seen: unknown[] = [];
  const { apply, restore } = await mount(<BuiltAppPublicSharing client={client} orgId="private-org" appId="private-artifact" />);
  await act(async () => { await Bun.sleep(10); });
  const button = get<HTMLButtonElement>("button");
  await apply({ sharing: { publicLink: {
    status: { after: [{ id: "summary", render: props => { seen.push(props); return props.published ? <b>Live</b> : null; } }] },
    copy: { label: "Copy public address", icon: () => <i />, after: [{ id: "done", render: props => { seen.push(props); return props.copied ? <strong>Copied</strong> : null; } }] },
  } } });
  expect(get("b").textContent).toBe("Live");
  expect(button.textContent).toBe("Copy public address");
  expect(get("button i")).toBeDefined();
  await act(async () => button.click());
  expect(copy).toHaveBeenCalledWith(publicUrl);
  expect(get("strong").textContent).toBe("Copied");
  expect(JSON.stringify(seen)).not.toContain("private");
  await restore();
  expect(get("button")).toBe(button);
  expect(button.textContent).toBe("Copy link");
  expect(container.textContent).toContain("Link copied.");
  expect(read).toHaveBeenCalledTimes(1);
  expect(publish).not.toHaveBeenCalled();
});

test("dashboard contributions cannot submit a valid native share draft or gain unmanaged items", async () => {
  const client = den.createDenClient({ baseUrl: "https://den.example.test", token: "private-token" });
  const settings = { ...den.readDenSettings(), activeOrgId: "private-org", authToken: "private-token" };
  spyOn(den, "readDenSettings").mockReturnValue(settings);
  spyOn(auth, "useAppsClient").mockReturnValue({ client, orgId: settings.activeOrgId, scope: [], identityVerified: true, canManage: true, orgName: "Example" });
  const share = spyOn(client, "shareSavedApp").mockResolvedValue(undefined);
  const app: SavedAppSummary = {
    view: { id: "private-item", configObjectId: "config", title: "Private item", description: null, status: "active",
      activeRevisionId: null, revisions: [], createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" },
    workflowTitle: "Private workflow", canManage: true, onDashboard: true,
  };
  const { apply, restore, host } = await mount(<ShareDashboardButton apps={[app, {
    ...app, canManage: false, view: { ...app.view, id: "other", title: "Unmanaged" },
  }]} />);
  await act(async () => get("button").click());
  const input = get<HTMLInputElement>('input[type="email"]');
  await enter(input, "private@example.test");
  const seen: unknown[] = [];
  await apply({ sharing: { dashboard: {
    recipient: { placeholder: "Work address", before: [{ id: "extra", render: props => { seen.push(props); return <button data-extra="">Extra</button>; } }] },
    item: { after: [{ id: "checked", render: props => { seen.push(props); return null; } }] },
  } } });
  expect(host.count("catalog.sharing.dashboard.item")).toBe(1);
  expect(document.body.textContent).not.toContain("Unmanaged");
  expect(input.placeholder).toBe("Work address");
  expect(JSON.stringify(seen).toLowerCase()).not.toContain("private");
  const submit = get<HTMLButtonElement>('button[type="submit"]');
  expect(submit.disabled).toBe(false);
  await act(async () => get("[data-extra]").click());
  expect(share).not.toHaveBeenCalled();
  await restore();
  expect(get('input[type="email"]')).toBe(input);
  expect(document.activeElement).toBe(input);
  expect(input.value).toBe("private@example.test");
  expect(input.placeholder).toBe("teammate@company.com");
  await act(async () => submit.click());
  expect(share.mock.calls).toEqual([["private-org", "private-item", "private@example.test"]]);
});

test("tile refresh keeps its disabled state, identity and native callback across an icon edit", async () => {
  const refresh = mock(() => {});
  const { apply, restore } = await mount(<>
    <DashboardTileShell title="First" onRefresh={refresh} refreshing>First result</DashboardTileShell>
    <DashboardTileShell title="Second" onRefresh={refresh}>Second result</DashboardTileShell>
  </>);
  const first = get<HTMLButtonElement>('[aria-label="Refresh First"]');
  const second = get<HTMLButtonElement>('[aria-label="Refresh Second"]');
  await apply({ tile: { refresh: { title: "Refresh data", icon: () => <i /> } } });
  expect(first.title).toBe("Refresh data");
  expect(first.disabled).toBe(true);
  expect(second.querySelector("i")).not.toBeNull();
  await act(async () => { first.click(); second.click(); });
  expect(refresh).toHaveBeenCalledTimes(1);
  await restore();
  expect(get('[aria-label="Refresh Second"]')).toBe(second);
  expect(second.title).toBe("Refresh");
  expect(second.querySelector("svg")).not.toBeNull();
});

test("an approval-required MCP tile stays idle through edits and only tries to launch on a native click", async () => {
  const seen: unknown[] = [];
  const { host, apply, restore } = await mount(<WorkspaceProvider client={null} selectedWorkspaceRoot="">
    <McpAppTile cacheScopeKey="private-cache" entry={{
      kind: "mcp", id: "private-id", serverName: "private-server", title: "Example",
      toolName: "private-tool", projectedToolName: "private-projection", resourceUri: "ui://private-resource",
      autoLaunch: true, requiresApproval: true, launchArguments: { value: "private-argument" },
    }} />
  </WorkspaceProvider>);
  const run = get<HTMLButtonElement>('[aria-label="Run Example"]');
  await apply({ tile: {
    run: { icon: () => <i />, after: [{ id: "review", render: props => {
      seen.push(props);
      return props.requiresApproval ? <b>Review</b> : null;
    } }] },
  } });
  expect(get("b").textContent).toBe("Review");
  expect(run.querySelector("i")).not.toBeNull();
  expect(JSON.stringify(seen)).not.toContain("private");
  expect(container.textContent).toContain("This artifact modifies data when it runs");
  expect(host.count("catalog.tile.error")).toBe(0);
  await restore();
  expect(get('[aria-label="Run Example"]')).toBe(run);
  expect(run.querySelector("svg")).not.toBeNull();
  await act(async () => run.click());
  expect(host.count("catalog.tile.error")).toBe(1);
  expect(container.textContent).toContain("No connected workspace");
  expect(globalThis.fetch).not.toHaveBeenCalled();
});

test("a catalog picker retains search and accessible option identity through a label edit", async () => {
  const client = den.createDenClient({ baseUrl: "https://den.example.test", token: "private-token" });
  const scope = ["catalog-example", "private-member", "private-org"];
  spyOn(auth, "useAppsClient").mockReturnValue({ client, orgId: "private-org", scope, identityVerified: true, canManage: false, orgName: "Example" });
  queries.setQueryData(["built-dashboard-apps", ...scope], ["Inventory", "Offers"].map(title => ({
    connectionId: "private-" + title, serverName: "private-server", toolName: "open_app",
    projectedToolName: "private-tool", resourceUri: "ui://private-resource", title, description: null,
    pluginId: "private-plugin", pluginName: "Private", requiresApproval: false,
  })));
  const added = mock(() => {});
  function Picker() {
    return <BuiltAppPicker built={useBuiltDashboardApps()} onAdded={added} />;
  }
  const { apply, restore, host } = await mount(<Picker />);
  const input = get<HTMLInputElement>('[aria-label="Search artifacts"]');
  expect(host.count("catalog.picker.item")).toBe(2);
  await enter(input, "inventory");
  expect(host.count("catalog.picker.item")).toBe(1);
  const option = get('[aria-label="Add Inventory"]');
  await apply({ picker: { search: { placeholder: "Find an entry" }, item: { label: "Pin", icon: () => <i /> } } });
  expect(input.placeholder).toBe("Find an entry");
  expect(option.textContent).toContain("Pin");
  expect(option.querySelector("i")).not.toBeNull();
  await restore();
  expect(get('[aria-label="Add Inventory"]')).toBe(option);
  expect(document.activeElement).toBe(input);
  expect(input.value).toBe("inventory");
  expect(option.textContent).toContain("Add");
  expect(added).not.toHaveBeenCalled();
});

test("runtime rejects untyped overrides of share, run, permission and deletion decisions", () => {
  for (const invalid of [
    { sharing: { publicLink: { publish: { action: () => {} } } } },
    { sharing: { publicLink: { revoke: { label: "Continue" } } } },
    { sharing: { publicLink: { status: { visible: false } } } },
    { sharing: { dashboard: { submit: { render: () => null } } } },
    { tile: { connection: { wrap: () => null } } },
    { tile: { run: { action: () => {} } } },
    { options: { delete: { confirm: { action: () => {} } } } },
  ]) {
    const result = composition(Object.assign({ back: {} }, invalid));
    expect(result.report.features[0]?.error).toBeDefined();
    expect(result.parts.size).toBe(0);
  }
});
