# Hold to dictate (`dictationPushToTalk`)

- **Feature key:** `dictationPushToTalk`
- **Deployments:** Included on Cloud, opt-in on self-hosted deployments
- **Author:** @yomgui

## What changes

Adds a binding-agnostic **hold-to-dictate** (foreground push-to-talk) lifecycle for the prompt composer:

- **Action shortcut (`dictation.hold`):** Shown in **Settings › Keyboard shortcuts › Actions** as **Hold to dictate** with `defaultKeys: null` (unassigned until the user configures a key), a quiet subtitle listing supported single keys, and the standard `Set key` recorder capturing either a press-and-release modifier hold or an ordinary key combination. Excluded from the Command Palette because hold actions cannot be triggered by clicking a menu item.
- **Modifier-only hold bindings & 180 ms grace window:** Supports sided modifier-only bindings alongside ordinary chords:
  - **macOS:** `Hold:AltRight` (**Right ⌥**, recommended), `Hold:AltLeft` (**Left ⌥**), `Hold:MetaRight` (**Right ⌘**), `Hold:ControlLeft` (**Left ⌃**), and `Hold:ControlRight` (**Right ⌃**, for external keyboards). `Left ⌘`, `Shift`, `Caps Lock`, and `Fn`/Globe remain excluded.
  - **Windows / Linux:** `Hold:ControlRight` (**Right Ctrl**, recommended). `AltRight` (AltGr), `AltLeft`, `MetaRight`, and `ControlLeft` remain excluded.
  - Ordinary chords start dictation immediately (`0 ms`), while modifier-only holds wait `MODIFIER_HOLD_DELAY_MS = 180 ms` before starting:
  - Releasing before `180 ms` (an accidental tap) cancels silently without starting dictation.
  - Pressing any second key or modifier within `180 ms` (such as macOS `Right ⌥ + e` accents, `Right ⌥ + Arrow` word navigation, `Right ⌘ + C`, VoiceOver chords, or Windows `Right Ctrl + Right Shift`) cancels the pending hold and lets the event continue untouched without `preventDefault()`.
  - Auto-repeat `keydown` events (`repeat: true`) for the held modifier on Windows/Linux do not cancel the grace window or restart an active hold.
  - Unsupported modifiers (such as `MetaLeft` or `Shift` on macOS, `AltGraph` (AltGr), Linux `Compose`/`Dead`-remapped `ControlRight`, and macOS-only bindings stored on Windows/Linux) are ignored at runtime; Settings shows a device-compatibility hint when a macOS-only binding is loaded on another OS.
- **Session-number shortcut coexistence:** When `dictationPushToTalk` is enabled, holding `Right ⌘` on macOS (when bound to `Hold:MetaRight`) or `Right Ctrl` on Windows/Linux (when bound to `Hold:ControlRight`) no longer activates the sidebar `1–9` session-number hold hints, while `Left ⌘` / `Left Ctrl` continue to work normally.
- **Hold lifecycle:** Holding the configured key anywhere in the foreground session view focuses the prompt composer and starts managed dictation. Releasing the held modifier (or either the chord's main key or any required modifier) stops dictation and flushes the final transcript into the draft without sending, steering, or queueing.
- **Foreground focus eligibility:** Eligible anywhere in the foreground session view except while recording a keyboard shortcut (`data-shortcut-recorder`), when a modal dialog or alertdialog is visible, or when focus is inside another editable control outside the prompt composer (`<input>`, `<textarea>`, `<select>`, non-composer `[contenteditable]`, or `.xterm` terminal).
- **Early release and safety:** Releasing while dictation is still starting (including during permission prompt or model download) aborts cleanly and preserves the existing draft. `window.blur` cancels a pending modifier hold or ends an active hold (aborting during startup or finalizing during listening), `visibilitychange` (`hidden`) cancels both pending and active holds, and modifier-mismatch checks on pointer/key events self-heal missed `keyup` events. Pressing `Enter` while holding never submits, steers, or queues.
- **Coexistence:** Hold takes track explicit ownership (`holdId`) separate from toggle takes, so hold shortcuts do not hijack an active toggle take, and clicking Stop, pressing `dictation.toggle`, clicking Discard, or pressing `Escape` during a hold take ends it cleanly with subsequent key release ignored.

## How to try it

1. On self-hosted deployments, enable `dictationPushToTalk` for your organization or member in `/admin`.
2. Open **Settings › Keyboard shortcuts** and click **Set key** on **Hold to dictate**:
   - Press and release **Right ⌥**, **Left ⌥**, **Right ⌘**, **Left ⌃**, or **Right ⌃** on macOS (**Right Ctrl** on Windows/Linux), or
   - Press an ordinary chord (for example, `⌥⌘D` / `Ctrl+Alt+D`). Keys reserved for editing/navigation (`Escape`, `Enter`, `Tab`, `Backspace`, `Delete`) are rejected even with `Alt`/`Shift`.
3. Return to a foreground session view, hold the key (past `180 ms` for modifier-only holds), speak, and release to keep the finalized transcript in the prompt composer for review before sending.

## Physical Mac verification checklist

1. In **Settings › Keyboard shortcuts**, click **Set key** on **Hold to dictate**, press and release **Right ⌥**, and confirm the button updates to `Right ⌥`.
2. Open a chat session, tap `Right ⌥` briefly (< 180 ms), and verify dictation does not start.
3. Type `Right ⌥ + e` then `e` inside the prompt composer and verify macOS inserts `é` without starting dictation.
4. Hold `Left ⌥` for > 500 ms and verify dictation does not start while `Right ⌥` is bound.
5. Hold `Right ⌥` for > 180 ms, speak a sentence, and release, then verify the finalized transcript lands in the composer draft without submitting.
6. Re-bind **Hold to dictate** to **Right ⌘** and confirm holding `Right ⌘` starts dictation without showing sidebar `1–9` hints while `Left ⌘` still shows them; also test pressing `Right ⌥ + ⌘ + D` to verify fallback chord recording and `Escape` cancellation.

## Self-hosted kill switch

Turning `dictationPushToTalk` off at any time is safe without a deploy:

- Any active hold take is cancelled immediately and cleanly without overwriting the prior draft.
- Any user-configured `dictation.hold` shortcut remains saved in local storage but is ignored at runtime, hidden from **Settings › Keyboard shortcuts**, and excluded from shortcut conflict checks.
- Existing click-to-dictate buttons and the `dictation.toggle` shortcut continue to work unchanged.

## Keyboard vs. managed-transcription boundary

- **Managed speech recognition only:** Hold-to-dictate starts only when a managed recognizer is available (bundled macOS on-device SpeechAnalyzer helper, bundled Windows online speech helper, or browser `SpeechRecognition`). It never invokes OS dictation fallback (`startDictation:` on macOS or `Win+H` on Windows), even if managed recognition fails before listening.
- **Modifier-only bindings:** Sided modifier-only holds (`Right ⌥`, `Left ⌥`, `Right ⌘`, `Left ⌃`, and `Right ⌃` on macOS; `Right Ctrl` on Windows/Linux) are supported with a `180 ms` grace delay and chord cancellation; `AltRight` is deliberately excluded on Windows/Linux to avoid `AltGr` conflicts, and `Left ⌘`, `Shift`, `Caps Lock`, and `Fn`/Globe remain excluded.
- **No warm-helper or pre-ready audio buffering:** Dictation starts on key press (after the `180 ms` grace window for modifier-only holds) with the existing helper lifecycle; rapid release-and-repress safety in the Electron speech helper clears `active` immediately on abort so a fresh take can start right away.

## Verification boundaries

Covered by unit and component tests:

- `apps/app/tests/shortcut-keys.test.ts`: modifier-only hold grammar, sided key/code/location matching, `AltLeft`/`ControlLeft`/`AltGraph`/Linux `Compose`/`Dead`/extra-modifier rejection, OS compatibility, and formatting.
- `apps/app/tests/app-action-shortcuts.test.ts`: `dictation.hold` storage (including `Hold:AltRight` / `Hold:ControlRight` filtering on hold-only actions vs trigger/skill rejection), flag-off exclusion from bindings and conflict checks, OS-compatibility validation, reserved hold keys, and Command Palette exclusion.
- `apps/app/tests/local-dictation-composer.test.tsx`: flag gating and mid-hold kill switch, chord and modifier-only hold start/stream/finalize without submit/steer/queue, 180 ms grace delay, quick tap & chord cancellation (`Right ⌥ + e`), Windows/Linux `ControlRight` repeat tolerance, left/AltGr/cross-OS rejection, pending blur/visibility cancellation, early release abort during startup/model download, key repeat ignoring, modifier-only and main-key release, blur/visibility/modifier-mismatch self-healing, chat-switch cancellation, toggle/hold coexistence, multi-composer release routing, disabled-after-start release, no OS fallback, and focus eligibility guards.
- `apps/app/tests/keyboard-shortcuts-view.test.tsx`: uniform `Hold to dictate` `KeyRecorder` row and OS subtitle, press-and-release modifier capture (`Right ⌥`, `Left ⌥`, `Right ⌘`, `Left ⌃`, `Right Ctrl`), chord fallback, `ControlRight` repeat tolerance, unsupported modifier guidance, `Escape` cancel, cross-OS stored binding notice, and flag-off hiding.
- `apps/app/tests/session-number-hint-delay.test.tsx`: `Right Ctrl` exclusion from Windows/Linux session-number hold hints when `dictationPushToTalk` is enabled with `Hold:ControlRight`, while `Left Ctrl` continues to trigger session-number shortcuts.
- `apps/desktop/test/speech-dictation-abort.test.mjs`: Electron speech helper immediate re-start after `abort()` while fencing late stdout events from the aborted child.
