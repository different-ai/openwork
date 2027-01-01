import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, useEffect, type ReactNode } from "react";
import type { Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { moduleView } from "@openwork/types/modules";
import { compose, createPartHost, PublicParts, type ClientApp, type Decisions, type UI } from "@openwork/ui/modules";
import { DenAuthContext } from "../src/react-app/kernel/den-auth-context";
import { TextComposerSlot, type TextComposerProps } from "../src/react-app/kernel/text-composer-slot";
import { createDefaultPlatform, PlatformProvider } from "../src/react-app/kernel/platform";
import { CloudSessionProvider, useCloudSession } from "../src/react-app/domains/settings/cloud/cloud-session-provider";
import { OrganizationNavigationContext } from "../src/react-app/infra/organization-navigation";

type Library = NonNullable<UI["library"]>;
const owned = !GlobalRegistrator.isRegistered;
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
let root: Root;
let container: HTMLDivElement;

beforeAll(() => {
  if (owned) GlobalRegistrator.register({ url: "http://localhost/" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});
afterEach(async () => {
  if (root) await act(async () => root.unmount());
  container?.remove();
});
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  if (owned) await GlobalRegistrator.unregister();
});

function plan(library: Library, decisions?: Partial<Decisions>) {
  const app: ClientApp = {
    id: "office", version: "1", name: "Office",
    sources: [{ id: "test", name: "Library", version: "1", digest: "test", files: [], permissions: [],
      entry: "client.tsx", features: {}, exports: { library } }],
  };
  const result = compose(app, { app, workspaceId: "test", recording: false }, decisions);
  expect(result.report.features.every(feature => !feature.error)).toBe(true);
  return result;
}

async function mount() {
  const { createRoot } = await import("react-dom/client");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  const host = createPartHost();
  const environment = { host };
  return {
    show: (node: ReactNode) => act(async () => root.render(<PublicParts environment={environment}>{node}</PublicParts>)),
    apply: (library: Library, decisions?: Partial<Decisions>) => act(async () => host.commit(plan(library, decisions).parts)),
  };
}

function element<T extends HTMLElement>(selector: string) {
  const match = container.querySelector<T>(selector);
  if (!match) throw new Error("Missing " + selector);
  return match;
}

function Draft({ draft, onDraftChange, label }: TextComposerProps) {
  return <button data-draft={label} onClick={() => onDraftChange(label + " note")}>{draft}</button>;
}

test("an organization connector credits its creator before sign-in and opens its exact Admin page", async () => {
  const { show } = await mount();
  const { McpView } = await import("../src/react-app/domains/settings/pages/mcp-view");
  const { ModulesContext } = await import("../src/react-app/kernel/modules/runtime");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const open = mock((_destination?: string) => {});
  const connection = {
    id: "emc_notes", name: "Notes", url: "https://notes.example.test", createdByName: "Alex Example",
    authType: "apikey" as const, credentialMode: "per_member" as const, exposeDirectly: true,
    connected: false, connectedForMe: false, connectedAt: null,
  };
  function Member() {
    const { setIsSignedIn } = useCloudSession();
    useEffect(() => setIsSignedIn(true), [setIsSignedIn]);
    return null;
  }
  await show(
    <MemoryRouter>
      <QueryClientProvider client={client}><PlatformProvider value={createDefaultPlatform()}>
        <DenAuthContext.Provider value={{ status: "signed_out", isSignedIn: false, verifiedIdentity: null, user: null, error: null, refresh: async () => {} }}>
          <CloudSessionProvider>
            <Member />
            <OrganizationNavigationContext.Provider value={{ open, allowed: path => path === "mcp-connections/emc_notes", warm() {}, cancel() {} }}>
              <ModulesContext.Provider value={{ current: () => true, enabled: true, modules: [], revision: 1, layout: null, setLayout: () => {}, run: async () => "" }}>
                <McpView busy={false} selectedWorkspaceRoot="" quickConnect={[]} mcpServers={[]} mcpStatus={null}
                  mcpLastUpdatedAt={null} mcpStatuses={{}} mcpConnectingName={null} allowManageExtensions={false}
                  detailId="org-mcp:emc_notes" onDetailIdChange={() => {}}
                  installedCommands={[]} installedAgents={[]} availableConnectMcpServers={[]} installedSkills={[]} installedPlugins={[]}
                  orgMcpItems={[{ id: "org-mcp:emc_notes", name: "Notes", description: null, source: "org-connection", installState: "available",
                    setupState: "needs_setup", active: false, enablement: null, resources: [], orgMcpConnection: connection }]}
                  connectMcp={async () => ({ ok: true })} authorizeMcp={() => {}} logoutMcpAuth={() => {}} removeMcp={() => {}} />
              </ModulesContext.Provider>
            </OrganizationNavigationContext.Provider>
          </CloudSessionProvider>
        </DenAuthContext.Provider>
      </PlatformProvider></QueryClientProvider>
    </MemoryRouter>,
  );
  expect(document.body.textContent).toContain("Added byAlex Example");
  expect(container.textContent).not.toContain("Close");
  await act(async () => element('[aria-label="More Library actions"]').click());
  const button = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(entry => entry.textContent === "Open in Admin");
  if (!button) throw new Error("Missing Open in Admin action");
  await act(async () => button.click());
  expect(open).toHaveBeenCalledWith("mcp-connections/emc_notes");
});

test("an owner opens Google Workspace setup in Admin from the Library catalog", async () => {
  const { show } = await mount();
  const { McpView } = await import("../src/react-app/domains/settings/pages/mcp-view");
  const { ModulesContext } = await import("../src/react-app/kernel/modules/runtime");
  const { readDenSettings } = await import("../src/app/lib/den");
  const base = readDenSettings().baseUrl;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, gcTime: 0 } } });
  const scope = [JSON.stringify([base, "owner"]), "studio"];
  client.setQueryData(["library-cloud-directory", ...scope], { currentMemberId: "owner", canSetUpConnectors: true, teams: [], members: [] });
  client.setQueryData(["library-cloud-items", ...scope], []);
  client.setQueryData(["library-cloud-access", ...scope], []);
  client.setQueryData(["library-organization-role", base, "owner", "studio"], "owner");
  client.setQueryData(["library-connector-presets", base, "studio"], []);
  const open = mock((_path?: string) => {});
  function Owner() {
    const { setIsSignedIn, setActiveOrganization } = useCloudSession();
    useEffect(() => {
      setIsSignedIn(true);
      setActiveOrganization({ id: "studio", name: "Studio", slug: "studio", role: "owner" });
    }, [setActiveOrganization, setIsSignedIn]);
    return null;
  }
  await show(<MemoryRouter><QueryClientProvider client={client}><PlatformProvider value={createDefaultPlatform()}>
    <DenAuthContext.Provider value={{ status: "signed_in", isSignedIn: true, verifiedIdentity: { principalId: "owner", organizationId: "studio" },
      user: null, error: null, refresh: async () => {} }}>
      <CloudSessionProvider>
        <Owner />
        <OrganizationNavigationContext.Provider value={{ open, allowed: path => path === "mcp-connections/new/google-workspace", warm() {}, cancel() {} }}>
          <ModulesContext.Provider value={{ current: () => true, enabled: true, modules: [], revision: 1, layout: null, setLayout: () => {}, run: async () => "" }}>
            <McpView guidedConnectors createLibraryItem={async () => ""} busy={false} selectedWorkspaceRoot="" quickConnect={[]}
              mcpServers={[]} mcpStatus={null} mcpLastUpdatedAt={null} mcpStatuses={{}} mcpConnectingName={null} allowManageExtensions
              installedCommands={[]} installedAgents={[]} availableConnectMcpServers={[]} installedSkills={[]} installedPlugins={[]}
              connectMcp={async () => ({ ok: true })} authorizeMcp={() => {}} logoutMcpAuth={() => {}} removeMcp={() => {}} />
          </ModulesContext.Provider>
        </OrganizationNavigationContext.Provider>
      </CloudSessionProvider>
    </DenAuthContext.Provider>
  </PlatformProvider></QueryClientProvider></MemoryRouter>);
  await act(async () => element('[aria-label="See setup for Google Workspace"]').click());
  expect(open).not.toHaveBeenCalled();
  const setup = [...document.querySelectorAll("button")].find(item => item.textContent === "Set up in Admin");
  if (!setup) throw new Error("Missing in-app setup action");
  await act(async () => setup.click());
  expect(open).toHaveBeenCalledWith("mcp-connections/new/google-workspace");
});

test("routed connector sharing shows actual recipients and closes on organization change", async () => {
  const { show } = await mount();
  const { McpView } = await import("../src/react-app/domains/settings/pages/mcp-view");
  const { ModulesContext } = await import("../src/react-app/kernel/modules/runtime");
  const { readDenSettings } = await import("../src/app/lib/den");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, gcTime: 0 } } });
  const base = readDenSettings().baseUrl;
  const connection = {
    id: "emc_docs", name: "Docs", url: "https://docs.invalid", createdByYou: true,
    authType: "none" as const, credentialMode: "shared" as const, exposeDirectly: true,
    connected: true, connectedForMe: true, connectedAt: null,
    access: { orgWide: false, memberIds: ["owner", "reader"], teamIds: [] },
  };
  function Member({ org }: { org: string }) {
    const { setIsSignedIn, setActiveOrganization } = useCloudSession();
    useEffect(() => {
      setIsSignedIn(true);
      setActiveOrganization({ id: org, name: org, slug: org, role: "owner" });
    }, [org, setActiveOrganization, setIsSignedIn]);
    return null;
  }
  const render = (org: string, detail = true) => {
    const scope = [JSON.stringify([base, "principal"]), org];
    client.setQueryData(["library-cloud-directory", ...scope], {
      currentMemberId: "owner", teams: [], members: [
        { id: "owner", name: "Owner", email: null }, { id: "reader", name: "Reader", email: null },
      ],
    });
    client.setQueryData(["library-cloud-items", ...scope], []);
    client.setQueryData(["library-cloud-access", ...scope], []);
    client.setQueryData(["library-organization-role", base, "principal", org], "owner");
    client.setQueryData(["library-connector-presets", base, org], []);
    client.setQueryData(["library-account-connections", base, org, "principal"], [connection]);
    return show(<MemoryRouter><QueryClientProvider client={client}><PlatformProvider value={createDefaultPlatform()}>
      <DenAuthContext.Provider value={{ status: "signed_in", isSignedIn: true, verifiedIdentity: { principalId: "principal", organizationId: org },
        user: null, error: null, refresh: async () => {} }}>
        <CloudSessionProvider>
          <Member org={org} />
          <OrganizationNavigationContext.Provider value={{ open() {}, allowed: () => false, warm() {}, cancel() {} }}>
            <ModulesContext.Provider value={{ current: () => true, enabled: true, modules: [], revision: 1, layout: null, setLayout: () => {}, run: async () => "" }}>
              <McpView guidedConnectors connectorAccess createLibraryItem={async () => ""} busy={false} selectedWorkspaceRoot="" quickConnect={[]}
                mcpServers={[]} mcpStatus={null} mcpLastUpdatedAt={null} mcpStatuses={{}} mcpConnectingName={null} allowManageExtensions
                detailId={detail ? "org-mcp:emc_docs" : null} onDetailIdChange={() => {}}
                installedCommands={[]} installedAgents={[]} availableConnectMcpServers={[]} installedSkills={[]} installedPlugins={[]}
                orgMcpItems={[{ id: "org-mcp:emc_docs", name: "Docs", description: null, source: "org-connection", installState: "available",
                  setupState: "needs_setup", active: false, enablement: null, resources: [], orgMcpConnection: connection }]}
                connectMcp={async () => ({ ok: true })} authorizeMcp={() => {}} logoutMcpAuth={() => {}} removeMcp={() => {}} />
            </ModulesContext.Provider>
          </OrganizationNavigationContext.Provider>
        </CloudSessionProvider>
      </DenAuthContext.Provider>
    </PlatformProvider></QueryClientProvider></MemoryRouter>);
  };
  await render("first");
  expect(container.textContent).toContain("Who can use thisReader");
  await act(async () => element('[aria-label="More Library actions"]').click());
  const share = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === "Share");
  if (!share) throw new Error("Missing Share");
  await act(async () => share.click());
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Reader");
  await render("second");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await render("first");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  const desktop = window.__OPENWORK_ELECTRON__;
  try {
    Reflect.set(window, "__OPENWORK_ELECTRON__", {});
    await render("first", false);
    await act(async () => element("[data-connector-access]").click());
    const everyone = [...document.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')]
      .find(item => item.textContent === "Everyone at first");
    if (!everyone) throw new Error("Missing organization-wide access option");
    await act(async () => everyone.click());
    expect(document.body.textContent).toContain("Everyone at first will be able to use Docs.");
    await render("second", false);
    expect(document.body.textContent).not.toContain("will be able to use Docs.");
    await render("first", false);
    expect(document.body.textContent).not.toContain("will be able to use Docs.");
  } finally {
    Reflect.set(window, "__OPENWORK_ELECTRON__", desktop);
  }
});

test("opening a saved skill card shows only the matching Library instructions", async () => {
  const { show } = await mount();
  const { McpView } = await import("../src/react-app/domains/settings/pages/mcp-view");
  const { ModulesContext } = await import("../src/react-app/kernel/modules/runtime");
  const { createdSkillLibraryDetailId } = await import("../src/lib/created-skill");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const card = { pluginId: "plg_weekly", skillId: "cob_weekly" };
  const path = `openwork-connect://me-library/${card.pluginId}/${card.skillId}`;
  const name = "weekly-summary";
  const skill = { name, path, origin: "openwork-connect" as const, description: "Prepare weekly notes.", content: "Summarize the week." };
  const other = { ...skill, path: "openwork-connect://me-library/plg_other/cob_other", content: "Other Library instructions" };
  const render = (available: boolean) => show(
    <MemoryRouter>
      <QueryClientProvider client={client}><PlatformProvider value={createDefaultPlatform()}>
        <DenAuthContext.Provider value={{ status: "signed_out", isSignedIn: false, verifiedIdentity: null, user: null, error: null, refresh: async () => {} }}>
          <CloudSessionProvider>
            <ModulesContext.Provider value={{ current: () => true, enabled: true, modules: [], revision: 1, layout: null, setLayout: () => {}, run: async () => "" }}>
              <McpView busy={false} selectedWorkspaceRoot="" quickConnect={[]} mcpServers={[]} mcpStatus={null}
                mcpLastUpdatedAt={null} mcpStatuses={{}} mcpConnectingName={null} allowManageExtensions={false}
                detailId={createdSkillLibraryDetailId(card)} onDetailIdChange={() => {}}
                installedCommands={[]} installedAgents={[]} availableConnectMcpServers={[]} orgMcpItems={[]}
                installedSkills={[{ name, path: "/private/skill", content: "Other instructions" }, other, ...(available ? [skill] : [])]}
                installedPlugins={[{
                  pluginId: card.pluginId, marketplaceId: "me-library", name: "Weekly summary", description: null, updatedAt: null, importedAt: null,
                  files: [{ configObjectId: card.skillId, versionId: null, objectType: "skill", title: name, path, updatedAt: null, skillName: name, skillOrigin: "openwork-connect" }],
                }]}
                connectMcp={async () => ({ ok: true })} authorizeMcp={() => {}} logoutMcpAuth={() => {}} removeMcp={() => {}} />
            </ModulesContext.Provider>
          </CloudSessionProvider>
        </DenAuthContext.Provider>
      </PlatformProvider></QueryClientProvider>
    </MemoryRouter>,
  );
  await render(true);
  expect(container.textContent).toContain(skill.content);
  expect(container.textContent).toContain(skill.description);
  expect(container.textContent).not.toContain("Other instructions");
  expect(container.textContent).not.toContain(other.content);
  await render(false);
  expect(container.textContent).not.toContain(skill.content);
  expect(container.textContent).not.toContain(skill.description);
  expect(container.textContent).not.toContain(other.content);
  expect(container.textContent).not.toContain("Other instructions");
});

test("the real Library keeps registry links, independent drafts and local search across composition changes", async () => {
  const { show, apply } = await mount();
  const { McpView } = await import("../src/react-app/domains/settings/pages/mcp-view");
  const { ModulesContext } = await import("../src/react-app/kernel/modules/runtime");
  const registered = moduleView.parse({
    id: "desk", name: "Desk", reason: "Review notes", version: "1.0", hosting: "client",
    permissions: ["library.add", "library.launch"], actions: [],
    surfaces: { library: [
      { title: "First", composer: true, buttons: [], views: [{ binding: "desk", label: "Open desk" }] },
      { title: "Second", composer: true, buttons: [] },
    ] },
  });
  const filter = mock(() => {});
  const open = mock(() => {});
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  await show(
    <MemoryRouter>
      <QueryClientProvider client={client}><PlatformProvider value={createDefaultPlatform()}>
        <DenAuthContext.Provider value={{ status: "signed_out", isSignedIn: false, verifiedIdentity: null, user: null, error: null, refresh: async () => {} }}>
          <CloudSessionProvider>
            <ModulesContext.Provider value={{ current: () => true, enabled: true, modules: [registered], revision: 1, layout: null, setLayout: () => {}, run: async () => "" }}>
              <TextComposerSlot.Provider value={Draft}>
                <McpView busy={false} selectedWorkspaceRoot="" quickConnect={[]} mcpServers={[]} mcpStatus={null}
                  mcpLastUpdatedAt={null} mcpStatuses={{}} mcpConnectingName={null} allowManageExtensions={false}
                  installedSkills={[{ name: "Local", path: "/private/skill" }]} onDetailIdChange={open} onFilterChange={filter}
                  connectMcp={async () => ({ ok: true })} authorizeMcp={() => {}} logoutMcpAuth={() => {}} removeMcp={() => {}} />
              </TextComposerSlot.Provider>
            </ModulesContext.Provider>
          </CloudSessionProvider>
        </DenAuthContext.Provider>
      </PlatformProvider></QueryClientProvider>
    </MemoryRouter>,
  );
  const first = element("button[data-draft=First]");
  const second = element("button[data-draft=Second]");
  const launch = element("[data-module-library] button[data-public-ui]");
  const input = element<HTMLInputElement>("input");
  await act(async () => { first.click(); second.click(); });
  input.focus();
  await apply({
    toolbar: { search: { placeholder: "Find a skill" } },
    inventory: { render: ({ count }) => <article>{count} matches</article> },
  });
  expect(element("article").textContent).toBe("0 matches");
  const tabs = [...container.querySelectorAll("button[aria-pressed]")];
  expect(tabs[0]?.textContent).toBe("Connectors");
  expect(tabs[0]?.getAttribute("aria-pressed")).toBe("true");
  expect(tabs.some(tab => tab.textContent === "All")).toBe(false);
  expect(element("[data-testid=manage-extensions-policy-notice]")).toBeDefined();
  expect(element("[data-module-library] button[data-public-ui]")).toBe(launch);
  expect(launch.textContent).toBe("Open desk");
  expect(element("button[data-draft=First]")).toBe(first);
  expect(element("button[data-draft=Second]")).toBe(second);
  expect([first.textContent, second.textContent]).toEqual(["First note", "Second note"]);
  expect(document.activeElement).toBe(input);
  expect(input.placeholder).toBe("Find a skill");
  const skills = [...container.querySelectorAll("button")].find(button => button.textContent === "Skills");
  if (!skills) throw new Error("Missing Skills category");
  await act(async () => skills.click());
  expect(filter).toHaveBeenCalledWith("skill");
  expect(element("article").textContent).toBe("1 matches");
  expect(skills.getAttribute("aria-pressed")).toBe("true");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "local");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  input.focus();
  input.setSelectionRange(1, 3);
  await apply({});
  expect(element("input")).toBe(input);
  expect(input.value).toBe("local");
  expect([input.selectionStart, input.selectionEnd]).toEqual([1, 3]);
  expect(document.activeElement).toBe(input);
  expect(skills.getAttribute("aria-pressed")).toBe("true");
  await act(async () => element("[data-library-row=Local]").click());
  expect(open).toHaveBeenCalledTimes(1);
});

test("badge additions can be undone independently of the section, action and keyboard focus", async () => {
  const { show, apply } = await mount();
  const { ExtensionCard } = await import("../src/react-app/design-system/extension-card");
  const { LibraryInventory } = await import("../src/react-app/domains/settings/pages/mcp-view");
  const open = mock(() => {});
  const signIn = mock(() => {});
  await show(<LibraryInventory filter="connection" loading={false} onlyNeedsSignIn search="match" rows={[
    { key: "private", searchText: "match", section: "mine", taxonomy: "connection", needsSignIn: true,
      node: <ExtensionCard name="Private name" description="Private text" taxonomy="connection" statusChip={{ label: "Sign in", tone: "attention" }}
        nextActionLabel="Sign in" onClick={open} onNextAction={signIn} /> },
    { key: "other", searchText: "match", section: "openwork", taxonomy: "connection", node: <b>Excluded</b> },
  ]} />);
  const native = container.innerHTML;
  const action = element("button[aria-label='Sign in']");
  const observed: unknown[] = [];
  const change: Library = { inventory: {
    section: { heading: { label: "My tools" } },
    entry: { badge: { after: [{ id: "extra", render(props) { observed.push(props); return <b>{props.kind}</b>; } }] } },
  } };
  action.focus();
  await apply(change);
  expect(observed).toEqual([{ kind: "connection", status: "attention" }]);
  expect(element("h2").textContent).toBe("My tools");
  expect(element("b").previousElementSibling?.textContent).toBe("Sign in");
  expect(container.textContent).not.toContain("Excluded");
  const item = plan(change).report.items.find(item => item.target === "library.inventory.entry.badge");
  if (!item) throw new Error("Missing badge decision");
  await apply(change, { disabled: [item.id] });
  expect(container.querySelector("b")).toBeNull();
  expect(element("h2").textContent).toBe("My tools");
  expect(document.activeElement).toBe(action);
  await act(async () => action.click());
  expect(signIn).toHaveBeenCalledTimes(1);
  expect(open).not.toHaveBeenCalled();
  await apply({});
  expect(container.innerHTML).toEqual(native);
  await apply({ inventory: {
    section: { render: ({ slots }) => <article>{slots.heading}{slots.rows}</article> },
    entry: { render: ({ slots }) => <aside>{slots.details}{slots.badge}{slots.actions}</aside> },
  } });
  await act(async () => element("article aside [data-library-row]").click());
  expect(open).toHaveBeenCalledTimes(1);
});

test("guided search, back focus and restricted actions survive toolbar edits", async () => {
  const { show, apply } = await mount();
  const { LibraryToolbar } = await import("../src/react-app/domains/settings/pages/library-toolbar");
  const back = mock(() => {});
  const browse = mock(() => {});
  const add = mock(() => {});
  const toggle = mock(() => {});
  const render = (browsing: boolean, query: string, filter: "skill" | "connection" = "connection") => show(
    <LibraryToolbar filter={filter} models={false} onFilter={() => {}} needsSignIn={2} onlyNeedsSignIn={false}
      toggleSignIn={toggle} browsing={browsing} restricted query={query} onSearch={() => {}}
      onAdd={add} onBrowse={browse} onBack={back} busy={false} disabledReason="Managed" warning={null} />,
  );
  await render(false, "calendar");
  await apply({ toolbar: {
    search: { placeholder: "Search tools" }, add: { label: "Discover" }, more: { label: "More" },
    needsSignIn: { label: "Review", action: ({ invoke }) => { invoke(); invoke(); } },
  } });
  expect(element("input").getAttribute("aria-label")).toBe("Search tools");
  await act(async () => element("[data-testid=library-needs-sign-in-filter]").click());
  expect(toggle).toHaveBeenCalledTimes(1);
  const primary = () => element<HTMLButtonElement>("[role=group][aria-label] button:not([aria-pressed])");
  await act(async () => primary().click());
  expect(browse).toHaveBeenCalledTimes(1);
  await render(true, "");
  expect(container.textContent).not.toContain("Discover");
  const input = element("input");
  expect(document.activeElement).toBe(input);
  await act(async () => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  expect(back).toHaveBeenCalledTimes(1);
  await render(false, "calendar");
  expect(document.activeElement).toBe(primary());
  expect(element<HTMLInputElement>("input").value).toBe("calendar");
  await render(false, "calendar", "skill");
  expect(primary().disabled).toBe(true);
  await act(async () => primary().click());
  expect(add).not.toHaveBeenCalled();
});

test("empty states keep the host's action precedence and clear command", async () => {
  const { show, apply } = await mount();
  const { LibraryEmptyState } = await import("../src/react-app/domains/settings/pages/mcp-view");
  const clear = mock(() => {});
  const refresh = mock(() => {});
  const render = (searching: boolean) => show(
    <LibraryEmptyState searching={searching} filter="skill" onClearSearch={clear} onRefresh={refresh} error="Connection unavailable" />,
  );
  await render(true);
  await apply({ inventory: { empty: { title: "No matches", clear: { label: "Reset" }, refresh: { label: "Retry" } } } });
  expect(element("h2").textContent).toBe("No matches");
  expect(element("button").textContent).toBe("Reset");
  await act(async () => element("button").click());
  expect(clear).toHaveBeenCalledTimes(1);
  expect(refresh).not.toHaveBeenCalled();
  await render(false);
  expect(element("button").textContent).toBe("Retry");
  await act(async () => element("button").click());
  expect(refresh).toHaveBeenCalledTimes(1);
});

test("a menu addition leaves the open portal, keyboard selection and action restrictions intact", async () => {
  const { show, apply } = await mount();
  const { LibraryRowMenu } = await import("../src/react-app/domains/settings/pages/library-row-menu");
  const onAction = mock(() => {});
  await show(<LibraryRowMenu name="Example" canEdit={false} canDuplicate={false} shared={false} onAction={onAction} />);
  const trigger = element("button");
  trigger.focus();
  await act(async () => { trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true })); });
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  const entries = () => [...document.querySelectorAll<HTMLElement>("[role=menuitem]")];
  const first = entries()[0];
  expect(entries().map(item => item.textContent)).toEqual(["Open", "Share…", "Delete…"]);
  await apply({ inventory: { entry: { menu: { after: [{ id: "access", render: ({ canEdit }) => <b>{canEdit ? "Edit" : "Read"}</b> }] } } } });
  expect(element("b").textContent).toBe("Read");
  expect(entries()[0]).toBe(first);
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  await act(async () => first.click());
  expect(onAction).toHaveBeenCalledWith("open");
});
