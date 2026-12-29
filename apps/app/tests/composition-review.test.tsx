import { afterAll, afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { ClientApp, ClientSource, Decisions } from "@openwork/ui/modules";
import type { Draft } from "../src/react-app/kernel/modules/composition-review";

const ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined";
if (ownsDom) GlobalRegistrator.register({ url: "https://example.invalid/" });
const priorAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
const { act, useState } = await import("react");
const { createRoot } = await import("react-dom/client");
const { compose, defaultsFor } = await import("@openwork/ui/modules");
const { CompositionReview } = await import("../src/react-app/kernel/modules/composition-review");

const cleanup: Array<() => void> = [];
afterEach(async () => {
  await act(async () => { for (const close of cleanup.splice(0)) close(); });
});
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", priorAct);
  if (ownsDom) await GlobalRegistrator.unregister();
});

const identity = { id: "office", version: "3", name: "Office" };
const service = { name: "Team dictation", source: "speech", action: "audio.transcribe@1" };
function source(id: string, name: string, features: ClientSource["features"]): ClientSource {
  return {
    id, name, version: "1.1", digest: "sha256-" + id, files: ["entry.ts", "panels/badge.tsx"], entry: "entry.ts", features,
    permissions: ["usage.read@1", "usage.export@1"],
  };
}

async function mount(sources: ClientSource[], defaults?: Partial<Decisions>, provider: string | null = "speech", known = true, invalid: string[] = []) {
  const app: ClientApp = { ...identity, sources, defaults };
  const current = compose(app, {
    app: identity, workspaceId: "private-workspace", recording: false, services: known ? { studio: ["usage.read@1"] } : undefined,
  });
  expect(current.report.features.filter(row => row.error).map(row => row.id)).toEqual(invalid);
  const applied = mock((_draft: Draft) => {});
  const cancel = mock(() => {});
  let value: Draft = { edits: defaultsFor(app), provider, revision: "r1" };
  function Review() {
    const [draft, setDraft] = useState(value);
    return <CompositionReview app={app} current={current} installed={service} provider={provider} draft={draft}
      onChange={next => { value = next; setDraft(next); }} onCancel={cancel} onApply={() => applied(draft)} />;
  }
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  cleanup.push(() => { root.unmount(); host.remove(); });
  await act(async () => { root.render(<Review />); });
  return { current, applied, cancel, draft: () => value, proposed: () => compose(app, current.report.state, value.edits) };
}

function element(selector: string, text?: string) {
  const el = [...document.querySelectorAll<HTMLElement>(selector)].find(node => !text || node.textContent?.includes(text));
  if (!el) throw new Error("Missing " + selector + " " + (text ?? ""));
  return el;
}
function item(name: string) {
  return element('[role=checkbox][aria-label^="' + name + '"]');
}
function checkbox(name: string) {
  const box = element("label", name).querySelector<HTMLElement>("[role=checkbox]");
  if (!box) throw new Error("Missing checkbox " + name);
  return box;
}
function dialog() { return element("[role=dialog]"); }
function diff() { return element('[aria-live="polite"]'); }
async function click(node: HTMLElement) {
  await act(async () => {
    if (node.matches("[role=option]")) node.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch" }));
    if (node.matches("[role=checkbox]")) {
      const input = node.closest("label")?.querySelector("input");
      if (!input) throw new Error("Missing checkbox input");
      input.click();
    } else node.click();
  });
}
async function choose(name: string, value: string) {
  await click(element('[role=combobox][aria-label="' + name + '"]'));
  await click(element("[role=option]", value));
}

test("a competing nested label falls back to OpenWork, then an actual owner selection changes just that property", async () => {
  const first = source("studio", "Studio", { names: { title: "Model labels", ui: { settings: { providers: { row: { label: "Studio models" } } } } } });
  const second = source("team", "Team", { main: { ui: { settings: { providers: { row: { label: "Team connections" } } } } } });
  const ui = await mount([first, second]);
  const target = "settings.providers.row.label";
  const label = "Settings / Providers / Row label";
  expect(dialog().textContent).toContain("Multiple sources. Using OpenWork until you choose one.");
  expect(ui.current.report.choices[0]?.selected).toBe("openwork");
  await choose(label, "Studio models");
  expect(ui.draft().edits.choose).toEqual({ [target]: "studio/names" });
  expect(ui.proposed().parts.get("settings.providers.row")?.props.label).toBe("Studio models");
  expect(dialog().textContent).not.toContain("Multiple sources");
  expect(diff().textContent).toContain("1 UI change");
  expect(diff().querySelector("del")?.textContent).toBe("OpenWork default");
  expect(diff().querySelector("ins")?.textContent).toContain("Studio models (Studio / Model labels)");
  expect(diff().textContent).not.toContain("reset");
  await choose(label, "Restore OpenWork");
  expect(ui.draft().edits.choose).toEqual({ [target]: "openwork" });
  expect(diff().textContent).toContain("No visible UI changes");
  await choose(label, "Automatic");
  expect(ui.draft().edits.choose).toEqual({});
  expect(dialog().textContent).toContain("Multiple sources");
  await choose(label, "Team connections");
  await click(element("button", "Apply changes"));
  expect(ui.applied.mock.calls).toEqual([[{ revision: "r1", provider: "speech", edits: { disabled: [], choose: { [target]: "team/main" } } }]]);
  expect(ui.current.report.choices[0]?.selected).toBe("openwork");
});

test("individual additions, a wrapper and a linked page restore independently without executing contributed UI", async () => {
  const custom = mock(() => <span>Should never mount</span>);
  const studio = source("studio", "Studio", { main: {
    sidebar: [{ id: "start", label: "Start dictation", link: "notes", icon: custom }, { id: "tool", label: "Tool", render: custom }],
    content: { notes: { label: "Notes", render: custom } },
    microphone: { render: custom, icon: custom, action: custom },
    ui: { settings: { providers: { row: {
      render: custom, wrap: custom, usage: {
        before: [{ id: "limit-warning", render: custom, when: () => false }],
        after: [{ id: "cost-meter", render: custom }, { id: "units", render: custom }],
      },
    } } } },
  } });
  const ui = await mount([studio]);
  expect(dialog().textContent).toContain("After Settings / Providers / Row / Usage");
  expect(dialog().textContent).toContain("Inactive here");
  await click(item("Cost meter"));
  const id = "settings.providers.row.usage/studio/main/after/cost-meter";
  expect(ui.draft().edits.disabled).toEqual([id]);
  expect(ui.proposed().parts.get("settings.providers.row.usage")?.after.map(item => item.id)).toEqual([
    "settings.providers.row.usage/studio/main/after/units",
  ]);
  expect(diff().textContent).toContain("Cost meter");
  expect(diff().textContent).not.toContain("reset");
  await click(item("Wrapper"));
  expect(ui.proposed().parts.get("settings.providers.row")?.wrap).toHaveLength(0);
  expect(ui.proposed().parts.get("settings.providers.row")?.render?.owner).toBe("studio/main");
  expect(diff().textContent).toContain("reset unsaved input or hide child controls");
  await click(item("Wrapper"));
  expect(ui.draft().edits.disabled).toEqual([id]);
  await click(item("Notes"));
  expect(ui.proposed().sidebar.filter(row => row.node.visible).map(row => row.item.label)).toEqual(["Tool"]);
  expect(item("Start dictation").getAttribute("aria-checked")).toBe("true");
  expect(dialog().textContent).not.toContain("private-workspace");
  await click(item("Notes"));
  await click(item("Cost meter"));
  expect(diff().textContent).toContain("No visible UI changes");
  await click(item("Limit warning"));
  expect(diff().textContent).toContain("Enabled");
  expect(diff().textContent).toContain("Off");
  await click(element("button", "Restore OpenWork UI"));
  expect(ui.draft()).toEqual({ edits: { disabled: ["studio/main"], choose: {} }, revision: "r1", provider: "speech" });
  await click(element("button", "App defaults"));
  expect(ui.draft().edits).toEqual({ disabled: [], choose: {} });
  expect(ui.draft().provider).toBe("speech");
  expect(custom).not.toHaveBeenCalled();
});

test("a newly enabled entry compares against the native fallback and exposes source provenance without claiming grants", async () => {
  const render = mock(() => null);
  const studio = source("studio", "Studio", {});
  studio.exports = { settings: { providers: { row: { label: "Our connections", render } } } };
  const ui = await mount([studio], { disabled: ["studio/main"] });
  await click(checkbox("Enable Studio"));
  expect(diff().textContent).toContain("2 UI changes");
  expect(diff().textContent).toContain("OpenWork default");
  expect(diff().textContent).not.toContain("Absent");
  expect(diff().textContent).toContain("hide child controls");
  expect(diff().textContent).toContain("Our connections");
  await click(element("summary", "Source files and requested access"));
  const details = element("details");
  expect(details.textContent).toContain("panels/badge.tsx");
  expect(details.textContent).toContain("sha256-studio");
  expect(details.textContent).toContain("usage.read@1 · Available");
  expect(details.textContent).toContain("usage.export@1 · Unavailable");
  expect(details.textContent).toContain("speech / audio.transcribe@1");
  await click(element("button", "Cancel"));
  expect(ui.cancel).toHaveBeenCalledTimes(1);
  expect(ui.applied).not.toHaveBeenCalled();
  expect(render).not.toHaveBeenCalled();
});

test("service-only changes show the actual sender and receiver and survive UI resets", async () => {
  const studio = source("studio", "Studio", { waveform: { title: "Waveform icon", microphone: { icon: "waveform" } } });
  const ui = await mount([studio], { disabled: ["studio/waveform"] }, null, false);
  expect(element("details").textContent).toContain("Availability unknown");
  await click(checkbox("Team dictation"));
  expect(diff().querySelector("del")?.textContent).toBe("Device dictation");
  expect(diff().querySelector("ins")?.textContent).toBe("Team dictation");
  expect(diff().textContent).toContain("No visible UI changes");
  await click(checkbox("Waveform icon"));
  expect(diff().querySelector("h3")?.textContent).toBe("1 UI change");
  expect(diff().textContent).toContain("Microphone icon");
  expect(element('[aria-label="Composition preview"]').querySelector(".lucide-audio-lines")).not.toBeNull();
  await click(element("button", "App defaults"));
  await click(element("button", "Apply changes"));
  expect(ui.applied.mock.calls[0]?.[0]).toEqual({ revision: "r1", provider: "speech", reset: true, edits: { disabled: ["studio/waveform"], choose: {} } });
});

test("two identically named replacements show distinct owners and a stale selection falls back without running either", async () => {
  const render = mock(() => null);
  const changes = { main: { ui: { settings: { providers: { row: { render } } } } } };
  const target = "settings.providers.row.render";
  const ui = await mount([source("first", "Tools", changes), source("second", "Tools", changes)], {
    choose: { [target]: "retired/main" },
  });
  expect(ui.current.report.choices[0]?.selected).toBe("openwork");
  await click(element('[role=combobox][aria-label="Settings / Providers / Row view"]'));
  expect(element("[role=option]", "Tools (first/main)")).toBeDefined();
  await click(element("[role=option]", "Tools (second/main)"));
  expect(ui.proposed().parts.get("settings.providers.row")?.render?.owner).toBe("second/main");
  expect(diff().textContent).toContain("Tools (second/main)");
  expect(render).not.toHaveBeenCalled();
});

test("an untyped label cannot mount a custom React component during review", async () => {
  const Component = mock(() => <span>Untrusted label</span>);
  const studio = source("studio", "Studio", {
    labels: {
      title: "Labels", sidebar: { id: "page", label: "Page", link: "/app" },
      newSession: { label: "New" }, microphone: { label: "Talk" },
    },
  });
  const feature = studio.features.labels;
  for (const item of [feature.sidebar, feature.newSession, feature.microphone]) {
    if (item) Reflect.set(item, "label", <Component />);
  }
  Reflect.set(feature, "title", <Component />);
  await mount([studio], undefined, null, true, ["studio/labels"]);
  expect(dialog().textContent).toContain("Review this feature");
  expect(dialog().textContent).not.toContain("Untrusted label");
  expect(Component).not.toHaveBeenCalled();
});
