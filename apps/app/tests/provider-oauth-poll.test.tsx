/** @jsxImportSource react */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, expect, mock, spyOn, test } from "bun:test";
import { act, useState } from "react";
import type { ProviderAnswers } from "../src/react-app/domains/connections/provider-auth/provider-methods";
import type { Root } from "react-dom/client";
import type { ProviderAuthModalProps } from "../src/react-app/domains/connections/provider-auth/provider-auth-modal";

const ownedDom = !GlobalRegistrator.isRegistered;
if (ownedDom) GlobalRegistrator.register({ url: "http://localhost:5173/" });
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
const { createRoot } = await import("react-dom/client");
const { default: ProviderAuthModal } = await import("../src/react-app/domains/connections/provider-auth/provider-auth-modal");
let root: Root | undefined;
let host: HTMLDivElement | undefined;

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  host?.remove();
  host = undefined;
  mock.restore();
});
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  if (ownedDom) await GlobalRegistrator.unregister();
});

async function mountPollingModal() {
  const ticks = new Map<number, () => void>();
  let nextTimer = -1;
  const setInterval = window.setInterval.bind(window);
  const clearInterval = window.clearInterval.bind(window);
  spyOn(window, "setInterval").mockImplementation((callback, delay, ...args) => {
    if (delay !== 2000 || typeof callback !== "function") return setInterval(callback, delay, ...args);
    const timer = nextTimer--;
    ticks.set(timer, () => callback(...args));
    return timer;
  });
  spyOn(window, "clearInterval").mockImplementation((timer) => {
    if (timer !== undefined && timer < 0) ticks.delete(timer);
    else clearInterval(timer);
  });

  const pending: (() => void)[] = [];
  const onRefreshProviders = mock(() => new Promise<void>((resolve) => { pending.push(resolve); }));
  const onClose = mock(() => {});
  const props: ProviderAuthModalProps = {
    open: true, loading: false, submitting: false, error: null,
    preferredProviderId: "fixture", connectedProviderIds: [],
    providers: [{ id: "fixture", name: "Fixture Provider", env: [] }],
    authMethods: { fixture: [{ type: "oauth", methodIndex: 0, label: "OAuth" }] },
    onSelect: async () => ({ methodIndex: 0, authorization: { method: "code", url: "", instructions: "Enter a code." } }),
    onSubmitApiKey: async () => {},
    onSubmitOAuth: async () => ({ connected: false }),
    onRefreshProviders, onClose,
  };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const render = async (next: Partial<ProviderAuthModalProps> = {}) => {
    await act(async () => root?.render(<ProviderAuthModal {...props} {...next} />));
  };
  await render();
  expect(ticks.size).toBe(1);
  return {
    onRefreshProviders, onClose, render,
    tick: async () => { await act(async () => { for (const callback of ticks.values()) callback(); }); },
    settle: async () => { await act(async () => pending.shift()?.()); },
  };
}

test("OAuth connection checks skip ticks during a slow refresh and retry after it settles", async () => {
  const modal = await mountPollingModal();
  expect(modal.onRefreshProviders).toHaveBeenCalledTimes(1);
  await modal.tick();
  await modal.tick();
  expect(modal.onRefreshProviders).toHaveBeenCalledTimes(1);

  await modal.settle();
  await modal.tick();
  expect(modal.onRefreshProviders).toHaveBeenCalledTimes(2);
  await modal.settle();
  const onConnected = mock(() => {});
  await modal.render({ connectedProviderIds: ["fixture"], onConnected });
  expect(modal.onClose).toHaveBeenCalledTimes(1);
  expect(onConnected).toHaveBeenCalledWith("fixture");
  const callsAfterClose = modal.onRefreshProviders.mock.calls.length;
  await modal.tick();
  expect(modal.onRefreshProviders).toHaveBeenCalledTimes(callsAfterClose);
  await modal.settle();
});

async function mountNativeModal(overrides: Partial<ProviderAuthModalProps> = {}) {
  const cancel = mock(() => {});
  const onClose = mock(() => {});
  const props: ProviderAuthModalProps = {
    open: true, loading: false, submitting: false, error: null,
    preferredProviderId: "fixture", connectedProviderIds: ["fixture"],
    providers: [{ id: "fixture", name: "Fixture Provider", env: [] }],
    authMethods: { fixture: [{ type: "oauth", methodIndex: 0, methodID: "sign-in", label: "Sign in" }] },
    onSelect: async () => ({
      methodIndex: 0, attemptID: "con_fixture", paste: true, cancel,
      authorization: { method: "auto", url: "", instructions: "Sign in in your browser." },
    }),
    onSubmitApiKey: async () => {},
    onSubmitOAuth: async () => ({ connected: false, pending: true }),
    onRefreshProviders: async () => {}, onClose, ...overrides,
  };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root?.render(<ProviderAuthModal {...props} />));
  return { cancel, onClose };
}

test("native sign-in polls the current attempt and waits even if the provider is already connected", async () => {
  let approve: (result: { connected: boolean }) => void = () => {};
  const onSubmitOAuth = mock(() => new Promise<{ connected: boolean }>(resolve => { approve = resolve; }));
  const onConnected = mock(() => {});
  const modal = await mountNativeModal({ onSubmitOAuth, onConnected });
  expect(onConnected).not.toHaveBeenCalled();
  expect(onSubmitOAuth).toHaveBeenCalledWith("fixture", 0, undefined, "con_fixture");
  expect(modal.onClose).not.toHaveBeenCalled();
  await act(async () => approve({ connected: true }));
  expect(modal.onClose).toHaveBeenCalledTimes(1);
  expect(modal.cancel).not.toHaveBeenCalled();
  expect(onConnected).toHaveBeenCalledTimes(1);
  expect(onConnected).toHaveBeenCalledWith("fixture");
});

test("native sign-in sends the complete pasted callback, including state and client ID", async () => {
  const onSubmitOAuth = mock(async (_provider: string, _index: number, code?: string) => ({ connected: Boolean(code) }));
  const modal = await mountNativeModal({ onSubmitOAuth });
  const input = document.querySelector<HTMLInputElement>('input[autocomplete="off"]')!;
  const url = "http://127.0.0.1:6000/auth/callback?code=fixture&client_id=client&state=state";
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, url);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => { input.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
  expect(onSubmitOAuth).toHaveBeenCalledWith("fixture", 0, url, "con_fixture");
  expect(modal.onClose).toHaveBeenCalledTimes(1);
});

test("leaving a native sign-in cancels its listener and ignores a late poll result", async () => {
  let finish: (result: { connected: boolean }) => void = () => {};
  const onConnected = mock(() => {});
  const modal = await mountNativeModal({ onConnected, onSubmitOAuth: () => new Promise(resolve => { finish = resolve; }) });
  const back = Array.from(document.querySelectorAll("button")).find(button => button.textContent === "Back")!;
  await act(async () => back.click());
  expect(modal.cancel).toHaveBeenCalledTimes(1);
  await act(async () => finish({ connected: true }));
  expect(modal.onClose).not.toHaveBeenCalled();
  expect(onConnected).not.toHaveBeenCalled();
});

async function selectChoice(trigger: HTMLElement, text: string) {
  await act(async () => {
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  });
  const popup = document.getElementById(trigger.getAttribute("aria-controls") ?? "");
  if (!popup) throw new Error("Missing open choice list");
  const item = [...popup.querySelectorAll<HTMLElement>('[role="option"]')].find(option => option.textContent === text);
  if (!item) throw new Error(`Missing choice ${text}`);
  await act(async () => {
    item.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch" }));
  });
  await act(async () => item.click());
}

test("provider choices keep labels, boolean values, clearing and ordered multiselect answers", async () => {
  const { ProviderMethodFields } = await import("../src/react-app/domains/connections/provider-auth/provider-method-fields");
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  const changes: ProviderAnswers = {};
  const options = [{ value: "eu", label: "Europe" }, { value: "us", label: "United States" }];
  function Form() {
    const [answer, setAnswer] = useState<ProviderAnswers>({ managed: false, region: "us", regions: ["us"] });
    return <ProviderMethodFields fields={[
      { key: "managed", title: "Managed", type: "boolean", required: true, description: "Choose yes or no" },
      { key: "region", title: "Region", type: "string", options },
      { key: "regions", title: "Regions", type: "multiselect", options },
    ]} answer={answer} onChange={(key, value) => {
      changes[key] = value;
      setAnswer(previous => ({ ...previous, [key]: value }));
    }} />;
  }
  await act(async () => root?.render(<Form />));
  const triggers = [...host.querySelectorAll<HTMLElement>('[role="combobox"]')];
  expect(triggers.map(trigger => trigger.querySelector('[data-slot="select-value"]')?.textContent)).toEqual(["No", "United States", "United States"]);
  expect([...host.querySelectorAll("label")].map(label => label.htmlFor)).toEqual(triggers.map(trigger => trigger.id));
  expect(triggers[0].getAttribute("aria-required")).toBe("true");
  expect(document.getElementById(triggers[0].getAttribute("aria-describedby") ?? "")?.textContent).toBe("Choose yes or no");
  await selectChoice(triggers[0], "Yes");
  await selectChoice(triggers[1], "Select an option");
  await selectChoice(triggers[2], "Europe");
  expect(changes).toEqual({ managed: true, region: "", regions: ["eu", "us"] });
});

test("provider sign-in collects the conditional enterprise address before it starts OAuth", async () => {
  const onSelect = mock(async () => ({
    methodIndex: 0, attemptID: "con_enterprise", authorization: { method: "code" as const, url: "", instructions: "Enter the code." },
  }));
  const onSubmitOAuth = mock(async () => ({ connected: true }));
  await mountNativeModal({
    connectedProviderIds: [], onSelect, onSubmitOAuth,
    authMethods: { fixture: [{ type: "oauth", methodID: "signin", methodIndex: 0, label: "Sign in", form: [
      { key: "deployment", type: "string", title: "Deployment", required: true, options: [
        { value: "public", label: "Public" }, { value: "enterprise", label: "Enterprise" },
      ] },
      { key: "host", type: "string", title: "Enterprise address", required: true, when: [{ key: "deployment", op: "eq", value: "enterprise" }] },
    ] }] },
  });
  const button = Array.from(document.querySelectorAll("button")).find(button => button.textContent === "Continue to sign in")!;
  expect(button.disabled).toBe(true);
  const select = document.querySelector<HTMLElement>('form [role="combobox"]');
  if (!select) throw new Error("Missing deployment selector");
  await selectChoice(select, "Enterprise");
  const address = [...document.querySelectorAll("form label")].find(label => label.textContent?.includes("Enterprise address"))?.querySelector("input");
  if (!address) throw new Error("Missing enterprise address");
  expect(button.disabled).toBe(true);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(address, "example.test");
    address.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(button.disabled).toBe(false);
  await act(async () => button.click());
  expect(onSelect).toHaveBeenCalledWith("fixture", 0, { deployment: "enterprise", host: "example.test" });
  expect(onSubmitOAuth).not.toHaveBeenCalled();
  const code = document.querySelector<HTMLInputElement>("form input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(code, "12345");
    code.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => { code.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
  expect(onSubmitOAuth).toHaveBeenCalledWith("fixture", 0, "12345", "con_enterprise");
});

test("personal account actions switch by ID, identify the active account and reopen the same provider", async () => {
  const { ProviderAccountsDialog } = await import("../src/react-app/domains/settings/pages/provider-accounts-dialog");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const onAddAccount = mock(() => {});
  const onChangeAccount = mock(async () => {});
  const onClose = mock(() => {});
  const accounts = [
    { id: "account-a", method: "oauth" as const, label: "Personal", needsAuth: false },
    { id: "account-b", method: "key" as const, label: "Work", needsAuth: false },
  ];
  const render = async () => act(async () => root?.render(<ProviderAccountsDialog
    provider={{ id: "openai", name: "OpenAI", accounts }}
    settings={{ canAddProviders: true, onChangeAccount, onAddAccount, busy: false, providerAuthBusy: false }}
    onClose={onClose}
  />));
  await render();
  expect(document.body.textContent).toContain("ChatGPT · Active");
  const click = async (name: string) => {
    const button = [...document.querySelectorAll("button")].find(button => (button.getAttribute("aria-label") ?? button.textContent) === name);
    expect(button).toBeDefined();
    await act(async () => button?.click());
  };
  await click("Use Work");
  expect(onChangeAccount).toHaveBeenCalledWith("openai", "account-b", undefined);
  accounts.reverse();
  await render();
  expect(document.body.textContent).toContain("API key · Active");
  await click("Rename Work");
  expect(document.querySelector<HTMLInputElement>("input")?.value).toBe("Work");
  await click("Cancel");
  await click("Add another account");
  expect(onAddAccount).toHaveBeenCalledWith("openai");
  expect(onClose).toHaveBeenCalledTimes(1);
});

test("disconnecting multiple saved accounts requires a selection and removes only that account", async () => {
  const { DisconnectProviderDialog } = await import("../src/react-app/domains/settings/pages/audience-rows");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const onDisconnectProvider = mock(async () => {});
  const onClose = mock(() => {});
  await act(async () => root?.render(<DisconnectProviderDialog
    removing={{ id: "openai", name: "OpenAI", accounts: [
      { id: "personal", method: "oauth", label: "Personal", needsAuth: false },
      { id: "work", method: "key", label: "Work", needsAuth: false },
    ] }}
    settings={{ busy: false, providerAuthBusy: false, onDisconnectProvider }}
    onClose={onClose}
  />));
  const button = [...document.querySelectorAll("button")].find(button => button.textContent === "Disconnect");
  expect(button?.disabled).toBe(true);
  await act(async () => document.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")[1]?.click());
  expect(button?.disabled).toBe(false);
  await act(async () => button?.click());
  expect(onDisconnectProvider).toHaveBeenCalledWith("openai", "work");
  expect(onClose).toHaveBeenCalledTimes(1);
});

test("replacing a saved key has a dedicated title and cannot turn into a different sign-in", async () => {
  await mountNativeModal({ replacing: "Work", authMethods: { fixture: [
    { type: "oauth", methodIndex: 0, methodID: "sign-in", label: "Sign in" },
    { type: "api", methodIndex: 1, label: "API key" },
  ] } });
  expect(document.querySelector('[data-slot="dialog-title"]')?.textContent).toBe("Replace API key");
  expect(document.body.textContent).toContain("Replace Work on this device.");
  expect([...document.querySelectorAll("button")].some(button => button.textContent === "Back")).toBe(false);
});

test("OpenAI keeps device authorization available under alternate sign-ins", async () => {
  await mountNativeModal({ preferredProviderId: "openai", providers: [{ id: "openai", name: "OpenAI", env: [] }],
    authMethods: { openai: [
      { type: "api", methodIndex: 0, label: "API key" },
      { type: "oauth", methodIndex: 1, methodID: "chatgpt-token-sharing", label: "Sign in with ChatGPT" },
      { type: "oauth", methodIndex: 2, methodID: "chatgpt-headless", label: "Codex device code (legacy)" },
    ] },
  });
  expect(document.querySelector("details")?.textContent).toContain("Codex device code");
  expect(document.querySelector("details")?.textContent).not.toContain("Sign in with ChatGPT");
  const text = document.querySelector('[role="dialog"]')?.textContent ?? "";
  expect(text.indexOf("Sign in with ChatGPT")).toBeLessThan(text.indexOf("API key"));
});
