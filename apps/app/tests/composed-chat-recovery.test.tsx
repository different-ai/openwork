import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ComponentProps, type ReactNode } from "react";
import type { UIMessage } from "ai";
import { createPartHost, PublicParts, type UI } from "@openwork/ui/modules";
import { OPENWORK_MODELS_ALLOWANCE_MESSAGE } from "@openwork/types/den/inference";
import { sessionLayoutPlan } from "./session-layout-plan";

const ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined";
if (ownsDom) GlobalRegistrator.register({ url: "https://web.example/" });
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router");
const { PlatformProvider, createDefaultPlatform } = await import("../src/react-app/kernel/platform");
const { DenAuthContext } = await import("../src/react-app/kernel/den-auth-context");
const { MessageListProvider } = await import("../src/components/chat/message-list-provider");
const { MessageList, ActivityLayoutContext } = await import("../src/components/chat/message-list");
const { TaskRecovery } = await import("../src/components/chat/task-recovery");
const { currentLocale } = await import("../src/i18n");
const { formatMessageTimestamp } = await import("../src/components/chat/utils");
const { compactActivityLayout } = await import("../src/react-app/domains/session/surface/compact-activity");
const { createSessionErrorUIMessage } = await import("../src/react-app/domains/session/sync/usechat-adapter");
const { interruptedTaskRecoveryPrompt, presentOpencodeSessionError } = await import("../src/react-app/domains/session/sync/session-error");

const platform = createDefaultPlatform();
const auth = { status: "checking", isSignedIn: false, user: null, verifiedIdentity: null, error: null, refresh: async () => {} } as const;
const noop = () => {};
const sent = new Date(2020, 3, 9, 15, 12, 35);
const user: UIMessage = {
  id: "private-user", role: "user", metadata: { opencode: { created: sent.getTime() } },
  parts: [{ type: "text", text: "Private question" }],
};
const resume = mock((_prompt: string) => {});
const dispatch = mock((_action: object) => {});
const retryButton = '[data-testid="session-error-resume"]';
const autoRetry = '[data-testid="session-retrying"]';
const disclosure = '[data-testid="session-error-details-toggle"]';
let container: HTMLElement;
let root: ReturnType<typeof createRoot>;
let client: QueryClient;
let environment: { host: ReturnType<typeof createPartHost> };

beforeEach(() => {
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false, gcTime: 0 } } });
  environment = { host: createPartHost() };
  resume.mockClear();
  dispatch.mockClear();
  spyOn(globalThis, "fetch").mockResolvedValue(Response.json({}));
});
afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  container.remove();
  mock.restore();
});
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  if (ownsDom) await GlobalRegistrator.unregister();
});

async function mount(children: ReactNode) {
  await act(async () => root.render(
    <QueryClientProvider client={client}><MemoryRouter>
      <DenAuthContext.Provider value={auth}><PlatformProvider value={platform}>
        <PublicParts environment={environment}>{children}</PublicParts>
      </PlatformProvider></DenAuthContext.Provider>
    </MemoryRouter></QueryClientProvider>,
  ));
}

type List = ComponentProps<typeof MessageList>;
function transcript({ readOnly = false, compact = false, ...options }: Partial<List> & { readOnly?: boolean; compact?: boolean } = {}) {
  return mount(
    <MessageListProvider workspaceId="private-workspace" sessionId="private-session" readOnly={readOnly}
      showThinking developerMode={false} displaySuggestions={false} providerConnectedCount={1}
      dispatchAction={dispatch} onResumeInterrupted={resume} setPrompt={noop} onRevertToUserMessage={noop}
      onEditUserMessage={noop} onMcpReconnect={async () => "connected"} onMcpReopenAuthorization={async () => {}}>
      <ActivityLayoutContext.Provider value={compact ? compactActivityLayout : null}>
        <MessageList messages={[user]} status="ready" activityStatus="idle" {...options} />
      </ActivityLayoutContext.Provider>
    </MessageListProvider>,
  );
}

async function edit(chat: UI["chat"]) {
  const parts = sessionLayoutPlan({ chat });
  await act(async () => environment.host.commit(parts));
}
function get(selector: string) {
  const node = container.querySelector<HTMLElement>(selector);
  if (!node) throw new Error("Missing " + selector);
  return node;
}
async function click(node: HTMLElement) {
  await act(async () => { node.focus(); node.click(); });
}
function observe(log: object[]) {
  return [{ id: "observe", render: (props: object) => { log.push(props); return null; } }];
}
function expectPublic(log: object[]) {
  expect(JSON.stringify(log)).not.toMatch(/private|https?:|providerID|toolCallId/i);
  expect(log.some(props => "invoke" in props || "native" in props || "onRetry" in props || "children" in props)).toBe(false);
}

test("automatic retry offers the native settings action or provider link without exporting its URL or instructions", async () => {
  const link = "https://private.example.test/plan?account=private";
  const open = spyOn(window, "open").mockImplementation(() => null);
  const retry = (reason: string) => transcript({ status: "retrying", retryStatus: {
    type: "retry", next: 0, message: "Private error", attempt: 3,
    action: { reason, provider: "private-provider", title: "Private title", message: "Private details", label: "Private offer", link },
  } });
  await retry("free_tier_limit");
  const settings = get(autoRetry + " button");
  expect(settings.textContent).toBe("Connect a model provider");
  await act(async () => settings.focus());
  const log: object[] = [];
  const timeline = { retry: {
    after: observe(log), guidance: { label: "Connect to continue." }, connect: { label: "Open providers", after: observe(log) },
    link: { after: observe(log) },
  } };
  await edit({ timeline, recovery: { after: observe(log), indicator: { icon: () => <i data-retrying="" /> } } });
  expect(document.activeElement).toBe(settings);
  expect(settings.textContent).toBe("Open providers");
  expect(get(autoRetry).textContent).toContain("Connect to continue.");
  expect(get("[data-retrying]")).toBeTruthy();
  expect(log).toContainEqual({ mode: "freeModel", attempt: 3, waiting: false });
  expect(log).toContainEqual({ state: "retrying", condensed: false });
  expect(dispatch).not.toHaveBeenCalled();
  await click(settings);
  expect(dispatch.mock.calls).toEqual([[{ target: "settings", action: "open", section: "providers" }]]);
  expect(open).not.toHaveBeenCalled();
  await edit({ timeline });
  expect(container.querySelector("[data-retrying]")).toBeNull();
  expect(get(autoRetry + " button")).toBe(settings);
  await retry("provider_action");
  const offer = get(autoRetry + " button");
  expect(offer.textContent).toBe("Private offer");
  expect(get(autoRetry + " [role=status]").textContent).toBe("Private title. Retrying…");
  expect(log).toContainEqual({ mode: "provider", attempt: 3, waiting: false });
  expect(log).toContainEqual({});
  expectPublic(log);
  expect(open).not.toHaveBeenCalled();
  await click(offer);
  expect(open.mock.calls).toEqual([[link, "_blank", "noopener,noreferrer"]]);
  await edit({});
  expect(get(autoRetry + " button")).toBe(offer);
  await retry("free_tier_limit");
  expect(get(autoRetry + " button").textContent).toBe("Connect a model provider");
  expect(resume).not.toHaveBeenCalled();
});

test("the reconnect countdown updates under the expanded native details, then unmounts without resending", async () => {
  const view = (next: number) => transcript({ status: "retrying", retryStatus: {
    type: "retry", attempt: 2, message: "socket hang up", next,
  } });
  await view(Date.now() + 60_000);
  const log: object[] = [];
  await edit({ timeline: { retry: { after: observe(log), progress: { before: observe(log) } } } });
  expect(get(autoRetry + " [role=status]").textContent).toBe("Reconnecting to the model");
  expect(get(autoRetry).textContent).toContain("Attempt 2, next try in");
  expect(log).toContainEqual({ mode: "reconnecting", attempt: 2, waiting: true });
  const toggle = get(disclosure);
  await click(toggle);
  const details = get(autoRetry + " pre");
  expect(details.textContent).toContain("Retrying in");
  await view(0);
  expect(log).toContainEqual({ mode: "reconnecting", attempt: 2, waiting: false });
  expect(log).toContainEqual({ attempt: 2, seconds: 0 });
  expect(get(autoRetry + " pre")).toBe(details);
  expect(details.textContent).toContain("Retrying · attempt 2");
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  await edit({});
  expect(get(disclosure)).toBe(toggle);
  expect(document.activeElement).toBe(toggle);
  await transcript();
  expect(environment.host.count("chat.timeline.retry.progress")).toBe(0);
  expect(resume).not.toHaveBeenCalled();
  expect(dispatch).not.toHaveBeenCalled();
});

test("a retry remains restricted to the latest actionable turn and invokes exactly the host recovery prompt", async () => {
  const failure = createSessionErrorUIMessage("private-failure", presentOpencodeSessionError({ name: "TimeoutError" }));
  const messages = [user, failure];
  await transcript({ messages });
  const retry = get(retryButton);
  const log: object[] = [];
  await act(async () => retry.focus());
  await edit({ recovery: { retry: { label: "Try again", after: observe(log) } } });
  expect(document.activeElement).toBe(retry);
  expect(retry.textContent).toBe("Try again");
  expect(retry.getAttribute("aria-label")).toBe("Try again (Retry task)");
  expect(log).toContainEqual({ label: "Try again", state: "paused", disabled: false });
  expectPublic(log);
  expect(resume).not.toHaveBeenCalled();
  await click(retry);
  expect(resume.mock.calls).toEqual([[interruptedTaskRecoveryPrompt]]);
  for (const options of [
    { readOnly: true }, { status: "retrying" as const }, { status: "streaming" as const },
    { messages: [...messages, { ...user, id: "later" }] },
  ]) {
    await transcript({ messages, ...options });
    expect(environment.host.count("chat.recovery.retry")).toBe(0);
    expect(container.querySelector(retryButton)).toBeNull();
  }
  await transcript({ messages });
  const restored = get(retryButton);
  await edit({});
  expect(get(retryButton)).toBe(restored);
  expect(restored.getAttribute("aria-label")).toBe("Retry task");
  expect(restored.textContent).toBe("Retry");
  expect(resume).toHaveBeenCalledTimes(1);
});

test("technical details keep the focusable native disclosure, private copy payload and disabled retry across selective restore", async () => {
  const write = spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  const retry = mock(noop);
  const view = (disabled: boolean) => mount(
    <TaskRecovery compact title="Private failure" technicalDetails="Private diagnostic" retryLabel="Private intent"
      retryTestId="session-error-resume" retryDisabled={disabled} onRetry={retry} />,
  );
  await view(true);
  const toggle = get(disclosure);
  const button = get(retryButton);
  const log: object[] = [];
  const retryEdit = { label: "Try again", after: observe(log) };
  await edit({ recovery: {
    retry: retryEdit,
    details: {
      label: "Diagnostics", icon: () => <i data-code="" />, after: observe(log),
      copy: { label: "Copy details", after: observe(log) },
    },
  } });
  expect(get(disclosure)).toBe(toggle);
  expect(toggle.getAttribute("aria-label")).toBe("Diagnostics");
  expect(toggle.querySelector("[data-code]")).not.toBeNull();
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(button.hasAttribute("disabled")).toBe(true);
  await click(button);
  expect(retry).not.toHaveBeenCalled();
  expect(log).toContainEqual({ state: "failed", disabled: true, label: "Try again" });
  await act(async () => {
    toggle.focus();
    expect(toggle.tagName).toBe("BUTTON");
    expect(toggle.tabIndex).toBe(0);
    expect(toggle.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true }))).toBe(true);
    // Happy DOM does not synthesize a browser's default activation for Enter.
    toggle.click();
  });
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  const copy = get('[data-testid="session-error-details"] button');
  expect(copy.textContent).toBe("Copy details");
  expect(write).not.toHaveBeenCalled();
  await click(copy);
  expect(write.mock.calls).toEqual([["Private diagnostic"]]);
  expect(copy.textContent).toBe("Copied");
  expect(log).toContainEqual({ copied: true, label: "Copy details" });
  expectPublic(log);
  await edit({ recovery: { retry: retryEdit } });
  expect(toggle.title).toBe("Technical details");
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(document.activeElement).toBe(copy);
  expect(copy.textContent).toBe("Copied");
  await view(false);
  expect(get(retryButton)).toBe(button);
  expect(button.hasAttribute("disabled")).toBe(false);
  expect(button.textContent).toBe("Try again");
  await edit({});
  expect(button.textContent).toBe("Retry");
  expect(button.getAttribute("aria-label")).toBe("Private intent");
  expect(retry).not.toHaveBeenCalled();
});

test("access and allowance notices retain the native retry policy as the transcript becomes read-only", async () => {
  const log: object[] = [];
  await transcript();
  await edit({ message: { error: { access: { after: observe(log) }, limit: { after: observe(log) } } } });
  for (const [error, path] of [
    [{ code: "free_auto_busy" }, "chat.message.error.access"],
    [{ name: "APIError", data: { message: OPENWORK_MODELS_ALLOWANCE_MESSAGE } }, "chat.message.error.limit"],
  ] as const) {
    const messages = [user, createSessionErrorUIMessage(path, presentOpencodeSessionError(error))];
    await transcript({ messages });
    expect(environment.host.count(path)).toBe(1);
    expect(log.at(-1)).toEqual({ readOnly: false, canRetry: true });
    expect(get(retryButton)).toBeTruthy();
    await transcript({ messages, readOnly: true });
    expect(log.at(-1)).toEqual({ readOnly: true, canRetry: false });
    expect(container.querySelector(retryButton)).toBeNull();
  }
  const wall = { state: "unavailable", code: "admin_disabled" } as const;
  const blocked = createSessionErrorUIMessage("blocked", {
    ...presentOpencodeSessionError({ code: "free_auto_busy" }), autoAccessWall: wall,
  });
  for (const messages of [[user, blocked], [{ ...user, metadata: { autoAccessWall: wall } }]]) {
    await transcript({ messages });
    expect(environment.host.count("chat.message.error.access")).toBe(1);
    expect(log.at(-1)).toEqual({ readOnly: false, canRetry: false });
    expect(container.querySelector(retryButton)).toBeNull();
  }
  expectPublic(log);
  expect(resume).not.toHaveBeenCalled();
});

test("timestamp format is independent of its wrapper, retains the native title and omits the private date from public props", async () => {
  await transcript();
  const stamp = get(`span[title="${sent.toLocaleString(currentLocale())}"]`);
  expect(stamp.textContent).toBe(formatMessageTimestamp(sent.getTime()));
  const log: object[] = [];
  const wrap = ({ children }: { children: ReactNode }) => <em data-clock="">{children}</em>;
  await edit({ message: { timestamp: { wrap, display: { format: "time", after: observe(log) } } } });
  const wrapper = get("[data-clock]");
  expect(wrapper.parentElement).toBe(stamp);
  expect(wrapper.textContent).toBe(sent.toLocaleTimeString(currentLocale(), { hour: "numeric", minute: "2-digit" }));
  expect(log).toEqual([{ role: "user", format: "time" }]);
  expect(environment.host.samples("chat.message.timestamp.display", 1)[0]?.nativeProps).toEqual({ format: "adaptive" });
  await edit({ message: { timestamp: { wrap, display: { format: "full" } } } });
  expect(wrapper.textContent).toBe(stamp.title);
  await edit({ message: { timestamp: { wrap } } });
  expect(get("[data-clock]")).toBe(wrapper);
  expect(wrapper.textContent).toBe(formatMessageTimestamp(sent.getTime()));
  await edit({});
  expect(stamp.isConnected).toBe(true);
  expect(stamp.title).toBe(sent.toLocaleString(currentLocale()));
  expect(container.querySelector("[data-clock]")).toBeNull();
});

test("live and condensed history allow additions around native rows without exporting the tool or resetting the rail", async () => {
  const step: UIMessage = {
    id: "private-step", role: "assistant", parts: [{
      type: "dynamic-tool", toolName: "read", toolCallId: "private-tool",
      state: "output-available", input: { filePath: "/private/notes.md" }, output: "Private document",
    }],
  };
  const messages = [user, step];
  await transcript({ messages, status: "streaming", activityStatus: "responding" });
  const rows = get("[data-live-steps]");
  const log: object[] = [];
  await edit({ timeline: { steps: { live: { after: observe(log) }, history: { after: observe(log) } } } });
  expect(get("[data-live-steps]")).toBe(rows);
  expect(log).toContainEqual({ count: 1 });
  await transcript({ messages, status: "streaming", activityStatus: "responding", compact: true });
  const rail = get('[data-testid="live-work-rail"]');
  await click(rail);
  expect(rail.getAttribute("aria-expanded")).toBe("true");
  expect(log).toContainEqual({ count: 1, running: 0, notices: 0 });
  expectPublic(log);
  await edit({});
  expect(get('[data-testid="live-work-rail"]')).toBe(rail);
  expect(rail.getAttribute("aria-expanded")).toBe("true");
  expect(document.activeElement).toBe(rail);
});

test("untyped code cannot replace recovery, alter retry timing, acquire a callback or redefine a destination", () => {
  for (const change of [
    { recovery: { render: () => null } },
    { recovery: { retry: { action: noop } } },
    { recovery: { retry: { disabled: false } } },
    { recovery: { details: { visible: false } } },
    { recovery: { details: { copy: { action: noop } } } },
    { timeline: { retry: { attempt: 1 } } },
    { timeline: { retry: { link: { label: "Continue" } } } },
    { timeline: { retry: { connect: { action: noop } } } },
    { timeline: { retry: { progress: { seconds: 0 } } } },
    { timeline: { steps: { history: { wrap: () => null } } } },
    { message: { timestamp: { display: { format: "invalid" } } } },
    { message: { error: { access: { visible: false } } } },
  ]) {
    const untyped: unknown = change;
    expect(() => sessionLayoutPlan({ chat: Object.assign({ timeline: {} }, untyped) })).toThrow();
  }
});
