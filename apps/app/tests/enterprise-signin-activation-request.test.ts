import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";

import { pushPendingDeepLinks } from "../src/app/lib/deep-link-bridge";
import * as den from "../src/app/lib/den";
import * as handoff from "../src/app/lib/den-handoff";
import * as desktop from "../src/app/lib/desktop";
import { DenAuthProvider } from "../src/react-app/domains/cloud/den-auth-provider";
import * as surface from "../src/react-app/domains/cloud/den-signin-surface";
import { DesktopConfigProvider } from "../src/react-app/domains/cloud/desktop-config-provider";
import { ForcedSigninPage } from "../src/react-app/domains/cloud/forced-signin-page";
import * as browserAuth from "../src/react-app/domains/cloud/open-browser-auth";
import { createDefaultPlatform, PlatformProvider } from "../src/react-app/kernel/platform";
import { BootStateProvider } from "../src/react-app/shell/boot-state";

const serverA = "https://server-a.example.com";
const serverB = "https://server-b.example.com";
const grant = "fixture-signin-grant";
const oldActivation = { activatedAt: "2026-01-01T00:00:00.000Z", denBaseUrl: serverA };

let host: HTMLDivElement;
let root: Root;
let ownedDom: boolean;
let previousAct: unknown;

beforeEach(async () => {
  ownedDom = !GlobalRegistrator.isRegistered;
  if (ownedDom) GlobalRegistrator.register({ url: "http://localhost/signin" });
  previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = (await import("react-dom/client")).createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  mock.restore();
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  if (ownedDom) await GlobalRegistrator.unregister();
});

function setup(flavor: "enterprise" | "public", bootstrap: den.DenBootstrapConfig) {
  spyOn(desktop, "readDesktopDistributionInfo").mockReturnValue({
    ...desktop.readDesktopDistributionInfo(), flavor,
  });
  spyOn(den, "readDenBootstrapConfig").mockImplementation(() => bootstrap);
  spyOn(den, "readDenSettings").mockImplementation(() => ({ baseUrl: bootstrap.baseUrl, authToken: null }));
  spyOn(den, "setDenBootstrapConfig").mockImplementation(async next => {
    bootstrap = { ...bootstrap, ...den.resolveDenBaseUrls(next), requireSignin: next.requireSignin === true };
    return bootstrap;
  });
  spyOn(den, "writeDenSettings").mockImplementation(() => {});
  return spyOn(handoff, "exchangeHandoffAndSignIn").mockResolvedValue({
    ok: false, grantConsumed: true, stale: false, error: "Fixture stops at the exchange boundary.",
  });
}

function setupForcedSignin() {
  const renderSurface = spyOn(surface, "DenSignInSurface").mockReturnValue(createElement("div"));
  const signin = () => {
    const props = renderSurface.mock.calls.at(-1)?.[0];
    if (!props) throw new Error("Sign-in surface did not render.");
    return props;
  };
  const platform = createDefaultPlatform();
  const renderSignIn = (key: string) => act(async () => {
    const page = createElement(ForcedSigninPage, { key, developerMode: false });
    const config = createElement(DesktopConfigProvider, { children: page });
    const auth = createElement(DenAuthProvider, { children: config });
    const boot = createElement(BootStateProvider, { children: auth });
    root.render(createElement(PlatformProvider, { value: platform, children: boot }));
  });

  const submitCode = async () => {
    await act(async () => signin().onToggleManualAuth());
    await act(async () => signin().onManualAuthInput(grant));
    await act(async () => signin().onSubmitManualAuth());
  };
  return { signin, renderSignIn, submitCode };
}

test("pasted Enterprise sign-in code requests activation for the saved server, even after remount", async () => {
  const exchange = setup("enterprise", {
    baseUrl: serverA, apiBaseUrl: serverA, source: "file", requireSignin: true,
    enterpriseActivation: oldActivation,
  });
  const { signin, renderSignIn, submitCode } = setupForcedSignin();

  await renderSignIn("before-save");
  expect(signin().baseUrl).toBe(serverA);
  await act(async () => { expect(await signin().onOrganizationServerSave?.(serverB)).toBe(true); });
  expect(exchange).not.toHaveBeenCalled();
  expect(den.readDenBootstrapConfig().enterpriseActivation).toEqual(oldActivation);
  expect(signin().baseUrl).toBe(serverB);
  await renderSignIn("after-save");
  expect(signin().baseUrl).toBe(serverB);

  await submitCode();
  expect(exchange).toHaveBeenCalledTimes(1);
  expect(exchange).toHaveBeenCalledWith(grant, expect.objectContaining({
    baseUrl: serverB,
    bootstrap: { requireSignin: true, enterpriseActivation: { activatedAt: expect.any(String), denBaseUrl: serverB } },
  }));
});

test.each([
  ["recorded API origin", "https://backend.example.com", "https://backend.example.com/api/den", serverA],
  ["recorded sibling API", "https://api-console.example.test", "https://api-console.example.test", "https://console.example.test", "https://console.example.test"],
  ["unbound sibling API", "https://api-console.example.test", undefined, "https://api-console.example.test", "https://console.example.test"],
  ["matching API subdomain", "https://api.server-a.example.com", undefined, serverA],
  ["different port", "https://api.server-a.example.com:8443", undefined, "https://api.server-a.example.com:8443"],
  ["different scheme", "http://api.server-a.example.com", undefined, "http://api.server-a.example.com"],
] as const)("forced sign-in selects the right web URL for %s", async (_, baseUrl, denApiBaseUrl, expected, denBaseUrl = serverA) => {
  const enterpriseActivation = { ...oldActivation, denBaseUrl, denApiBaseUrl };
  const exchange = setup("enterprise", {
    baseUrl, apiBaseUrl: baseUrl, source: "file", requireSignin: true, enterpriseActivation,
  });
  const openBrowser = spyOn(browserAuth, "tryOpenBrowserAuthUrl").mockResolvedValue(true);
  const { signin, renderSignIn, submitCode } = setupForcedSignin();
  await renderSignIn("split-deployment");

  expect(signin().baseUrl).toBe(expected);
  await act(async () => signin().onOpenBrowserAuth("sign-in"));
  expect(openBrowser).toHaveBeenCalledWith(expect.stringContaining(`${expected}/?mode=sign-in`));

  await submitCode();
  expect(exchange).toHaveBeenCalledWith(grant, expect.objectContaining({
    baseUrl: expected,
    bootstrap: { requireSignin: true, enterpriseActivation: { activatedAt: expect.any(String), denBaseUrl: expected } },
  }));
});

test.each([
  ["enterprise", false, true],
  ["public", true, true],
  ["public", false, false],
] as const)("browser return on %s (requireActivation: %s) targets the destination", async (flavor, requireActivation, requestsActivation) => {
  const exchange = setup(flavor, {
    baseUrl: serverB, apiBaseUrl: serverB, source: "file", requireSignin: true, requireActivation,
    ...(flavor === "enterprise" ? { enterpriseActivation: oldActivation } : {}),
  });
  await act(async () => root.render(createElement(DenAuthProvider, { children: null })));
  const link = `openwork://den-auth?${new URLSearchParams({ grant, denBaseUrl: serverB })}`;
  await act(async () => { pushPendingDeepLinks(window, [link]); });

  expect(exchange).toHaveBeenCalledTimes(1);
  expect(exchange).toHaveBeenCalledWith(grant, requestsActivation ? {
    baseUrl: serverB,
    bootstrap: { requireSignin: true, enterpriseActivation: { activatedAt: expect.any(String), denBaseUrl: serverB } },
  } : { baseUrl: serverB });
});
