import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { createPartHost, PublicParts, type UI } from "@openwork/ui/modules";
import type { NewSessionDestination } from "../src/react-app/domains/session/chat/new-session-destination";
import type { DispatchAction } from "../src/components/chat/message-list-provider";
import { sessionLayoutPlan } from "./session-layout-plan";

const ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined";
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/", width: 1320 });
const previous = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
await import("@lexical/react/LexicalComposer.js");
const { createRoot } = await import("react-dom/client");
const { DenAuthContext } = await import("../src/react-app/kernel/den-auth-context");
const { LocalProvider } = await import("../src/react-app/kernel/local-provider");
const { PlatformProvider, createDefaultPlatform } = await import("../src/react-app/kernel/platform");
const policy = await import("../src/react-app/domains/cloud/desktop-config-provider");
const viewport = await import("../src/hooks/use-mobile");
const models = await import("../src/components/model-select");
const { TaskSuggestions } = await import("../src/components/chat/task-suggestions");
const { MessageListProvider } = await import("../src/components/chat/message-list-provider");
const { SessionEmptyHero } = await import("../src/react-app/domains/session/chat/session-empty-hero");
const { NewTaskDestinationMenu } = await import("../src/react-app/domains/session/chat/new-task-destination-menu");
const { ConfirmCloudFiles } = await import("../src/react-app/domains/session/chat/cloud-workspace-files");
const { CloudRunControl } = await import("../src/react-app/domains/session/chat/cloud-run-control");
const { NewTaskComposer } = await import("../src/react-app/domains/session/chat/new-task-composer");
const { useComposerStateStore } = await import("../src/react-app/domains/session/surface/composer-state-store");

const platform = createDefaultPlatform();
const auth = { status: "checking", isSignedIn: false, user: null, verifiedIdentity: null, error: null, refresh: async () => {} } as const;
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let environment: { host: ReturnType<typeof createPartHost> };
let client: QueryClient;
let current: boolean;
const caught: unknown[] = [];
beforeEach(() => {
  current = true;
  caught.length = 0;
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container, { onCaughtError(error) { caught.push(error); } });
  environment = { host: createPartHost(new Map(), () => current) };
  client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false, gcTime: 0 } } });
  spyOn(globalThis, "fetch").mockResolvedValue(Response.json({}));
  spyOn(policy, "useDesktopRestriction").mockReturnValue(false);
  spyOn(models, "ModelSelect").mockImplementation(() => <></>);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  client.clear();
  mock.restore();
  expect(caught).toEqual([]);
});
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previous);
  if (ownsDom) await GlobalRegistrator.unregister();
});

async function mount(element: ReactNode) {
  await act(async () => root.render(
    <QueryClientProvider client={client}>
      <DenAuthContext.Provider value={auth}>
        <PlatformProvider value={platform}>
          <LocalProvider><PublicParts environment={environment}>{element}</PublicParts></LocalProvider>
        </PlatformProvider>
      </DenAuthContext.Provider>
    </QueryClientProvider>,
  ));
}
async function edit(newTask: NonNullable<UI["session"]>["newTask"]) {
  const plan = sessionLayoutPlan({ session: { newTask } });
  await act(async () => environment.host.commit(plan));
}
function find<T extends HTMLElement = HTMLElement>(selector: string) {
  const el = document.querySelector<T>(selector);
  if (!el) throw new Error("Missing " + selector);
  return el;
}
function button(text: string) {
  const el = [...document.querySelectorAll("button")].find(item => item.textContent?.trim() === text);
  if (!el) throw new Error("Missing button " + text);
  return el;
}
async function click(element: HTMLElement) {
  await act(async () => element.click());
  await act(async () => { await Bun.sleep(25); });
}
async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const destination = {
  destination: { workspaceId: "private-id" },
  workspaces: [{ id: "private-id", label: "Private workspace" }, { id: "other-id", label: "Other workspace" }],
  groupsByWorkspace: { "private-id": [{ id: "private-group", label: "Private team" }] },
  hasDraft: true,
};

test("destination changes and restore keep the focused native search, query, options, selection and private names", async () => {
  const change = mock((_next: NewSessionDestination) => {});
  const discard = mock(() => {});
  const menu = (disabled = false) => (
    <NewTaskDestinationMenu {...destination} workspaceChangeBlocked disabled={disabled} onChange={change} onDiscard={discard} />
  );
  await mount(menu());
  const trigger = find<HTMLButtonElement>("[data-new-task-destination]");
  await click(trigger);
  const search = find<HTMLInputElement>('[placeholder="Find a workspace or group"]');
  await act(async () => search.focus());
  const seen: object[] = [];
  await edit({
    destination: {
      trigger: { label: "Destination", icon: () => <i data-chevron="" /> },
      search: { placeholder: "Find a destination", after: [{ id: "info", render: props => { seen.push(props); return null; } }] },
      option: { after: [{ id: "type", render: props => { seen.push(props); return null; } }] },
      selected: { label: "Current workspace" },
      empty: { label: "No destinations" },
    },
    draft: { discard: { icon: () => <i data-discard="" /> } },
  });
  expect(trigger.getAttribute("aria-label")).toBe("Destination: Private workspace");
  expect(trigger.querySelector("[data-chevron]")).toBeTruthy();
  expect(document.activeElement).toBe(search);
  expect(search.placeholder).toBe("Find a destination");
  expect(search.getAttribute("aria-label")).toBe(search.placeholder);
  expect(find('[aria-label="Current workspace"]')).toBeTruthy();
  expect(button("Discard draft").querySelector("[data-discard]")).toBeTruthy();
  expect(document.body.textContent).toContain("Remove workspace files");
  expect(seen).toContainEqual({ kind: "workspace", selected: false, disabled: true });
  expect(seen).toContainEqual({ kind: "group", selected: false, disabled: false });
  await click(find('[data-new-task-destination-option="workspace"]:not([data-selected])'));
  expect(change).not.toHaveBeenCalled();
  await type(search, "private-query");
  expect(document.body.textContent).toContain("No destinations");
  expect(JSON.stringify(seen)).not.toMatch(/private|other-id/i);
  await edit({});
  expect(find("[data-new-task-destination]")).toBe(trigger);
  expect(trigger.getAttribute("aria-label")).toBe("Where this task goes: Private workspace");
  expect(document.activeElement).toBe(search);
  expect(search.value).toBe("private-query");
  expect(search.placeholder).toBe("Find a workspace or group");
  expect(document.body.textContent).toContain("No workspace or group matches.");
  await type(search, "team");
  await mount(menu(true));
  expect(trigger.disabled).toBe(true);
  expect(button("Discard draft").disabled).toBe(true);
  await click(button("Discard draft"));
  await click(find('[data-new-task-destination-option="group"]'));
  expect(discard).not.toHaveBeenCalled();
  expect(change).not.toHaveBeenCalled();
  await mount(menu());
  await act(async () => {
    search.focus();
    search.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    search.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  });
  expect(change.mock.calls).toEqual([[{ workspaceId: "private-id", groupId: "private-group" }]]);
});

test("a real empty chat protects custom starter text and keeps Lexical, the draft and access policy across edits", async () => {
  const restrictions = spyOn(policy, "useOrgRestrictions").mockReturnValue({});
  const check = spyOn(policy, "useCheckDesktopRestriction").mockReturnValue(() => false);
  const run = mock(() => {});
  const connect = mock(() => {});
  const open = mock((_kind: "connection" | "skill") => {});
  const hero = () => (
    <SessionEmptyHero providerCount={0} onRunTask={run} onOpenProviderAuth={connect} onLibraryStart={open}
      connectedAppSuggestions={[{ title: "Private service", description: "Private description", prompt: "Unsent private prompt" }]} />
  );
  await mount(hero());
  const editor = find('[data-composer-editor][contenteditable="true"]');
  const service = button("Private service");
  expect(service.disabled).toBe(false);
  await click(service);
  expect(editor.textContent).toContain("Unsent private prompt");
  expect(service.disabled).toBe(true);
  await act(async () => editor.focus());
  let library: (() => void) | undefined;
  const seen: object[] = [];
  await edit({
    greeting: { label: "Start here", wrap: ({ children }) => <header>{children}</header> },
    models: { connect: { label: "Add a provider" } },
    composer: { before: [{ id: "status", render: props => { seen.push(props); return <span data-extra="" />; } }] },
    starters: {
      after: [{ id: "more", render: props => { seen.push(props); return <span data-more="" />; } }],
      custom: { after: [{ id: "state", render: props => { seen.push(props); return null; } }] },
      library: {
        action: ({ invoke }) => { invoke(); invoke(); },
        icon: () => <i data-library="" />,
        after: [{ id: "check", render: ({ kind, invoke }) => { if (kind === "connection") library = invoke; return null; } }],
      },
    },
  });
  expect(find("header h2").textContent).toBe("Start here");
  expect(find("[data-composer-editor]")).toBe(editor);
  expect(document.activeElement).toBe(editor);
  expect(editor.textContent).toContain("Unsent private prompt");
  expect(seen).toContainEqual({ cloud: false, busy: false, disabled: false });
  expect(seen).toContainEqual({ source: "connectedApp", disabled: true });
  expect(seen).toContainEqual({ source: "library", count: 4 });
  expect(button("Connect an app").querySelector("[data-library]")).toBeTruthy();
  await click(service);
  expect(run).not.toHaveBeenCalled();
  await click(button("Connect an app"));
  expect(open.mock.calls).toEqual([["connection"]]);
  expect(library).toBeDefined();
  const stale = library;
  current = false;
  await act(async () => stale?.());
  current = true;
  expect(open).toHaveBeenCalledTimes(1);
  restrictions.mockReturnValue({ onboardingPrompts: ["Private organization prompt"], onboardingPromptDescriptions: ["Internal guide"] });
  check.mockReturnValue(() => true);
  await mount(hero());
  expect(document.body.textContent).not.toContain("Add a provider");
  expect(button("Internal guide")).toBeDefined();
  expect(seen).toContainEqual({ source: "organization", disabled: false });
  expect(JSON.stringify(seen)).not.toMatch(/private|internal/i);
  await act(async () => stale?.());
  expect(open).toHaveBeenCalledTimes(1);
  await edit({});
  expect(find("h2").textContent).toBe("What do you need done?");
  expect(document.querySelector("[data-extra], [data-more]")).toBeNull();
  expect(find("[data-composer-editor]")).toBe(editor);
  expect(editor.textContent).toContain("Unsent private prompt");
  expect(run).not.toHaveBeenCalled();
  expect(connect).not.toHaveBeenCalled();
});

test("a failed starter renderer falls back to the native button and fills the draft without sending it", async () => {
  spyOn(policy, "useOrgRestrictions").mockReturnValue({});
  spyOn(policy, "useCheckDesktopRestriction").mockReturnValue(() => false);
  const run = mock(() => {});
  await mount(<SessionEmptyHero providerCount={1} onRunTask={run} />);
  await edit({ starters: { prompt: { render: ({ kind, native }) => {
    if (kind === "document") throw new Error("Fixture renderer failed");
    return kind === "browser" ? <span data-replaced="" /> : native;
  } } } });
  expect(caught.splice(0)).toHaveLength(1);
  expect(find("[data-replaced]")).toBeTruthy();
  await click(button("Draft a document"));
  const editor = find("[data-composer-editor]");
  expect(editor.textContent).toContain("Draft a one-page project brief.");
  await edit({});
  expect(button("Automate a web task")).toBeDefined();
  expect(find("[data-composer-editor]")).toBe(editor);
  expect(run).not.toHaveBeenCalled();
});

test("the mobile introduction suspends contributions and revokes starter callbacks during composition", async () => {
  spyOn(viewport, "useIsMobile").mockReturnValue(true);
  spyOn(policy, "useOrgRestrictions").mockReturnValue({});
  spyOn(policy, "useCheckDesktopRestriction").mockReturnValue(() => false);
  const run = mock(() => {});
  await mount(<SessionEmptyHero providerCount={1} onRunTask={run} />);
  let latest: (() => void) | undefined;
  await edit({
    greeting: { label: "Ready" },
    starters: { prompt: { after: [{ id: "start", render: ({ invoke }) => { latest = invoke; return <span data-start="" />; } }] } },
  });
  expect(find("h2").textContent).toBe("Ready");
  expect(container.querySelectorAll("[data-start]")).toHaveLength(4);
  const stale = latest;
  expect(stale).toBeDefined();
  const editor = find("[data-composer-editor]");
  await act(async () => editor.focus());
  expect(find("[data-empty-suggestions]").hidden).toBe(true);
  expect(container.querySelector("[data-start]")).toBeNull();
  expect(environment.host.inactive("session.newTask.starters.prompt")).toBe(4);
  await act(async () => stale?.());
  expect(editor.textContent).toBe("");
  expect(run).not.toHaveBeenCalled();
  await edit({});
  expect(find("[data-composer-editor]")).toBe(editor);
  expect(document.activeElement).toBe(editor);
});

test("the message list reuses starter edits without losing native Settings navigation or publishing organization text", async () => {
  const restrictions = spyOn(policy, "useOrgRestrictions").mockReturnValue({});
  const dispatch = mock((_action: DispatchAction) => {});
  const draft = mock((_value: string) => {});
  const suggestions = (visible: boolean) => (
    <MessageListProvider workspaceId="private-workspace" sessionId="private-session" showThinking={false} developerMode={false}
      displaySuggestions={visible} providerConnectedCount={0} dispatchAction={dispatch} setPrompt={draft}
      onRevertToUserMessage={() => {}} onEditUserMessage={() => {}}
      onMcpReconnect={async () => "connected"} onMcpReopenAuthorization={async () => {}}>
      <TaskSuggestions />
    </MessageListProvider>
  );
  await mount(suggestions(true));
  const original = container.innerHTML;
  const seen: object[] = [];
  let invoke: (() => void) | undefined;
  await edit({
    greeting: { label: "Choose a task" },
    models: { connect: { label: "Select a provider", icon: () => <i data-provider="" /> } },
    starters: {
      library: { label: "Add a connection" },
      prompt: { after: [{ id: "save", render: props => { if (props.kind === "spreadsheet") invoke = props.invoke; return null; } }] },
      custom: { after: [{ id: "kind", render: props => { seen.push(props); return null; } }] },
    },
  });
  const card = (title: string) => {
    const target = [...container.querySelectorAll("button")].find(item => item.textContent?.startsWith(title));
    if (!target) throw new Error("Missing starter " + title);
    return target;
  };
  expect(find("p").textContent).toBe("Choose a task");
  expect(find("[data-provider]")).toBeDefined();
  await click(card("Select a provider"));
  await click(card("Add a connection"));
  expect(dispatch.mock.calls.map(([action]) => action)).toEqual([
    { target: "settings", action: "open", section: "providers" },
    { target: "settings", action: "open", section: "mcps" },
  ]);
  expect(invoke).toBeDefined();
  await click(card("Edit a CSV"));
  expect(draft.mock.calls[0]?.[0]).toContain("Create a sample CSV");
  await edit({});
  expect(container.innerHTML).toBe(original);
  await act(async () => invoke?.());
  expect(draft).toHaveBeenCalledTimes(1);
  restrictions.mockReturnValue({ onboardingPrompts: ["Confidential content"], onboardingPromptDescriptions: ["Internal brief"] });
  await mount(suggestions(true));
  await edit({ starters: { custom: { after: [{ id: "kind", render: props => { seen.push(props); return null; } }] } } });
  expect(seen).toEqual([{ source: "organization", disabled: false }]);
  await click(card("Internal brief"));
  expect(draft.mock.calls.at(-1)).toEqual(["Confidential content"]);
  await mount(suggestions(false));
  expect(container.innerHTML).toBe("");
});

test("a single workspace keeps the host discard action and only exposes its surface and disabled state", async () => {
  const discard = mock(() => {});
  const menu = (hasDraft: boolean, disabled: boolean) => (
    <NewTaskDestinationMenu {...destination} hasDraft={hasDraft} disabled={disabled} workspaces={destination.workspaces.slice(0, 1)}
      groupsByWorkspace={{}} workspaceChangeBlocked={false} onChange={() => {}} onDiscard={discard} />
  );
  await mount(menu(false, false));
  const seen: string[][] = [];
  await edit({ draft: {
    actions: { label: "Draft menu" },
    discard: { icon: () => <i data-remove="" />, after: [{ id: "info", render: props => {
      seen.push(Object.keys(props).sort());
      return <span data-surface={props.surface} />;
    } }] },
  } });
  expect(container.querySelector("button")).toBeNull();
  await mount(menu(true, false));
  const trigger = find<HTMLButtonElement>('[aria-label="Draft menu"]');
  expect(trigger.title).toBe("Draft menu");
  await click(trigger);
  expect(find('[role="menuitem"]').textContent).toBe("Discard draft");
  expect(find("[data-surface]").dataset.surface).toBe("menu");
  expect(find("[data-remove]")).toBeDefined();
  expect(seen.at(-1)).toEqual(["Icon", "disabled", "surface"]);
  await mount(menu(true, true));
  expect(trigger.disabled).toBe(true);
  await click(find('[role="menuitem"]'));
  expect(discard).not.toHaveBeenCalled();
  await mount(menu(true, false));
  await edit({});
  expect(find('[aria-label="Draft actions"]')).toBe(trigger);
  expect(document.querySelector("[data-remove]")).toBeNull();
  await click(find('[role="menuitem"]'));
  expect(discard).toHaveBeenCalledTimes(1);
});

test("file review exposes only the count and keeps the native consent and file list", async () => {
  const close = mock(() => {});
  const send = mock(() => {});
  await mount(<ConfirmCloudFiles paths={["secret/name.pdf", "private/file.csv"]} close={close} send={send} />);
  const submit = button("Send to Cloud");
  await edit({ cloud: { files: { after: [{ id: "count", render: props => <output>{JSON.stringify(props)}</output> }] } } });
  expect(find("output").textContent).toBe('{"count":2}');
  expect(find('[role="dialog"]').textContent).toContain("secret/name.pdf");
  expect(find('[role="dialog"]').textContent).toContain("Later changes on your computer won’t sync.");
  expect(button("Send to Cloud")).toBe(submit);
  expect(send).not.toHaveBeenCalled();
  await click(button("Cancel"));
  expect(close).toHaveBeenCalledTimes(1);
  await edit({});
  expect(document.querySelector("output")).toBeNull();
  await click(submit);
  expect(send).toHaveBeenCalledTimes(1);
});

test("run location remains gated and a stale account cannot submit a Cloud draft or expose it to additions", async () => {
  const change = mock(() => {});
  await mount(<CloudRunControl available={false} cloud={false} busy={false} onChange={change} />);
  await edit({ run: { trigger: { label: "Execution" }, cloud: { label: "Hosted" } } });
  expect(container.querySelector("button")).toBeNull();
  await mount(<CloudRunControl available={false} cloud busy={false} onChange={change} />);
  await click(find('[aria-label="Execution"]'));
  const cloud = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(item => item.textContent === "Hosted");
  if (!cloud) throw new Error("Missing Cloud option");
  expect(cloud.getAttribute("aria-disabled")).toBe("true");
  await click(cloud);
  expect(change).not.toHaveBeenCalled();
  const send = mock(async () => {});
  const local = mock(() => {});
  const key = "cloud-thread:private-fixture";
  try {
    await mount(<NewTaskComposer context={null} draft="Private followup" onDraftChange={() => {}} onRunTask={local} busy={false}
      cloudThread={{ draftKey: key, scope: "old-account", computerControl: <span>Private computer</span>, registered: true, running: false, stopping: false, onStop: () => {}, send }} />);
    const editor = find("[data-composer-editor]");
    const seen: object[] = [];
    await edit({
      composer: { after: [{ id: "info", render: props => { seen.push(props); return null; } }] },
      problem: { after: [{ id: "reason", render: props => { seen.push(props); return null; } }] },
    });
    expect(seen).toContainEqual({ kind: "cloud" });
    expect(seen).toContainEqual({ cloud: true, busy: false, disabled: true });
    expect(JSON.stringify(seen)).not.toMatch(/private|account/i);
    expect(container.textContent).toContain("This chat belongs to another account");
    expect(container.textContent).not.toContain("Private computer");
    await act(async () => { editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
    await edit({});
    expect(find("[data-composer-editor]")).toBe(editor);
    expect(editor.textContent).toContain("Private followup");
    expect(send).not.toHaveBeenCalled();
    expect(local).not.toHaveBeenCalled();
  } finally {
    await mount(null);
    useComposerStateStore.getState().clearSession(key);
  }
});
