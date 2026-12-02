/** @jsxImportSource react */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, expect, mock, spyOn, test } from "bun:test";
import { act } from "react";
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

async function mountPollingModal(enabled: boolean) {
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
    onRefreshProviders, onClose, providerOauthPollSingleFlight: enabled,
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
  const modal = await mountPollingModal(true);
  expect(modal.onRefreshProviders).toHaveBeenCalledTimes(1);
  await modal.tick();
  await modal.tick();
  expect(modal.onRefreshProviders).toHaveBeenCalledTimes(1);

  await modal.settle();
  await modal.tick();
  expect(modal.onRefreshProviders).toHaveBeenCalledTimes(2);
  await modal.settle();
  await modal.render({ connectedProviderIds: ["fixture"] });
  expect(modal.onClose).toHaveBeenCalledTimes(1);
  const callsAfterClose = modal.onRefreshProviders.mock.calls.length;
  await modal.tick();
  expect(modal.onRefreshProviders).toHaveBeenCalledTimes(callsAfterClose);
  await modal.settle();
});

test("the off flag retains the legacy refresh cadence", async () => {
  const modal = await mountPollingModal(false);
  expect(modal.onRefreshProviders).toHaveBeenCalledTimes(1);
  await modal.tick();
  expect(modal.onRefreshProviders).toHaveBeenCalledTimes(2);
  await modal.settle();
  await modal.settle();
});

test("manual OAuth completion uses the provider from the authorization session", async () => {
  let resolveAlpha!: (result: {
    methodIndex: number;
    authorization: { method: "code"; url: string; instructions: string };
  }) => void;
  const alphaStarted = new Promise<{
    methodIndex: number;
    authorization: { method: "code"; url: string; instructions: string };
  }>((resolve) => { resolveAlpha = resolve; });
  const submitted: Array<[string, number, string | undefined]> = [];
  const alphaResult = {
    methodIndex: 0,
    authorization: { method: "code" as const, url: "", instructions: "Alpha authorization" },
  };
  const betaResult = {
    methodIndex: 0,
    authorization: { method: "code" as const, url: "", instructions: "Beta authorization" },
  };
  const props: ProviderAuthModalProps = {
    open: true, loading: false, submitting: false, error: null,
    connectedProviderIds: [],
    providers: [
      { id: "alpha", name: "Alpha", env: [] },
      { id: "beta", name: "Beta", env: [] },
    ],
    authMethods: {
      alpha: [{ type: "oauth", methodIndex: 0, label: "Browser OAuth" }],
      beta: [{ type: "oauth", methodIndex: 0, label: "Browser OAuth" }],
    },
    onSelect: async (providerId) => providerId === "alpha" ? alphaStarted : betaResult,
    onSubmitApiKey: async () => {},
    onSubmitOAuth: async (providerId, methodIndex, code) => {
      submitted.push([providerId, methodIndex, code]);
      return { connected: false, pending: true };
    },
    onClose: () => {},
  };

  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root?.render(<ProviderAuthModal {...props} />));

  const alphaRow = document.querySelector('[data-provider-id="alpha"]') as HTMLButtonElement;
  const betaRow = document.querySelector('[data-provider-id="beta"]') as HTMLButtonElement;
  await act(async () => alphaRow.click());
  await act(async () => betaRow.click());

  await act(async () => {
    resolveAlpha(alphaResult);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  const input = document.querySelector('input[placeholder="Paste code"]') as HTMLInputElement;
  const setInputValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setInputValue?.call(input, "alpha-code");
  await act(async () => input.dispatchEvent(new Event("input", { bubbles: true })));

  const completeButton = [...document.querySelectorAll("button")]
    .find((button) => button.textContent?.trim() === "Complete connection");
  expect(completeButton).toBeDefined();
  await act(async () => completeButton?.click());

  expect(submitted).toEqual([["alpha", 0, "alpha-code"]]);
});

test("web OAuth redirect paste submits only the validated authorization code", async () => {
  const submitted: Array<[string, number, string | undefined, string | undefined]> = [];
  const authorizationUrl = new URL("https://auth.example/authorize");
  authorizationUrl.searchParams.set("redirect_uri", "https://openwork.example/callback");
  authorizationUrl.searchParams.set("state", "state-123");
  const props: ProviderAuthModalProps = {
    open: true, loading: false, submitting: false, error: null,
    connectedProviderIds: [],
    providers: [{ id: "fixture", name: "Fixture Provider", env: [] }],
    authMethods: { fixture: [{ type: "oauth", methodIndex: 0, label: "OAuth" }] },
    onSelect: async () => ({
      methodIndex: 0,
      attemptID: "attempt-1",
      paste: true,
      authorization: { method: "code", url: authorizationUrl.toString(), instructions: "Finish sign-in." },
    }),
    onSubmitApiKey: async () => {},
    onSubmitOAuth: async (providerId, methodIndex, code, attemptID) => {
      submitted.push([providerId, methodIndex, code, attemptID]);
      return { connected: false, pending: true };
    },
    onClose: () => {},
  };

  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root?.render(<ProviderAuthModal {...props} />));

  spyOn(window, "open").mockReturnValue(null);
  const providerRow = document.querySelector('[data-provider-id="fixture"]') as HTMLButtonElement;
  await act(async () => providerRow.click());
  const input = document.querySelector('input[placeholder="Paste redirect URL"]') as HTMLInputElement;
  const setInputValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setInputValue?.call(input, "https://openwork.example/callback?code=auth-code&state=state-123");
  await act(async () => input.dispatchEvent(new Event("input", { bubbles: true })));

  const completeButton = [...document.querySelectorAll("button")]
    .find((button) => button.textContent?.trim() === "Complete connection");
  expect(completeButton).toBeDefined();
  await act(async () => completeButton?.click());

  expect(submitted).toEqual([["fixture", 0, "auth-code", "attempt-1"]]);
});

test("web OAuth modal keeps the OpenAI device-code method visible", async () => {
  const props: ProviderAuthModalProps = {
    open: true, loading: false, submitting: false, error: null,
    connectedProviderIds: [],
    providers: [{ id: "openai", name: "OpenAI", env: [] }],
    authMethods: { openai: [{ type: "oauth", methodIndex: 0, label: "Codex device code" }] },
    onSelect: async () => ({
      methodIndex: 0,
      authorization: { method: "auto", url: "https://auth.example/device", instructions: "Complete sign-in." },
    }),
    onSubmitApiKey: async () => {},
    onSubmitOAuth: async () => ({ connected: false, pending: true }),
    onClose: () => {},
  };

  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root?.render(<ProviderAuthModal {...props} />));

  expect(document.querySelector('[data-provider-id="openai"]')).not.toBeNull();
});
