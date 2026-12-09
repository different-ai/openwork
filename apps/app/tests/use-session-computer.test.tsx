/** @jsxImportSource react */
import { afterAll, afterEach, beforeEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { THIS_COMPUTER_ID, type PickerComputer, type SessionComputerSelectResponse, type SessionComputerState } from "@openwork/types/computer-picker";
import { notifyManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { OpenworkServerClient } from "../src/app/lib/openwork-server";
import { t } from "../src/i18n";

const ownedDom = typeof window === "undefined";
if (ownedDom) GlobalRegistrator.register({ url: "https://web.example/" });
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let featureEnabled = true;
const useDesktopFeature = mock((key: string) => key === "computers" && featureEnabled);
const markFeatureUsed = mock((_key: string) => {});
const toastError = mock((_message: string) => {});
mock.module("../src/react-app/domains/session/status/use-desktop-feature", () => ({ useDesktopFeature }));
mock.module("../src/app/lib/den", () => ({ markFeatureUsed }));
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
  lockedCode: "local_sandbox",
  lockedReason: "Server sandbox lock.",
} satisfies Partial<SessionComputerState>;

function fakeClient(state = enabledState) {
  return {
    baseUrl: "https://server.example/",
    getSessionComputers: mock<OpenworkServerClient["getSessionComputers"]>().mockResolvedValue(state),
    setSessionComputer: mock<OpenworkServerClient["setSessionComputer"]>().mockResolvedValue(selectedState),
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
  expect(view.target).toMatchObject({ lockedCode: null, lockedReason: null });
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

test("a busy chat explains the lock and blocks selection", async () => {
  const client = fakeClient();
  const view = await mount({ client, workspaceId, sessionId, busy: true });
  expect(view.target).toMatchObject({ lockedCode: "busy", lockedReason: busyMessage });
  await view.select(studio.id);
  expect(client.setSessionComputer).not.toHaveBeenCalled();
});

test("localizes a sandbox lock ahead of the busy reason and blocks selection", async () => {
  const client = fakeClient({ ...enabledState, ...sandboxLock });
  const view = await mount({ client, workspaceId, sessionId, busy: true });
  expect(view.target).toMatchObject({
    lockedCode: "local_sandbox",
    lockedReason: t("composer.computer_picker_locked_sandbox"),
  });
  await view.select(studio.id);
  expect(client.setSessionComputer).not.toHaveBeenCalled();
});

test("uses the server lock reason ahead of the busy reason and blocks selection", async () => {
  const reason = "This task already runs on Studio Mac.";
  const client = fakeClient({ ...enabledState, lockedReason: reason });
  const view = await mount({ client, workspaceId, sessionId, busy: true });
  expect(view.target).toMatchObject({ lockedCode: null, lockedReason: reason });
  await view.select(studio.id);
  expect(client.setSessionComputer).not.toHaveBeenCalled();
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

test("writes the selection to the post-turn key and ignores its older in-flight read", async () => {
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
  await act(async () => selection.resolve(selectedState));
  expect(view.target.selectedId).toBe(studio.id);
  await act(async () => read.resolve(enabledState));
  expect(view.target.selectedId).toBe(studio.id);
  expect(view.target.pending).toBe(false);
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
