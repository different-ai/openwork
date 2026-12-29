import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { useDesktopFeature } from "@/react-app/domains/session/status/use-desktop-feature";
import { actionKeys, useActionShortcutsStore } from "../kernel/app-actions";
import { usePlatform } from "../kernel/platform";
import {
  createSessionNumberHintReveal,
  getSessionNumberShortcutIntent,
  hasSessionNumberShortcutOwner,
  isRightControlEvent,
  isRightMetaEvent,
  isSessionNumberModifierKey,
  isSessionNumberModifierPressed,
  nextSessionNumberModifierHeld,
  readVisibleSessionNumberShortcutTargets,
  resolveSessionNumberShortcutOs,
  sameSessionNumberShortcutTargets,
  type SessionNumberShortcutOs,
  type SessionNumberShortcutTarget,
  type SessionNumberShortcutTransition,
} from "./session-number-shortcuts";
import {
  getThinkingModeShortcutDirection,
  resolveThinkingModeShortcutOs,
  type ThinkingModeShortcutDirection,
} from "./thinking-mode-shortcut";
import { isFavoriteModelShortcut } from "./favorite-model-shortcut";
import { isCycleModelSourceShortcut } from "@/react-app/domains/models/model-catalog";
import { isFastModeShortcut } from "./fast-mode-shortcut";
import { isNewSessionShortcut } from "./new-session-shortcut";
import { isArchiveSessionShortcut } from "./archive-session-shortcut";

const NO_SESSION_NUMBER_TARGETS: readonly SessionNumberShortcutTarget[] = [];

export type UseShellShortcutsInput = {
  onCreateNewSession: () => void;
  onNextSessionTab?: () => void;
  onPrevSessionTab?: () => void;
  onCycleThinkingMode?: (direction: ThinkingModeShortcutDirection) => void;
  onCycleFavoriteModel?: () => void;
  onCycleModelSource?: () => void;
  onToggleFastMode?: () => void;
  onToggleArchiveSession?: () => void;
};

export function useCommandPaletteShortcut(enabled = true) {
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const handleCommandPaletteShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (!enabled || event.defaultPrevented) return;
    const isMac = typeof navigator !== "undefined" && /Mac/i.test(navigator.platform);
    const mod = isMac ? event.metaKey : event.ctrlKey;
    if (!mod || event.shiftKey || event.altKey || event.key?.toLowerCase() !== "k") return;
    event.preventDefault();
    setCommandPaletteOpen((value) => !value);
  });

  useEffect(() => {
    if (!enabled) return;
    const handler = (event: KeyboardEvent) => handleCommandPaletteShortcut(event);
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [enabled]);

  return { commandPaletteOpen, setCommandPaletteOpen };
}

export function useNewSessionShortcut(onCreate?: () => void) {
  const platform = usePlatform();
  const enabled = Boolean(onCreate);
  const handle = useEffectEvent((event: KeyboardEvent) => {
    if (!onCreate || event.defaultPrevented) return;
    if (!isNewSessionShortcut(event, resolveSessionNumberShortcutOs(platform.os, navigator.platform))) return;
    if (hasSessionNumberShortcutOwner(document)) return;
    event.preventDefault();
    if (!event.repeat) onCreate();
  });
  useEffect(() => {
    if (!enabled) return;
    const handler = (event: KeyboardEvent) => handle(event);
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, [enabled]);
}

export function useShellShortcuts(input: UseShellShortcutsInput) {
  const platform = usePlatform();
  const {
    onCreateNewSession,
    onNextSessionTab,
    onPrevSessionTab,
    onCycleThinkingMode,
    onCycleFavoriteModel,
    onToggleFastMode,
  } = input;
  const { commandPaletteOpen, setCommandPaletteOpen } = useCommandPaletteShortcut();
  const [sessionSearchOpen, setSessionSearchOpen] = useState(false);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [sessionNumberModifierHeld, setSessionNumberModifierHeld] = useState(false);
  const [sessionNumberTargets, setSessionNumberTargets] = useState<SessionNumberShortcutTarget[]>([]);
  const sessionNumberCancelledRef = useRef(false);
  const sessionNumberModifierHeldRef = useRef(false);
  const [sessionNumberHintsVisible, setSessionNumberHintsVisible] = useState(false);
  const [sessionNumberHintReveal] = useState(() => createSessionNumberHintReveal({
    onChange: setSessionNumberHintsVisible,
  }));
  const sessionNumberOs: SessionNumberShortcutOs = resolveSessionNumberShortcutOs(
    platform.os,
    typeof navigator === "undefined" ? "" : navigator.platform,
  );
  const thinkingModeShortcutOs = resolveThinkingModeShortcutOs(
    platform.os,
    typeof navigator === "undefined" ? "" : navigator.platform,
  );
  const pushToTalkEnabled = useDesktopFeature("dictationPushToTalk");
  const dictationHoldKeys = useActionShortcutsStore((state) => actionKeys(state, "dictation.hold"));
  const ignoreRightControl = sessionNumberOs !== "macos" && pushToTalkEnabled && dictationHoldKeys === "Hold:ControlRight";
  const ignoreRightMeta = sessionNumberOs === "macos" && pushToTalkEnabled && dictationHoldKeys === "Hold:MetaRight";

  const clearSessionNumberShortcuts = useEffectEvent((
    cancelUntilRelease: boolean,
    transition: SessionNumberShortcutTransition,
  ) => {
    sessionNumberCancelledRef.current = cancelUntilRelease;
    const modifierHeld = nextSessionNumberModifierHeld(transition);
    sessionNumberModifierHeldRef.current = modifierHeld;
    setSessionNumberModifierHeld(modifierHeld);
    sessionNumberHintReveal.release();
    setSessionNumberTargets((current) => current.length === 0 ? current : []);
  });

  const refreshSessionNumberShortcuts = useEffectEvent(() => {
    if (hasSessionNumberShortcutOwner(document)) {
      clearSessionNumberShortcuts(true, "owner-change");
      return [];
    }
    const targets = readVisibleSessionNumberShortcutTargets(document);
    sessionNumberModifierHeldRef.current = true;
    setSessionNumberModifierHeld(true);
    sessionNumberHintReveal.hold();
    setSessionNumberTargets((current) => (
      sameSessionNumberShortcutTargets(current, targets) ? current : targets
    ));
    return targets;
  });

  const handleGlobalShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented) return;
    if (isCycleModelSourceShortcut(event)) {
      event.preventDefault();
      if (!event.repeat) input.onCycleModelSource?.();
      return;
    }
    if (isFavoriteModelShortcut(event)) {
      event.preventDefault();
      if (!event.repeat) onCycleFavoriteModel?.();
      return;
    }
    if (isFastModeShortcut(event, thinkingModeShortcutOs)) {
      event.preventDefault();
      if (!event.repeat) onToggleFastMode?.();
      return;
    }
    if (isArchiveSessionShortcut(event, sessionNumberOs)) {
      event.preventDefault();
      if (!event.repeat) input.onToggleArchiveSession?.();
      return;
    }
    const thinkingModeDirection = getThinkingModeShortcutDirection(event, thinkingModeShortcutOs);
    if (thinkingModeDirection) {
      event.preventDefault();
      if (!event.repeat) onCycleThinkingMode?.(thinkingModeDirection);
      return;
    }
    const isMac = typeof navigator !== "undefined" && /Mac/i.test(navigator.platform);
    const mod = isMac ? event.metaKey : event.ctrlKey;
    if (!mod) return;
    if (event.shiftKey && !event.altKey && event.key?.toLowerCase() === "f") {
      event.preventDefault();
      setSessionSearchOpen((value) => !value);
      return;
    }
    if (event.shiftKey && !event.altKey && event.key?.toLowerCase() === "t") {
      event.preventDefault();
      onPrevSessionTab?.();
      return;
    }
    if (event.shiftKey || event.altKey) return;

    const key = event.key?.toLowerCase();
    if (key === "j" && platform.capabilities.terminal) {
      event.preventDefault();
      setTerminalOpen((value) => !value);
      return;
    }
    if (key === "t") {
      event.preventDefault();
      onNextSessionTab?.();
      return;
    }
  });

  useNewSessionShortcut(onCreateNewSession);

  const handleSessionNumberKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented) return;
    if (
      sessionNumberModifierHeldRef.current &&
      !isSessionNumberModifierPressed(event, sessionNumberOs)
    ) {
      clearSessionNumberShortcuts(false, "modifier-mismatch");
    }
    const intent = getSessionNumberShortcutIntent(event, sessionNumberOs, {
      ownerActive: hasSessionNumberShortcutOwner(document),
      cancelled: sessionNumberCancelledRef.current,
      ignoreRightControl,
      ignoreRightMeta,
    });
    if (intent.type === "ignore") {
      if ((ignoreRightControl && isRightControlEvent(event)) || (ignoreRightMeta && isRightMetaEvent(event))) return;
      if (isSessionNumberModifierKey(event.key, sessionNumberOs)) {
        clearSessionNumberShortcuts(true, "owner-change");
      }
      return;
    }
    if (intent.type === "hold") {
      sessionNumberCancelledRef.current = false;
      refreshSessionNumberShortcuts();
      return;
    }

    const targets = refreshSessionNumberShortcuts();
    const target = targets[intent.digit - 1];
    if (!target) return;
    event.preventDefault();
    if (!event.repeat) target.button.click();
  });

  const handleSessionNumberKeyUp = useEffectEvent((event: KeyboardEvent) => {
    if (!isSessionNumberModifierKey(event.key, sessionNumberOs)) return;
    if ((ignoreRightControl && isRightControlEvent(event)) || (ignoreRightMeta && isRightMetaEvent(event))) return;
    clearSessionNumberShortcuts(false, "modifier-up");
  });

  const handleSessionNumberMouseMove = useEffectEvent((event: MouseEvent) => {
    if (
      sessionNumberModifierHeldRef.current &&
      !isSessionNumberModifierPressed(event, sessionNumberOs)
    ) {
      clearSessionNumberShortcuts(false, "modifier-mismatch");
    }
  });

  useEffect(() => {
    const handler = (event: KeyboardEvent) => handleGlobalShortcut(event);
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  useEffect(() => {
    const keyDown = (event: KeyboardEvent) => handleSessionNumberKeyDown(event);
    const keyUp = (event: KeyboardEvent) => handleSessionNumberKeyUp(event);
    const mouseMove = (event: MouseEvent) => handleSessionNumberMouseMove(event);
    const loseOwnership = () => clearSessionNumberShortcuts(true, "owner-change");
    const blur = () => clearSessionNumberShortcuts(true, "blur");
    const focus = () => clearSessionNumberShortcuts(true, "focus");
    const visibilityChange = () => {
      if (document.visibilityState !== "visible") {
        clearSessionNumberShortcuts(true, "visibility-hidden");
      }
    };
    const focusIn = () => {
      if (hasSessionNumberShortcutOwner(document)) {
        loseOwnership();
      }
    };
    const observer = new MutationObserver(() => {
      if (!sessionNumberModifierHeldRef.current) return;
      if (hasSessionNumberShortcutOwner(document)) {
        loseOwnership();
      } else {
        refreshSessionNumberShortcuts();
      }
    });

    window.addEventListener("keydown", keyDown, true);
    window.addEventListener("keyup", keyUp);
    window.addEventListener("mousemove", mouseMove, { passive: true });
    window.addEventListener("blur", blur);
    window.addEventListener("focus", focus);
    document.addEventListener("visibilitychange", visibilityChange);
    document.addEventListener("focusin", focusIn);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true });
    return () => {
      window.removeEventListener("keydown", keyDown, true);
      window.removeEventListener("keyup", keyUp);
      window.removeEventListener("mousemove", mouseMove);
      window.removeEventListener("blur", blur);
      window.removeEventListener("focus", focus);
      document.removeEventListener("visibilitychange", visibilityChange);
      document.removeEventListener("focusin", focusIn);
      sessionNumberModifierHeldRef.current = false;
      sessionNumberHintReveal.release();
      observer.disconnect();
    };
  }, [sessionNumberHintReveal]);
  const visibleTargets = sessionNumberHintsVisible ? sessionNumberTargets : NO_SESSION_NUMBER_TARGETS;
  const sessionNumberShortcuts = useMemo(() => ({
    modifierHeld: sessionNumberModifierHeld, os: sessionNumberOs, targets: visibleTargets,
  }), [sessionNumberModifierHeld, sessionNumberOs, visibleTargets]);

  return {
    commandPaletteOpen,
    setCommandPaletteOpen,
    sessionSearchOpen,
    setSessionSearchOpen,
    terminalOpen,
    setTerminalOpen,
    sessionNumberShortcuts,
  };
}
