# Phone passkeys in the built-in browser

The desktop flag `browserPhonePasskeys` is off by default for cloud and self-hosted deployments. Owner @benjaminshafii.

A site in the built-in browser asks for a passkey. OpenWork shows a QR code over that tab. The person scans it with the phone that holds the passkey and approves there, and the site signs in. This is Chrome's "use a phone or tablet" option.

![The phone passkey sheet, with a placeholder code](phone-passkey-sheet.png)

The code in this screenshot is a placeholder that no phone accepts. It shows the layout, not a working sign-in.

## It needs a newer Electron

**On today's Electron (45.8.2), turning the flag on does nothing.** Chromium contains the whole phone flow, but Electron does not start it or tell the app about it. Two open Electron proposals add that:

- [electron/electron#55426](https://github.com/electron/electron/pull/55426): PIN entry for security keys. The next one builds on it.
- [electron/electron#55427](https://github.com/electron/electron/pull/55427): the `webauthn-hybrid-request` and `webauthn-hybrid-request-completed` session events this feature listens for.

Neither is merged. Until an Electron release has these events, leave the flag off. If the events change before they are merged, update `browser-phone-passkeys.mjs`.

## How it works

- `apps/desktop/electron/browser-phone-passkeys.mjs` listens on the built-in browser's session only while the flag is on. Electron offers the phone option only while something listens, so with the flag off passkey requests behave as before.
- A code is shown only for Chromium's own `FIDO:/` payload, from a live frame of a built-in browser tab, on https or loopback http.
- The code is visible only while its tab is on screen in the conversation that owns it, in the main window or the browser's own window. A tab in the background waits. Closing the tab, giving it to another conversation or turning the flag off removes the code.
- `apps/desktop/electron/phone-passkey-sheet.mjs` draws the code in a sandboxed window with JavaScript off and no preload. The code is never sent to the app's page, browser tools or agents.
- Chromium handles the secrets, the Bluetooth check and the site check. Approval happens on the phone. OpenWork stores nothing.
- macOS needs `NSBluetoothAlwaysUsageDescription` in the app's `Info.plist`. The system asks for Bluetooth the first time a phone sign-in is used.

## Known limits

- The proposed events have no way to cancel. Cancel closes the code, but the page keeps waiting until its own timeout, which Chromium makes at least 3 minutes. If Electron adds `cancel()` to the event, it is used.
- The proposal does not report progress or that Bluetooth is off, so the sheet stays on "Scan with your phone's camera". The other messages appear only if Electron adds state updates.
- On Windows 11 the system shows its own passkey window, so this sheet does not appear.

## Try it

Without a phone:

- `node --test apps/desktop/test/browser-phone-passkeys.test.mjs` checks the flag, tab and origin rules against stand-in events.
- `pnpm --filter @openwork/desktop exec electron ./test/phone-passkey-sheet.electron.mjs` opens the real sheet, hidden, and checks Cancel, Esc and closing.

With a phone, once an Electron build has the events:

1. Run `pnpm --filter @openwork/desktop exec electron ./scripts/webauthn-hybrid-probe.mjs`. It should report `hybridEventsAvailable: true`.
2. Install a signed build and open it from Finder. macOS blames Bluetooth use on the terminal when the app is started from one.
3. Turn on the flag for a test member, open a site with a passkey on the phone, scan and approve. Repeat with an iPhone and an Android phone.
4. Check Cancel, switching conversations, the browser's own window, Bluetooth off and Bluetooth denied.

## Turning it off

The listeners are removed and any code on screen closes. Nothing else changes. Watch for passkey requests that hang, codes over the wrong tab and unexpected Bluetooth prompts.
