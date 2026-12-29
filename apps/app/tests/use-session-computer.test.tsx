/** @jsxImportSource react */
import "./dom-preload";
import { afterAll, afterEach, beforeEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { LOCAL_SANDBOX_ID, LOCAL_SANDBOX_PROVIDER, THIS_COMPUTER_ID, type PickerComputer, type SessionComputerSelectResponse, type SessionComputerState } from "@openwork/types/computer-picker";
import { notifyManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import type { OpenworkServerClient } from "../src/app/lib/openwork-server";
import { t } from "../src/i18n";

const ownedDom = typeof window === "undefined";
if (ownedDom) GlobalRegistrator.register({ url: "https://web.example/" });
const { createRoot } = await import("react-dom/client");
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let featureEnabled = true;
const useDesktopFeature = mock((key: string) => key === "computers" && featureEnabled);
const markFeatureUsed = mock((_key: string) => {});
const toastError = mock((_message: string) => {});
mock.module("../src/react-app/domains/session/status/use-desktop-feature", () => ({ useDesktopFeature }));
const realDen = await import("../src/app/lib/den");
mock.module("../src/app/lib/den", () => ({ ...realDen, markFeatureUsed }));
mock.module("../src/components/ui/sonner", () => ({ toast: { error: toastError } }));

const { applyPendingSessionComputer, useSessionComputer } = await import("../src/react-app/domains/session/surface/composer/use-session-computer");
const { usePendingComputerStore } = await import("../src/react-app/domains/session/surface/composer/pending-computer-store");

type Input = Parameters<typeof useSessionComputer>[0];
type Target = ReturnType<typeof useSessionComputer>;
const workspaceId = "workspace";
const sessionId = "session";
const draftKey = "draft";
const studio: PickerComputer = {
  id: "studio-mac", name: "Studio Mac", kind: "desktop", provider: "openwork_desktop",
  host: null, platform: "darwin", online: true, lastActiveAt: null, lastInteractedAt: null,
  selectable: true, unavailableReason: null,
};
const localSandbox: PickerComputer = {
  ...studio, id: LOCAL_SANDBOX_ID, name: "Local sandbox", kind: "local_sandbox",
  provider: LOCAL_SANDBOX_PROVIDER, platform: null,
};
const enabledState: SessionComputerState = {
  status: "enabled", computers: [studio], selectedId: THIS_COMPUTER_ID, lockedReason: null,
};
const selectedState: SessionComputerSelectResponse = {
  ...enabledState, selected: true, selectedId: studio.id, message: "Computer selected.",
};
const rejectedState: SessionComputerSelectResponse = {
  ...enabledState, selected: false, message: "Studio Mac is unavailable.",
};
const busyMessage = "Wait for this chat to finish before changing where it runs.";
const sandboxLock = {
  sandboxMode: "tools",
  lockedCode: "local_sandbox",
  lockedReason: "Server sandbox lock.",
} satisfies Partial<SessionComputerState>;
const sandboxSettingsOff = {
  useSandbox: false, forceSandbox: false, effectiveUseSandbox: false, effectiveForceSandbox: false,
  managedUse: false, managedForce: false, pending: false, verification: "verified",
  allowHostExecution: true, effectiveAllowHostExecution: true, managed: false,
} satisfies Awaited<ReturnType<OpenworkServerClient["setSandboxSettings"]>>;

function fakeClient(state = enabledState) {
  return {
    baseUrl: "https://server.example/",
    getSessionComputers: mock<OpenworkServerClient["getSessionComputers"]>().mockResolvedValue(state),
    setSessionComputer: mock<OpenworkServerClient["setSessionComputer"]>().mockResolvedValue(selectedState),
    setSandboxSettings: mock<OpenworkServerClient["setSandboxSettings"]>().mockResolvedValue(sandboxSettingsOff),
  } satisfies NonNullable<Input["client"]>;
}

let queryClient: QueryClient;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  featureEnabled = true;
  useDesktopFeature.mockClear();
  markFeatureUsed.mockClear();
  toastError.mockClear();
  usePendingComputerStore.setState({ choices: {} });
  notifyManager.setScheduler(queueMicrotask);
  queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity }, mutations: { gcTime: Infinity } } });
  root = createRoot(document.createElement("div"));
});
afterEach(async () => {
  await act(async () => root.unmount());
  queryClient.clear();
});
afterAll(async () => {
  notifyManager.setScheduler((callback) => setTimeout(callback, 0));
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  if (ownedDom) await GlobalRegistrator.unregister();
});

async function mount(initial: Input) {
  let target: Target | undefined;
  const view = {
    async render(overrides: Partial<Input> = {}) {
      await act(async () => root.render(
        <QueryClientProvider client={queryClient}>
          <Harness {...initial} {...overrides} />
        </QueryClientProvider>,
      ));
    },
    get target() {
      if (!target) throw new Error("Computer targeting hook did not render.");
      return target;
    },
    async select(id: string) {
      await act(async () => view.target.select(id));
    },
  };
  function Harness(props: Input) {
    target = useSessionComputer(props);
    return null;
  }
  await view.render();
  return view;
}

function pendingChoice() {
  return usePendingComputerStore.getState().choices[draftKey];
}

function chooseForDraft(id = studio.id) {
  usePendingComputerStore.getState().choose(draftKey, id);
}

function applyDraft(client: ReturnType<typeof fakeClient>) {
  return applyPendingSessionComputer({ client, workspaceId, sessionId, draftKey });
}

test("hides the picker without requesting computers when the feature is off", async () => {
  featureEnabled = false;
  const client = fakeClient();
  const view = await mount({ client, workspaceId, sessionId });
  await act(async () => view.target.refresh());
  expect(view.target.visible).toBe(false);
  expect(useDesktopFeature).toHaveBeenCalledWith("computers");
  expect(client.getSessionComputers).not.toHaveBeenCalled();
});

test("hides the picker without requesting computers when the client or workspace is missing", async () => {
  const client = fakeClient();
  const view = await mount({ client, workspaceId, sessionId });
  expect(view.target.visible).toBe(true);
  client.getSessionComputers.mockClear();
  await view.render({ client: null });
  expect(view.target.visible).toBe(false);
  await act(async () => view.target.refresh());
  await view.render({ workspaceId: null });
  expect(view.target.visible).toBe(false);
  await act(async () => view.target.refresh());
  expect(client.getSessionComputers).not.toHaveBeenCalled();
});

test("hides the picker when the server says off", async () => {
  const client = fakeClient({ ...enabledState, status: "off" });
  const view = await mount({ client, workspaceId, sessionId });
  expect(client.getSessionComputers).toHaveBeenCalledWith(workspaceId, sessionId);
  expect(view.target.visible).toBe(false);
  expect(view.target.computers).toEqual([]);
});

test("shows the server list when enabled", async () => {
  const client = fakeClient();
  const view = await mount({ client, workspaceId, sessionId });
  expect(view.target.visible).toBe(true);
  expect(view.target.computers).toEqual([studio]);
  expect(view.target.selectedId).toBe(THIS_COMPUTER_ID);
  expect(view.target).toMatchObject({ sandboxMode: null, lockedCode: null, lockedReason: null });
});

test("sends a selection for the session and uses the server's resulting selection", async () => {
  const client = fakeClient();
  const view = await mount({ client, workspaceId, sessionId });
  await view.select(studio.id);
  expect(client.setSessionComputer).toHaveBeenCalledTimes(1);
  expect(client.setSessionComputer).toHaveBeenCalledWith(workspaceId, sessionId, studio.id);
  expect(view.target.selectedId).toBe(selectedState.selectedId);
  expect(markFeatureUsed).toHaveBeenCalledWith("computers");
  expect(toastError).not.toHaveBeenCalled();
});

test("uses the server-reported selection and shows its error when selection is rejected", async () => {
  const client = fakeClient({ ...enabledState, selectedId: null });
  client.setSessionComputer.mockResolvedValue(rejectedState);
  const view = await mount({ client, workspaceId, sessionId });
  expect(view.target.selectedId).toBeNull();
  await view.select(studio.id);
  expect(view.target.selectedId).toBe(rejectedState.selectedId);
  expect(toastError).toHaveBeenCalledWith(rejectedState.message);
  expect(markFeatureUsed).not.toHaveBeenCalled();
});

test("stores a draft choice without a request and choosing this computer clears it", async () => {
  const client = fakeClient();
  const view = await mount({ client, workspaceId, sessionId: null, draftKey });
  expect(client.getSessionComputers).toHaveBeenCalledWith(workspaceId, null);
  client.getSessionComputers.mockClear();
  await view.select(studio.id);
  expect(pendingChoice()).toBe(studio.id);
  expect(view.target.selectedId).toBe(studio.id);
  await view.select(THIS_COMPUTER_ID);
  expect(pendingChoice()).toBeUndefined();
  expect(view.target.selectedId).toBe(THIS_COMPUTER_ID);
  expect(client.getSessionComputers).not.toHaveBeenCalled();
  expect(client.setSessionComputer).not.toHaveBeenCalled();
});

test("keeps the draft's chosen computer when it disappears until the user changes it", async () => {
  const client = fakeClient();
  const view = await mount({ client, workspaceId, sessionId: null, draftKey });
  await view.select(studio.id);

  client.getSessionComputers.mockResolvedValueOnce({ ...enabledState, computers: [] });
  await act(async () => view.target.refresh());
  expect(view.target.computers).toEqual([]);
  expect(view.target.selectedId).toBe(studio.id);
  expect(pendingChoice()).toBe(studio.id);
  expect(client.setSessionComputer).not.toHaveBeenCalled();

  client.setSessionComputer.mockResolvedValueOnce(rejectedState);
  await expect(applyDraft(client)).rejects.toThrow(rejectedState.message);
  expect(client.setSessionComputer.mock.calls).toEqual([[workspaceId, sessionId, studio.id]]);
  expect(pendingChoice()).toBe(studio.id);

  await view.select(THIS_COMPUTER_ID);
  expect(view.target.selectedId).toBe(THIS_COMPUTER_ID);
  expect(pendingChoice()).toBeUndefined();
});

test("a pending command can stage a choice without unlocking computer changes", async () => {
  const client = fakeClient();
  client.setSessionComputer.mockResolvedValue({ ...selectedState, selectedId: THIS_COMPUTER_ID });
  const view = await mount({ client, workspaceId, sessionId, busy: true });
  const choice = { mode: "auto", duration: "chat", version: "fresh", afterApproval: "507ed9e6-31d2-475d-b615-468209e91bce" } as const;
  await view.select(studio.id);
  expect(client.setSessionComputer).not.toHaveBeenCalled();
  await act(async () => { expect(await view.target.stageAccess?.(studio.id, choice)).toBe(true); });
  expect(client.setSessionComputer).toHaveBeenCalledWith(workspaceId, sessionId, studio.id, choice);
  expect(view.target.selectedId).toBe(THIS_COMPUTER_ID);
  const stale = view.target.stageAccess;
  await view.render({ sessionId: "another" });
  expect(await stale?.(studio.id, choice)).toBe(false);
  expect(client.setSessionComputer).toHaveBeenCalledTimes(1);
});

test("a busy chat explains the lock and blocks selection", async () => {
  const client = fakeClient();
  const view = await mount({ client, workspaceId, sessionId, busy: true });
  expect(view.target).toMatchObject({ lockedCode: "busy", lockedReason: busyMessage });
  await view.select(studio.id);
  expect(client.setSessionComputer).not.toHaveBeenCalled();
});

test.each([
  { sandboxMode: "tools", lockedCode: "local_sandbox", lockedReason: t("composer.computer_picker_lock_sandbox_tools") },
  { sandboxMode: "only", lockedCode: "local_sandbox", lockedReason: t("composer.computer_picker_lock_sandbox_only") },
  { sandboxMode: "only", lockedCode: "local_sandbox_required", lockedReason: t("composer.computer_picker_lock_sandbox_required_detail") },
] satisfies Pick<SessionComputerState, "sandboxMode" | "lockedCode" | "lockedReason">[])(
  "passes through $sandboxMode mode, localizes $lockedCode ahead of busy, and blocks selection",
  async ({ sandboxMode, lockedCode, lockedReason }) => {
    const client = fakeClient({ ...enabledState, ...sandboxLock, sandboxMode, lockedCode });
    const view = await mount({ client, workspaceId, sessionId, busy: true });
    expect(view.target).toMatchObject({ sandboxMode, lockedCode, lockedReason });
    await view.render({ busy: false });
    await view.select(studio.id);
    expect(client.setSessionComputer).not.toHaveBeenCalled();
  },
);

test.each([
  { name: "tools mode", sandboxMode: "tools", lockedCode: "local_sandbox", computers: [studio, localSandbox], expected: THIS_COMPUTER_ID },
  { name: "sandbox-only mode", sandboxMode: "only", lockedCode: "local_sandbox", computers: [studio, localSandbox], expected: LOCAL_SANDBOX_ID },
  { name: "required sandbox mode", sandboxMode: "only", lockedCode: "local_sandbox_required", computers: [studio, localSandbox], expected: LOCAL_SANDBOX_ID },
  { name: "sandbox-only mode without a Local sandbox row", sandboxMode: "only", lockedCode: "local_sandbox", computers: [studio], expected: THIS_COMPUTER_ID },
] satisfies (Pick<SessionComputerState, "sandboxMode" | "lockedCode" | "computers"> & { name: string; expected: string })[])(
  "shows the effective target in $name instead of the stored draft choice",
  async ({ sandboxMode, lockedCode, computers, expected }) => {
    chooseForDraft();
    const client = fakeClient({ ...enabledState, ...sandboxLock, sandboxMode, lockedCode, computers, selectedId: null });
    const view = await mount({ client, workspaceId, sessionId: null, draftKey });
    expect(view.target.selectedId).toBe(expected);
    expect(pendingChoice()).toBe(studio.id);
  },
);

test("uses the server lock reason ahead of the busy reason and blocks selection", async () => {
  const reason = "This task already runs on Studio Mac.";
  const client = fakeClient({ ...enabledState, lockedReason: reason });
  const view = await mount({ client, workspaceId, sessionId, busy: true });
  expect(view.target).toMatchObject({ lockedCode: null, lockedReason: reason });
  await view.select(studio.id);
  expect(client.setSessionComputer).not.toHaveBeenCalled();
});

test("turns the sandbox off and refreshes the picker without selecting a computer", async () => {
  const client = fakeClient({ ...enabledState, ...sandboxLock });
  const settingsKey = ["openwork-server", client.baseUrl, workspaceId, "sandbox-settings"];
  const statusKey = ["openwork-server", client.baseUrl, workspaceId, "sandbox-status"];
  queryClient.setQueryData(settingsKey, { useSandbox: true });
  queryClient.setQueryData(statusKey, { mode: "use" });
  const view = await mount({ client, workspaceId, sessionId });
  client.getSessionComputers.mockResolvedValueOnce(enabledState);
  await act(async () => {
    expect(await view.target.turnOffSandbox()).toBe("off");
  });
  expect(client.setSandboxSettings.mock.calls).toEqual([[workspaceId, { useSandbox: false, forceSandbox: false }]]);
  expect(queryClient.getQueryState(settingsKey)?.isInvalidated).toBe(true);
  expect(queryClient.getQueryState(statusKey)?.isInvalidated).toBe(true);
  expect(client.getSessionComputers).toHaveBeenCalledTimes(2);
  expect(client.setSessionComputer).not.toHaveBeenCalled();
  expect(view.target.lockedCode).toBeNull();
});

test("reports pending when the refreshed picker list is still locked", async () => {
  const client = fakeClient({ ...enabledState, ...sandboxLock });
  const view = await mount({ client, workspaceId, sessionId });
  await act(async () => {
    expect(await view.target.turnOffSandbox()).toBe("pending");
  });
  expect(client.setSandboxSettings).toHaveBeenCalledTimes(1);
  expect(client.getSessionComputers).toHaveBeenCalledTimes(2);
  expect(client.setSessionComputer).not.toHaveBeenCalled();
});

test("reports required and refreshes the picker when the settings are managed", async () => {
  const client = fakeClient({ ...enabledState, ...sandboxLock });
  const view = await mount({ client, workspaceId, sessionId });
  client.setSandboxSettings.mockResolvedValueOnce({ ...sandboxSettingsOff, managedForce: true, effectiveForceSandbox: true });
  client.getSessionComputers.mockResolvedValueOnce({ ...enabledState, ...sandboxLock, lockedCode: "local_sandbox_required" });
  await act(async () => {
    expect(await view.target.turnOffSandbox()).toBe("required");
  });
  expect(client.setSandboxSettings).toHaveBeenCalledTimes(1);
  expect(client.setSessionComputer).not.toHaveBeenCalled();
  expect(view.target.lockedCode).toBe("local_sandbox_required");
});

test("reports busy without writing sandbox settings or refreshing the picker", async () => {
  const client = fakeClient({ ...enabledState, ...sandboxLock });
  const view = await mount({ client, workspaceId, sessionId, busy: true });
  expect(await view.target.turnOffSandbox()).toBe("busy");
  expect(client.setSandboxSettings).not.toHaveBeenCalled();
  expect(client.getSessionComputers).toHaveBeenCalledTimes(1);
  expect(client.setSessionComputer).not.toHaveBeenCalled();
});

test("turns the sandbox off, invalidates its queries, and selects the session computer from the unlocked list", async () => {
  const client = fakeClient({ ...enabledState, ...sandboxLock });
  const settingsKey = ["openwork-server", client.baseUrl, workspaceId, "sandbox-settings"];
  const statusKey = ["openwork-server", client.baseUrl, workspaceId, "sandbox-status"];
  queryClient.setQueryData(settingsKey, { useSandbox: true });
  queryClient.setQueryData(statusKey, { mode: "use" });
  client.setSandboxSettings.mockImplementationOnce(async () => {
    client.getSessionComputers.mockImplementationOnce(async () => {
      expect(queryClient.getQueryState(settingsKey)?.isInvalidated).toBe(true);
      expect(queryClient.getQueryState(statusKey)?.isInvalidated).toBe(true);
      return enabledState;
    });
    return sandboxSettingsOff;
  });
  const view = await mount({ client, workspaceId, sessionId });
  expect(view.target.lockedCode).toBe("local_sandbox");
  await act(async () => {
    expect(await view.target.switchFromSandbox(studio.id)).toBe("switched");
  });
  expect(client.setSandboxSettings.mock.calls).toEqual([[workspaceId, { useSandbox: false, forceSandbox: false }]]);
  expect(client.getSessionComputers).toHaveBeenCalledTimes(2);
  expect(client.setSessionComputer.mock.calls).toEqual([[workspaceId, sessionId, studio.id]]);
  expect(view.target.selectedId).toBe(studio.id);
});

test("turns Force Sandbox off and selects This computer from the unlocked list", async () => {
  const client = fakeClient({ ...enabledState, ...sandboxLock, sandboxMode: "only", computers: [studio, localSandbox], selectedId: LOCAL_SANDBOX_ID });
  client.setSessionComputer.mockResolvedValueOnce({ ...selectedState, selectedId: THIS_COMPUTER_ID });
  const view = await mount({ client, workspaceId, sessionId });
  expect(view.target.selectedId).toBe(LOCAL_SANDBOX_ID);
  client.getSessionComputers.mockResolvedValueOnce(enabledState);
  await act(async () => {
    expect(await view.target.switchFromSandbox(THIS_COMPUTER_ID)).toBe("switched");
  });
  expect(client.setSandboxSettings.mock.calls).toEqual([[workspaceId, { useSandbox: false, forceSandbox: false }]]);
  expect(client.setSessionComputer.mock.calls).toEqual([[workspaceId, sessionId, THIS_COMPUTER_ID]]);
  expect(view.target.selectedId).toBe(THIS_COMPUTER_ID);
});

test("turns the sandbox off and stores a draft choice from the unlocked list", async () => {
  const client = fakeClient({ ...enabledState, ...sandboxLock, sandboxMode: "only", computers: [studio, localSandbox] });
  const view = await mount({ client, workspaceId, sessionId: null, draftKey });
  expect(view.target.selectedId).toBe(LOCAL_SANDBOX_ID);
  client.getSessionComputers.mockResolvedValueOnce(enabledState);
  await act(async () => {
    expect(await view.target.switchFromSandbox(studio.id)).toBe("switched");
  });
  expect(client.setSandboxSettings.mock.calls).toEqual([[workspaceId, { useSandbox: false, forceSandbox: false }]]);
  expect(client.setSessionComputer).not.toHaveBeenCalled();
  expect(pendingChoice()).toBe(studio.id);
  expect(view.target.selectedId).toBe(studio.id);
});

test.each([{ pending: true }, { effectiveUseSandbox: true }, { effectiveForceSandbox: true }])(
  "reports the sandbox switch as pending when the settings write has not taken effect (%o)",
  async (stillOn) => {
    const client = fakeClient({ ...enabledState, ...sandboxLock });
    const view = await mount({ client, workspaceId, sessionId });
    client.setSandboxSettings.mockResolvedValueOnce({ ...sandboxSettingsOff, ...stillOn });
    client.getSessionComputers.mockResolvedValueOnce(enabledState);
    await act(async () => {
      expect(await view.target.switchFromSandbox(studio.id)).toBe("pending");
    });
    expect(client.setSandboxSettings).toHaveBeenCalledTimes(1);
    expect(client.getSessionComputers).toHaveBeenCalledTimes(1);
    expect(client.setSessionComputer).not.toHaveBeenCalled();
  },
);

test("reports the sandbox switch as pending without selecting if the fresh list is still locked", async () => {
  const client = fakeClient({ ...enabledState, ...sandboxLock });
  const view = await mount({ client, workspaceId, sessionId });
  await act(async () => {
    expect(await view.target.switchFromSandbox(studio.id)).toBe("pending");
  });
  expect(client.setSandboxSettings).toHaveBeenCalledTimes(1);
  expect(client.getSessionComputers).toHaveBeenCalledTimes(2);
  expect(client.setSessionComputer).not.toHaveBeenCalled();
});

test("reports the sandbox switch as pending if reading the fresh list fails", async () => {
  const client = fakeClient({ ...enabledState, ...sandboxLock });
  const view = await mount({ client, workspaceId, sessionId });
  client.getSessionComputers.mockRejectedValueOnce(new Error("Computer list unavailable."));
  await act(async () => {
    expect(await view.target.switchFromSandbox(studio.id)).toBe("pending");
  });
  expect(client.setSandboxSettings).toHaveBeenCalledTimes(1);
  expect(client.getSessionComputers).toHaveBeenCalledTimes(2);
  expect(client.setSessionComputer).not.toHaveBeenCalled();
});

test.each([{ status: "off" }, { status: "unavailable" }] satisfies Pick<SessionComputerState, "status">[])(
  "reports the sandbox switch as pending if the fresh list answers $status",
  async ({ status }) => {
    const client = fakeClient({ ...enabledState, ...sandboxLock });
    const view = await mount({ client, workspaceId, sessionId });
    client.getSessionComputers.mockResolvedValueOnce({ ...enabledState, status });
    await act(async () => {
      expect(await view.target.switchFromSandbox(studio.id)).toBe("pending");
    });
    expect(client.setSandboxSettings).toHaveBeenCalledTimes(1);
    expect(client.getSessionComputers).toHaveBeenCalledTimes(2);
    expect(client.setSessionComputer).not.toHaveBeenCalled();
  },
);

test("reports the sandbox switch as pending if reading the list is disabled", async () => {
  const client = fakeClient();
  const view = await mount({ client, workspaceId, sessionId, enabled: false });
  expect(await view.target.switchFromSandbox(studio.id)).toBe("pending");
  expect(client.setSandboxSettings).toHaveBeenCalledTimes(1);
  expect(client.getSessionComputers).not.toHaveBeenCalled();
  expect(client.setSessionComputer).not.toHaveBeenCalled();
});

test("does not write sandbox settings for a busy chat", async () => {
  const client = fakeClient({ ...enabledState, ...sandboxLock });
  const view = await mount({ client, workspaceId, sessionId, busy: true });
  expect(view.target.lockedCode).toBe("local_sandbox");
  expect(await view.target.switchFromSandbox(studio.id)).toBe("busy");
  expect(client.setSandboxSettings).not.toHaveBeenCalled();
  expect(client.getSessionComputers).toHaveBeenCalledTimes(1);
  expect(client.setSessionComputer).not.toHaveBeenCalled();
});

test.each([{ managedUse: true }, { managedForce: true }])("reports a required sandbox when the settings write answers managed (%o)", async (managed) => {
  const client = fakeClient({ ...enabledState, ...sandboxLock });
  const view = await mount({ client, workspaceId, sessionId });
  client.getSessionComputers.mockResolvedValueOnce(enabledState);
  client.setSandboxSettings.mockResolvedValueOnce({ ...sandboxSettingsOff, pending: true, effectiveUseSandbox: true, ...managed });
  await act(async () => {
    expect(await view.target.switchFromSandbox(studio.id)).toBe("required");
  });
  expect(client.setSandboxSettings).toHaveBeenCalledTimes(1);
  expect(client.setSessionComputer).not.toHaveBeenCalled();
});

test("reports sandbox off without selecting if the computer is gone from the unlocked list", async () => {
  const client = fakeClient({ ...enabledState, ...sandboxLock });
  const view = await mount({ client, workspaceId, sessionId });
  client.getSessionComputers.mockResolvedValueOnce({ ...enabledState, computers: [] });
  await act(async () => {
    expect(await view.target.switchFromSandbox(studio.id)).toBe("off");
  });
  expect(client.setSandboxSettings).toHaveBeenCalledTimes(1);
  expect(client.setSessionComputer).not.toHaveBeenCalled();
});

test("reports sandbox off if the server refuses the selection from an unlocked list", async () => {
  const client = fakeClient({ ...enabledState, ...sandboxLock });
  const view = await mount({ client, workspaceId, sessionId });
  client.getSessionComputers.mockResolvedValueOnce(enabledState);
  client.setSessionComputer.mockResolvedValueOnce(rejectedState);
  await act(async () => {
    expect(await view.target.switchFromSandbox(studio.id)).toBe("off");
  });
  expect(client.setSandboxSettings).toHaveBeenCalledTimes(1);
  expect(client.setSessionComputer.mock.calls).toEqual([[workspaceId, sessionId, studio.id]]);
  expect(toastError.mock.calls).toEqual([[rejectedState.message]]);
});

test("rejects a failed sandbox settings write without refreshing or selecting", async () => {
  const client = fakeClient({ ...enabledState, ...sandboxLock });
  client.setSandboxSettings.mockRejectedValueOnce(new Error("Sandbox settings could not be saved."));
  const view = await mount({ client, workspaceId, sessionId });
  await act(async () => {
    await expect(view.target.switchFromSandbox(studio.id)).rejects.toThrow("Sandbox settings could not be saved.");
  });
  expect(client.setSandboxSettings).toHaveBeenCalledTimes(1);
  expect(client.getSessionComputers).toHaveBeenCalledTimes(1);
  expect(client.setSessionComputer).not.toHaveBeenCalled();
});

test.each([{ client: null }, { workspaceId: null }])("rejects a sandbox switch without a server workspace (%o)", async (missing) => {
  const client = fakeClient();
  const view = await mount({ client, workspaceId, sessionId, ...missing });
  await expect(view.target.switchFromSandbox(studio.id)).rejects.toThrow();
  expect(client.setSandboxSettings).not.toHaveBeenCalled();
  expect(client.setSessionComputer).not.toHaveBeenCalled();
});

test("refreshes the list and selects a computer that just became available", async () => {
  const client = fakeClient({ ...enabledState, computers: [{ ...studio, selectable: false }] });
  const view = await mount({ client, workspaceId, sessionId });
  client.getSessionComputers.mockResolvedValueOnce(enabledState);
  await act(async () => {
    expect(await view.target.refreshAndSelect(studio.id)).toBe(true);
  });
  expect(client.setSessionComputer.mock.calls).toEqual([[workspaceId, sessionId, studio.id]]);
  expect(view.target.selectedId).toBe(studio.id);
});

test.each([
  { name: "not selectable", state: { ...enabledState, computers: [{ ...studio, selectable: false }] } },
  { name: "missing", state: { ...enabledState, computers: [] } },
  { name: "not enabled", state: { ...enabledState, status: "unavailable" } },
  { name: "locked", state: { ...enabledState, ...sandboxLock } },
] satisfies { name: string; state: SessionComputerState }[])("does not select when the fresh list is $name", async ({ state }) => {
  const client = fakeClient();
  const view = await mount({ client, workspaceId, sessionId });
  client.getSessionComputers.mockResolvedValueOnce(state);
  await act(async () => {
    expect(await view.target.refreshAndSelect(studio.id)).toBe(false);
  });
  expect(client.getSessionComputers).toHaveBeenCalledTimes(2);
  expect(client.setSessionComputer).not.toHaveBeenCalled();
});

test("does not select from the cached list if the fresh read fails", async () => {
  const client = fakeClient();
  const view = await mount({ client, workspaceId, sessionId });
  client.getSessionComputers.mockRejectedValueOnce(new Error("Computer list unavailable."));
  await act(async () => {
    expect(await view.target.refreshAndSelect(studio.id)).toBe(false);
  });
  expect(client.setSessionComputer).not.toHaveBeenCalled();
});

test("does not refresh or select when reading is disabled", async () => {
  const client = fakeClient();
  const view = await mount({ client, workspaceId, sessionId, enabled: false });
  expect(await view.target.refreshAndSelect(studio.id)).toBe(false);
  expect(client.getSessionComputers).not.toHaveBeenCalled();
  expect(client.setSessionComputer).not.toHaveBeenCalled();
});

test("does not select for a busy chat even if the fresh list is unlocked", async () => {
  const client = fakeClient();
  const view = await mount({ client, workspaceId, sessionId, busy: true });
  await act(async () => {
    expect(await view.target.refreshAndSelect(studio.id)).toBe(false);
  });
  expect(client.getSessionComputers).toHaveBeenCalledTimes(2);
  expect(client.setSessionComputer).not.toHaveBeenCalled();
});

test("refreshing and selecting This computer clears the draft choice even when This computer has no row", async () => {
  chooseForDraft();
  const client = fakeClient();
  const view = await mount({ client, workspaceId, sessionId: null, draftKey });
  await act(async () => {
    expect(await view.target.refreshAndSelect(THIS_COMPUTER_ID)).toBe(true);
  });
  expect(pendingChoice()).toBeUndefined();
  expect(view.target.selectedId).toBe(THIS_COMPUTER_ID);
  expect(client.setSessionComputer).not.toHaveBeenCalled();
});

test.each([{ throws: false }, { throws: true }])("returns false and shows one error on a rejected selection (throws: $throws)", async ({ throws }) => {
  const client = fakeClient();
  const view = await mount({ client, workspaceId, sessionId });
  if (throws) client.setSessionComputer.mockRejectedValueOnce(new Error(rejectedState.message));
  else client.setSessionComputer.mockResolvedValueOnce(rejectedState);
  await act(async () => {
    expect(await view.target.refreshAndSelect(studio.id)).toBe(false);
  });
  expect(client.setSessionComputer).toHaveBeenCalledTimes(1);
  expect(toastError.mock.calls).toEqual([[rejectedState.message]]);
  expect(markFeatureUsed).not.toHaveBeenCalled();
});

test("refreshes after a busy turn without hiding the old list while the read is pending", async () => {
  const client = fakeClient();
  const view = await mount({ client, workspaceId, sessionId });
  await view.render({ busy: true });
  expect(client.getSessionComputers).toHaveBeenCalledTimes(1);
  const next = Promise.withResolvers<SessionComputerState>();
  client.getSessionComputers.mockReturnValueOnce(next.promise);
  await view.render({ busy: false });
  expect(client.getSessionComputers).toHaveBeenCalledTimes(2);
  expect(view.target.visible).toBe(true);
  expect(view.target.computers).toEqual([studio]);
  expect(view.target.loading).toBe(false);
  await act(async () => next.resolve({ ...enabledState, selectedId: studio.id }));
  expect(view.target.selectedId).toBe(studio.id);
  expect(view.target.lockedReason).toBeNull();
});

test("caches a selection on its original turn and refreshes an in-flight read for the newer turn", async () => {
  const client = fakeClient();
  const view = await mount({ client, workspaceId, sessionId });
  const selection = Promise.withResolvers<SessionComputerSelectResponse>();
  client.setSessionComputer.mockReturnValueOnce(selection.promise);
  await view.select(studio.id);
  expect(view.target.pending).toBe(true);
  await view.select(THIS_COMPUTER_ID);
  expect(client.setSessionComputer).toHaveBeenCalledTimes(1);
  await view.render({ busy: true });
  const read = Promise.withResolvers<SessionComputerState>();
  client.getSessionComputers.mockReturnValueOnce(read.promise);
  await view.render({ busy: false });
  expect(client.getSessionComputers).toHaveBeenCalledTimes(2);
  const refreshed = { ...enabledState, selectedId: studio.id };
  client.getSessionComputers.mockResolvedValueOnce(refreshed);
  await act(async () => selection.resolve(selectedState));
  expect(client.getSessionComputers).toHaveBeenCalledTimes(3);
  expect(queryClient.getQueryData(["session-computer", client.baseUrl, workspaceId, sessionId, 0])).toEqual(selectedState);
  expect(queryClient.getQueryData(["session-computer", client.baseUrl, workspaceId, sessionId, 1])).toEqual(refreshed);
  await act(async () => read.resolve(enabledState));
  expect(view.target.selectedId).toBe(studio.id);
  expect(view.target.pending).toBe(false);
});

test("caches a late selection under the original session without overwriting the current session", async () => {
  const client = fakeClient();
  const view = await mount({ client, workspaceId, sessionId });
  const selection = Promise.withResolvers<SessionComputerSelectResponse>();
  client.setSessionComputer.mockReturnValueOnce(selection.promise);
  await view.select(studio.id);
  await view.render({ sessionId: "another-session" });
  expect(view.target.selectedId).toBe(THIS_COMPUTER_ID);
  await act(async () => selection.resolve(selectedState));
  expect(queryClient.getQueryData(["session-computer", client.baseUrl, workspaceId, sessionId, 0])).toEqual(selectedState);
  expect(queryClient.getQueryData(["session-computer", client.baseUrl, workspaceId, "another-session", 0])).toEqual(enabledState);
  expect(view.target.selectedId).toBe(THIS_COMPUTER_ID);
});

test.each([
  { original: { sessionId }, next: { sessionId: "another-session" } },
  { original: { sessionId: null, draftKey }, next: { draftKey: "another-draft" } },
])("does not select if the chat changes while the fresh list is loading (%o)", async ({ original, next }) => {
  const client = fakeClient();
  const view = await mount({ client, workspaceId, ...original });
  const list = Promise.withResolvers<SessionComputerState>();
  client.getSessionComputers.mockReturnValueOnce(list.promise);
  const outcome = Promise.withResolvers<boolean>();
  await act(async () => outcome.resolve(view.target.refreshAndSelect(studio.id)));
  await view.render(next);
  await act(async () => list.resolve(enabledState));
  expect(await outcome.promise).toBe(false);
  expect(client.setSessionComputer).not.toHaveBeenCalled();
  expect(usePendingComputerStore.getState().choices).toEqual({});
});

test("refetches the current query and shows the error if a selection request throws", async () => {
  const client = fakeClient();
  const view = await mount({ client, workspaceId, sessionId, busy: true });
  await view.render({ busy: false });
  client.setSessionComputer.mockRejectedValueOnce(new Error("Computer connection closed."));
  await view.select(studio.id);
  expect(client.getSessionComputers).toHaveBeenCalledTimes(3);
  expect(toastError).toHaveBeenCalledWith("Computer connection closed.");
  expect(view.target.selectedId).toBe(THIS_COMPUTER_ID);
});

test("does not show a previous target's answers while loading a different session", async () => {
  const client = fakeClient();
  const view = await mount({ client, workspaceId, sessionId });
  const next = Promise.withResolvers<SessionComputerState>();
  client.getSessionComputers.mockReturnValueOnce(next.promise);
  await view.render({ sessionId: "another-session" });
  expect(view.target.visible).toBe(false);
  expect(view.target.selectedId).toBeNull();
  await act(async () => next.resolve(enabledState));
  expect(view.target.visible).toBe(true);
});

test("applies the pending choice once a session exists and clears it on success", async () => {
  const client = fakeClient();
  chooseForDraft();
  await applyDraft(client);
  expect(client.setSessionComputer).toHaveBeenCalledWith(workspaceId, sessionId, studio.id);
  expect(pendingChoice()).toBeUndefined();
  expect(markFeatureUsed).toHaveBeenCalledWith("computers");
});

test("a refused pending choice throws with the server message and keeps the choice", async () => {
  const client = fakeClient();
  client.setSessionComputer.mockResolvedValue(rejectedState);
  chooseForDraft();
  await expect(applyDraft(client)).rejects.toThrow(rejectedState.message);
  expect(pendingChoice()).toBe(studio.id);
  expect(markFeatureUsed).not.toHaveBeenCalled();
});

test("a failed pending choice request throws and keeps the choice", async () => {
  const client = fakeClient();
  client.setSessionComputer.mockRejectedValueOnce(new Error("Computer connection closed."));
  chooseForDraft();
  await expect(applyDraft(client)).rejects.toThrow("Computer connection closed.");
  expect(pendingChoice()).toBe(studio.id);
  expect(markFeatureUsed).not.toHaveBeenCalled();
});

test("does not request a selection with no pending choice or with this computer chosen", async () => {
  const client = fakeClient();
  await applyDraft(client);
  chooseForDraft(THIS_COMPUTER_ID);
  await applyDraft(client);
  expect(client.setSessionComputer).not.toHaveBeenCalled();
  expect(markFeatureUsed).not.toHaveBeenCalled();
});

test("keeps showing where a bound chat runs, locked, when the computers can no longer be checked", async () => {
  const client = fakeClient({ ...enabledState, selectedId: studio.id });
  const view = await mount({ client, workspaceId, sessionId });
  await view.render({ busy: true });
  client.getSessionComputers.mockResolvedValueOnce({ status: "unavailable", computers: [], selectedId: null, lockedReason: null });
  await view.render({ busy: false });
  expect(client.getSessionComputers).toHaveBeenCalledTimes(2);
  expect(view.target.visible).toBe(true);
  expect(view.target.selectedId).toBe(studio.id);
  expect(view.target).toMatchObject({
    lockedCode: "unverified",
    lockedReason: "OpenWork couldn't check your computers. This chat still runs on Studio Mac.",
  });
  await view.select(THIS_COMPUTER_ID);
  expect(client.setSessionComputer).not.toHaveBeenCalled();
});

test("an unverified list takes precedence over a previous server lock and a busy turn", async () => {
  const client = fakeClient({ ...enabledState, ...sandboxLock, selectedId: studio.id });
  const view = await mount({ client, workspaceId, sessionId, busy: true });
  expect(view.target.lockedCode).toBe("local_sandbox");
  client.getSessionComputers.mockResolvedValueOnce({ status: "unavailable", computers: [], selectedId: null, lockedReason: null });
  await act(async () => view.target.refresh());
  expect(view.target).toMatchObject({
    lockedCode: "unverified",
    lockedReason: "OpenWork couldn't check your computers. This chat still runs on Studio Mac.",
  });
});

test("stays hidden when the computers were never confirmed for this chat", async () => {
  const client = fakeClient({ status: "unavailable", computers: [], selectedId: null, lockedReason: null });
  const view = await mount({ client, workspaceId, sessionId });
  expect(view.target.visible).toBe(false);
  expect(view.target.lockedReason).toBeNull();
});
