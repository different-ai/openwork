# Phone passkeys in the built-in browser

The desktop flag `browserPhonePasskeys` is off by default for cloud and self-hosted deployments. Owner @benjaminshafii.

A person starts a passkey sign-in on a site in the built-in browser. OpenWork shows a QR code over that tab. The person scans it with the phone that holds the passkey and approves there, and the site signs in. Saving a new passkey to the phone works the same way. This is Chrome's "use a phone or tablet" option.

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
- The code is visible only while its tab is on screen, in the main window or the browser's own window, and that window is not hidden or minimized. Otherwise the request waits. Navigating, closing the tab, giving it to another conversation or turning the flag off removes the code. A draft that becomes a conversation keeps it.
- The sheet names the site, who asked when that is a different address, and the page it is inside when another site embeds it.
- After Cancel, the page cannot open another code until the person clicks or types in it.
- If an agent is working in the conversation, it is paused and told the person has control. It continues with the person's next message.
- `apps/desktop/electron/phone-passkey-sheet.mjs` draws the code in a sandboxed window with JavaScript, developer tools and preload off. The code is never part of the window's address, because addresses are recorded in error reports. It is never sent to the app's page, browser tools or agents.
- Chromium handles the secrets, the Bluetooth check and the site check. Approval happens on the phone. OpenWork keeps the code in memory while the request is open and saves nothing.
- macOS needs `NSBluetoothAlwaysUsageDescription` in the app's `Info.plist`. It needs no entitlement or provisioning profile. If Bluetooth was never allowed, the system can ask when the code appears, before it is scanned.

## Known limits

- Mac only for now. Windows shows its own passkey window when its WebAuthn service supports phones, and older versions could show that window and this sheet together. On Linux the proposal can offer a code on a computer without Bluetooth.
- Off while a remote debugging port is open, because any program on the computer could then read the code. Development runs always open one.
- The proposed events have no way to cancel. Cancel closes the code, but the page keeps waiting until its own timeout, which Chromium makes at least 3 minutes. If Electron adds `cancel()` to the event, it is used.
- The proposal does not report progress or that Bluetooth is off, so the sheet stays on "Scan with your phone's camera". The other messages appear only if Electron adds state updates.
- A page can ask without a click, as in Chrome, so a code can appear when a page loads. Passkey suggestions in a sign-in field do not open it.

## Try it

Without a phone:

- `node --test apps/desktop/test/browser-phone-passkeys.test.mjs` checks the flag, tab, origin and window rules against stand-in events and windows.
- `pnpm --filter @openwork/desktop exec electron ./test/phone-passkey-sheet.electron.mjs` opens the real sheet, hidden, and checks its isolation, Cancel, Esc, closing and long names.

With a phone, once an Electron build has the events:

1. Run `pnpm --filter @openwork/desktop exec electron ./scripts/webauthn-hybrid-probe.mjs`. `hybridEventsAvailable: true` means this Electron sends the event. `false` is not proof that it does not: macOS can blame Bluetooth on the terminal, and Chromium then leaves the phone out.
2. Install a signed build and open it from Finder. macOS blames Bluetooth use on the terminal when the app is started from one.
3. Turn on the flag for a test member, open a site with a passkey on the phone, start a passkey sign-in, scan and approve. Repeat with an iPhone and an Android phone.
4. Check Cancel, switching conversations, the browser's own window, Bluetooth off and Bluetooth denied.

## Turning it off

The listeners are removed and any code on screen closes. Nothing else changes. Watch for passkey requests that hang, codes over the wrong tab and unexpected Bluetooth prompts.
