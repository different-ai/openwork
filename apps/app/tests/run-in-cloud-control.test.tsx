import { afterAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const ownsDom = !GlobalRegistrator.isRegistered;
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  if (ownsDom) await GlobalRegistrator.unregister();
});
const { act, useState } = await import("react");
const { createRoot } = await import("react-dom/client");
const { CloudRunControl, CloudRunComputerPicker } = await import("../src/react-app/domains/session/chat/cloud-run-control");
const { newChatComputer, rememberCloudComputer, resolveNewChatComputer } = await import("../src/react-app/domains/session/chat/cloud-computer-preference");
import type { CloudRunComputerChoice } from "../src/react-app/domains/session/chat/cloud-run-control";

const tower = { id: "tower", label: "Tower", online: true, folder: "/shared" };
const laptop = { id: "laptop", label: "Laptop", online: false, folder: "/shared" };

const cloud = { ...tower, kind: "cloud_sandbox" as const, id: `sandbox_${"b".repeat(64)}`, label: "My workspace", startsWhenNeeded: true };

test("new chats use only a confirmed preference or the managed sandbox, even with a member workspace", async () => {
  const vm = { ...cloud, id: `${cloud.id}_rdv_${"x".repeat(26)}` };
  const managed = { ...cloud, id: "managed" };
  const scope = "cloud:member:org";
  const cache = new QueryClient();
  try {
    const extension = { ...cloud, id: cloud.id + "_ext" };
    expect(newChatComputer([extension], scope)).toBeUndefined();
    expect(newChatComputer([extension, cloud], scope)).toBeUndefined();
    expect(newChatComputer([tower, vm], scope)).toBeUndefined();
    expect(newChatComputer([tower, vm, cloud, managed], scope)).toBe(managed);
    expect(newChatComputer([cloud], scope)).toBeUndefined();
    expect(newChatComputer([{ ...cloud, startsWhenNeeded: false }], scope)).toBeUndefined();
    let reads = 0;
    const client = { async listCloudChatComputers() {
      reads++;
      return { computers: [tower, vm, cloud, extension] };
    } };
    expect(await resolveNewChatComputer(cache, client, "org", scope)).toBeUndefined();
    expect(reads).toBe(0);
    rememberCloudComputer(scope, tower.id);
    expect((await resolveNewChatComputer(cache, client, "org", scope))?.id).toBe(tower.id);
    expect(newChatComputer([tower, cloud], "cloud:other:org")).toBeUndefined();
    expect(newChatComputer([tower, cloud], "cloud:member:other")).toBeUndefined();
    expect(newChatComputer([{ ...tower, online: false }, cloud], scope)).toBeUndefined();
    expect(newChatComputer([vm, cloud], scope)).toBeUndefined();
    expect(newChatComputer([tower, cloud], scope)).toBe(tower);
    rememberCloudComputer(scope, cloud.id);
    expect(newChatComputer([extension, cloud], scope)).toBe(cloud);
    expect(newChatComputer([tower, cloud, managed], scope)).toBe(cloud);
    expect((await resolveNewChatComputer(cache, client, "org", scope))?.id).toBe(cloud.id);
    expect(reads).toBe(2);
    rememberCloudComputer(scope, extension.id);
    expect(newChatComputer([extension, cloud, managed], scope)).toBe(extension);
    expect((await resolveNewChatComputer(cache, client, "org", scope))?.id).toBe(extension.id);
    expect(reads).toBe(3);
    rememberCloudComputer(scope, null);
    expect(newChatComputer([tower, cloud], scope)).toBeUndefined();
    expect(await resolveNewChatComputer(cache, client, "org", scope)).toBeUndefined();
    expect(reads).toBe(3);
  } finally {
    rememberCloudComputer(scope, null);
    cache.clear();
  }
});

async function mount(withWorkspace = false) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const cache = new QueryClient();
  const listed: string[] = [];
  const choices: (CloudRunComputerChoice | null)[] = [];
  let reachable = true;
  const client = { async listMemberSessions() {
    const base = { registered: true, supportsAccess: true, chosen: true, online: true, lastSeenAt: null, sessionsUpdatedAt: null,
      access: "created", effectiveAccess: "created", platform: "darwin" } as const;
    return { ceiling: "all" as const, optIn: true, sessions: [], computers: [
      { ...base, label: "Runner Mac", computerId: "rnr_mac" },
      { ...base, label: "Unavailable Mac", computerId: "rnr_off", effectiveAccess: "off" as const },
      { ...base, label: "Sleeping Mac", computerId: "rnr_sleep", online: false },
      { ...base, label: "Older Mac", computerId: "rnr_older", registered: false },
    ] };
  }, async listCloudChatComputers(org: string) {
    listed.push(org);
    if (!reachable) throw new Error("Directory unavailable");
    return { computers: withWorkspace ? [tower, laptop, cloud] : [tower, laptop] };
  } };
  function Controls({ available, computers, busy }: { available: boolean; computers: boolean; busy: boolean }) {
    const [cloud, setCloud] = useState(false);
    const [selected, setSelected] = useState<CloudRunComputerChoice | null | undefined>();
    return <>
      <CloudRunControl cloud={cloud} available={available} busy={busy} onChange={next => { setCloud(next); setSelected(undefined); }} />
      {cloud && available && computers ? <CloudRunComputerPicker client={client} org="org" scope="member" selected={selected} busy={busy} onSelect={next => {
        choices.push(next);
        setSelected(next);
      }} /> : null}
    </>;
  }
  const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  async function render(available = true, computers = true, busy = false) {
    await act(async () => root.render(<QueryClientProvider client={cache}><Controls available={available} computers={computers} busy={busy} /></QueryClientProvider>));
    await settle();
  }
  const trigger = (label: string) => host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`);
  async function open(label: string) {
    const button = trigger(label);
    if (!button) throw new Error(`Missing ${label} button`);
    await act(async () => {
      button.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
      button.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0 }));
      button.click();
    });
    await settle();
    expect(button.getAttribute("aria-expanded")).toBe("true");
  }
  const option = (label: string) => {
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(el => el.textContent?.startsWith(label));
    if (!item) throw new Error(`Missing ${label} option`);
    return item;
  };
  async function click(element: HTMLElement) {
    await act(async () => element.click());
    await settle();
  }
  return { render, trigger, open, click, option, listed, choices, setReachable(value: boolean) { reachable = value; }, async [Symbol.asyncDispose]() {
    await act(async () => root.unmount());
    cache.clear();
    host.remove();
  } };
}

test("location is gated, defaults to this device and never asks for computers when the computer flag is off", async () => {
  await using ui = await mount();
  await ui.render(false, false);
  expect(ui.trigger("Run in")).toBeNull();
  await ui.render(true, false);
  expect(ui.trigger("Run in")?.textContent).toBe("This device");
  await ui.open("Run in");
  expect(ui.option("This device").getAttribute("aria-checked")).toBe("true");
  await ui.click(ui.option("Run in Cloud"));
  expect(ui.trigger("Run in")?.textContent).toBe("Run in Cloud");
  expect(ui.trigger("Choose computer")).toBeNull();
  expect(ui.listed).toEqual([]);
  await ui.render(false, true);
  expect(ui.trigger("Run in")?.textContent).toBe("Run in Cloud");
  await ui.open("Run in");
  expect(ui.option("Run in Cloud").getAttribute("aria-disabled")).toBe("true");
  await ui.click(ui.option("This device"));
  expect(ui.trigger("Run in")).toBeNull();
});

test("a sleeping Web workspace stays available without being selected for a new Cloud chat", async () => {
  await using ui = await mount(true);
  await ui.render();
  await ui.open("Run in");
  await ui.click(ui.option("Run in Cloud"));
  expect(ui.trigger("Choose computer")?.textContent).toBe("No computer");
  await ui.open("Choose computer");
  expect(ui.option("No computer").getAttribute("aria-checked")).toBe("true");
  expect(ui.choices).toEqual([]);
  await ui.click(ui.option(cloud.label));
  expect(ui.choices).toEqual([{ id: cloud.id, label: cloud.label }]);
  expect(ui.trigger("Choose computer")?.dataset.computerSelected).toBe(cloud.id);
  await ui.open("Choose computer");
  await ui.click(ui.option("No computer"));
  expect(ui.choices.at(-1)).toBeNull();
  expect(ui.trigger("Choose computer")?.textContent).toBe("No computer");
});

test("computer selection starts empty, excludes offline machines, and does not silently clear on a directory failure", async () => {
  await using ui = await mount();
  await ui.render();
  expect(ui.listed).toEqual([]);
  await ui.open("Run in");
  await ui.click(ui.option("Run in Cloud"));
  expect(ui.trigger("Choose computer")?.textContent).toBe("No computer");
  await ui.open("Choose computer");
  expect(ui.option("No computer").getAttribute("aria-checked")).toBe("true");
  expect(ui.option("Laptop").getAttribute("aria-disabled")).toBe("true");
  await ui.click(ui.option("Laptop"));
  expect(ui.choices).toEqual([]);
  await ui.click(ui.option("Tower"));
  expect(ui.trigger("Choose computer")?.textContent).toBe("Tower");
  ui.setReachable(false);
  await ui.open("Choose computer");
  expect(ui.trigger("Choose computer")?.textContent).toContain("Tower");
  expect(document.querySelector('[role="menu"] [role="alert"]')?.textContent).toContain("Couldn’t verify");
  expect(ui.choices).toEqual([{ id: "tower", label: "Tower" }]);
  await ui.click(ui.option("No computer"));
  expect(ui.choices.at(-1)).toBeNull();
});

test("new tasks can explicitly choose an opted-in session runner without binding a folder", async () => {
  await using ui = await mount();
  await ui.render();
  await ui.open("Run in");
  await ui.click(ui.option("Run in Cloud"));
  await ui.open("Choose computer");
  expect(document.querySelector('[role="menu"]')?.textContent).toContain("Start a session on a computer");
  expect(document.querySelector('[role="menu"]')?.textContent).not.toContain("Older Mac");
  for (const unavailable of ["Unavailable Mac", "Sleeping Mac"]) {
    expect(ui.option(unavailable).getAttribute("aria-disabled")).toBe("true");
    await ui.click(ui.option(unavailable));
  }
  expect(ui.choices).toEqual([]);
  await ui.click(ui.option("Runner Mac"));
  expect(ui.choices).toEqual([{ registered: true, id: "rnr_mac", label: "Runner Mac" }]);
  expect(ui.trigger("Choose computer")?.dataset.computerSelected).toBe("registered:rnr_mac");
  await ui.open("Choose computer");
  await ui.click(ui.option("Tower"));
  expect(ui.choices.at(-1)).toEqual({ id: "tower", label: "Tower" });
});

test("cloud destination and computer selection stay in place while a message is pending", async () => {
  await using ui = await mount();
  await ui.render();
  await ui.open("Run in");
  await ui.click(ui.option("Run in Cloud"));
  await ui.open("Choose computer");
  await ui.click(ui.option("Tower"));
  await ui.render(true, true, true);
  expect(ui.trigger("Run in")?.disabled).toBe(true);
  expect(ui.trigger("Choose computer")?.disabled).toBe(false);
  await ui.open("Choose computer");
  expect(document.querySelector('[data-testid="composer-computer-lock"]')?.textContent).toContain("Wait for this message");
  await ui.click(ui.option("No computer"));
  expect(ui.choices).toEqual([{ id: "tower", label: "Tower" }]);
  expect(ui.trigger("Choose computer")?.textContent).toBe("Tower");
});

test("Cloud follow-ups render the native editor and stop action without a local destination", async () => {
  await import("@lexical/react/LexicalComposer.js");
  const { NewTaskComposer } = await import("../src/react-app/domains/session/chat/new-task-composer");
  const { DenAuthContext } = await import("../src/react-app/kernel/den-auth-context");
  const { PlatformProvider, createDefaultPlatform } = await import("../src/react-app/kernel/platform");
  const { useComposerStateStore } = await import("../src/react-app/domains/session/surface/composer-state-store");
  const client = new QueryClient();
  const platform = createDefaultPlatform();
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const { ComputerHeaderProvider, SessionHeaderComputerSlot } = await import("../src/react-app/domains/session/surface/composer/session-computer-header");
  const draftKey = "cloud-thread:control-test";
  let stops = 0;
  let sends = 0;
  const render = (busy: boolean, sendPending = false, running = true) => act(async () => root.render(
    <QueryClientProvider client={client}>
      <DenAuthContext.Provider value={{ status: "checking", isSignedIn: false, user: null, verifiedIdentity: null, error: null, refresh: async () => {} }}>
        <PlatformProvider value={platform}>
          <ComputerHeaderProvider slot="cloud-test">
          <header><SessionHeaderComputerSlot slot="cloud-test" /></header>
          <NewTaskComposer context={null} draft="Follow up" onDraftChange={() => {}} onRunTask={() => { throw new Error("Local send"); }} busy={busy}
            cloudThread={{ draftKey, sendPending, computerControl: <span>Cloud computer</span>, running, stopping: false, onStop: () => { stops += 1; }, send: async () => { sends += 1; } }} />
          </ComputerHeaderProvider>
        </PlatformProvider>
      </DenAuthContext.Provider>
    </QueryClientProvider>,
  ));
  try {
    await render(false);
    expect(host.querySelector("[data-composer-editor]")).not.toBeNull();
    expect(host.querySelector('input[type="file"]')).not.toBeNull();
    expect(host.querySelector('[aria-label="Run in"]')).toBeNull();
    expect(host.querySelector("header [data-session-header-computer-slot]")?.textContent).toBe("Cloud computer");
    expect(host.querySelector("[data-composer-root]")?.textContent).not.toContain("Cloud computer");
    const { t } = await import("../src/i18n");
    const stop = () => [...host.querySelectorAll<HTMLButtonElement>("[data-composer-actions] button")]
      .find((button) => button.getAttribute("aria-label") === t("composer.stop"));
    expect(stop()?.disabled).toBe(false);
    await act(async () => stop()?.click());
    expect(stops).toBe(1);
    expect(sends).toBe(0);
    await render(false, true);
    expect(stop()?.disabled).toBe(false);
    await act(async () => stop()?.click());
    expect(stops).toBe(2);
    await render(true, true);
    expect(stop()?.disabled).toBe(true);
    await act(async () => stop()?.click());
    expect(stops).toBe(2);
    await render(false, true, false);
    const send = host.querySelector<HTMLButtonElement>(`[data-composer-actions] button[aria-label="${t("composer.run_task")}"]`);
    expect(send?.disabled).toBe(true);
    expect(host.querySelector("[data-composer-editor]")).not.toBeNull();
    await act(async () => send?.click());
    expect(sends).toBe(0);
  } finally {
    await act(async () => root.unmount());
    client.clear();
    host.remove();
    useComposerStateStore.getState().clearSession(draftKey);
  }
});
