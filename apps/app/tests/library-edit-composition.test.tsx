/** @jsxImportSource react */
import { afterAll, afterEach, beforeEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, type ReactNode } from "react";
import type { ClientApp, Decisions, UI } from "@openwork/ui/modules";
import type { CreateLibraryItemInput } from "../src/react-app/domains/settings/library";
import type { DenExternalMcpPreset } from "../src/app/lib/den";

const ownDOM = !GlobalRegistrator.isRegistered;
if (ownDOM) GlobalRegistrator.register({ url: "http://localhost/" });
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
const { createRoot } = await import("react-dom/client");
const { compose, createPartHost, PublicPart, PublicParts } = await import("@openwork/ui/modules");
const { AddLibraryItemPage } = await import("../src/react-app/domains/settings/pages/add-library-item-page");
const { LibraryEditSkillPage } = await import("../src/react-app/domains/settings/pages/library-edit-skill-page");
const { AudienceRecipients, LibrarySharePage } = await import("../src/react-app/domains/settings/pages/library-share-page");
const { LibraryConnectorCatalogPage, LibraryConnectorSetupPage } = await import("../src/react-app/domains/settings/pages/library-connector-pages");
const { LibraryAddKindPicker } = await import("../src/react-app/domains/settings/pages/library-add-kind-picker");

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let host: ReturnType<typeof createPartHost>;
let environment: { host: typeof host };

beforeEach(() => {
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  host = createPartHost();
  environment = { host };
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  if (ownDOM) await GlobalRegistrator.unregister();
});

type Library = NonNullable<UI["library"]>;
function plan(library: Library, decisions?: Partial<Decisions>, layout?: UI["app"]) {
  const app: ClientApp = {
    id: "office", name: "Office", version: "1",
    sources: [{ id: "test", name: "Test", version: "1", entry: "client.tsx", files: [], digest: "test",
      permissions: [], features: {}, exports: { library, app: layout } }],
  };
  return compose(app, { app, workspaceId: "test", recording: false }, decisions);
}

async function apply(library: Library, decisions?: Partial<Decisions>) {
  const { parts, report } = plan(library, decisions);
  expect(report.features.every(item => !item.error)).toBe(true);
  await act(async () => host.commit(parts));
  return report;
}

const show = (node: ReactNode) => act(async () => root.render(<PublicParts environment={environment}>{node}</PublicParts>));
const click = (node: HTMLElement) => act(async () => node.click());
function get<T extends HTMLElement>(selector: string) {
  const node = document.querySelector<T>(selector);
  if (!node) throw new Error("Missing " + selector);
  return node;
}
function button(text: string) {
  const node = [...document.querySelectorAll("button")].find(item => item.textContent === text);
  if (!node) throw new Error("Missing button " + text);
  return node;
}
async function enter(node: HTMLTextAreaElement | HTMLInputElement, text: string) {
  const prototype = node instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(node, text);
    node.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

test("an edit keeps its private selection and validation while a contribution is disabled independently", async () => {
  const save = mock(async () => {});
  const copy = mock(async () => {});
  await show(<LibraryEditSkillPage
    skill={{ pluginId: "private-id", configObjectId: "private-object", slug: "private-slug", name: "private-name",
      description: "private-description", instructions: "private-body", rawSourceText: "private-source" }}
    audienceName="private-team" audiencePeople={4} onSave={save} onSaveCopy={copy} onCancel={() => {}} />);
  const submit = button("Save for everyone");
  expect(submit.disabled).toBe(true);
  const body = get<HTMLTextAreaElement>("textarea");
  await enter(body, "   ");
  await click(submit);
  expect(get('[role="alert"]').textContent).toContain("Fill in");
  expect(save).not.toHaveBeenCalled();
  await enter(body, "  private-draft  ");
  body.focus();
  body.setSelectionRange(2, 7);
  const observed: object[] = [];
  const edit: Library = { edit: {
    instructions: { label: "Steps", before: [{ id: "tip", render: props => { observed.push(props); return <b>Tip</b>; } }] },
    copy: { label: "Make a private copy" },
    save: { after: [{ id: "extra", render: props => { observed.push(props); return <button>Example</button>; } }] },
  } };
  const report = await apply(edit);
  expect(get("textarea")).toBe(body);
  expect(body.closest("label")?.textContent).toContain("Steps");
  expect(document.activeElement).toBe(body);
  expect([body.selectionStart, body.selectionEnd]).toEqual([2, 7]);
  expect(observed).toContainEqual({ shared: true, disabled: false });
  expect(JSON.stringify([report, observed])).not.toContain("private-");
  expect(button("Example").form).toBeNull();
  await click(button("Example"));
  expect(save).not.toHaveBeenCalled();
  const extra = report.items.find(item => item.target === "library.edit.save");
  if (!extra) throw new Error("Missing save addition");
  await apply(edit, { disabled: [extra.id] });
  expect(container.textContent).not.toContain("Example");
  expect(get("b").textContent).toBe("Tip");
  await apply({});
  expect(body.value).toBe("  private-draft  ");
  expect(get("textarea")).toBe(body);
  expect(document.activeElement).toBe(body);
  await click(button("Save a copy just for me"));
  expect(copy).toHaveBeenCalledWith({ name: "private-name", description: "private-description", instructions: "private-draft" });
  expect(submit.disabled).toBe(true);
  expect(save).not.toHaveBeenCalled();
});

test("two plugin components keep independent drafts when an icon and placeholder are restored", async () => {
  const create = mock(async (_input: CreateLibraryItemInput) => {});
  const render = (busy: boolean) => show(<AddLibraryItemPage kind="plugin" busy={busy} onCreate={create} onClose={() => {}} />);
  await render(false);
  await enter(get<HTMLInputElement>("input"), "Local bundle");
  await click(button("Skill"));
  await click(button("Skill"));
  const rows = [...container.querySelectorAll("[data-plugin-component=skill]")];
  expect(rows).toHaveLength(2);
  const fields = [...container.querySelectorAll<HTMLTextAreaElement>("textarea")];
  for (const [index, row] of rows.entries()) {
    const name = row.querySelector("input");
    if (!name) throw new Error("Missing component name");
    await enter(name, "Component " + index);
    await enter(fields[index], "private-text-" + index);
  }
  fields[1].focus();
  const observed: object[] = [];
  await apply({ create: { plugin: {
    add: { icon: () => <i data-test="add-icon" /> },
    instructions: { placeholder: "Steps", after: [{ id: "extra", render: p => { observed.push(p); return null; } }] },
  } } });
  expect(container.querySelectorAll("[data-test=add-icon]")).toHaveLength(3);
  expect(fields.map(field => field.placeholder)).toEqual(["Steps", "Steps"]);
  expect(document.activeElement).toBe(fields[1]);
  expect(observed).toEqual([0, 1].map(() => ({ kind: "skill", placeholder: "Steps", disabled: false })));
  await apply({});
  expect(fields.map(field => field.value)).toEqual(["private-text-0", "private-text-1"]);
  expect(document.activeElement).toBe(fields[1]);
  await render(true);
  expect(button("Skill").disabled).toBe(true);
  await click(button("Skill"));
  expect(container.querySelectorAll("[data-plugin-component=skill]")).toHaveLength(2);
  await render(false);
  await click(button("Create plugin"));
  expect(create.mock.calls[0]?.[0].components?.map(item => item.content)).toEqual(["private-text-0", "private-text-1"]);
});

test("a delayed failure cannot unlock a replacement connector address", async () => {
  const first = Promise.withResolvers<never>();
  const next = Promise.withResolvers<never>();
  const create = mock(async (_input: CreateLibraryItemInput) => {});
  const check = mock((url: string) => url === "https://first.invalid/mcp" ? first.promise : next.promise);
  await show(<AddLibraryItemPage dialog kind="mcp" cloud canConfigureMcpConnections
    checkMcpServer={check} onCreate={create} onClose={() => {}} />);
  const [name, endpoint] = document.querySelectorAll("input");
  await enter(name, "docs");
  await enter(endpoint, "https://first.invalid/mcp");
  await click(get('[role="radio"]:nth-of-type(3)'));
  await click(button("Add connector"));
  await click(button("Change address"));
  await enter(document.querySelectorAll("input")[1], "https://next.invalid/mcp");
  await click(button("Add connector"));
  expect(check).toHaveBeenCalledTimes(2);
  await act(async () => { first.reject(new Error("offline")); });
  expect(get("[data-mcp-check-state]").dataset.mcpCheckState).toBe("checking");
  expect(button("Add anyway").disabled).toBe(true);
  expect(create).not.toHaveBeenCalled();
  await act(async () => { next.reject(new Error("offline")); });
  await click(button("Continue"));
  expect(create.mock.calls[0]?.[0].instructions).toBe("https://next.invalid/mcp");
});

test("custom MCP credentials, endpoints and check results remain in the host until native confirmation", async () => {
  const create = mock(async (_input: CreateLibraryItemInput) => {});
  const check = mock(async (_url: string): Promise<never> => { throw new Error("private-check-error"); });
  const render = (admin: boolean) => show(<AddLibraryItemPage kind="mcp" cloud canConfigureMcpConnections={admin}
    checkMcpServer={check} onCreate={create} onClose={() => {}} />);
  const observed: object[] = [];
  const track = (p: object) => { observed.push(p); return null; };
  await render(false);
  const change: Library = { create: {
    authentication: { secret: { after: [{ id: "secret", render: track }] } },
    endpoint: { label: "Server", after: [{ id: "endpoint", render: track }] },
    check: { after: [{ id: "check", render: track }], continue: { before: [{ id: "help", render: () => <button>Review guide</button> }] } },
    submit: { after: [{ id: "submit", render: track }] },
  } };
  const report = await apply(change);
  expect(container.querySelector("[role=radiogroup]")).toBeNull();
  await render(true);
  const [name, endpoint] = container.querySelectorAll("input");
  await enter(name, "private-service");
  await enter(endpoint, "https://private-server.invalid/mcp");
  await click(get('[role="radio"]:nth-of-type(2)'));
  expect(button("Add connector").disabled).toBe(true);
  const secret = get<HTMLInputElement>("#library-mcp-api-key");
  await enter(secret, "private-credential");
  secret.focus();
  await apply({});
  expect(document.activeElement).toBe(secret);
  expect(secret.value).toBe("private-credential");
  await apply(change);
  expect(get("#library-mcp-api-key")).toBe(secret);
  await click(button("Add connector"));
  expect(check).toHaveBeenCalledWith("https://private-server.invalid/mcp");
  expect(create).not.toHaveBeenCalled();
  expect(secret.value).toBe("");
  expect(observed).toContainEqual({ state: "unavailable" });
  expect(JSON.stringify([observed, report])).not.toContain("private-");
  await click(button("Review guide"));
  expect(create).not.toHaveBeenCalled();
  await click(button("Continue"));
  expect(create.mock.calls[0]?.[0].connection?.apiKey).toBe("private-credential");
  expect(create).toHaveBeenCalledTimes(1);
});

test("the share menu preserves its portal and recipient permission boundary without exposing directory data", async () => {
  const directory = {
    currentMemberId: "private-owner",
    members: [
      { id: "private-owner", name: "private-owner-name", email: null },
      { id: "private-a", name: "private-person", email: "a@example.invalid" },
      { id: "private-b", name: "private-person", email: "b@example.invalid" },
    ],
    teams: [],
  };
  const audience = { orgWide: false, people: [], teams: [] };
  const save = mock(async () => {});
  await show(<LibrarySharePage name="private-resource" description={null} taxonomy="skill" icon={null}
    directory={directory} initialAudience={audience} canShareOrgWide={false} onCancel={() => {}} onSave={save} />);
  const trigger = button("Add person");
  const observed: object[] = [];
  const track = (p: object) => { observed.push(p); return null; };
  const change: Library = { share: {
    addPerson: { label: "Choose a member", after: [{ id: "person", render: track }] },
    everyone: { after: [{ id: "org", render: () => <button>Grant all</button> }] },
    owner: { after: [{ id: "owner", render: track }] },
    submit: { after: [{ id: "summary", render: track }] },
    remove: { after: [{ id: "remove", render: track }] },
  } };
  trigger.focus();
  await act(async () => { trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true })); });
  const item = get("[role=menuitem]");
  expect(item.textContent).toBe("private-person (a@example.invalid)");
  const report = await apply(change);
  expect(button("Choose a member")).toBe(trigger);
  expect(get("[role=menuitem]")).toBe(item);
  expect(container.querySelector("[role=switch]")).toBeNull();
  expect(container.textContent).not.toContain("Grant all");
  expect(host.count("library.share.everyone")).toBe(0);
  await click(item);
  expect(observed).toContainEqual({ kind: "person", disabled: false });
  expect(observed).toContainEqual({ shared: true, disabled: false });
  expect(JSON.stringify([report, observed])).not.toMatch(/private-|example.invalid/);
  await apply({});
  await click(button("Share with private-person (a@example.invalid)"));
  expect(save).toHaveBeenCalledWith([{ kind: "person", id: "private-a" }], {
    ...audience, people: [{ id: "private-a", name: "private-person (a@example.invalid)", grantId: null }],
  });
  expect(button("Add person").disabled).toBe(true);
  await show(<AudienceRecipients directory={directory} audience={audience} setAudience={() => {}} busy={false} includeSelf />);
  await apply(change);
  expect(button("Add person")).toBeDefined();
  expect(host.inactive("library.share.addPerson")).toBe(1);
});

test("catalog expansion dispatches once, search survives restore and disabled sign-in remains guarded", async () => {
  const signIn = mock(() => {});
  const pick = mock(() => {});
  const presets: DenExternalMcpPreset[] = Array.from({ length: 6 }, (_, i) => ({
    presetId: "private-id-" + i, displayName: "private-service-" + i, description: "private-details", authType: "oauth",
    url: "https://private-endpoint.invalid/" + i,
  }));
  await show(<LibraryConnectorCatalogPage guided presets={presets} loadState={{ kind: "ready" }}
    addedUrls={new Set([presets[0].url])} signInsByUrl={new Map([[presets[0].url, { busy: true, onSignIn: signIn }]])}
    onPick={pick} onSomethingElse={() => {}} onBack={() => {}} />);
  expect(container.querySelectorAll("[data-connector]")).toHaveLength(4);
  const observed: object[] = [];
  const track = (p: object) => { observed.push(p); return null; };
  const report = await apply({ catalog: {
    group: { expand: { label: "View all", action: ({ invoke }) => { invoke(); invoke(); } } },
    search: { placeholder: "Find tools", before: [{ id: "search", render: track }] },
    entry: { after: [{ id: "summary", render: track }], signIn: { after: [{ id: "blocked", render: track }] } },
    empty: { render: ({ searching }) => searching ? <b>No match</b> : null },
  } });
  await click(button("View all"));
  expect(container.querySelectorAll("[data-connector]")).toHaveLength(6);
  const disabled = button("Sign in with private-service-0");
  expect(disabled.disabled).toBe(true);
  await click(disabled);
  expect(signIn).not.toHaveBeenCalled();
  expect(pick).not.toHaveBeenCalled();
  expect(observed).toContainEqual({ disabled: true });
  const search = get<HTMLInputElement>("input[type=search]");
  expect(search.getAttribute("aria-label")).toBe("Find tools");
  search.focus();
  await enter(search, "private-query");
  expect(get("b").textContent).toBe("No match");
  expect(JSON.stringify([observed, report])).not.toContain("private-");
  await apply({});
  expect(get("input[type=search]")).toBe(search);
  expect(document.activeElement).toBe(search);
  expect(search.value).toBe("private-query");
  await enter(search, "");
  expect(container.querySelectorAll("[data-connector]")).toHaveLength(6);
  await click(get("[data-connector=private-service-3] button"));
  expect(pick).toHaveBeenCalledWith(presets[3]);
});

test("connector setup exposes no customer details or authority through locked and credential controls", async () => {
  const setup = mock(() => {});
  const submit = mock(async () => {});
  const render = (admin: boolean, authType: "oauth" | "apikey") => show(<LibraryConnectorSetupPage guided
    preset={{ presetId: "private-id", authType, displayName: "private-service", description: "private-details",
      url: "https://private-endpoint.invalid", requiresOAuthClient: true }}
    canSetUpOrganizationApp={admin} onSetUpInCloud={setup} onBack={() => {}} onCatalog={() => {}} onSubmit={submit} />);
  const observed: object[] = [];
  const track = (p: object) => { observed.push(p); return null; };
  await render(false, "oauth");
  await apply({ setup: {
    locked: { after: [{ id: "locked", render: track }] },
    cloud: { after: [{ id: "cloud", render: () => <b>Admin only</b> }] },
    submit: { before: [{ id: "submit", render: track }] },
    secret: { after: [{ id: "hint", render: track }] },
  } });
  const locked = get<HTMLButtonElement>('[data-testid="library-connector-locked"]');
  expect(locked.getAttribute("aria-disabled")).toBe("true");
  expect(locked.title).toContain("An admin");
  expect(host.count("library.setup.cloud")).toBe(0);
  expect(container.textContent).not.toContain("Admin only");
  await click(locked);
  expect(submit).not.toHaveBeenCalled();
  expect(setup).not.toHaveBeenCalled();
  await render(true, "oauth");
  expect(container.textContent).toContain("Admin only");
  await click(button("Set up in OpenWork Cloud"));
  expect(setup).toHaveBeenCalledTimes(1);
  await render(true, "apikey");
  expect(button("Add").disabled).toBe(true);
  const key = get<HTMLInputElement>("#library-connector-api-key");
  await enter(key, "  private-token  ");
  key.focus();
  expect(observed).toContainEqual({ method: "apikey", disabled: false });
  expect(JSON.stringify(observed)).not.toContain("private-");
  await apply({});
  expect(document.activeElement).toBe(key);
  expect(key.value).toBe("  private-token  ");
  await click(button("Add"));
  expect(submit).toHaveBeenCalledWith({ apiKey: "private-token" });
  expect(key.value).toBe("");
});

test("the picker keeps radio focus and removes a stale selection when available kinds change", async () => {
  const choose = mock(() => {});
  const close = mock(() => {});
  const render = (allowed: boolean) => show(<LibraryAddKindPicker open kinds={allowed ? ["skill", "plugin"] : []}
    onClose={close} onSelect={choose} />);
  await render(true);
  const plugin = get<HTMLButtonElement>("[data-kind=plugin]");
  await click(plugin);
  plugin.focus();
  await apply({ add: { picker: {
    title: "Choose type",
    choice: { icon: () => <i data-icon="type" /> },
    continue: { label: "Next" },
  } } });
  expect(get("[role=radiogroup]").getAttribute("aria-label")).toBe("Choose type");
  expect(plugin.querySelector("[data-icon=type]")).not.toBeNull();
  expect(plugin.getAttribute("aria-checked")).toBe("true");
  expect(document.activeElement).toBe(plugin);
  await render(false);
  expect(button("Next").disabled).toBe(true);
  await click(button("Next"));
  expect(choose).not.toHaveBeenCalled();
  await render(true);
  await apply({});
  await click(get("[data-kind=plugin]"));
  await click(button("Continue"));
  expect(choose).toHaveBeenCalledWith("plugin");
  expect(close).toHaveBeenCalledTimes(1);
});

test("untyped replacements cannot suppress a native submit, locked state or private input", () => {
  for (const part of ["save", "instructions", "name"]) {
    const invalid = { edit: { [part]: { render: () => null } } };
    expect(plan(invalid).report.features.some(feature => feature.error)).toBe(true);
  }
  for (const part of ["locked", "secret", "submit"]) {
    const invalid = { setup: { [part]: { visible: false } } };
    expect(plan(invalid).report.features.some(feature => feature.error)).toBe(true);
  }
});

test("a pending app layout waits for a dirty Library draft while safe field edits apply immediately", async () => {
  const create = mock(async () => {});
  const editor = <AddLibraryItemPage kind="skill" onClose={() => {}} onCreate={create} />;
  await show(<PublicPart path="app.layout" required={["navigation", "main"]}
    value={{ section: "settings", mobile: false, navigationOpen: true, slots: { navigation: <nav />, main: editor } }}>
    {({ slots }) => <>{slots.navigation}{slots.main}</>}
  </PublicPart>);
  const body = get<HTMLTextAreaElement>("textarea");
  body.focus();
  await enter(body, "private-unsaved");
  const { parts } = plan({ create: { instructions: { placeholder: "Steps" } } }, undefined, {
    layout: { render: ({ native }) => <article>{native}</article> },
  });
  await act(async () => host.commit(parts));
  expect(host.deferred("app.layout")).toBe(true);
  expect(container.querySelector("article")).toBeNull();
  expect(get("textarea")).toBe(body);
  expect(document.activeElement).toBe(body);
  expect(body.placeholder).toBe("Steps");
  expect(body.value).toBe("private-unsaved");
  await enter(body, "");
  expect(host.deferred("app.layout")).toBe(false);
  expect(container.querySelector("article textarea")).not.toBeNull();
  expect(create).not.toHaveBeenCalled();
});
