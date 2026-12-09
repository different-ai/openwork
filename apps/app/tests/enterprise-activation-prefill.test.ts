import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import * as den from "../src/app/lib/den";
import { denSettingsChangedEvent, dispatchDenSessionUpdated } from "../src/app/lib/den-session-events";
import * as desktop from "../src/app/lib/desktop";
import { resolvePrefilledEnterpriseServer } from "../src/app/lib/enterprise-activation";
import * as browser from "../src/react-app/domains/cloud/open-browser-auth";

const WEB = "https://openwork.example.com";
const OTHER = "https://other.example.com";
const HOSTED = "https://app.openworklabs.com";

function bootstrap(baseUrl = HOSTED, source: den.DenBootstrapConfig["source"] = "default"): den.DenBootstrapConfig {
  return { baseUrl, apiBaseUrl: baseUrl, source, requireSignin: true };
}

const fileServer = (baseUrl: string) => resolvePrefilledEnterpriseServer(bootstrap(baseUrl, "file"));

test("prefills only a file-sourced non-hosted server, stripping its path", () => {
  for (const url of [WEB, `${WEB}/api/den`, `${WEB}/workspace/`]) expect(fileServer(url)).toBe(WEB);
  expect(resolvePrefilledEnterpriseServer(bootstrap(WEB))).toBeNull();
  expect(fileServer(HOSTED)).toBeNull();
  expect(fileServer("https://api.openworklabs.com/api/den")).toBeNull();
  expect(fileServer("https://api.app.openworklabs.com")).toBeNull();
  expect(fileServer("https://staging.openworklabs.com")).toBeNull();
});

test("rejects invalid, credential-bearing, and non-loopback HTTP addresses", () => {
  for (const url of ["", "https://", "not a URL", "https://user:secret@openwork.example.com", "http://openwork.example.com"]) {
    expect(fileServer(url)).toBeNull();
  }
  for (const url of ["http://localhost:3005", "http://127.0.0.1:3005"]) expect(fileServer(url)).toBe(url);
});

describe("Enterprise activation gate", () => {
  let config: den.DenBootstrapConfig;
  let root: Root;
  let host: HTMLDivElement;
  let ownedDom: boolean;
  let previousAct: unknown;
  const saveBootstrap = mock(async (next: { baseUrl: string }) => bootstrap(next.baseUrl, "file"));
  const openBrowser = mock(async (_url: string) => "opened" as const);
  const fetchNetwork = mock(async () => { throw new Error("Unexpected outbound request"); });

  beforeEach(async () => {
    ownedDom = !GlobalRegistrator.isRegistered;
    if (ownedDom) GlobalRegistrator.register({ url: "http://localhost/" });
    previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    host = document.createElement("div");
    document.body.append(host);
    root = (await import("react-dom/client")).createRoot(host);
    config = bootstrap();
    saveBootstrap.mockClear();
    openBrowser.mockClear();
    fetchNetwork.mockClear();
    spyOn(den, "readDenBootstrapConfig").mockImplementation(() => config);
    spyOn(den, "setDenBootstrapConfig").mockImplementation(saveBootstrap);
    spyOn(desktop, "readDesktopDistributionInfo").mockReturnValue({
      flavor: "enterprise", requireActivation: true, requireSignin: true,
      appName: "OpenWork Enterprise", appIdentifier: "com.example.openwork", protocolScheme: "openwork",
    });
    spyOn(browser, "openBrowserAuthUrl").mockImplementation(openBrowser);
    spyOn(globalThis, "fetch").mockImplementation(fetchNetwork);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    mock.restore();
    host.remove();
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
    if (ownedDom) await GlobalRegistrator.unregister();
  });

  async function render(next: den.DenBootstrapConfig) {
    config = next;
    const { EnterpriseActivationGate } = await import("../src/react-app/domains/cloud/enterprise-activation-gate");
    await act(async () => root.render(createElement(EnterpriseActivationGate, { children: null })));
  }

  async function publish(next: den.DenBootstrapConfig) {
    config = next;
    await act(async () => { window.dispatchEvent(new Event(denSettingsChangedEvent)); });
  }

  function input() {
    return host.querySelector<HTMLInputElement>("#organization-server-input");
  }

  async function click(label: string) {
    const button = Array.from(host.querySelectorAll("button")).find((entry) => entry.textContent === label);
    if (!button) throw new Error(`No button named ${label}`);
    await act(async () => { button.click(); });
  }

  function expectNoEgress() {
    expect(saveBootstrap).not.toHaveBeenCalled();
    expect(openBrowser).not.toHaveBeenCalled();
    expect(fetchNetwork).not.toHaveBeenCalled();
  }

  test("prefill and Back are passive; Back reveals the normalized workspace address", async () => {
    await render(bootstrap(`${WEB}/api/den`, "file"));
    expect(host.textContent).toContain(`Connect this app to ${WEB}?`);
    expect(input()).toBeNull();
    expectNoEgress();
    await click("Back");
    expect(input()?.value).toBe(WEB);
    await publish(bootstrap(OTHER, "file"));
    expect(input()?.value).toBe(WEB);
    expectNoEgress();
  });

  test("a late bootstrap prefills an untouched form", async () => {
    await render(bootstrap());
    expect(input()?.value).toBe("");
    await publish(bootstrap(WEB, "file"));
    expect(host.textContent).toContain(`Connect this app to ${WEB}?`);
    expectNoEgress();
  });

  test("a late bootstrap cannot replace a typed address", async () => {
    await render(bootstrap());
    const field = input()!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, OTHER);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await publish(bootstrap(WEB, "file"));
    expect(input()?.value).toBe(OTHER);
    expectNoEgress();
  });

  test("a browser handoff error replaces the waiting message", async () => {
    const status = () => host.querySelector('[role="status"]')?.textContent;
    await render(bootstrap(WEB, "file"));
    await click("Continue in browser");
    expect(status()).toContain("Finish signing in in your browser.");
    const message = "Unable to activate OpenWork Enterprise for this organization.";
    await act(async () => { dispatchDenSessionUpdated({ status: "error", message }); });
    expect(status()).toBe(message);
    expect(host.textContent).not.toContain("Finish signing in in your browser.");
    await act(async () => { dispatchDenSessionUpdated({ status: "error" }); });
    expect(status()).toBe("Unable to finish OpenWork Enterprise sign-in.");
  });

  test("only confirmation opens the browser, and later bootstrap replaces neither the cleared field nor paste-code mode", async () => {
    await render(bootstrap(WEB, "file"));
    expectNoEgress();
    await click("Continue in browser");
    expect(saveBootstrap).toHaveBeenCalledTimes(1);
    expect(saveBootstrap).toHaveBeenCalledWith({ baseUrl: WEB, requireSignin: true });
    expect(openBrowser).toHaveBeenCalledTimes(1);
    expect(new URL(openBrowser.mock.calls[0][0]).origin).toBe(WEB);
    await publish(bootstrap(OTHER, "file"));
    expect(input()?.value).toBe("");
    expect(input()?.placeholder).toBe("Paste the sign-in code from your browser");
    expect(host.textContent).not.toContain("Continue in browser");
    expect(fetchNetwork).not.toHaveBeenCalled();
  });
});
