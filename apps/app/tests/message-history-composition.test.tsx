import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ComponentProps, type ReactNode } from "react";
import { createPartHost, PublicParts, type UI } from "@openwork/ui/modules";
import type { UIMessage } from "ai";
import { sessionLayoutPlan } from "./session-layout-plan";

const ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined";
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
const previous = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router");
const { PlatformProvider, createDefaultPlatform } = await import("../src/react-app/kernel/platform");
const { DenAuthContext } = await import("../src/react-app/kernel/den-auth-context");
const { MessageList, ActivityLayoutContext } = await import("../src/components/chat/message-list");
const { MessageListProvider } = await import("../src/components/chat/message-list-provider");
const { SessionReferenceProvider } = await import("../src/components/chat/session-reference-context");
const { compactActivityLayout } = await import("../src/react-app/domains/session/surface/compact-activity");

const noop = () => {};
const platform = createDefaultPlatform();
const auth = { status: "checking", isSignedIn: false, user: null, verifiedIdentity: null, error: null, refresh: async () => {} } as const;
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let environment: { host: ReturnType<typeof createPartHost> };
let client: QueryClient;
beforeEach(() => {
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  environment = { host: createPartHost() };
  client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false, gcTime: 0 } } });
  spyOn(globalThis, "fetch").mockResolvedValue(Response.json({}));
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  client.clear();
  mock.restore();
});
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previous);
  if (ownsDom) await GlobalRegistrator.unregister();
});

type ListOptions = Partial<ComponentProps<typeof MessageList>>;
type ProviderOptions = Partial<ComponentProps<typeof MessageListProvider>>;
const user: UIMessage = { id: "private-user", role: "user", parts: [{ type: "text", text: "Private prompt" }] };
const answer = (text: string): UIMessage => ({ id: "private-reply", role: "assistant", parts: [{ type: "text", text }] });
function history(messages: UIMessage[], options: ListOptions = {}, provider: ProviderOptions = {}, condensed = false) {
  return (
    <MessageListProvider workspaceId="private-workspace" sessionId="private-session" showThinking developerMode={false}
      displaySuggestions={false} providerConnectedCount={1} dispatchAction={noop} setPrompt={noop}
      onRevertToUserMessage={noop} onEditUserMessage={noop}
      onMcpReconnect={async () => "connected"} onMcpReopenAuthorization={async () => {}} {...provider}>
      <ActivityLayoutContext.Provider value={condensed ? compactActivityLayout : null}>
        <MessageList messages={messages} status="ready" activityStatus="idle" {...options} />
      </ActivityLayoutContext.Provider>
    </MessageListProvider>
  );
}
async function mount(element: ReactNode) {
  await act(async () => root.render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <DenAuthContext.Provider value={auth}>
          <PlatformProvider value={platform}>
            <PublicParts environment={environment}>{element}</PublicParts>
          </PlatformProvider>
        </DenAuthContext.Provider>
      </QueryClientProvider>
    </MemoryRouter>,
  ));
}
async function edit(chat: UI["chat"]) {
  const plan = sessionLayoutPlan({ chat });
  await act(async () => environment.host.commit(plan));
}
function get<T extends HTMLElement = HTMLElement>(selector: string) {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error("Missing " + selector);
  return element;
}
async function click(element: HTMLElement) {
  await act(async () => element.click());
  await act(async () => { await Bun.sleep(25); });
}

test("native reply bubbles change independently without re-running integrations on each streamed word", async () => {
  const stream = (text: string) => mount(history([user, answer(text)], { status: "streaming", activityStatus: "responding" }));
  await stream("Private");
  const prose = get("[data-assistant-reply-prose]");
  const markdown = prose.firstElementChild;
  const nativeClass = markdown?.className;
  const editMessage = get('[aria-label="Edit message"]');
  await act(async () => editMessage.focus());
  const seen: object[] = [];
  await edit({
    reply: { prose: { bubbles: true, before: [{ id: "header", render: props => { seen.push(props); return <span data-reply="" />; } }] } },
    message: { actions: { after: [{ id: "user", render: props => { seen.push(props); return null; } }] } },
  });
  expect(prose.firstElementChild).toBe(markdown);
  expect(markdown?.className).toContain("rounded-3xl");
  expect(prose.previousElementSibling?.hasAttribute("data-reply")).toBe(true);
  await stream("Private draft");
  await stream("Private draft continued");
  expect(get("[data-assistant-reply-prose]")).toBe(prose);
  expect(prose.textContent).toContain("Private draft continued");
  expect(seen).toHaveLength(2);
  expect(seen).toContainEqual({ bubbles: true });
  expect(seen).toContainEqual({ readOnly: false });
  await edit({});
  expect(prose.firstElementChild).toBe(markdown);
  expect(markdown?.className).toBe(nativeClass);
  expect(document.activeElement).toBe(editMessage);
  expect(container.querySelector("[data-reply]")).toBeNull();
});

test("an explicit false override restores the current host preference when removed independently", async () => {
  const messages = [user, answer("Private response")];
  const view = (assistantBubbles: boolean) => mount(history(messages, {}, { assistantBubbles }));
  await view(true);
  const markdown = get("[data-assistant-reply-prose] > :first-child");
  const nativeClass = markdown.className;
  expect(nativeClass).toContain("rounded-3xl");
  const actions = { after: [{ id: "user", render: () => <span data-extra-action="" /> }] };
  await edit({ reply: { prose: { bubbles: false } }, message: { actions } });
  const addition = get("[data-extra-action]");
  expect(markdown.className).not.toContain("rounded-3xl");
  await view(false);
  await view(true);
  expect(markdown.className).not.toContain("rounded-3xl");
  await edit({ message: { actions } });
  expect(get("[data-assistant-reply-prose] > :first-child")).toBe(markdown);
  expect(markdown.className).toBe(nativeClass);
  expect(get("[data-extra-action]")).toBe(addition);
  await view(false);
  expect(markdown.className).not.toContain("rounded-3xl");
});

test("an update leaves native virtual groups, placeholders, reading position and focused controls attached", async () => {
  const messages: UIMessage[] = Array.from({ length: 42 }, (_, index) => ({
    id: "private-message-" + index,
    role: index % 2 ? "assistant" : "user",
    parts: [{ type: "text", text: "Private text " + index }],
  }));
  const viewport = {
    sessionKey: "private-history", scrollRef: { current: container }, anchorMessageId: "private-message-19",
    historyComplete: true, scrollTop: 38000, scrollHeight: 84000, stickyBottom: () => false,
  };
  container.scrollTop = viewport.scrollTop;
  await mount(history(messages, { viewport }));
  const list = get('[data-thread-virtualized="true"]');
  const rows = [...list.querySelectorAll(":scope > [data-thread-group]")];
  const spaces = [...list.querySelectorAll(":scope > [data-thread-placeholder]")];
  expect(rows.length).toBeLessThan(messages.length);
  expect(spaces.length).toBeGreaterThan(0);
  const anchor = get('[data-message-id="private-message-19"]');
  const focused = get('[aria-label="Copy message"]');
  await act(async () => focused.focus());
  const top = container.scrollTop;
  for (const change of [{ reply: { prose: { bubbles: true } } }, {}]) {
    await edit(change);
    expect(get('[data-message-id="private-message-19"]')).toBe(anchor);
    expect(rows.every(row => row.parentElement === list)).toBe(true);
    expect(spaces.every(space => space.parentElement === list)).toBe(true);
    expect(document.activeElement).toBe(focused);
    expect(container.scrollTop).toBe(top);
  }
});

test("link presentation keeps private URL, paste title, reference and token handlers in the host", async () => {
  const url = "https://private.example.test/private";
  const opened = mock(noop);
  const transcript: UIMessage = { ...user, parts: [
    { type: "text", text: url + " ses_private" },
    { type: "text", text: "Private pasted link" },
    { type: "text", text: "Private token", providerMetadata: { opencode: { agentMention: "Private agent" } } },
  ] };
  const references = [{ workspaceId: "private-project", available: true, sessions: [{ id: "ses_private", title: "Private task" }] }];
  let allowed = true;
  await mount(<SessionReferenceProvider inventories={references} isReferenceCurrent={() => allowed} onOpenReference={opened}>
    {history([transcript], {}, {
      userLinkParser: text => text === "Private pasted link" ? [{ start: 0, end: text.length, label: text, url }] : [],
    })}
  </SessionReferenceProvider>);
  const plain = get<HTMLAnchorElement>('a[target="_blank"]:not([title])');
  const pasted = get<HTMLAnchorElement>('a[target="_blank"][title]');
  const task = get('a[title="Private task"]');
  expect(plain.querySelector("img")).toBeTruthy();
  expect(pasted.querySelector("img")).toBeTruthy();
  const seen: object[] = [];
  await edit({ message: { inline: {
    link: { showFavicon: false, after: [{ id: "link", render: props => { seen.push(props); return null; } }] },
    reference: { after: [{ id: "reference", render: props => { seen.push(props); return null; } }] },
    token: { after: [{ id: "token", render: props => { seen.push(props); return null; } }] },
  } } });
  expect(seen).toContainEqual({ source: "plain", showFavicon: false });
  expect(seen).toContainEqual({ source: "paste", showFavicon: false });
  expect(seen).toContainEqual({ archived: false });
  expect(seen).toContainEqual({ kind: "agent" });
  expect(JSON.stringify(seen)).not.toContain("private");
  for (const link of [plain, pasted]) {
    expect(link.querySelector("img")).toBeNull();
    expect(link.href).toBe(url);
    expect(link.rel).toBe("noreferrer noopener");
  }
  expect(pasted.title).toBe(url);
  await click(task);
  expect(opened).toHaveBeenCalledTimes(1);
  allowed = false;
  await click(task);
  expect(opened).toHaveBeenCalledTimes(1);
  await edit({});
  expect(plain.querySelector("img")).toBeTruthy();
  expect(pasted.querySelector("img")).toBeTruthy();
});

test("attachment edits retain native download validation and disclose neither file nor URL", async () => {
  const file = (url: string): UIMessage => ({
    id: "private-file", role: "assistant",
    parts: [{ type: "file", filename: "private.txt", mediaType: "text/plain", url }],
  });
  await mount(history([file("data:text/plain,private")]));
  const trigger = get('[aria-label="More actions for private.txt"]');
  const seen: object[] = [];
  await edit({ message: { attachment: {
    before: [{ id: "type", render: props => { seen.push(props); return null; } }],
    symbol: { icon: () => <i data-document="" /> },
    menu: { label: "Options for", after: [{ id: "menu", render: props => { seen.push(props); return null; } }] },
    download: { label: "Save a copy", after: [{ id: "save", render: props => { seen.push(props); return null; } }] },
  } } });
  expect(get('[aria-label="Options for private.txt"]')).toBe(trigger);
  expect(get("[data-document]")).toBeTruthy();
  await click(trigger);
  const item = get('[role="menuitem"]');
  expect(item.textContent).toBe("Save a copy");
  expect(seen).toContainEqual({ role: "assistant", kind: "file" });
  expect(seen.some(props => "invoke" in props || "native" in props)).toBe(false);
  expect(JSON.stringify(seen)).not.toContain("private");
  const download = spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(noop);
  await click(item);
  expect(download).toHaveBeenCalledTimes(1);
  await edit({});
  expect(get('[aria-label="More actions for private.txt"]')).toBe(trigger);
  await mount(history([file("https://private.example.test/secret")]));
  expect(container.querySelector('[aria-label="More actions for private.txt"]')).toBeNull();
  expect(environment.host.count("chat.message.attachment.download")).toBe(0);
});

test("timeline controls preserve progress, disconnection and waiting precedence, elapsed time and the live reserve", async () => {
  await mount(history([user], { status: "submitted" }));
  const reserve = get("[data-live-turn-reserve]");
  await edit({ timeline: { loading: { label: "Processing" }, reconnecting: { label: "Offline", icon: () => <i data-offline="" /> } } });
  expect(get('[data-loading-message="starting"]').getAttribute("role")).toBe("status");
  expect(get('[data-loading-message="starting"]').textContent).toBe("Processing");
  await mount(history([user], { status: "streaming", activityStatus: "responding" }));
  expect(get('[data-loading-message="working"]').textContent).toMatch(/^Processing \d+s/);
  const syncHealth = { degraded: true, lastConfirmedAt: Date.now() - 180_000 };
  await mount(history([user], { status: "streaming", syncHealth }));
  expect(get('[data-loading-message="reconnecting"]').textContent).toContain("Offline · last update");
  expect(get("[data-offline]")).toBeTruthy();
  expect(environment.host.count("chat.timeline.loading")).toBe(0);
  await mount(history([user], { status: "streaming", activityStatus: "waiting", syncHealth }));
  expect(container.querySelector("[data-loading-message]")).toBeNull();
  await edit({});
  await mount(history([user], { status: "streaming", syncHealth }));
  expect(get('[data-loading-message="reconnecting"]').textContent).toContain("Connection lost — reconnecting…");
  expect(get("[data-live-turn-reserve]")).toBe(reserve);
});

test("native step disclosures stay open across restore without sharing command, status prose or reasoning", async () => {
  const step: UIMessage = {
    id: "private-step", role: "assistant", metadata: { opencode: { created: 1000 } },
    parts: [{ type: "reasoning", text: "Private detail" }],
  };
  const reply = { ...answer("Private result"), metadata: { opencode: { created: 2000, completed: 8000, stopped: true } } };
  await mount(history([user, step, reply], {}, {}, true));
  const disclosure = get('[data-testid="completed-work-rail"]');
  expect(disclosure.getAttribute("aria-expanded")).toBe("false");
  await act(async () => disclosure.focus());
  const seen: object[] = [];
  await edit({ timeline: {
    steps: { label: "View activity", after: [{ id: "state", render: props => { seen.push(props); return null; } }] },
    stopped: { label: "Interrupted" },
    reasoning: { after: [{ id: "detail", render: props => { seen.push(props); return null; } }] },
  } });
  expect(disclosure.getAttribute("aria-label")).toEndWith(". View activity");
  expect(get("[data-turn-stopped]").textContent).toBe("Interrupted");
  expect(document.activeElement).toBe(disclosure);
  await click(disclosure);
  expect(disclosure.getAttribute("aria-expanded")).toBe("true");
  expect(seen).toContainEqual({ expanded: true, live: false, condensed: true, label: "View activity" });
  expect(seen.some(props => "streaming" in props)).toBe(true);
  expect(JSON.stringify(seen)).not.toMatch(/private/i);
  await edit({});
  expect(get('[data-testid="completed-work-rail"]')).toBe(disclosure);
  expect(disclosure.getAttribute("aria-expanded")).toBe("true");
  expect(disclosure.getAttribute("aria-label")).toEndWith(". Hide steps");
  expect(get("[data-turn-stopped]").textContent).toBe("Stopped before it finished");
});

test("background controls keep Stop with the host and disable it while stopping or disconnected", async () => {
  const ids = ["ses_private_a", "ses_private_b"];
  const runningJobs = ids.map(childSessionId => ({
    id: "private-" + childSessionId, childSessionId, kind: "subagent" as const, agent: "general", label: "Private work", startedAt: 1,
  }));
  const stopped: string[] = [];
  const pending = Promise.withResolvers<void>();
  const view = (degraded: boolean) => history([user], { runningJobs, syncHealth: { degraded, lastConfirmedAt: null } }, {
    onStopSubagentSession: id => { stopped.push(id); return pending.promise; },
  });
  await mount(view(false));
  const seen: object[] = [];
  await edit({ timeline: { background: {
    status: { after: [{ id: "status", render: props => { seen.push(props); return null; } }] },
    stop: { label: "End tasks", after: [{ id: "stop", render: props => { seen.push(props); return null; } }] },
  } } });
  const stop = get<HTMLButtonElement>("[data-background-agents] button");
  expect(stop.textContent).toBe("End tasks");
  await click(stop);
  expect(stop.disabled).toBe(true);
  expect(stop.textContent).toBe("Stopping…");
  await click(stop);
  expect(stopped).toEqual(ids);
  expect(seen).toContainEqual({ count: 2, disabled: true, label: "End tasks" });
  expect(seen.some(props => "invoke" in props)).toBe(false);
  expect(JSON.stringify(seen)).not.toMatch(/private/i);
  await edit({});
  expect(get("[data-background-agents] button")).toBe(stop);
  await act(async () => pending.resolve());
  expect(stop.disabled).toBe(false);
  expect(stop.textContent).toBe("Stop all");
  await mount(view(true));
  expect(get("[data-background-agents]").textContent).toContain("reconnecting");
  expect(container.querySelector("[data-background-agents] button")).toBeNull();
});

test("untyped overrides cannot acquire native message data, change destinations or bypass disabled commands", () => {
  for (const input of [
    { reply: { prose: { render: () => null } } },
    { reply: { prose: { bubbles: "false" } } },
    { message: { inline: { link: { href: "untrusted" } } } },
    { message: { attachment: { wrap: () => null } } },
    { message: { attachment: { download: { action: noop } } } },
    { timeline: { background: { stop: { disabled: false } } } },
    { timeline: { steps: { visible: false } } },
    { timeline: { reasoning: { render: () => null } } },
  ]) {
    const untyped: unknown = input;
    expect(() => sessionLayoutPlan({ chat: Object.assign({ timeline: {} }, untyped) })).toThrow();
  }
});
