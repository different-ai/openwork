import { moduleView } from "@openwork/types/modules";
import { withRegistry } from "../src/react-app/kernel/modules/manifest-ui";
import { expect, mock, test } from "bun:test";
import {
  compose, defaultsFor, diff, propose, startOnce, type ClientApp, type ClientSource, type ClientFeatures,
  type ViewState, type VoiceAction,
} from "@openwork/ui/modules";
import { compositionStore, recordingStore } from "../src/react-app/kernel/modules/composition-store";

function source(id: string, features: ClientFeatures): ClientSource {
  return { id, name: id, version: "1.0.0", entry: "ui.tsx", digest: id, files: ["ui.tsx"], permissions: [], features };
}
const Page = () => null;
const Recorder = () => null;
const action: VoiceAction = ({ start }) => start();
const first = source("alpha", {
  sound: { microphone: { icon: "waveform" }, sidebar: { label: "Open", link: "start" }, content: { start: { label: "A", render: Page } } },
  timing: { microphone: { action } },
});
const second = source("beta", { record: {
  microphone: { render: Recorder },
  sidebar: [{ label: "Open beta", link: "start" }, { label: "Listening", render: Recorder, when: s => s.recording }],
  content: { start: { label: "B", render: Page } },
} });
const base = { id: "office", name: "Office", version: "1.0.0" };
const app: ClientApp = { ...base, sources: [second, first] };
const state: ViewState = { app: base, workspaceId: "ws", recording: false };
const mic = (input: ReturnType<typeof compose>) => input.report.tree.children[2].children[0];

test("stable tie breaking, scoped routes, component names and JSON without React internals", () => {
  const a = compose(app, state);
  const b = compose({ ...app, sources: [first, second] }, state);
  expect(JSON.stringify(a.report)).toBe(JSON.stringify(b.report));
  expect(a.sidebar.map(row => row.node.owner)).toEqual(["alpha/sound", "beta/record", "beta/record"]);
  expect(new Set(a.pages.map(row => row.node.props.path)).size).toBe(2);
  expect(a.sidebar[1].node.props.link).toBe(a.pages[1].node.props.path);
  expect(a.sidebar[2].node.visible).toBeFalse();
  expect(compose(app, { ...state, recording: true }).sidebar[2].node.visible).toBeTrue();
  expect(mic(a)).toMatchObject({
    owner: "beta/record", props: { icon: "waveform", render: "Recorder" },
    owners: { icon: "alpha/sound", action: "alpha/timing", render: "beta/record", label: "openwork" },
    displaced: { action: "dictation.toggle", icon: "mic", render: "Microphone" },
  });
  expect(a.microphone.render).toBe(Recorder);
  expect(JSON.parse(JSON.stringify(a.report))).toEqual(a.report);
});

test("two sources may export @start, functions can return null, filtered arrays and custom components", () => {
  const named: ClientSource = {
    ...source("named", {}), exports: {
      sidebar: ({ session, user }) => user.can("voice") ? {
        top: [{ label: "Start", href: "@start" }, session.recording && { render: Recorder }],
      } : null,
      content: { "@start": Page }, composer: { microphone: Recorder },
    },
  };
  const other: ClientSource = { ...source("other", {}), exports: { sidebar: { top: Page }, content: { "@start": Page } } };
  const config = { ...app, sources: [named, other] };
  expect(compose(config, state).sidebar[0].item.render).toBe(Page);
  const resolved = compose(config, { ...state, recording: true, services: { named: ["voice"] } });
  expect(resolved.sidebar[0].node.props.link).toBe("/workspace/ws/modules/office/1.0.0/named/main/start");
  expect(resolved.pages[1].node.props.path).toEndWith("/other/main/start");
  expect(resolved.sidebar[2].item.render).toBe(Recorder);
  expect(resolved.microphone.render).toBe(Recorder);
});

test("one property conflicts, preview is inert, explicit choice, selective undo and restoration keep the parent", () => {
  const alt = source("gamma", { alt: { microphone: { icon: "notebook" } } });
  const config = { ...app, sources: [alt, first, second] };
  const original = compose(config, state);
  const target = "composer.button.voice.icon";
  expect(original.report.choices.find(row => row.target === target)?.conflict).toBeTrue();
  expect(mic(original).props.icon).toBe("mic");
  const choose = propose(original.report, defaultsFor(config), { target, owner: "gamma/alt" });
  const preview = compose(config, state, choose);
  expect(diff(original.report.tree, preview.report.tree)).toEqual([{ target, before: "openwork / mic", after: "gamma/alt / notebook" }]);
  expect(mic(original).props.icon).toBe("mic");
  expect(() => propose(original.report, choose, { target, owner: "beta/record" })).toThrow();
  const without = propose(preview.report, choose, { feature: "gamma/alt", enabled: false });
  const next = compose(config, state, without);
  expect(mic(next).owners.icon).toBe("alpha/sound");
  expect(next.microphone.action).toBe(action);
  expect(next.microphone.render).toBe(Recorder);
  expect(compose(config, state, propose(next.report, without, { target, owner: "openwork" })).microphone.icon).toBeUndefined();
  expect(compose(config, state, propose(next.report, without, { restore: true })).microphone).toEqual({});
});

test("a broken feature cannot displace a native child or suppress another package", () => {
  const bad = source("bad", {
    dangling: { sidebar: { label: "Missing", link: "missing" }, microphone: { label: "Broken" } },
    failed: { newSession: { when() { throw new Error("error"); }, label: "Broken" } },
    ambiguous: { sidebar: [{ id: "both", label: "One", link: "/" }, { id: "both", label: "Two", link: "/" }] },
  });
  const output = compose({ ...app, sources: [first, bad] }, state);
  expect(output.report.features.filter(row => row.error)).toHaveLength(3);
  expect(mic(output).props.label).toBe("Dictate message");
  expect(output.sidebar).toHaveLength(1);
});

test("start is synchronous, at most once per gesture and cannot exceed the capture ceiling", () => {
  let late!: () => void;
  const accept = mock((_seconds?: number) => {});
  startOnce(({ start }) => { late = start; }, accept, () => false);
  late();
  expect(accept).not.toHaveBeenCalled();
  startOnce(({ start }) => { start({ maxSeconds: 8 }); start(); }, accept, () => true);
  expect(accept.mock.calls).toEqual([[8]]);
  expect(() => startOnce(({ start }) => start({ maxSeconds: 60 }), accept, () => true)).toThrow();
  expect(() => startOnce(({ start }) => { start(); throw new Error("failed"); }, accept, () => true)).toThrow();
  expect(accept).toHaveBeenCalledTimes(1);
});

test("one org keeps per-app choices, rejects stale saves and isolates version, workspace, person and release", () => {
  const map = new Map<string, string>();
  const storage = { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => map.set(k, v) } as Storage;
  const field = { ...app, id: "field", name: "Field Sales", version: "2.0.0" };
  const release = { digest: "release", organizationId: "org", apps: [app, field] };
  const store = compositionStore(release, "person", "ws", storage);
  const edits = { disabled: ["alpha/sound"], choose: {} };
  store.save("", { edits, provider: "service" });
  expect(() => store.save("", { app: field })).toThrow();
  store.save(store.read(), { app: field });
  expect(store.decode(store.read())).toMatchObject({ app: field, edits: { disabled: [] }, provider: "service" });
  store.save(store.read(), { app });
  expect(store.decode(store.read()).edits).toEqual(edits);
  for (const other of [
    compositionStore(release, "person", "ws2", storage),
    compositionStore(release, "second", "ws", storage),
    compositionStore({ ...release, organizationId: "other" }, "person", "ws", storage),
  ]) expect(other.read()).toBe("");
  const independent = compositionStore({ ...release, digest: "other", apps: [app, { ...field, version: "2.1.0" }] }, "person", "ws", storage);
  expect(independent.decode(independent.read())).toMatchObject({ app, edits, provider: null });
  const changed = compositionStore({ ...release, apps: [{ ...app, sources: [{ ...second, digest: "updated" }, first] }] }, "person", "ws", storage);
  expect(changed.decode(changed.read()).edits.disabled).toEqual([]);
  const upgraded = compositionStore({ ...release, apps: [{ ...app, version: "1.1.0" }] }, "person", "ws", storage);
  expect(upgraded.decode(upgraded.read()).edits.disabled).toEqual([]);
});

test("registry contributions and trusted owners coexist without leaking action bodies", () => {
  const older = moduleView.parse({
    id: "writer", name: "Writing desk", reason: "Personal toolbar", version: "1.0", hosting: "client",
    permissions: ["composer.style", "composer.replace", "artifacts.style", "library.add"],
    modifications: {
      "composer.button.voice": { action: "dictation.toggle", appearance: "label", when: "empty" },
      "composer.button.plus": "hidden", "artifacts.search": { placeholder: "Find a proposal" },
    },
    placements: [{ target: "composer.button.send", position: "before", action: "outline" }],
    actions: [{ id: "outline", kind: "insert", title: "Outline", text: "PRIVATE ACTION BODY" }],
    surfaces: { library: { title: "Desk", buttons: ["outline"] }, artifacts: { layout: "grid" } },
  });
  const original = compose(app, state);
  const tree = withRegistry(original.report.tree, [older], null);
  const composer = tree.children[2];
  const voice = composer.children.find(item => item.id === "composer.button.voice");
  expect(voice?.owners).toMatchObject({ when: "registry/writer", render: "beta/record", icon: "alpha/sound" });
  expect(voice?.displaced.when).toBe("always");
  expect(composer.children[0].visible).toBeFalse();
  expect(composer.children[2].children[0].props).toMatchObject({ label: "Outline", position: "before" });
  expect(tree.children[3].props.layout).toBe("grid");
  expect(tree.children[3].children[0].displaced.placeholder).toBe("Search artifacts");
  expect(tree.children[4].children[0].props.label).toBe("Desk");
  expect(JSON.stringify(tree)).not.toContain("PRIVATE ACTION BODY");
  expect(original.report.tree.children[2].children).toHaveLength(1);
});

test("the indicator reflects concurrent capture owners and releases exactly once", () => {
  const voice = recordingStore();
  const values: boolean[] = [];
  const unsubscribe = voice.subscribe(() => values.push(voice.read()));
  voice.report("a", true);
  voice.report("b", true);
  voice.report("a", false);
  voice.report("b", false);
  const first = voice.signal();
  unsubscribe();
  expect(first.aborted).toBeTrue();
  const cancel = voice.subscribe(() => {});
  expect(voice.signal().aborted).toBeFalse();
  cancel();
  voice.report("b", true);
  expect(values).toEqual([true, false]);
});
