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
const { CloudRunControl, CloudRunComputerPicker, cloudRunDraftError } = await import("../src/react-app/domains/session/chat/cloud-run-control");
import type { CloudRunComputerChoice } from "../src/react-app/domains/session/chat/cloud-run-control";

const tower = { id: "tower", label: "Tower", online: true, folder: "/shared" };
const laptop = { id: "laptop", label: "Laptop", online: false, folder: "/shared" };

async function mount() {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const cache = new QueryClient();
  const listed: string[] = [];
  const choices: (CloudRunComputerChoice | null)[] = [];
  let reachable = true;
  const client = { async listCloudChatComputers(org: string) {
    listed.push(org);
    if (!reachable) throw new Error("Directory unavailable");
    return { computers: [tower, laptop] };
  } };
  function Controls({ available, computers }: { available: boolean; computers: boolean }) {
    const [cloud, setCloud] = useState(false);
    const [selected, setSelected] = useState<CloudRunComputerChoice | null>(null);
    return <>
      <CloudRunControl cloud={cloud} available={available} busy={false} onChange={next => { setCloud(next); setSelected(null); }} />
      {cloud && available && computers ? <CloudRunComputerPicker client={client} org="org" scope="member" selected={selected} busy={false} onSelect={next => {
        choices.push(next);
        setSelected(next);
      }} /> : null}
    </>;
  }
  const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  async function render(available = true, computers = true) {
    await act(async () => root.render(<QueryClientProvider client={cache}><Controls available={available} computers={computers} /></QueryClientProvider>));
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

test("cloud sends reject local-only inputs without blocking plain text, ordinary URLs or the shared folder", () => {
  const error = (draft: string, prompt = draft) => cloudRunDraftError({ draft, attachments: [], mentions: { "My file.txt": "file" } }, prompt);
  expect(error("Open [attachment image]")).toContain("attachments");
  expect(error("@My%20file.txt")).toContain("mentions");
  expect(error("[session ws ses_abc Task]")).toContain("references");
  expect(error("@desktop fetch this")).toContain("mentions");
  expect(error("[pasted text abc]", "/local-command arg")).toContain("slash command");
  for (const path of ["file:///private/test.txt", "/Users/me/private.txt", "/workspace/id/session/ses_example", "C:\\Users\\me", "~/test.txt", "/shared-secrets/a", "/shared/../private/foo"]) {
    expect(error(`Read ${path}`)).toContain("local file paths");
  }
  expect(error("Talk to @support, or read https://example.com/foo and /shared/notes.txt")).toBeNull();
});
