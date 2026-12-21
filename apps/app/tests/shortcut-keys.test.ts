import { expect, test } from "bun:test";

import {
  MODIFIER_HOLD_BINDINGS,
  formatChord,
  isModifierHoldBinding,
  isModifierHoldSupportedOnOs,
  matchesModifierHoldKey,
  modifierHoldFromEvent,
  modifierHoldStillPressed,
  type ShortcutKeyEvent,
} from "../src/react-app/domains/shortcuts/shortcut-keys";

function keyEvent(overrides: Partial<ShortcutKeyEvent> = {}): ShortcutKeyEvent {
  return {
    key: "",
    code: "",
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    ...overrides,
  };
}

test("modifier hold binding grammar and OS compatibility", () => {
  expect(MODIFIER_HOLD_BINDINGS).toEqual([
    "Hold:AltRight",
    "Hold:AltLeft",
    "Hold:MetaRight",
    "Hold:ControlLeft",
    "Hold:ControlRight",
  ]);

  expect(isModifierHoldBinding("Hold:AltRight")).toBe(true);
  expect(isModifierHoldBinding("Hold:AltLeft")).toBe(true);
  expect(isModifierHoldBinding("Hold:MetaRight")).toBe(true);
  expect(isModifierHoldBinding("Hold:ControlLeft")).toBe(true);
  expect(isModifierHoldBinding("Hold:ControlRight")).toBe(true);
  expect(isModifierHoldBinding("Hold:MetaLeft")).toBe(false);
  expect(isModifierHoldBinding("Hold:ShiftRight")).toBe(false);
  expect(isModifierHoldBinding("Mod+Alt+D")).toBe(false);
  expect(isModifierHoldBinding("")).toBe(false);

  for (const binding of MODIFIER_HOLD_BINDINGS) {
    expect(isModifierHoldSupportedOnOs(binding, "macos")).toBe(true);
  }
  expect(isModifierHoldSupportedOnOs("Hold:AltRight", "other")).toBe(false);
  expect(isModifierHoldSupportedOnOs("Hold:AltLeft", "other")).toBe(false);
  expect(isModifierHoldSupportedOnOs("Hold:MetaRight", "other")).toBe(false);
  expect(isModifierHoldSupportedOnOs("Hold:ControlLeft", "other")).toBe(false);
  expect(isModifierHoldSupportedOnOs("Hold:ControlRight", "other")).toBe(true);
});

test("modifierHoldFromEvent matches supported sided modifiers on macOS and rejects MetaLeft, Shift, AltGraph, and extra modifiers", () => {
  expect(modifierHoldFromEvent(keyEvent({ key: "Alt", code: "AltRight", location: 2, altKey: true }), "macos")).toBe("Hold:AltRight");
  expect(modifierHoldFromEvent(keyEvent({ key: "Alt", code: "AltRight", location: 0, altKey: true }), "macos")).toBe("Hold:AltRight");
  expect(modifierHoldFromEvent(keyEvent({ key: "Alt", code: "AltRight", altKey: true }), "macos")).toBe("Hold:AltRight");
  expect(modifierHoldFromEvent(keyEvent({ key: "", code: "AltRight", location: 2, altKey: true }), "macos")).toBe("Hold:AltRight");
  expect(modifierHoldFromEvent(keyEvent({ key: "Alt", code: "", location: 2, altKey: true }), "macos")).toBe("Hold:AltRight");

  expect(modifierHoldFromEvent(keyEvent({ key: "Alt", code: "AltLeft", location: 1, altKey: true }), "macos")).toBe("Hold:AltLeft");
  expect(modifierHoldFromEvent(keyEvent({ key: "Alt", code: "", location: 1, altKey: true }), "macos")).toBe("Hold:AltLeft");
  expect(modifierHoldFromEvent(keyEvent({ key: "Meta", code: "MetaRight", location: 2, metaKey: true }), "macos")).toBe("Hold:MetaRight");
  expect(modifierHoldFromEvent(keyEvent({ key: "Meta", code: "", location: 2, metaKey: true }), "macos")).toBe("Hold:MetaRight");
  expect(modifierHoldFromEvent(keyEvent({ key: "Control", code: "ControlLeft", location: 1, ctrlKey: true }), "macos")).toBe("Hold:ControlLeft");
  expect(modifierHoldFromEvent(keyEvent({ key: "Control", code: "ControlRight", location: 2, ctrlKey: true }), "macos")).toBe("Hold:ControlRight");

  // Rejects MetaLeft, Shift, ambiguous location 0 without code, mismatched code/location, AltGraph, and extra modifiers
  expect(modifierHoldFromEvent(keyEvent({ key: "Meta", code: "MetaLeft", location: 1, metaKey: true }), "macos")).toBeNull();
  expect(modifierHoldFromEvent(keyEvent({ key: "Shift", code: "ShiftRight", location: 2, shiftKey: true }), "macos")).toBeNull();
  expect(modifierHoldFromEvent(keyEvent({ key: "Alt", code: "AltRight", location: 1, altKey: true }), "macos")).toBeNull();
  expect(modifierHoldFromEvent(keyEvent({ key: "Alt", code: "AltLeft", location: 2, altKey: true }), "macos")).toBeNull();
  expect(modifierHoldFromEvent(keyEvent({ key: "Alt", code: "", location: 0, altKey: true }), "macos")).toBeNull();
  expect(modifierHoldFromEvent(keyEvent({ key: "AltGraph", code: "AltRight", location: 2, altKey: true }), "macos")).toBeNull();
  expect(modifierHoldFromEvent(keyEvent({
    key: "Alt",
    code: "AltRight",
    location: 2,
    altKey: true,
    getModifierState: (state) => state === "AltGraph",
  }), "macos")).toBeNull();
  expect(modifierHoldFromEvent(keyEvent({ key: "Alt", code: "AltRight", location: 2, altKey: true, metaKey: true }), "macos")).toBeNull();
  expect(modifierHoldFromEvent(keyEvent({ key: "Meta", code: "MetaRight", location: 2, metaKey: true, shiftKey: true }), "macos")).toBeNull();
  expect(modifierHoldFromEvent(keyEvent({ key: "Control", code: "ControlLeft", location: 1, ctrlKey: true, altKey: true }), "macos")).toBeNull();
});

test("modifierHoldFromEvent matches Right Ctrl on other OSes and rejects AltRight, AltGraph, ControlLeft, Compose/Dead, and extra modifiers", () => {
  expect(modifierHoldFromEvent(keyEvent({ key: "Control", code: "ControlRight", location: 2, ctrlKey: true }), "other")).toBe("Hold:ControlRight");
  expect(modifierHoldFromEvent(keyEvent({ key: "Control", code: "ControlRight", location: 0, ctrlKey: true }), "other")).toBe("Hold:ControlRight");
  expect(modifierHoldFromEvent(keyEvent({ key: "Control", code: "ControlRight", ctrlKey: true }), "other")).toBe("Hold:ControlRight");
  expect(modifierHoldFromEvent(keyEvent({ key: "", code: "ControlRight", location: 2, ctrlKey: true }), "other")).toBe("Hold:ControlRight");
  expect(modifierHoldFromEvent(keyEvent({ key: "Control", code: "", location: 2, ctrlKey: true }), "other")).toBe("Hold:ControlRight");

  // Rejects AltRight/AltGraph on Windows/Linux
  expect(modifierHoldFromEvent(keyEvent({ key: "Alt", code: "AltRight", location: 2, altKey: true }), "other")).toBeNull();
  expect(modifierHoldFromEvent(keyEvent({ key: "AltGraph", code: "AltRight", location: 2, ctrlKey: true, altKey: true }), "other")).toBeNull();
  expect(modifierHoldFromEvent(keyEvent({
    key: "Control",
    code: "ControlRight",
    location: 2,
    ctrlKey: true,
    getModifierState: (state) => state === "AltGraph",
  }), "other")).toBeNull();

  // Rejects ControlLeft and location 1
  expect(modifierHoldFromEvent(keyEvent({ key: "Control", code: "ControlLeft", location: 1, ctrlKey: true }), "other")).toBeNull();
  expect(modifierHoldFromEvent(keyEvent({ key: "Control", code: "ControlRight", location: 1, ctrlKey: true }), "other")).toBeNull();
  expect(modifierHoldFromEvent(keyEvent({ key: "Control", code: "", location: 1, ctrlKey: true }), "other")).toBeNull();

  // Rejects Linux Compose/Dead remapped ControlRight
  expect(modifierHoldFromEvent(keyEvent({ key: "Compose", code: "ControlRight", location: 2, ctrlKey: false }), "other")).toBeNull();
  expect(modifierHoldFromEvent(keyEvent({ key: "Dead", code: "ControlRight", location: 2, ctrlKey: false }), "other")).toBeNull();

  // Rejects extra modifiers
  expect(modifierHoldFromEvent(keyEvent({ key: "Control", code: "ControlRight", location: 2, ctrlKey: true, shiftKey: true }), "other")).toBeNull();
  expect(modifierHoldFromEvent(keyEvent({ key: "Control", code: "ControlRight", location: 2, ctrlKey: true, altKey: true }), "other")).toBeNull();
  expect(modifierHoldFromEvent(keyEvent({ key: "Control", code: "ControlRight", location: 2, ctrlKey: true, metaKey: true }), "other")).toBeNull();
});

test("matchesModifierHoldKey matches sided keyup/repeat even with other modifiers held, and rejects wrong side/key", () => {
  expect(matchesModifierHoldKey(keyEvent({ key: "Alt", code: "AltRight", location: 2, shiftKey: true }), "Hold:AltRight")).toBe(true);
  expect(matchesModifierHoldKey(keyEvent({ key: "Alt", code: "AltLeft", location: 1 }), "Hold:AltRight")).toBe(false);
  expect(matchesModifierHoldKey(keyEvent({ key: "AltGraph", code: "AltRight", location: 2 }), "Hold:AltRight")).toBe(false);
  expect(matchesModifierHoldKey(keyEvent({ key: "Control", code: "ControlRight", location: 2 }), "Hold:AltRight")).toBe(false);

  expect(matchesModifierHoldKey(keyEvent({ key: "Control", code: "ControlRight", location: 2, shiftKey: true }), "Hold:ControlRight")).toBe(true);
  expect(matchesModifierHoldKey(keyEvent({ key: "Control", code: "ControlLeft", location: 1 }), "Hold:ControlRight")).toBe(false);
  expect(matchesModifierHoldKey(keyEvent({ key: "Compose", code: "ControlRight", location: 2 }), "Hold:ControlRight")).toBe(false);
  expect(matchesModifierHoldKey(keyEvent({ key: "Dead", code: "ControlRight", location: 2 }), "Hold:ControlRight")).toBe(false);
});

test("modifierHoldStillPressed checks the matching modifier flag", () => {
  expect(modifierHoldStillPressed({ altKey: true, ctrlKey: false, metaKey: false }, "Hold:AltRight")).toBe(true);
  expect(modifierHoldStillPressed({ altKey: true, ctrlKey: false, metaKey: false }, "Hold:AltLeft")).toBe(true);
  expect(modifierHoldStillPressed({ altKey: false, ctrlKey: true, metaKey: false }, "Hold:AltRight")).toBe(false);
  expect(modifierHoldStillPressed({ altKey: false, ctrlKey: false, metaKey: true }, "Hold:MetaRight")).toBe(true);
  expect(modifierHoldStillPressed({ altKey: false, ctrlKey: true, metaKey: false }, "Hold:MetaRight")).toBe(false);
  expect(modifierHoldStillPressed({ altKey: false, ctrlKey: true, metaKey: false }, "Hold:ControlLeft")).toBe(true);
  expect(modifierHoldStillPressed({ altKey: false, ctrlKey: true, metaKey: false }, "Hold:ControlRight")).toBe(true);
  expect(modifierHoldStillPressed({ altKey: true, ctrlKey: false, metaKey: false }, "Hold:ControlRight")).toBe(false);
});

test("formatChord formats modifier-only hold bindings per OS", () => {
  expect(formatChord("Hold:AltRight", "macos")).toBe("Right ⌥");
  expect(formatChord("Hold:AltRight", "other")).toBe("Right Alt");
  expect(formatChord("Hold:AltLeft", "macos")).toBe("Left ⌥");
  expect(formatChord("Hold:AltLeft", "other")).toBe("Left Alt");
  expect(formatChord("Hold:MetaRight", "macos")).toBe("Right ⌘");
  expect(formatChord("Hold:MetaRight", "other")).toBe("Right Meta");
  expect(formatChord("Hold:ControlLeft", "macos")).toBe("Left ⌃");
  expect(formatChord("Hold:ControlLeft", "other")).toBe("Left Ctrl");
  expect(formatChord("Hold:ControlRight", "macos")).toBe("Right ⌃");
  expect(formatChord("Hold:ControlRight", "other")).toBe("Right Ctrl");
  expect(formatChord("Mod+Alt+D", "macos")).toBe("⌥⌘D");
  expect(formatChord("Mod+Alt+D", "other")).toBe("Ctrl+Alt+D");
});
