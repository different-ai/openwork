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
import { chordFromEvent, formatChord, keyFromEvent, resolveShortcutOs, type ShortcutOs } from "./shortcut-keys";

export const SHORTCUT_RECORDER_ATTRIBUTE = "data-shortcut-recorder";

let holdIdSequence = 0;

type RequiredModifiers = {
  meta: boolean;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
};

type ActiveHold = {
  holdId: number;
  chord: string;
  primaryKey: string;
  primaryCode: string | null;
  required: RequiredModifiers;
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

function canStartHold(event: KeyboardEvent): boolean {
  if (typeof document === "undefined") return false;
  if (recorderActive(event.target)) return false;
  if (hasSessionNumberShortcutOwner(document)) return false;
  if (isExternalEditable(event.target) || isExternalEditable(document.activeElement)) return false;
  return true;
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

function releasedHoldKey(event: KeyboardEvent, active: ActiveHold): boolean {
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

  const finishActiveHold = (phase: "end" | "cancel") => {
    const active = activeHoldRef.current;
    if (!active) return;
    activeHoldRef.current = null;
    dispatchDictationHold({ phase, holdId: active.holdId });
  };

  const handleKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    if (activeHoldRef.current && event.key !== "Escape" && missingRequiredModifier(event, activeHoldRef.current.required)) {
      finishActiveHold("end");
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
    const active = activeHoldRef.current;
    if (!active) return;
    if (releasedHoldKey(event, active)) finishActiveHold("end");
  });

  const handlePointerModifierCheck = useEffectEvent((event: MouseEvent) => {
    const active = activeHoldRef.current;
    if (!active) return;
    if (missingRequiredModifier(event, active.required)) finishActiveHold("end");
  });

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => handleKeyDown(event);
    const onKeyUp = (event: KeyboardEvent) => handleKeyUp(event);
    const onBlur = () => finishActiveHold("end");
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") finishActiveHold("cancel");
    };
    const onPointerCheck = (event: MouseEvent) => handlePointerModifierCheck(event);
    const unsubscribeShortcuts = useActionShortcutsStore.subscribe((state) => {
      const active = activeHoldRef.current;
      if (!active) return;
      const nextHoldChord = actionKeys(state, "dictation.hold");
      if (!nextHoldChord || active.chord !== nextHoldChord) finishActiveHold("cancel");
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
      finishActiveHold("cancel");
    };
  }, [os, pushToTalkEnabled]);
}
