import { expect, mock, test } from "bun:test";
import {
  attachParts, compose, defaultsFor, diff, propose, type ClientApp, type ClientFeatures,
  type ClientSource, type PublicNode, type UI, type ViewState,
} from "@openwork/ui/modules";

const app = { id: "office", version: "1.0.0", name: "Office" };
const state: ViewState = { app, workspaceId: "w", recording: false, services: { notes: ["notes.read"], team: ["team.read"] } };
const Page = () => null;
function source(id: string, features: ClientFeatures): ClientSource {
  return { id, name: id, version: "1.1.0", entry: "feature.tsx", digest: id, files: [], permissions: [], features };
}
const inspect = (tree: PublicNode, path: string): PublicNode | undefined =>
  tree.id === path ? tree : tree.children.map(row => inspect(row, path)).find(Boolean);

test("grouped features use the same typed nested links, actions, components and conditions as named exports", () => {
  const when = mock((s: ViewState) => s.recording);
  const notes = source("notes", { quick: {
    ui: {
      sidebar: { when, top: [{ id: "note", label: "Open notes", href: "@notes" }],
        newSession: { label: "New call" }, viewSwitch: { label: "Switch" } },
      composer: { when: s => s.recording, microphone: { icon: "waveform" }, submit: { label: "Reply" } },
      content: { "@notes": Page },
      settings: ({ user }) => user.can("notes.read") ? { providers: { heading: { label: "Model providers" } } } : null,
    },
  } });
  const config = { ...app, sources: [notes] };
  const idle = compose(config, state);
  expect(idle.report.features[0].error).toBeUndefined();
  expect(when).toHaveBeenCalledTimes(1);
  expect(idle.sidebar[0].node.visible).toBe(false);
  expect(idle.microphone).toEqual({});
  expect(idle.newSession).toEqual({});
  expect(idle.parts.get("sidebar.viewSwitch")?.props).toEqual({});
  expect(idle.parts.get("composer.submit")?.props).toEqual({});
  expect(idle.parts.get("settings.providers.heading")?.props.label).toBe("Model providers");
  const active = compose(config, { ...state, recording: true });
  expect(when).toHaveBeenCalledTimes(2);
  expect(active.sidebar[0].node).toMatchObject({ visible: true, props: { link: "/workspace/w/modules/office/1.0.0/notes/quick/notes" } });
  expect(active.pages[0].item.render).toBe(Page);
  expect(active.microphone.icon).toBe("waveform");
  expect(active.newSession.label).toBe("New call");
  expect(active.parts.get("composer.submit")?.props).toEqual({ label: "Reply" });
  expect(active.parts.get("sidebar.viewSwitch")?.props).toEqual({ label: "Switch" });
});

test("feature callbacks get frozen source-specific snapshots, never other grants or undeclared state", () => {
  const spy = mock(() => {});
  const notes = source("notes", {
    inspect: { ui: { sidebar: snapshot => {
      spy();
      expect(Object.keys(snapshot.services ?? {})).toEqual(["notes"]);
      expect(snapshot.user.can("notes.read")).toBe(true);
      expect(snapshot.user.can("team.read")).toBe(false);
      expect(Object.isFrozen(snapshot)).toBe(true);
      expect(Object.isFrozen(snapshot.session)).toBe(true);
      expect(Object.isFrozen(snapshot.services?.notes)).toBe(true);
      expect(Object.isFrozen(snapshot.app)).toBe(true);
      expect("extra" in snapshot).toBe(false);
      return null;
    } } },
    broken: { ui: { settings: () => { throw new Error("sensitive exception"); } } },
  });
  const extra = { ...state, app: { ...app, sources: [notes] }, extra: "private" };
  const config = { ...app, sources: [notes] };
  const output = compose(config, extra);
  expect(output.report.features.filter(feature => feature.error).map(f => f.id)).toEqual(["notes/broken"]);
  expect(JSON.stringify(output.report)).not.toContain("sensitive exception");
  expect(JSON.stringify(output.report)).not.toContain("private");
  expect(output.report.state.app).toEqual(app);
  expect(Object.isFrozen(extra.app)).toBe(false);
  expect(Object.isFrozen(state.services?.notes)).toBe(false);
  compose(config, extra, { disabled: ["notes/inspect"] });
  expect(spy).toHaveBeenCalledTimes(1);
});

test("an override diff includes exactly its property and leaves unmounted siblings native", () => {
  const quick = source("notes", { quick: { ui: {
    settings: () => ({ providers: { row: { tile: { compact: true } } } }),
  } } });
  const config: ClientApp = { ...app, sources: [quick] };
  const before = compose(config, state, { disabled: ["notes/quick"] });
  const after = compose(config, state);
  expect(diff(before.report.tree, after.report.tree)).toEqual([
    { target: "settings.providers.row.tile.compact", before: "openwork / native", after: "notes/quick / true" },
  ]);
  const tree = attachParts(structuredClone(after.report.tree), after.parts, true);
  expect(inspect(tree, "settings.providers.row.tile")).toMatchObject({
    owners: { compact: "notes/quick" }, props: { compact: "true" }, displaced: { compact: "native" },
  });
  expect(inspect(tree, "settings.providers.row.actions")?.owner).toBe("openwork");
  expect(inspect(after.report.tree, "settings.providers.row.actions")).toBeUndefined();
});

test("a property pin and a separate addition can be undone without restoring the whole feature", () => {
  const label = (value: string): UI => ({ settings: { providers: { heading: { label: value } } } });
  const team = source("team", { controls: { ui: label("Team") } });
  const notes = source("notes", {
    controls: { ui: label("Notes") },
    badges: { ui: { settings: { providers: { heading: {
      before: [{ id: "later", render: Page, order: 20 }, { id: "first", render: Page, order: 1 }],
      after: [{ id: "tail", render: Page }], wrap: ({ children }) => children,
    } } } } },
  });
  const config: ClientApp = { ...app, sources: [team, notes] };
  const first = compose(config, state);
  expect(first.report).toEqual(compose({ ...config, sources: [notes, team] }, state).report);
  const path = "settings.providers.heading";
  const target = path + ".label";
  expect(first.parts.get(path)?.props).toEqual({});
  expect(first.report.choices.find(c => c.target === target)?.conflict).toBe(true);
  expect(first.parts.get(path)?.before.map(item => item.id.split("/").at(-1))).toEqual(["first", "later"]);
  const chosen = propose(first.report, defaultsFor(config), { target, owner: "team/controls" });
  const removed = propose(first.report, chosen, { item: path + "/notes/badges/before/first", enabled: false });
  const second = compose(config, state, removed);
  expect(second.parts.get(path)?.props.label).toBe("Team");
  expect(second.parts.get(path)?.before).toHaveLength(1);
  expect(second.parts.get(path)?.after).toHaveLength(1);
  expect(second.parts.get(path)?.wrap).toHaveLength(1);
  const clear = propose(second.report, removed, { target, owner: null });
  expect(compose(config, state, clear).report.choices.find(c => c.target === target)?.conflict).toBe(true);
  expect(() => propose(second.report, removed, { item: "other/path", enabled: false })).toThrow();
});

test("exclusive visibility is reviewable, defaults on conflict and cannot hide a preserved or slotted role", () => {
  const a = source("notes", { clean: { ui: { settings: { providers: { heading: { visible: false } } } } } });
  const b = source("team", { pin: { ui: { settings: { providers: { heading: { visible: true } } } } } });
  const config = { ...app, sources: [a, b] };
  const path = "settings.providers.heading";
  const target = path + ".visible";
  const first = compose(config, state);
  expect(first.report.choices.find(c => c.target === target)).toMatchObject({ conflict: true, selected: "openwork" });
  expect(inspect(first.report.tree, path)?.visible).toBe(true);
  const pinned = propose(first.report, defaultsFor(config), { target, owner: "notes/clean" });
  const next = compose(config, state, pinned);
  expect(inspect(next.report.tree, path)).toMatchObject({
    visible: false, props: { visible: "false" }, displaced: { visible: "native" }, owners: { visible: "notes/clean" },
  });
  expect(diff(first.report.tree, next.report.tree)).toEqual([
    { target, before: "openwork / native", after: "notes/clean / false" },
  ]);
  const restore = propose(next.report, pinned, { target, owner: "openwork" });
  expect(inspect(compose(config, state, restore).report.tree, path)?.visible).toBe(true);
  for (const ui of [
    { settings: { providers: { connect: { visible: false } } } },
    { settings: { providers: { row: { visible: false } } } },
    { app: { layout: { visible: false } } },
  ]) {
    const result = compose({ ...app, sources: [source("third", JSON.parse(JSON.stringify({ bad: { ui } })))] }, state);
    expect(result.report.features[0].error).toBeDefined();
    expect(result.parts.size).toBe(0);
  }
});

test("an inactive group cannot call its dynamic route or lose the sidebar identity", () => {
  const content = mock(() => ({ "@notes": Page }));
  const config = { ...app, sources: [source("notes", { calls: { ui: {
    sidebar: { top: { label: "Notes", href: "@notes" } }, content,
  } } })] };
  const disabled = compose(config, state, { disabled: ["notes/calls"] });
  expect(disabled.report.features[0]).toEqual({ id: "notes/calls", enabled: false });
  expect(disabled.sidebar[0].node.visible).toBe(false);
  expect(content).not.toHaveBeenCalled();
  const enabled = compose(config, state);
  expect(enabled.sidebar[0].node.id).toBe(disabled.sidebar[0].node.id);
  expect(enabled.pages[0].node.props.path).toBe(enabled.sidebar[0].node.props.link);
  expect(content).toHaveBeenCalledTimes(1);
});

test("ambiguous owners and malformed legacy props are quarantined before publishing a JSON tree", () => {
  const bad = source("notes", {
    main: { newSession: { label: "Ambiguous" } },
    working: { newSession: { label: "Working" } },
    ...JSON.parse('{"wrong":{"title":{},"microphone":{"label":"Inactive"}},"unknown":{"micophone":{}},"broken":{"microphone":{"icon":"bad"}},"invalid":{"sidebar":{"label":{},"link":"/"}}}'),
  });
  bad.exports = { composer: { microphone: { label: "Ambiguous" } } };
  const { report, microphone, newSession, sidebar } = compose({ ...app, sources: [bad] }, state);
  expect(report.features.filter(f => f.id === "notes/main")).toHaveLength(1);
  expect(report.features.filter(f => f.error)).toHaveLength(5);
  expect(newSession).toEqual({ label: "Working" });
  expect(microphone).toEqual({});
  expect(sidebar).toEqual([]);
  expect(JSON.stringify(report.tree)).not.toContain("Ambiguous");
});

test("public inspection and preview omit link queries, fragments and external path tokens, navigation retains the original", () => {
  const external = "https://example.test/private-slug?token=private-value#private-hash";
  const local = "/library?lookup=private-value#private-hash";
  const links = source("notes", {
    help: { ui: { sidebar: { top: [{ label: "Help", href: external }, { label: "Library", href: local }] } } },
    auth: { sidebar: { label: "Blocked", link: "https://user:secret@example.test" } },
    invalid: { sidebar: { label: "Blocked", link: "/\t/example.test" } },
  });
  const config = { ...app, sources: [links] };
  const resolved = compose(config, state);
  expect(resolved.report.features.filter(f => f.error)).toHaveLength(2);
  expect(resolved.sidebar.map(entry => entry.item.link)).toEqual([external, local]);
  expect(resolved.sidebar.map(entry => entry.node.props.link)).toEqual(["https://example.test", "/library"]);
  const original = compose({ ...app, sources: [] }, state);
  expect(JSON.stringify(diff(original.report.tree, resolved.report.tree))).not.toContain("private-");
  expect(JSON.stringify(resolved.report)).not.toContain("private-");
  expect(JSON.stringify(resolved.report)).not.toContain("secret");
});

test("inspected role order stays stable when a deep child gains three types of contributions", () => {
  const feature = {
    ui: { settings: { providers: { row: { usage: {
      before: [{ id: "limit", render: Page }],
      wrap: Page,
      after: [{ id: "info", render: Page }],
    } } } } },
  } satisfies ClientFeatures[string];
  const custom = compose({ ...app, sources: [source("desk", { policy: feature })] }, state);
  const baseline = compose({ ...app, sources: [] }, state);
  const left = attachParts(baseline.report.tree, baseline.parts, true);
  const right = attachParts(custom.report.tree, custom.parts, true);
  const order = (root: PublicNode, path: string) => inspect(root, path)?.children
    .filter(child => !child.id.includes("/")).map(child => [child.id, child.order]);
  for (const name of ["app", "settings", "settings.providers", "settings.providers.row", "settings.providers.row.usage"]) {
    expect(order(left, name)).toEqual(order(right, name));
  }
  const children = inspect(right, "settings.providers.row")?.children ?? [];
  expect(children.map(child => child.id.split(".").at(-1))).toEqual(["tile", "status", "usage", "meta", "aside", "actions"]);
  expect(children.map(child => child.order)).toEqual([0, 1, 2, 3, 4, 5]);
  expect(inspect(right, "settings.providers.row.usage")?.children.map(child => child.props.position ?? "native"))
    .toEqual(["before", "wrap", "native", "after"]);
});

test("domain-specific presentation choices validate and resolve independently without new resolver branches", () => {
  const a = source("quiet", { reads: { ui: { tools: { group: { results: "hideSuccessfulReads" } } } } });
  const b = source("full", { list: { ui: { tools: { group: { results: "all" } } } } });
  const path = "tools.group";
  const target = path + ".results";
  const config = { ...app, sources: [a, b] };
  const both = compose(config, state);
  expect(both.report.choices.find(c => c.target === target)).toMatchObject({ selected: "openwork", conflict: true });
  const pin = propose(both.report, defaultsFor(config), { target, owner: "quiet/reads" });
  const chosen = compose(config, state, pin);
  expect(chosen.parts.get(path)?.props).toMatchObject({ results: "hideSuccessfulReads" });
  expect(diff(both.report.tree, chosen.report.tree)).toEqual([
    { target, before: "openwork / native", after: "quiet/reads / hideSuccessfulReads" },
  ]);
  const restore = propose(chosen.report, pin, { target, owner: "openwork" });
  expect(compose(config, state, restore).parts.get(path)?.props).toEqual({});
  for (const value of ["silenceFailures", false, ["hideSuccessfulReads"], { all: true }]) {
    const invalid = structuredClone(a);
    const group = a.features.reads.ui?.tools;
    if (!group || typeof group === "function" || !group.group) throw new Error("Missing public group");
    Object.assign(invalid.features.reads, { ui: { tools: { group: { ...group.group, results: value } } } });
    const fallback = compose({ ...app, sources: [invalid] }, state);
    expect(fallback.report.features[0].error).toBeTruthy();
    expect(fallback.parts.size).toBe(0);
  }
});

test("service discovery accepts a generated function without running it or granting a sibling's permission", () => {
  const invoke = mock(async (id: string) => id);
  const serverFunction = Object.defineProperty(invoke, Symbol.for("@openwork/module-host/action/1"), { value: "notes.read" });
  const typed: ClientFeatures = { info: {
    ui: {
      sidebar: ({ user }) => user.can(serverFunction) && !user.can(async () => 0)
        ? { top: { label: "Read a note", href: "@note" } } : null,
      content: { "@note": Page },
    },
  } };
  const config = { ...app, sources: [source("notes", typed), source("team", typed)] };
  const view = compose(config, state);
  expect(view.sidebar.map(row => row.node.owner)).toEqual(["notes/info"]);
  expect(compose(config, { ...state, services: {} }).sidebar).toHaveLength(0);
  expect(invoke).not.toHaveBeenCalled();
});
