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
