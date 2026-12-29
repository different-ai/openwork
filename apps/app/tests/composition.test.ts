import { moduleView } from "@openwork/types/modules";
import { withRegistry } from "../src/react-app/kernel/modules/manifest-ui";
import { expect, mock, test } from "bun:test";
import {
  compose, defaultsFor, diff, propose, startOnce, type ClientApp, type ClientSource, type ClientFeatures,
  type ViewState, type VoiceAction, type Decisions,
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
  const storage = { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => map.set(k, v) };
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
  expect(changed.decode(changed.read()).edits).toEqual(edits);
  const replaced = compositionStore({ ...release, apps: [{ ...app, sources: [second, { ...first, digest: "updated" }] }] }, "person", "ws", storage);
  expect(replaced.decode(replaced.read()).edits.disabled).toEqual([]);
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

const icon = "composer.button.voice.icon";
const start = "composer.button.voice.action";
const render = "composer.button.voice.render";
const page = "content/alpha/sound/start";

function preferences(initial: ClientApp, edits: Decisions, legacy: boolean) {
  const data = new Map<string, string>();
  const storage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
  };
  const open = (current: ClientApp, digest = "release") =>
    compositionStore({ organizationId: "org", digest, apps: [current] }, "person", "ws", storage);
  if (legacy) {
    const version = JSON.stringify([initial.version, defaultsFor(initial), initial.sources.map(s => [s.id, s.digest])]);
    data.set('openwork.ui.v1:["org","person","ws"]', JSON.stringify({
      selected: initial.id, revision: "old", provider: { source: "speech", release: "release" },
      apps: { [initial.id]: { version, ...edits } },
    }));
  } else open(initial).save("", { edits, provider: "speech" });
  return open;
}

for (const legacy of [true, false]) {
  const format = legacy ? "legacy" : "current";
  test(format + " opt-outs and native pins survive changing, removing or reordering another source", () => {
    const edits = { disabled: ["alpha/timing", page], choose: { [icon]: "openwork" } };
    const open = preferences(app, edits, legacy);
    for (const sources of [[{ ...second, digest: "updated" }, first], [first], [first, second]]) {
      const store = open({ ...app, sources }, "next");
      const saved = store.decode(store.read());
      expect(saved.edits).toEqual(edits);
      expect(saved.provider).toBeNull();
      const result = compose(saved.app, state, saved.edits);
      expect(result.microphone.icon).toBeUndefined();
      expect(result.microphone.action).toBeUndefined();
      expect(result.pages.find(item => item.source === "alpha")?.node.visible).toBeFalse();
    }
    const store = open({ ...app, sources: [first] });
    const saved = store.decode(store.read());
    const automatic = propose(compose(saved.app, state, saved.edits).report, saved.edits, { target: icon, owner: null });
    store.save(store.read(), { edits: automatic });
    const again = open(app).decode(store.read());
    expect(again.edits).toEqual({ ...edits, choose: {} });
    expect(compose(app, state, again.edits).microphone.icon).toBe("waveform");
  });

  test(format + " preferences follow new defaults only on untouched fields", () => {
    const initial = { ...app, defaults: { disabled: ["alpha/timing", "beta/record"], choose: { [render]: "openwork", [icon]: "alpha/sound" } } };
    const open = preferences(initial, { disabled: ["beta/record", page], choose: { [render]: "openwork", [start]: "openwork" } }, legacy);
    const next = { ...app, defaults: { disabled: ["alpha/timing", "alpha/sound"], choose: { [icon]: "openwork", [start]: "alpha/timing" } } };
    const store = open(next);
    expect(store.decode(store.read()).edits).toEqual({ disabled: ["alpha/sound", page], choose: { [start]: "openwork" } });
    const changed = open({ ...next, sources: [{ ...first, digest: "new" }, second] });
    expect(changed.decode(changed.read()).edits.disabled).toEqual(["alpha/sound", "alpha/timing"]);
  });

  test(format + " owner choices cannot pass to another offer after removal or replacement", () => {
    const rival = source("rival", { sound: { microphone: { icon: "map" } } });
    const initial = { ...app, sources: [first, second, rival] };
    const edits = { disabled: [], choose: { [icon]: "alpha/sound", [render]: "beta/record" } };
    const open = preferences(initial, edits, legacy);
    for (const sources of [[second, rival], [second, { ...first, digest: "new" }], [second, { ...first, id: "renamed" }]]) {
      const store = open({ ...app, sources });
      const saved = store.decode(store.read());
      expect(saved.edits.choose[render]).toBe("beta/record");
      const result = compose(saved.app, state, saved.edits);
      expect(result.microphone.render).toBe(Recorder);
      expect(result.microphone.icon).toBeUndefined();
    }
    const next = open({ ...app, sources: [second, { ...first, digest: "new" }] });
    const saved = next.decode(next.read());
    next.save(next.read(), { edits: { ...saved.edits, disabled: ["alpha/timing"] } });
    expect(compose(saved.app, state, next.decode(next.read()).edits).microphone.icon).toBeUndefined();
    expect(open(initial).decode(next.read()).edits).toEqual(edits);
  });
}

test("explicit automatic and native choices last until App defaults, even when a later default matches them", () => {
  const open = preferences(app, { disabled: ["alpha/timing"], choose: { [icon]: "openwork", [render]: "openwork" } }, false);
  const store = open(app);
  store.save(store.read(), { edits: { disabled: ["alpha/timing"], choose: { [icon]: "openwork" } } });
  const same = open({ ...app, defaults: { choose: { [icon]: "openwork" }, disabled: ["alpha/timing"] } });
  same.save(same.read(), { edits: { ...same.decode(same.read()).edits, disabled: ["alpha/timing", page] } });
  const final = { ...app, defaults: { choose: { [render]: "beta/record" } } };
  const next = open(final);
  expect(next.decode(next.read()).edits).toEqual({ disabled: ["alpha/timing", page], choose: { [icon]: "openwork" } });
  next.save(next.read(), { edits: defaultsFor(final), reset: true });
  expect(open(app).decode(next.read()).edits).toEqual(defaultsFor(app));
});

test("a malformed choice falls back to native without erasing valid decisions", () => {
  const open = preferences(app, {
    disabled: ["alpha/timing", page], choose: { [icon]: "alpha/sound", [render]: "openwork" },
  }, false);
  const store = open(app);
  const record = JSON.parse(store.read());
  record.apps.office.choose[icon].digest = null;
  record.apps.office.enabled[page].value = "yes";
  record.apps.field = { version: "unknown" };
  const saved = store.decode(JSON.stringify(record));
  expect(saved.edits).toEqual({ disabled: ["alpha/timing"], choose: { [icon]: "openwork", [render]: "openwork" } });
  expect(compose(app, state, saved.edits).microphone).toEqual({});
  for (const invalid of ["{", JSON.stringify({ ...record, format: 3 }), JSON.stringify({ ...record, provider: { source: "speech" } })]) {
    expect(store.decode(invalid)).toMatchObject({ edits: defaultsFor(app), provider: null });
  }
});

test("a release catalog retains nested item choices before its features load", () => {
  const path = "settings.providers.heading";
  const item = path + "/team/badges/before/first";
  const wrapper = path + "/team/badges/wrap";
  const catalog = source("team", {});
  const active = source("team", { badges: { ui: { settings: { providers: { heading: {
    before: [{ id: "first", render: Page }, { id: "second", render: Page }], wrap: ({ children }) => children,
  } } } } } });
  const edits = { disabled: [item, wrapper], choose: {} };
  const open = preferences({ ...app, sources: [catalog, second] }, edits, true);
  const store = open({ ...app, sources: [catalog] });
  const saved = store.decode(store.read());
  const part = compose({ ...app, sources: [active] }, state, saved.edits).parts.get(path);
  expect(part?.before.map(row => row.id)).toEqual([path + "/team/badges/before/second"]);
  expect(part?.wrap).toEqual([]);
});
