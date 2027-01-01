/** @jsxImportSource react */
import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";
import type { Root } from "react-dom/client";
import { discoveryPresets } from "../src/react-app/domains/settings/connector-catalog";

const ownsDom = typeof document === "undefined";
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
let root: Root;
beforeAll(() => {
  if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});
afterEach(async () => {
  if (root) await act(async () => root.unmount());
  document.body.replaceChildren();
});
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  if (ownsDom) await GlobalRegistrator.unregister();
});

async function renderCatalog(admin: boolean) {
  const { createRoot } = await import("react-dom/client");
  const { LibraryConnectorCatalogPage } = await import("../src/react-app/domains/settings/pages/library-connector-pages");
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const picks: string[] = [];
  const existing = "https://example.test/existing";
  await act(async () => root.render(<LibraryConnectorCatalogPage
    embedded guided access={{ canSetUp: admin, canAddPersonal: admin, request: { baseUrl: "https://den.example.test", organization: "Test workspace", ownerName: "Test owner" } }}
    presets={discoveryPresets([{ presetId: "existing", displayName: "Existing", url: existing, description: "", authType: "oauth" }], new Map())}
    loadState={{ kind: "ready" }} addedUrls={new Set([existing])}
    signInsByUrl={new Map([[existing, { busy: false, onSignIn: () => picks.push("sign in") }]])}
    onPick={preset => picks.push(preset.presetId)} onBack={() => {}} onSomethingElse={() => picks.push("custom")} />));
  return picks;
}

test("the toolbar opens discovery directly, then restores the original search and action focus", async () => {
  const { createRoot } = await import("react-dom/client");
  const { LibraryToolbar } = await import("../src/react-app/domains/settings/pages/library-toolbar");
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const actions: string[] = [];
  const render = async (browsing: boolean, restricted = false, filter: "model" | "connection" = "connection") => act(async () => root.render(
    <LibraryToolbar filter={filter} models onManageModels={() => actions.push("providers")} onFilter={() => {}} needsSignIn={0} onlyNeedsSignIn={false} toggleSignIn={() => {}}
      browsing={browsing} restricted={restricted} query={browsing ? "" : "calendar"} onSearch={() => {}}
      onAdd={kind => actions.push(kind)} onBrowse={() => actions.push("browse")} onBack={() => actions.push("back")} busy={false} warning={null} />
  ));
  const button = (name: string) => [...host.querySelectorAll("button")].find(el => el.textContent === name);
  await render(false);
  expect(button("Add to library")).toBeUndefined();
  await act(async () => button("Add connector")?.click());
  expect(actions).toEqual(["browse"]);
  await render(true);
  expect(document.activeElement).toBe(host.querySelector("input"));
  await act(async () => button("Back to Library")?.click());
  await render(false);
  expect(host.querySelector("input")?.value).toBe("calendar");
  expect(document.activeElement).toBe(button("Add connector")!);
  await render(false, true);
  await act(async () => button("Browse all connectors")?.click());
  await render(true, true);
  expect(button("Add custom connector")).toBeUndefined();
  expect(actions).toEqual(["browse", "back", "browse"]);
  await render(false, true, "model");
  await act(async () => button("Manage AI providers")?.click());
  expect(actions.at(-1)).toBe("providers");
  expect(button("Add connector")).toBeUndefined();
});

test("the add picker lists every new connector, and search distinguishes an existing one", async () => {
  const { createRoot } = await import("react-dom/client");
  const { LibraryConnectorCatalogPage } = await import("../src/react-app/domains/settings/pages/library-connector-pages");
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const picks: string[] = [];
  const presets = ["Zulu", "Tango", "Bravo", "Echo", "Alpha", "Delta", "Existing"].map(name => ({
    displayName: name, description: name, presetId: name, url: `https://example.test/${name}`, authType: "oauth" as const,
  }));
  const render = (query: string) => act(async () => root.render(<LibraryConnectorCatalogPage
    embedded guided picker presets={presets} search={{ query, setQuery: () => {} }}
    loadState={{ kind: "ready" }} addedUrls={new Set(["https://example.test/Existing"])}
    onPick={preset => picks.push(preset.presetId)} onBack={() => {}} onSomethingElse={() => {}} />));
  await render("");
  expect([...host.querySelectorAll("[data-connector]")].map(el => el.getAttribute("data-connector")))
    .toEqual(["Alpha", "Bravo", "Delta", "Echo", "Tango", "Zulu"]);
  await act(async () => host.querySelector<HTMLButtonElement>('[data-connector="Zulu"]')?.click());
  expect(picks).toEqual(["Zulu"]);
  await render("Existing");
  expect(host.textContent).toContain("Added");
  expect(host.querySelector("button")).toBeNull();
});

test("admin sees both suite setup actions in Library without another header or search", async () => {
  const picks = await renderCatalog(true);
  expect(document.querySelector('input[type="search"]')).toBeNull();
  expect(document.querySelectorAll('[data-catalog-section="setup"] [data-connector]')).toHaveLength(2);
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="See setup for Google Workspace"]')?.click());
  expect(picks).toEqual(["google-workspace"]);
});

test("a member explicitly sends one request and sees the decision without an authorization action", async () => {
  const { createRoot } = await import("react-dom/client");
  const { ConnectorAccessRequest } = await import("../src/react-app/domains/settings/pages/connector-access-request");
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const calls: unknown[] = [];
  const item = { id: "request", presetId: "microsoft-365", name: "Microsoft 365", requesterMemberId: "member", requesterName: "Team member", status: "pending" as const, createdAt: new Date().toISOString() };
  const render = async (status?: "pending" | "approved" | "declined") => act(async () => root.render(
    <ConnectorAccessRequest name={item.name} presetId={item.presetId} context={{ organization: "Workspace", baseUrl: "https://den.example.test", requests: {
      busy: false, failed: false, retry: () => {}, items: status ? [{ ...item, status }] : [],
      submit: async input => { calls.push(input); return item; },
    } }} />
  ));
  await render();
  await act(async () => host.querySelector("button")?.click());
  expect(calls).toHaveLength(0);
  expect(document.querySelector('[data-testid="connector-access-request"]')?.textContent).toContain("Send request");
  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="connector-access-request"] button[type="submit"]')?.click());
  expect(calls).toEqual([{ name: item.name, presetId: item.presetId }]);
  await render("pending");
  expect(host.textContent).toBe("Requested");
  expect(host.querySelector("button")).toBeNull();
  await render("approved");
  expect(host.textContent).toBe("Approved");
  expect(host.textContent).not.toContain("Connected");
  await render("declined");
  expect(host.textContent).toBe("Declined");
});

test("members on older deployments can still copy an admin handoff without adding a connector", async () => {
  const picks = await renderCatalog(false);
  expect(document.body.textContent).not.toContain("Add an MCP");
  await act(async () => document.querySelector<HTMLButtonElement>('[data-connector="Existing"] button')?.click());
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Request access to Microsoft 365"]')?.click());
  const dialog = document.querySelector('[data-testid="connector-access-request"]');
  expect(dialog?.textContent).toContain("Test owner");
  const message = dialog?.querySelector("textarea");
  expect(message?.value).toContain("https://den.example.test/dashboard/mcp-connections/new/microsoft-365");
  if (!message) throw new Error("Missing editable request");
  message.value += "\nI need to read our team calendar.";
  const copy = spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  try {
    await act(async () => dialog?.querySelector<HTMLButtonElement>('button[type="submit"]')?.click());
    expect(copy).toHaveBeenCalledWith(message.value);
    expect(picks).toEqual(["sign in"]);
  } finally { copy.mockRestore(); }
});
