# Hold to dictate (`dictationPushToTalk`)

- **Feature key:** `dictationPushToTalk`
- **Deployments:** cloud and self-hosted (`everywhere`), off by default
- **Author:** @yomgui

## What changes

Adds a binding-agnostic **hold-to-dictate** (foreground push-to-talk) lifecycle for the prompt composer:

- **Action shortcut (`dictation.hold`):** Shown in **Settings › Keyboard shortcuts › Actions** as **Hold to dictate** with `defaultKeys: null` (unassigned until the user configures a chord). Excluded from the Command Palette because hold actions cannot be triggered by clicking a menu item.
- **Hold lifecycle:** Holding the configured chord anywhere in the foreground session view focuses the prompt composer and starts managed dictation. Releasing either the chord's main key or any required modifier stops dictation and flushes the final transcript into the draft without sending, steering, or queueing.
- **Foreground focus eligibility:** Eligible anywhere in the foreground session view except while recording a keyboard shortcut (`data-shortcut-recorder`), when a modal dialog or alertdialog is visible, or when focus is inside another editable control outside the prompt composer (`<input>`, `<textarea>`, `<select>`, non-composer `[contenteditable]`, or `.xterm` terminal).
- **Early release and safety:** Releasing the chord while dictation is still starting (including during permission prompt or model download) aborts cleanly and preserves the existing draft. `window.blur` ends an active hold (aborting during startup or finalizing during listening), `visibilitychange` (`hidden`) cancels it, and modifier-mismatch checks on pointer/key events self-heal missed `keyup` events. Pressing `Enter` while holding never submits, steers, or queues.
- **Coexistence:** Hold takes track explicit ownership (`holdId`) separate from toggle takes, so hold shortcuts do not hijack an active toggle take, and clicking Stop, pressing `dictation.toggle`, clicking Discard, or pressing `Escape` during a hold take ends it cleanly with subsequent key release ignored.

## How to try it

1. Enable `dictationPushToTalk` for your organization or member in `/admin`.
2. Open **Settings › Keyboard shortcuts** and bind **Hold to dictate** to an ordinary chord (for example, `⌥⌘D` / `Ctrl+Alt+D`). Keys reserved for editing/navigation (`Escape`, `Enter`, `Tab`, `Backspace`, `Delete`) are rejected even with `Alt`/`Shift`.
3. Return to a foreground session view, hold the chord, speak, and release to keep the finalized transcript in the prompt composer for review before sending.

## Kill-switch safety

Turning `dictationPushToTalk` off at any time is safe without a deploy:

- Any active hold take is cancelled immediately and cleanly without overwriting the prior draft.
- Any user-configured `dictation.hold` shortcut remains saved in local storage but is ignored at runtime, hidden from **Settings › Keyboard shortcuts**, and excluded from shortcut conflict checks.
- Existing click-to-dictate buttons and the `dictation.toggle` shortcut continue to work unchanged.

## Keyboard vs. managed-transcription boundary

- **Managed speech recognition only:** Hold-to-dictate starts only when a managed recognizer is available (bundled macOS on-device SpeechAnalyzer helper, bundled Windows online speech helper, or browser `SpeechRecognition`). It never invokes OS dictation fallback (`startDictation:` on macOS or `Win+H` on Windows), even if managed recognition fails before listening.
- **Modifier-only bindings out of scope for PR 1:** Ordinary configurable chords such as `Mod+Alt+D` are supported here; modifier-only bindings such as `Right Option` or `Right Ctrl` are deferred to PR 2.
- **No warm-helper or pre-ready audio buffering:** Dictation starts on key press with the existing helper lifecycle; rapid release-and-repress safety in the Electron speech helper clears `active` immediately on abort so a fresh take can start right away.

## Verification boundaries

Covered by unit and component tests:

- `apps/app/tests/local-dictation-composer.test.tsx`: flag gating and mid-hold kill switch, hold start/stream/finalize without submit/steer/queue, early release abort during startup/model download, key repeat ignoring, modifier-only and main-key release, blur/visibility/modifier-mismatch self-healing, chat-switch cancellation, toggle/hold coexistence, multi-composer release routing, disabled-after-start release, no OS fallback, and focus eligibility guards.
- `apps/app/tests/app-action-shortcuts.test.ts`: `dictation.hold` storage, flag-off exclusion from bindings and conflict checks, reserved hold keys, and Command Palette exclusion.
- `apps/desktop/test/speech-dictation-abort.test.mjs`: Electron speech helper immediate re-start after `abort()` while fencing late stdout events from the aborted child.
