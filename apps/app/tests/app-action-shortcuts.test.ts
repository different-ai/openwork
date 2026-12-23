import { afterAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

const ownsDom = !GlobalRegistrator.isRegistered;
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
const {
  ACTION_SHORTCUTS_STORAGE_KEY,
  actionChordProblem,
  actionChordProblemMessage,
  actionKeys,
  appActionFromEvent,
  APP_ACTION_EVENT,
  DICTATION_HOLD_EVENT,
  dictationHoldFromEvent,
  parseActionShortcuts,
  resolveActionBindings,
  useActionShortcutsStore,
} = await import("../src/react-app/kernel/app-actions");
const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { PlatformProvider, createDefaultPlatform } = await import("../src/react-app/kernel/platform");
const { useAppActionPaletteItems } = await import("../src/react-app/shell/command-palette-app-actions");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
afterAll(async () => { if (ownsDom) await GlobalRegistrator.unregister(); });

const empty = { overrides: {}, skills: [] };

test("saved shortcuts drop unknown actions, malformed data and duplicate skill keys", () => {
  expect(parseActionShortcuts("nope")).toEqual(empty);
  const parsed = parseActionShortcuts({
    overrides: { "panel.toggle": "Mod+Alt+P", "made.up": "Mod+Alt+Q", "session.new": null },
    skills: [
      { id: "a", name: "review", keys: "Mod+Alt+R" },
      { id: "b", name: "deploy", keys: "Mod+Alt+R" },
      { id: "c", name: "triage", keys: "Mod+Alt+T" },
    ],
  });
  expect(parsed.overrides).toEqual({ "panel.toggle": "Mod+Alt+P", "session.new": null });
  expect(parsed.skills.map((skill) => skill.name)).toEqual(["review", "triage"]);
  expect(actionKeys(parsed, "session.new")).toBeNull();
  expect(actionKeys(parsed, "terminal.toggle")).toBe("Mod+J");
});

test("default keys run built-in handlers until they are changed", () => {
  expect(resolveActionBindings(empty)).toEqual({ byChord: new Map(), silenced: new Set() });

  const moved = resolveActionBindings({ overrides: { "terminal.toggle": "Mod+Alt+J" }, skills: [] });
  expect(moved.byChord.get("Mod+Alt+J")).toEqual({ type: "app", actionId: "terminal.toggle" });
  expect([...moved.silenced]).toEqual(["Mod+J"]);

  const cleared = resolveActionBindings({ overrides: { "session.new": null }, skills: [] });
  expect(cleared.byChord.size).toBe(0);
  expect([...cleared.silenced]).toEqual(["Mod+N"]);
});

test("a freed default key can be given to another action or a skill", () => {
  const bindings = resolveActionBindings({
    overrides: { "terminal.toggle": null, "panel.toggle": "Mod+J" },
    skills: [{ id: "s", name: "review", keys: "Mod+Alt+R" }],
  });
  expect(bindings.byChord.get("Mod+J")).toEqual({ type: "app", actionId: "panel.toggle" });
  expect(bindings.byChord.get("Mod+Alt+R")).toEqual({ type: "skill", name: "review" });
  expect(bindings.silenced.has("Mod+J")).toBe(false);
});

test("recorded keys need a modifier, avoid editing keys and are not used twice", () => {
  const state = { overrides: {}, skills: [{ id: "s", name: "review", keys: "Mod+Alt+R" }] };
  const check = (chord: string, ignore = {}) => actionChordProblem({ chord, state, takenElsewhere: [{ chord: "Mod+Alt+1", label: "GPT" }], ignore });
  expect(check("Alt+P")).toEqual({ kind: "needs_modifier" });
  expect(check("Mod+C")).toEqual({ kind: "reserved" });
  expect(check("Mod+K")).toEqual({ kind: "taken", label: "Command palette" });
  expect(check("Mod+K", { actionId: "command-palette.toggle" })).toBeNull();
  expect(check("Mod+B")).toEqual({ kind: "taken", label: "Show or hide left sidebar" });
  expect(check("Mod+Alt+R")).toEqual({ kind: "taken", label: "/review" });
  expect(check("Mod+Alt+R", { skillId: "s" })).toBeNull();
  expect(check("Mod+Alt+1")).toEqual({ kind: "taken", label: "GPT" });
  expect(check("Mod+Shift+P")).toBeNull();
});

test("the store saves overrides on this computer and resetting forgets them", () => {
  const store = useActionShortcutsStore.getState();
  store.setActionKeys("browser.open", "Mod+Shift+B");
  expect(JSON.parse(localStorage.getItem(ACTION_SHORTCUTS_STORAGE_KEY) ?? "{}").overrides).toEqual({ "browser.open": "Mod+Shift+B" });
  store.setActionKeys("session.new", "Mod+N");
  expect("session.new" in useActionShortcutsStore.getState().overrides).toBe(false);
  store.resetAction("browser.open");
  expect(useActionShortcutsStore.getState().overrides).toEqual({});
  store.saveSkill({ id: "x", name: "review", keys: "Mod+Alt+R" });
  store.saveSkill({ id: "y", name: "deploy", keys: "Mod+Alt+R" });
  expect(useActionShortcutsStore.getState().skills.map((skill) => skill.name)).toEqual(["deploy"]);
  store.removeSkill("y");
  expect(useActionShortcutsStore.getState().skills).toEqual([]);
});

test("only well-formed action events are accepted", () => {
  expect(appActionFromEvent(new Event(APP_ACTION_EVENT))).toBeNull();
  expect(appActionFromEvent(new CustomEvent(APP_ACTION_EVENT, { detail: { type: "app", actionId: "nope" } }))).toBeNull();
  expect(appActionFromEvent(new CustomEvent(APP_ACTION_EVENT, { detail: { type: "app", actionId: "dictation.toggle" } }))).toEqual({ type: "app", actionId: "dictation.toggle" });
  expect(appActionFromEvent(new CustomEvent(APP_ACTION_EVENT, { detail: { type: "skill", name: "review" } }))).toEqual({ type: "skill", name: "review" });

  expect(dictationHoldFromEvent(new Event(DICTATION_HOLD_EVENT))).toBeNull();
  expect(dictationHoldFromEvent(new CustomEvent(DICTATION_HOLD_EVENT, { detail: { phase: "nope", holdId: 1 } }))).toBeNull();
  expect(dictationHoldFromEvent(new CustomEvent(DICTATION_HOLD_EVENT, { detail: { phase: "start", holdId: 0 } }))).toBeNull();
  expect(dictationHoldFromEvent(new CustomEvent(DICTATION_HOLD_EVENT, { detail: { phase: "start", holdId: 3 } }))).toEqual({ phase: "start", holdId: 3 });
  expect(dictationHoldFromEvent(new CustomEvent(DICTATION_HOLD_EVENT, { detail: { phase: "end", holdId: 3 } }))).toEqual({ phase: "end", holdId: 3 });
  expect(dictationHoldFromEvent(new CustomEvent(DICTATION_HOLD_EVENT, { detail: { phase: "cancel", holdId: 3 } }))).toEqual({ phase: "cancel", holdId: 3 });
});

test("dictation.hold stores bindings, obeys pushToTalkEnabled in bindings/conflicts, and rejects hold-reserved keys", () => {
  const parsed = parseActionShortcuts({
    overrides: { "dictation.hold": "Mod+Alt+D" },
    skills: [],
  });
  expect(parsed.overrides).toEqual({ "dictation.hold": "Mod+Alt+D" });
  expect(actionKeys(empty, "dictation.hold")).toBeNull();
  expect(actionKeys(parsed, "dictation.hold")).toBe("Mod+Alt+D");

  const enabledBindings = resolveActionBindings(parsed, { pushToTalkEnabled: true });
  expect(enabledBindings.byChord.get("Mod+Alt+D")).toEqual({ type: "app", actionId: "dictation.hold" });

  const disabledBindings = resolveActionBindings(parsed, { pushToTalkEnabled: false });
  expect(disabledBindings.byChord.has("Mod+Alt+D")).toBe(false);

  expect(actionChordProblem(
    { chord: "Mod+Alt+D", state: parsed, takenElsewhere: [], ignore: { actionId: "panel.toggle" } },
    { pushToTalkEnabled: true },
  )).toEqual({ kind: "taken", label: "Hold to dictate" });
  expect(actionChordProblem(
    { chord: "Mod+Alt+D", state: parsed, takenElsewhere: [], ignore: { actionId: "panel.toggle" } },
    { pushToTalkEnabled: false },
  )).toBeNull();

  for (const chord of ["Mod+Alt+Escape", "Mod+Shift+Enter", "Mod+Alt+Tab", "Mod+Shift+Backspace", "Mod+Alt+Delete", "Ctrl+Shift+Enter"]) {
    expect(actionChordProblem({ chord, state: empty, takenElsewhere: [], ignore: { actionId: "dictation.hold" } })).toEqual({ kind: "reserved" });
  }
  expect(actionChordProblem({ chord: "Mod+Alt+D", state: empty, takenElsewhere: [], ignore: { actionId: "dictation.hold" } })).toBeNull();
  expect(actionChordProblem({ chord: "Mod+Shift+Enter", state: empty, takenElsewhere: [], ignore: { actionId: "panel.toggle" } })).toBeNull();
});

test("modifier-only Hold bindings parse only on hold actions, drop on triggers/skills, and validate OS compatibility", () => {
  const parsedMac = parseActionShortcuts({
    overrides: {
      "dictation.hold": "Hold:AltRight",
      "panel.toggle": "Hold:AltRight",
      "dictation.toggle": "Hold:ControlRight",
    },
    skills: [
      { id: "s1", name: "review", keys: "Hold:AltRight" },
      { id: "s2", name: "deploy", keys: "Hold:ControlRight" },
      { id: "s3", name: "triage", keys: "Mod+Alt+T" },
    ],
  });
  expect(parsedMac.overrides).toEqual({ "dictation.hold": "Hold:AltRight" });
  expect(parsedMac.skills.map((skill) => skill.name)).toEqual(["triage"]);

  const parsedOther = parseActionShortcuts({
    overrides: { "dictation.hold": "Hold:ControlRight" },
    skills: [],
  });
  expect(parsedOther.overrides).toEqual({ "dictation.hold": "Hold:ControlRight" });

  const parsedInvalidHold = parseActionShortcuts({
    overrides: { "dictation.hold": "Hold:ShiftRight" },
    skills: [],
  });
  expect(parsedInvalidHold.overrides).toEqual({});

  for (const macBinding of ["Hold:AltRight", "Hold:AltLeft", "Hold:MetaRight", "Hold:ControlLeft", "Hold:ControlRight"]) {
    expect(parseActionShortcuts({ overrides: { "dictation.hold": macBinding }, skills: [] }).overrides).toEqual({
      "dictation.hold": macBinding,
    });
    expect(actionChordProblem(
      { chord: macBinding, state: empty, takenElsewhere: [], ignore: { actionId: "dictation.hold" } },
      { os: "macos" },
    )).toBeNull();
  }
  expect(actionChordProblem(
    { chord: "Hold:ControlRight", state: empty, takenElsewhere: [], ignore: { actionId: "dictation.hold" } },
    { os: "other" },
  )).toBeNull();
  expect(actionChordProblem(
    { chord: "Hold:AltRight", state: empty, takenElsewhere: [], ignore: { actionId: "dictation.hold" } },
  )).toBeNull();

  // Rejected on mismatched OS (macOS-only modifier holds on Windows/Linux)
  for (const macOnly of ["Hold:AltRight", "Hold:AltLeft", "Hold:MetaRight", "Hold:ControlLeft"]) {
    expect(actionChordProblem(
      { chord: macOnly, state: empty, takenElsewhere: [], ignore: { actionId: "dictation.hold" } },
      { os: "other" },
    )).toEqual({ kind: "unsupported_modifier" });
  }
  expect(actionChordProblemMessage({ kind: "unsupported_modifier" }, "macos")).toBe(
    "Use Right ⌥, Left ⌥, Right ⌘, or ⌃ alone, or combine ⌘ or ⌃ with a key.",
  );
  expect(actionChordProblemMessage({ kind: "unsupported_modifier" }, "other")).toBe(
    "Use Right Ctrl alone, or combine Ctrl with a key.",
  );

  // Rejected on non-hold actions and skills
  expect(actionChordProblem(
    { chord: "Hold:AltRight", state: empty, takenElsewhere: [], ignore: { actionId: "panel.toggle" } },
    { os: "macos" },
  )).toEqual({ kind: "needs_modifier" });
  expect(actionChordProblem(
    { chord: "Hold:ControlRight", state: empty, takenElsewhere: [], ignore: { skillId: "s1" } },
    { os: "other" },
  )).toEqual({ kind: "needs_modifier" });

  // Taken conflict still applies
  expect(actionChordProblem(
    { chord: "Hold:AltRight", state: empty, takenElsewhere: [{ chord: "Hold:AltRight", label: "Other action" }], ignore: { actionId: "dictation.hold" } },
    { os: "macos" },
  )).toEqual({ kind: "taken", label: "Other action" });
});

test("dictation.hold is excluded from Command Palette items", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  let items: ReturnType<typeof useAppActionPaletteItems> = [];
  function Probe() {
    items = useAppActionPaletteItems({ run: () => {}, close: () => {} });
    return null;
  }
  useActionShortcutsStore.getState().setActionKeys("dictation.hold", "Mod+Alt+D");
  try {
    await act(async () => {
      root.render(
        createElement(
          PlatformProvider,
          { value: { ...createDefaultPlatform(), os: "macos" } },
          createElement(Probe),
        ),
      );
    });
    expect(items.some((item) => item.id === "app-action.dictation.hold")).toBe(false);
    expect(items.some((item) => item.id === "app-action.dictation.toggle")).toBe(true);
  } finally {
    await act(async () => { root.unmount(); });
    useActionShortcutsStore.getState().resetAction("dictation.hold");
    container.remove();
  }
});
