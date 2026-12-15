import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import { createUpdateAnalytics } from "@openwork/product-analytics";

import type { DenDesktopConfig } from "../src/app/lib/den";
import { useElectronUpdaterState } from "../src/react-app/domains/settings/state/electron-updater-state";
import { useUpdateCheckRequestStore } from "../src/react-app/domains/settings/state/update-check-request";

GlobalRegistrator.register({ url: "http://localhost/" });
afterAll(async () => {
  await GlobalRegistrator.unregister();
});
const { createRoot } = await import("react-dom/client");
const { stageOnboardingUpdate } = await import("../src/react-app/domains/cloud/org-onboarding-page");
const { UpdatesView } = await import("../src/react-app/domains/settings/pages/updates-view");

type Bridge = NonNullable<NonNullable<Window["__OPENWORK_ELECTRON__"]>["updater"]>;
type Updater = ReturnType<typeof useElectronUpdaterState>;

const installedVersion = "0.18.60";
const nextVersion = "0.18.61";

describe("IT-managed desktop updates UI and state", () => {
  let root: ReturnType<typeof createRoot>;
  let host: HTMLDivElement;
  let updater: Updater;
  let managed: boolean;
  let channel: "stable" | "alpha";
  let channelWriteError: "timeout" | undefined;
  let deferredInstall: "timeout" | "unreadable" | undefined;
  let policyReadError: "timeout" | "unreadable" | undefined;
  let stagedVersion: string | null;
  let policySource: "device" | "den";
  let offline: boolean;
  let allowedVersionsKnown: boolean;
  let autoCheck: boolean;
  let autoDownload: boolean;
  let desktopConfig: DenDesktopConfig;
  let checks: number;
  let downloads: number;
  let installs: number;
  let setChannelCalls: number;
  let refreshCalls: number;
  let errors: string[];
  const originalDev = process.env.DEV;
  const onReleaseChannelChange = () => {};
  const setError = (message: string | null) => {
    if (message) errors.push(message);
  };
  const refreshDesktopConfig = async () => {
    refreshCalls += 1;
    if (offline) throw new Error("offline");
    return desktopConfig;
  };

  function Harness() {
    updater = useElectronUpdaterState({
      releaseChannel: "stable",
      onReleaseChannelChange,
      updateAutoCheck: autoCheck,
      updateAutoDownload: autoDownload,
      allowedVersionsKnown,
      desktopConfig,
      refreshDesktopConfig,
      setError,
    });
    return createElement(UpdatesView, {
      ...updater,
      releaseChannel: "stable",
      busy: false,
      webDeployment: false,
      updateAutoCheck: autoCheck,
      updateAutoDownload: autoDownload,
      toggleUpdateAutoCheck: () => {},
      toggleUpdateAutoDownload: () => {},
      anyActiveRuns: false,
      alphaChannelSupported: true,
    });
  }

  function button(label: string) {
    return Array.from(host.querySelectorAll("button")).find((node) => node.textContent === label) ?? null;
  }

  beforeEach(async () => {
    Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
    process.env.DEV = "true";
    managed = false;
    channel = "stable";
    channelWriteError = undefined;
    policyReadError = undefined;
    deferredInstall = undefined;
    stagedVersion = null;
    policySource = "device";
    offline = false;
    allowedVersionsKnown = true;
    autoCheck = false;
    autoDownload = true;
    desktopConfig = {};
    checks = 0;
    downloads = 0;
    installs = 0;
    setChannelCalls = 0;
    refreshCalls = 0;
    errors = [];

    window.__openworkReadDesktopVersionMetadataEval = () => ({
      minAppVersion: "0.1.0",
      latestAppVersion: nextVersion,
      publishedDesktopVersions: [nextVersion],
    });

    const bridge: Bridge = {
      getChannel: async () => ({
        channel,
        currentVersion: installedVersion,
        feedUrl: "https://github.com/different-ai/openwork/releases/latest/download",
        managed,
        stagedVersion,
        deferredInstall,
        policyReadError,
        policySource: managed ? policySource : null,
      }),
      setChannel: async (channel) => {
        setChannelCalls += 1;
        return {
          channel: managed ? "stable" : channel,
          currentVersion: installedVersion,
          feedUrl: "https://github.com/different-ai/openwork/releases/latest/download",
          managed,
          policyReadError: channelWriteError,
        };
      },
      check: async (_channel, targetVersion, options) => {
        checks += 1;
        if (managed) {
          return {
            available: false,
            managed: true,
            policySource,
            reason: "managed",
            currentVersion: installedVersion,
            stagedVersion: options?.preserveStaged ? null : undefined,
          };
        }
        return {
          available: true,
          channel: "stable",
          currentVersion: installedVersion,
          latestVersion: targetVersion ?? nextVersion,
          ...(options?.preserveStaged ? { stagedVersion: nextVersion } : {}),
        };
      },
      download: async () => {
        downloads += 1;
        if (managed) return { ok: false, managed: true, policySource, reason: "managed" };
        return { ok: true };
      },
      installAndRestart: async () => {
        installs += 1;
        if (managed) return { ok: false, managed: true, policySource, reason: "managed" };
        return { ok: true };
      },
    };
    Reflect.set(window, "__OPENWORK_ELECTRON__", { updater: bridge });
    useUpdateCheckRequestStore.getState().clearUpdateCheckRequest();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    useUpdateCheckRequestStore.getState().clearUpdateCheckRequest();
    if (originalDev === undefined) delete process.env.DEV;
    else process.env.DEV = originalDev;
  });

  test("shows managed state before sign-in and offline, hides update actions, and blocks Den or menu overrides", async () => {
    managed = true;
    offline = true;
    allowedVersionsKnown = false;
    autoCheck = true;
    autoDownload = true;

    await act(async () => {
      root.render(createElement(Harness));
    });

    expect(host.querySelector('[data-testid="updates-current-version"]')?.textContent).toBe(`v${installedVersion}`);
    expect(host.querySelector('[data-testid="updates-managed"]')?.textContent).toContain("Updates are managed by your IT team");
    expect(updater.updateEnv?.policySource).toBe("device");
    expect(host.querySelector('[data-testid="updates-managed"]')?.textContent).toContain("via device policy");
    expect(host.querySelector('[data-testid="updates-latest-version"]')).toBeNull();
    expect(host.querySelector('[data-testid="updates-actions"]')).toBeNull();
    expect(button("Check now")).toBeNull();
    expect(button("Download")).toBeNull();
    expect(button("Install & restart")).toBeNull();
    expect(host.querySelectorAll('[role="switch"]').length).toBe(0);

    // Den config updates and native menu requests cannot re-enable updates.
    allowedVersionsKnown = true;
    desktopConfig = { allowedDesktopVersions: [nextVersion], allowAlphaUpdates: true };
    await act(async () => {
      root.render(createElement(Harness));
    });
    await act(async () => {
      useUpdateCheckRequestStore.getState().requestUpdateCheck();
    });
    await act(async () => {
      await updater.checkForUpdates();
      await updater.downloadUpdate();
      await updater.installUpdateAndRestart();
      await updater.setReleaseChannel("alpha");
    });

    expect(checks).toBe(0);
    expect(downloads).toBe(0);
    expect(installs).toBe(0);
    expect(setChannelCalls).toBe(0);
    expect(refreshCalls).toBe(0);
    expect(errors).toEqual([]);
    expect(updater.updateEnv).toMatchObject({ supported: false, managed: true });
    expect(updater.updateStatus).toBeNull();
  });

  test("clears an already-downloaded update cleanly when managed policy is applied while offline", async () => {
    await act(async () => {
      root.render(createElement(Harness));
    });

    await act(async () => {
      button("Check now")?.click();
    });
    expect(updater.updateStatus).toMatchObject({ state: "ready", version: nextVersion });
    expect(button("Install & restart")?.disabled).toBe(false);

    // Policy is applied after the update was already downloaded, and the Mac is offline.
    managed = true;
    offline = true;
    refreshCalls = 0;

    await act(async () => {
      button("Install & restart")?.click();
    });

    expect(installs).toBe(0);
    expect(refreshCalls).toBe(0);
    expect(errors).toEqual([]);
    expect(updater.updateStatus).toBeNull();
    expect(updater.updateEnv).toMatchObject({ supported: false, managed: true });
    expect(host.querySelector('[data-testid="updates-managed"]')?.textContent).toContain("Updates are managed by your IT team");
    expect(button("Install & restart")).toBeNull();
    expect(button("Check now")).toBeNull();
  });

  test("clears an already-downloaded update cleanly when managed policy is applied and Check now is clicked", async () => {
    await act(async () => {
      root.render(createElement(Harness));
    });

    await act(async () => {
      button("Check now")?.click();
    });
    expect(updater.updateStatus).toMatchObject({ state: "ready", version: nextVersion });

    managed = true;
    offline = true;
    refreshCalls = 0;

    await act(async () => {
      button("Check now")?.click();
    });

    expect(refreshCalls).toBe(0);
    expect(errors).toEqual([]);
    expect(updater.updateStatus).toBeNull();
    expect(updater.updateEnv).toMatchObject({ supported: false, managed: true });
    expect(host.querySelector('[data-testid="updates-managed"]')?.textContent).toContain("Updates are managed by your IT team");
    expect(button("Install & restart")).toBeNull();
  });

  test("shows your OpenWork admin as the source of Den-managed updates", async () => {
    managed = true;
    policySource = "den";
    await act(async () => { root.render(createElement(Harness)); });
    expect(updater.updateEnv?.policySource).toBe("den");
    expect(host.querySelector('[data-testid="updates-managed"]')?.textContent).toContain("via your OpenWork admin");
  });

  test("a policy timeout hides the install action without claiming IT management, then restores readiness", async () => {
    await act(async () => { root.render(createElement(Harness)); });
    await act(async () => { button("Check now")?.click(); });
    expect(updater.updateStatus).toMatchObject({ state: "ready" });
    policyReadError = "timeout";
    stagedVersion = nextVersion;
    desktopConfig = { desktopUpdatePolicy: { mode: "in_app", organizationId: "org", memberId: "member" } };
    await act(async () => { root.render(createElement(Harness)); });
    expect(host.querySelector('[data-testid="updates-policy-read-error"]')?.textContent).toContain("Couldn’t verify this device’s update policy");
    expect(host.querySelector('[data-testid="updates-managed"]')).toBeNull();
    expect(button("Install & restart")).toBeNull();
    policyReadError = undefined;
    desktopConfig = {};
    await act(async () => { root.render(createElement(Harness)); });
    expect(updater.updateStatus).toMatchObject({ state: "ready", version: nextVersion });
    expect(button("Install & restart")).not.toBeNull();
    expect(downloads).toBe(1);
  });

  test("re-arms the throttled automatic check when policy verification recovers", async () => {
    autoCheck = true;
    autoDownload = false;
    await act(async () => { root.render(createElement(Harness)); });
    expect(checks).toBe(1);
    policyReadError = "timeout";
    desktopConfig = { desktopUpdatePolicy: { mode: "in_app", organizationId: "org", memberId: "member" } };
    await act(async () => { root.render(createElement(Harness)); });
    expect(updater.updateEnv?.policyReadError).toBe("timeout");
    expect(checks).toBe(1);
    policyReadError = undefined;
    desktopConfig = {};
    await act(async () => { root.render(createElement(Harness)); });
    expect(checks).toBe(2);
  });

  test("onboarding propagates Alpha-to-Stable policy timeout without checking or downloading", async () => {
    channel = "alpha";
    channelWriteError = "timeout";
    await expect(stageOnboardingUpdate({ allowAlphaUpdates: false })).rejects.toThrow("Couldn’t verify this device’s update policy.");
    expect(setChannelCalls).toBe(1);
    expect(checks).toBe(0);
    expect(downloads).toBe(0);
  });

  test("does not replay a policy failure, recovery, or apply deferral after renderer reload", () => {
    const events: Array<{ event: string; reason: unknown; phase: unknown; recovered: unknown; stage: unknown }> = [];
    const buildAnalytics = () => createUpdateAnalytics(() => window.localStorage, (event, props) => events.push({
      event, reason: props.failure_reason ?? props.reason, phase: props.phase, recovered: props.recovered, stage: props.stage,
    }), () => true);
    const policyReadIncident = { id: crypto.randomUUID(), reason: "timeout", phase: "startup", recovered: false };
    buildAnalytics().observePolicyRead({ policyReadIncident });
    buildAnalytics().observePolicyRead({ policyReadIncident });
    policyReadIncident.recovered = true;
    buildAnalytics().observePolicyRead({ policyReadIncident });
    buildAnalytics().observePolicyRead({ policyReadIncident });
    const deferral = { deferredInstall: "interrupted", deferredInstallAttemptId: crypto.randomUUID() };
    buildAnalytics().launched(installedVersion, deferral);
    buildAnalytics().launched(installedVersion, deferral);
    expect(events).toEqual([
      { event: "update_policy_read", reason: "timeout", phase: "startup", recovered: 0, stage: undefined },
      { event: "update_policy_read", reason: "timeout", phase: "startup", recovered: 1, stage: undefined },
      { event: "update_failed", reason: "policy_read_interrupted", phase: undefined, recovered: undefined, stage: "apply" },
    ]);
  });

  test("does not dispatch or replay a recovery across reload when storage writes fail", () => {
    const events: unknown[] = [];
    let failWrites = true;
    const storage = {
      getItem: (key: string) => window.localStorage.getItem(key),
      setItem: (key: string, value: string) => {
        if (failWrites) throw new Error("storage full");
        window.localStorage.setItem(key, value);
      },
      removeItem: (key: string) => window.localStorage.removeItem(key),
    };
    const incident = { id: crypto.randomUUID(), reason: "timeout", phase: "poll", recovered: false };
    createUpdateAnalytics(() => window.localStorage, (_event, props) => events.push(props.recovered), () => true)
      .observePolicyRead({ policyReadIncident: incident });
    const buildAnalytics = () => createUpdateAnalytics(() => storage, (_event, props) => events.push(props.recovered), () => true);
    const recovered = { policyReadIncident: { ...incident, recovered: true } };
    const analytics = buildAnalytics();
    analytics.observePolicyRead(recovered);
    analytics.observePolicyRead(recovered);
    buildAnalytics().observePolicyRead(recovered);
    expect(events).toEqual([0]);

    failWrites = false;
    analytics.observePolicyRead(recovered);
    buildAnalytics().observePolicyRead(recovered);
    expect(events).toEqual([0, 1]);

    const next = { ...incident, id: crypto.randomUUID() };
    const nextSnapshot = { policyReadIncident: next };
    failWrites = true;
    analytics.observePolicyRead(nextSnapshot);
    expect(events).toEqual([0, 1]);
    failWrites = false;
    analytics.observePolicyRead(nextSnapshot);
    expect(events).toEqual([0, 1, 0]);
  });

  test("does not dispatch a quit deferral until its deduplication marker is saved", () => {
    const events: string[] = [];
    let failWrites = true;
    const storage = {
      getItem: (key: string) => window.localStorage.getItem(key),
      setItem: (key: string, value: string) => {
        if (failWrites) throw new Error("storage full");
        window.localStorage.setItem(key, value);
      },
      removeItem: (key: string) => window.localStorage.removeItem(key),
    };
    const deferral = { deferredInstall: "timeout", deferredInstallAttemptId: crypto.randomUUID() };
    const launch = () => createUpdateAnalytics(() => storage, event => events.push(event), () => true).launched(installedVersion, deferral);
    launch();
    launch();
    expect(events).toEqual([]);
    failWrites = false;
    launch();
    launch();
    expect(events).toEqual(["update_failed"]);
  });

  test("does not send a recovery after the incident was suppressed or analytics were turned off", () => {
    const events: unknown[] = [];
    let enabled = false;
    const buildAnalytics = () => createUpdateAnalytics(() => window.localStorage, (_event, props) => events.push(props.recovered), () => enabled);
    const incident = { id: crypto.randomUUID(), reason: "timeout", phase: "poll", recovered: false };
    buildAnalytics().observePolicyRead({ policyReadIncident: incident });
    enabled = true;
    buildAnalytics().observePolicyRead({ policyReadIncident: { ...incident, recovered: true } });
    expect(events).toEqual([]);

    const nextIncident = { ...incident, id: crypto.randomUUID() };
    buildAnalytics().observePolicyRead({ policyReadIncident: nextIncident });
    enabled = false;
    buildAnalytics().cancelPolicyReadRecovery();
    enabled = true;
    buildAnalytics().observePolicyRead({ policyReadIncident: { ...nextIncident, recovered: true } });
    expect(events).toEqual([0]);
  });

  test("explains a quit-time timeout on the next launch without showing Ready", async () => {
    deferredInstall = "timeout";
    await act(async () => { root.render(createElement(Harness)); });
    expect(host.textContent).toContain("The update was not installed because OpenWork couldn’t verify the device policy.");
    expect(button("Install & restart")?.disabled).toBe(true);
    expect(button("Check now")?.disabled).toBe(false);
  });

  test("an unreadable policy gives IT guidance rather than promising a transient retry", async () => {
    policyReadError = "unreadable";
    await act(async () => { root.render(createElement(Harness)); });
    const notice = host.querySelector('[data-testid="updates-policy-read-error"]')?.textContent;
    expect(notice).toContain("Contact your IT administrator.");
    expect(notice).not.toContain("will try again");
    expect(host.querySelector('[data-testid="updates-managed"]')).toBeNull();
  });

  test("keeps unmanaged self-update flow intact when policy is off", async () => {
    managed = false;
    await act(async () => {
      root.render(createElement(Harness));
    });

    expect(host.querySelector('[data-testid="updates-managed"]')).toBeNull();
    expect(button("Check now")?.disabled).toBe(false);

    await act(async () => {
      button("Check now")?.click();
    });
    expect(checks).toBe(1);
    expect(downloads).toBe(1);
    expect(updater.updateStatus).toMatchObject({ state: "ready", version: nextVersion });

    await act(async () => {
      button("Install & restart")?.click();
    });
    expect(installs).toBe(1);
    expect(errors).toEqual([]);
  });
});
