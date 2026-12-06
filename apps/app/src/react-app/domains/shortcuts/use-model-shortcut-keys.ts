import { useEffect, useEffectEvent, useRef } from "react";

import { markFeatureUsed } from "@/app/lib/den";
import {
  actionKeys,
  appActionDefinition,
  dispatchDictationHold,
  resolveActionBindings,
  useActionShortcutsStore,
  type ShortcutTarget,
} from "@/react-app/kernel/app-actions";
import { usePlatform } from "@/react-app/kernel/platform";
import { hasSessionNumberShortcutOwner } from "@/react-app/shell/session-number-shortcuts";

import { useModelShortcutsStore, shortcutForKeys, type Shortcut } from "./model-shortcuts-store";
import {
  chordFromEvent,
  formatChord,
  isModifierHoldBinding,
  isModifierHoldSupportedOnOs,
  keyFromEvent,
  matchesModifierHoldKey,
  modifierHoldFromEvent,
  modifierHoldStillPressed,
  resolveShortcutOs,
  type ModifierHoldBinding,
  type ShortcutOs,
} from "./shortcut-keys";

export const SHORTCUT_RECORDER_ATTRIBUTE = "data-shortcut-recorder";
export const MODIFIER_HOLD_DELAY_MS = 180;

let holdIdSequence = 0;

type RequiredModifiers = {
  meta: boolean;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
};

type ActiveChordHold = {
  kind: "chord";
  holdId: number;
  chord: string;
  primaryKey: string;
  primaryCode: string | null;
  required: RequiredModifiers;
};

type ActiveModifierHold = {
  kind: "modifier";
  holdId: number;
  chord: ModifierHoldBinding;
  modifierBinding: ModifierHoldBinding;
};

type ActiveHold = ActiveChordHold | ActiveModifierHold;

type PendingModifierHold = {
  binding: ModifierHoldBinding;
  timer: ReturnType<typeof setTimeout>;
};

function recorderActive(target: EventTarget | null) {
  if (typeof document === "undefined") return false;
  if (target instanceof Element && target.closest(`[${SHORTCUT_RECORDER_ATTRIBUTE}]`)) return true;
  return document.querySelector(`[${SHORTCUT_RECORDER_ATTRIBUTE}="recording"]`) !== null;
}

function isExternalEditable(target: EventTarget | null): boolean {
  const element = target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
  if (!element) return false;
  if (element.closest("[data-composer-root]")) return false;
  if (element.closest("input, textarea, select, .xterm")) return true;
  const editable = element.closest("[contenteditable]");
  if (!editable) return false;
  return editable.getAttribute("contenteditable") !== "false";
}

function canStartHoldAtTarget(target: EventTarget | null): boolean {
  if (typeof document === "undefined") return false;
  if (document.visibilityState === "hidden") return false;
  if (recorderActive(target)) return false;
  if (hasSessionNumberShortcutOwner(document)) return false;
  if (isExternalEditable(target) || isExternalEditable(document.activeElement)) return false;
  return true;
}

function canStartHold(event: KeyboardEvent): boolean {
  return canStartHoldAtTarget(event.target);
}

function parseHoldChord(chord: string, os: ShortcutOs): { primaryKey: string; required: RequiredModifiers } | null {
  const parts = chord.split("+").filter(Boolean);
  const primaryKey = parts.pop() ?? "";
  if (!primaryKey) return null;
  const modifiers = new Set(parts);
  return {
    primaryKey,
    required: {
      meta: os === "macos" ? modifiers.has("Mod") : modifiers.has("Meta"),
      ctrl: os === "macos" ? modifiers.has("Ctrl") : modifiers.has("Mod"),
      alt: modifiers.has("Alt"),
      shift: modifiers.has("Shift"),
    },
  };
}

function missingRequiredModifier(
  event: Pick<KeyboardEvent | MouseEvent, "metaKey" | "ctrlKey" | "altKey" | "shiftKey">,
  required: RequiredModifiers,
): boolean {
  return (
    (required.meta && !event.metaKey)
    || (required.ctrl && !event.ctrlKey)
    || (required.alt && !event.altKey)
    || (required.shift && !event.shiftKey)
  );
}

function releasedHoldKey(event: KeyboardEvent, active: ActiveChordHold): boolean {
  if (active.primaryCode && event.code && event.code === active.primaryCode) return true;
  const key = keyFromEvent(event);
  if (key && key === active.primaryKey) return true;
  if (active.required.meta && (event.key === "Meta" || event.code === "MetaLeft" || event.code === "MetaRight")) return true;
  if (active.required.ctrl && (event.key === "Control" || event.code === "ControlLeft" || event.code === "ControlRight")) return true;
  if (active.required.alt && (event.key === "Alt" || event.key === "AltGraph" || event.code === "AltLeft" || event.code === "AltRight")) return true;
  if (active.required.shift && (event.key === "Shift" || event.code === "ShiftLeft" || event.code === "ShiftRight")) return true;
  return missingRequiredModifier(event, active.required);
}

export function useModelShortcutKeys(
  onShortcut: (shortcut: Shortcut, chordLabel: string) => void,
  onAction?: (target: ShortcutTarget) => void,
  options?: { pushToTalkEnabled?: boolean },
) {
  const platform = usePlatform();
  const os = resolveShortcutOs(platform.os, typeof navigator === "undefined" ? "" : navigator.platform);
  const pushToTalkEnabled = Boolean(options?.pushToTalkEnabled);
  const holdChord = useActionShortcutsStore((state) => actionKeys(state, "dictation.hold"));
  const activeHoldRef = useRef<ActiveHold | null>(null);
  const pendingModifierHoldRef = useRef<PendingModifierHold | null>(null);

  const clearPendingModifierHold = () => {
    const pending = pendingModifierHoldRef.current;
    if (!pending) return;
    clearTimeout(pending.timer);
    pendingModifierHoldRef.current = null;
  };

  const finishActiveHold = (phase: "end" | "cancel") => {
    const active = activeHoldRef.current;
    if (!active) return;
    activeHoldRef.current = null;
    dispatchDictationHold({ phase, holdId: active.holdId });
  };

  const startPendingModifierHold = useEffectEvent((pending: PendingModifierHold) => {
    if (pendingModifierHoldRef.current !== pending) return;
    pendingModifierHoldRef.current = null;
    if (!pushToTalkEnabled || holdChord !== pending.binding || !isModifierHoldSupportedOnOs(pending.binding, os)) {
      return;
    }
    if (activeHoldRef.current) return;
    if (!canStartHoldAtTarget(document.activeElement)) return;
    holdIdSequence += 1;
    const holdId = holdIdSequence;
    const started = dispatchDictationHold({ phase: "start", holdId });
    if (!started) return;
    activeHoldRef.current = {
      kind: "modifier",
      holdId,
      chord: pending.binding,
      modifierBinding: pending.binding,
    };
    try { markFeatureUsed("dictationPushToTalk"); } catch {}
  });
  const handleKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    const pending = pendingModifierHoldRef.current;
    if (pending) {
      if (event.repeat && matchesModifierHoldKey(event, pending.binding)) return;
      clearPendingModifierHold();
    }
    const active = activeHoldRef.current;
    if (active) {
      if (active.kind === "modifier") {
        if (event.repeat && matchesModifierHoldKey(event, active.modifierBinding)) return;
        if (event.key !== "Escape" && !modifierHoldStillPressed(event, active.modifierBinding)) {
          finishActiveHold("end");
        }
      } else if (event.key !== "Escape" && missingRequiredModifier(event, active.required)) {
        finishActiveHold("end");
      }
    }
    if (pushToTalkEnabled && holdChord && isModifierHoldBinding(holdChord) && isModifierHoldSupportedOnOs(holdChord, os)) {
      if (
        !activeHoldRef.current
        && !pendingModifierHoldRef.current
        && !event.repeat
        && modifierHoldFromEvent(event, os) === holdChord
      ) {
        if (canStartHold(event)) {
          const nextPending: PendingModifierHold = {
            binding: holdChord,
            timer: setTimeout(() => startPendingModifierHold(nextPending), MODIFIER_HOLD_DELAY_MS),
          };
          pendingModifierHoldRef.current = nextPending;
        }
        return;
      }
    }
    if (!event.metaKey && !event.ctrlKey) return;
    const chord = chordFromEvent(event, os);
    if (!chord) return;

    if (pushToTalkEnabled && holdChord && chord === holdChord) {
      if (activeHoldRef.current) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (!canStartHold(event)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      const parsed = parseHoldChord(holdChord, os);
      if (!parsed) return;
      holdIdSequence += 1;
      const holdId = holdIdSequence;
      const started = dispatchDictationHold({ phase: "start", holdId });
      if (!started) return;
      activeHoldRef.current = {
        kind: "chord",
        holdId,
        chord: holdChord,
        primaryKey: parsed.primaryKey,
        primaryCode: event.code || null,
        required: parsed.required,
      };
      try { markFeatureUsed("dictationPushToTalk"); } catch {}
      return;
    }

    if (onAction && !recorderActive(event.target)) {
      const bindings = resolveActionBindings(useActionShortcutsStore.getState(), { pushToTalkEnabled });
      const target = bindings.byChord.get(chord);
      if (target?.type === "app" && appActionDefinition(target.actionId).mode === "hold") return;
      if (target || bindings.silenced.has(chord)) {
        event.preventDefault();
        event.stopPropagation();
        if (target && !event.repeat) onAction(target);
        return;
      }
    }
    const shortcut = shortcutForKeys(useModelShortcutsStore.getState().shortcuts, chord);
    if (!shortcut) return;
    if (recorderActive(event.target)) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat) return;
    onShortcut(shortcut, formatChord(chord, os));
  });

  const handleKeyUp = useEffectEvent((event: KeyboardEvent) => {
    const pending = pendingModifierHoldRef.current;
    if (pending && matchesModifierHoldKey(event, pending.binding)) {
      clearPendingModifierHold();
    }
    const active = activeHoldRef.current;
    if (!active) return;
    if (active.kind === "modifier") {
      if (matchesModifierHoldKey(event, active.modifierBinding)) finishActiveHold("end");
      return;
    }
    if (releasedHoldKey(event, active)) finishActiveHold("end");
  });

  const handlePointerModifierCheck = useEffectEvent((event: MouseEvent) => {
    const pending = pendingModifierHoldRef.current;
    if (pending && !modifierHoldStillPressed(event, pending.binding)) {
      clearPendingModifierHold();
    }
    const active = activeHoldRef.current;
    if (!active) return;
    if (active.kind === "modifier") {
      if (!modifierHoldStillPressed(event, active.modifierBinding)) finishActiveHold("end");
      return;
    }
    if (missingRequiredModifier(event, active.required)) finishActiveHold("end");
  });

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => handleKeyDown(event);
    const onKeyUp = (event: KeyboardEvent) => handleKeyUp(event);
    const onBlur = () => {
      clearPendingModifierHold();
      finishActiveHold("end");
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        clearPendingModifierHold();
        finishActiveHold("cancel");
      }
    };
    const onPointerCheck = (event: MouseEvent) => handlePointerModifierCheck(event);
    const unsubscribeShortcuts = useActionShortcutsStore.subscribe((state) => {
      const nextHoldChord = actionKeys(state, "dictation.hold");
      const pending = pendingModifierHoldRef.current;
      if (pending && nextHoldChord !== pending.binding) clearPendingModifierHold();
      const active = activeHoldRef.current;
      if (active && (!nextHoldChord || active.chord !== nextHoldChord)) finishActiveHold("cancel");
    });

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("mousemove", onPointerCheck);
    window.addEventListener("pointerdown", onPointerCheck, true);
    return () => {
      unsubscribeShortcuts();
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("mousemove", onPointerCheck);
      window.removeEventListener("pointerdown", onPointerCheck, true);
      clearPendingModifierHold();
      finishActiveHold("cancel");
    };
  }, [os, pushToTalkEnabled]);
}
