import {
  MODIFIER_HOLD_BINDINGS,
  isModifierHoldBinding,
  isModifierHoldSupportedOnOs,
  type ModifierHoldBinding,
  type ShortcutOs,
} from "@/react-app/kernel/app-actions";
import { t } from "@/i18n";

export {
  MODIFIER_HOLD_BINDINGS,
  isModifierHoldBinding,
  isModifierHoldSupportedOnOs,
  type ModifierHoldBinding,
  type ShortcutOs,
};

export type ShortcutKeyEvent = Pick<
  KeyboardEvent,
  "altKey" | "ctrlKey" | "metaKey" | "shiftKey" | "key" | "code"
> & {
  location?: number;
  repeat?: boolean;
  getModifierState?: (key: string) => boolean;
};

function matchesSidedModifier(
  event: ShortcutKeyEvent,
  spec: { code: string; oppositeCode: string; key: string; location: 1 | 2; oppositeLocation: 1 | 2 },
): boolean {
  if (event.location === spec.oppositeLocation || event.code === spec.oppositeCode) return false;
  return (
    (event.code === spec.code
      && (event.location === undefined || event.location === 0 || event.location === spec.location)
      && (event.key === spec.key || event.key === ""))
    || (!event.code && event.key === spec.key && event.location === spec.location)
  );
}

export function matchesModifierHoldKey(event: ShortcutKeyEvent, binding: ModifierHoldBinding): boolean {
  if (event.key === "AltGraph" || event.getModifierState?.("AltGraph")) return false;
  switch (binding) {
    case "Hold:AltRight":
      return matchesSidedModifier(event, { code: "AltRight", oppositeCode: "AltLeft", key: "Alt", location: 2, oppositeLocation: 1 });
    case "Hold:AltLeft":
      return matchesSidedModifier(event, { code: "AltLeft", oppositeCode: "AltRight", key: "Alt", location: 1, oppositeLocation: 2 });
    case "Hold:MetaRight":
      return matchesSidedModifier(event, { code: "MetaRight", oppositeCode: "MetaLeft", key: "Meta", location: 2, oppositeLocation: 1 });
    case "Hold:ControlLeft":
      return matchesSidedModifier(event, { code: "ControlLeft", oppositeCode: "ControlRight", key: "Control", location: 1, oppositeLocation: 2 });
    case "Hold:ControlRight":
      return matchesSidedModifier(event, { code: "ControlRight", oppositeCode: "ControlLeft", key: "Control", location: 2, oppositeLocation: 1 });
  }
}

export function modifierHoldFromEvent(event: ShortcutKeyEvent, os: ShortcutOs): ModifierHoldBinding | null {
  if (event.key === "AltGraph" || event.getModifierState?.("AltGraph")) return null;
  if (os === "macos") {
    if (!event.metaKey && !event.ctrlKey && !event.shiftKey) {
      if (matchesModifierHoldKey(event, "Hold:AltRight")) return "Hold:AltRight";
      if (matchesModifierHoldKey(event, "Hold:AltLeft")) return "Hold:AltLeft";
    }
    if (!event.altKey && !event.ctrlKey && !event.shiftKey && matchesModifierHoldKey(event, "Hold:MetaRight")) {
      return "Hold:MetaRight";
    }
    if (!event.metaKey && !event.altKey && !event.shiftKey) {
      if (matchesModifierHoldKey(event, "Hold:ControlLeft")) return "Hold:ControlLeft";
      if (matchesModifierHoldKey(event, "Hold:ControlRight")) return "Hold:ControlRight";
    }
    return null;
  }
  if (event.metaKey || event.altKey || event.shiftKey) return null;
  return matchesModifierHoldKey(event, "Hold:ControlRight") ? "Hold:ControlRight" : null;
}

export function modifierHoldStillPressed(
  event: Pick<KeyboardEvent | MouseEvent, "altKey" | "ctrlKey" | "metaKey">,
  binding: ModifierHoldBinding,
): boolean {
  switch (binding) {
    case "Hold:AltRight":
    case "Hold:AltLeft":
      return event.altKey;
    case "Hold:MetaRight":
      return event.metaKey;
    case "Hold:ControlLeft":
    case "Hold:ControlRight":
      return event.ctrlKey;
  }
}

const MODIFIER_ORDER = ["Mod", "Ctrl", "Meta", "Alt", "Shift"] as const;
type ShortcutModifier = (typeof MODIFIER_ORDER)[number];

const MODIFIER_KEYS = new Set(["Meta", "Control", "Alt", "AltGraph", "Shift", "OS", "Hyper", "Super", "CapsLock", "Fn"]);

export function resolveShortcutOs(
  os: "macos" | "windows" | "linux" | undefined,
  navigatorPlatform: string,
): ShortcutOs {
  if (os === "macos" || (os === undefined && /Mac/i.test(navigatorPlatform))) return "macos";
  return "other";
}

export function keyFromEvent(event: ShortcutKeyEvent): string | null {
  const code = event.code ?? "";
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter?.[1]) return letter[1];
  const digit = /^(?:Digit|Numpad)([0-9])$/.exec(code);
  if (digit?.[1]) return digit[1];
  const key = event.key ?? "";
  if (!key || MODIFIER_KEYS.has(key)) return null;
  if (key.length === 1) return key.toUpperCase();
  return key;
}

export function chordFromEvent(event: ShortcutKeyEvent, os: ShortcutOs): string | null {
  if (event.getModifierState?.("AltGraph")) return null;
  const key = keyFromEvent(event);
  if (!key) return null;
  const modifiers = new Set<ShortcutModifier>();
  if (os === "macos") {
    if (event.metaKey) modifiers.add("Mod");
    if (event.ctrlKey) modifiers.add("Ctrl");
  } else {
    if (event.ctrlKey) modifiers.add("Mod");
    if (event.metaKey) modifiers.add("Meta");
  }
  if (event.altKey) modifiers.add("Alt");
  if (event.shiftKey) modifiers.add("Shift");
  return [...MODIFIER_ORDER.filter((modifier) => modifiers.has(modifier)), key].join("+");
}

function splitChord(chord: string) {
  const parts = chord.split("+").filter(Boolean);
  const key = parts.pop() ?? "";
  return { modifiers: new Set(parts), key };
}

const MAC_SYMBOLS: Record<string, string> = { Ctrl: "⌃", Alt: "⌥", Shift: "⇧", Mod: "⌘" };
const MAC_SYMBOL_ORDER = ["Ctrl", "Alt", "Shift", "Mod"];

export function formatChord(chord: string, os: ShortcutOs): string {
  if (chord === "Hold:AltRight") return os === "macos" ? t("shortcuts.right") : t("shortcuts.right_alt");
  if (chord === "Hold:AltLeft") return os === "macos" ? t("shortcuts.left") : t("shortcuts.left_alt");
  if (chord === "Hold:MetaRight") return os === "macos" ? t("shortcuts.right_2") : t("shortcuts.right_meta");
  if (chord === "Hold:ControlLeft") return os === "macos" ? t("shortcuts.left_2") : t("shortcuts.left_ctrl");
  if (chord === "Hold:ControlRight") return os === "macos" ? t("shortcuts.right_3") : t("shortcuts.right_ctrl");
  const { modifiers, key } = splitChord(chord);
  if (os === "macos") {
    return `${MAC_SYMBOL_ORDER.filter((modifier) => modifiers.has(modifier)).map((modifier) => MAC_SYMBOLS[modifier]).join("")}${key}`;
  }
  const names: Record<string, string> = { Mod: "Ctrl", Meta: "Win", Alt: "Alt", Shift: "Shift" };
  return [...MODIFIER_ORDER.filter((modifier) => modifiers.has(modifier)).map((modifier) => names[modifier] ?? modifier), key].join("+");
}

const BUILT_IN_CHORDS: ReadonlyArray<{ chord: string; label: string; os?: ShortcutOs }> = [
  { chord: "Mod+Shift+F", get label() { return t("session.cmd_sessions_title"); } },
  { chord: "Mod+Shift+T", get label() { return t("shortcuts.previous_tab"); } },
  { chord: "Mod+Shift+E", get label() { return t("session_management.archive_session"); } },
  { chord: "Ctrl+Shift+M", get label() { return t("common.next_saved_model"); }, os: "macos" },
  { chord: "Mod+Shift+M", get label() { return t("common.next_saved_model"); }, os: "other" },
  { chord: "Ctrl+Shift+T", get label() { return t("shortcuts.cycle_reasoning_backward"); }, os: "macos" },
  { chord: "Mod+Alt+T", get label() { return t("common.cycle_reasoning"); }, os: "other" },
  { chord: "Mod+Alt+Shift+T", get label() { return t("shortcuts.cycle_reasoning_backward"); }, os: "other" },
  { chord: "Mod+Alt+/", get label() { return t("common.change_model"); } },
  { chord: "Ctrl+Shift+F", get label() { return t("common.toggle_fast"); }, os: "macos" },
  { chord: "Mod+Alt+F", get label() { return t("common.toggle_fast"); }, os: "other" },
];

export function builtInChords(os: ShortcutOs): Array<{ chord: string; label: string }> {
  return BUILT_IN_CHORDS.filter((entry) => !entry.os || entry.os === os).map(({ chord, label }) => ({ chord, label }));
}

export type ChordProblem =
  | { kind: "needs_modifier" }
  | { kind: "built_in"; label: string };

export function chordProblem(chord: string, os: ShortcutOs): ChordProblem | null {
  const { modifiers, key } = splitChord(chord);
  if (!key) return { kind: "needs_modifier" };
  const primary = modifiers.has("Mod") || modifiers.has("Ctrl");
  const secondary = modifiers.has("Alt") || modifiers.has("Shift");
  if (!primary || !secondary) return { kind: "needs_modifier" };
  const builtIn = BUILT_IN_CHORDS.find((entry) => entry.chord === chord && (!entry.os || entry.os === os));
  return builtIn ? { kind: "built_in", label: builtIn.label } : null;
}

export function nextFreeChord(taken: ReadonlySet<string>): string | null {
  for (let digit = 1; digit <= 9; digit += 1) {
    const chord = `Mod+Alt+${digit}`;
    if (!taken.has(chord)) return chord;
  }
  return null;
}
