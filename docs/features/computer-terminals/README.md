# Computer terminals

Computer terminals let you open a native shell on one of your own OpenWork Computers and reattach to it from another device. The target's owner starts sharing on the target, and the viewer needs both the same OpenWork member account in the same organization and the current access code. The owner can separately [let a chat run native shell commands](#let-a-chat-run-native-shell-commands) from one of their other computers. For sandboxed file and shell tools instead, use [chat target setup](../../../packages/cli/README.md#use-this-computer-from-an-existing-chat) or [Desktop sharing](../computers/README.md#sharing-a-personal-computer).

**Both the interactive shell and approved chat commands run as the OS user who started sharing.** Commands can read or change files and use the network with that user's permissions. The starting directory is not an access boundary. Keep sharing under a regular user account and enter the access code only in the terminal viewer's private prompt.

## Enroll a computer for chats

Run `openwork computers enroll` in an interactive SSH session. Open the link on a trusted computer, check the code, select sources, then confirm the account in SSH. See [the CLI guide](../../../packages/docs/cloud/cli/computers.mdx#enroll) for startup, sandboxing and revocation.

| No sources selected | One desktop and Cloud chats |
| --- | --- |
| ![Approval is disabled until you select a source](enrollment-empty.png) | ![Review desktop shell access and Cloud sandbox access](enrollment.png) |

## Enable on self-hosted Den

1. Use a Den build and desktop app or CLI that include Computer terminals. Both devices need to reach the same Den API over HTTPS. Use loopback HTTP only for local development. No inbound connection to the target is needed.
2. In `/admin` → **Features**, enable `computerTerminals` for the organization and make sure `computers` is also enabled. Computer terminals are off by default. For a deployment-wide operator override, set `DEN_FEATURE_COMPUTER_TERMINALS=true` on Den API and restart it (Helm: `config.features.computerTerminals: true`). Both flags must be effective for the member using the terminal.
3. In Den, open **Manage → Computers** and follow **Computer settings** or **Change rules**. Allow running code from other computers, and explicitly allow native terminals. This requires **Edit organization settings** (`organization.update`). Both policies also apply to the separate native shell grant for chats. Regular sandboxed routing still requires its own sharing settings, folders and approvals.

For API administration, read the current rules with `GET /v1/org/computer-rules`, then send the following JSON to `PATCH /v1/org/computer-rules` in the same organization:

```json
{
  "nativeTerminals": true,
  "runCode": true
}
```

`requireSandboxOnPersonal` stays required for regular computer routing; the API refuses `false`. The separate native shell grant does not change that setting. To revoke terminal access for the organization, set `nativeTerminals` to `false`. Turning off `runCode` also blocks terminals. If you changed `runCode` from inherited to explicit, `runCode: null` restores inheritance from the remote-tasks setting. Turning the feature flag off blocks all terminal routes even when the saved policy allows them.

A single Den API process can keep live relay state in memory. For multiple Den API replicas, point every replica at the same Redis using `DATABASE_REDIS_URL`. If the configured Redis is unavailable, the relay fails closed.

Den relays the stream over HTTPS and can see its contents. The access code is sent in authenticated request bodies. Keep terminal request and response bodies out of proxy and observability logs, and treat any Redis persistence and backups as sensitive.

## Start, attach and stop

- **Desktop target:** Sign in on the target and open **Settings → Devices**. Start sharing in **Computer terminals** and confirm on that computer. The app shows the access code. Leave the app running; use the stop-sharing control to revoke the code and end the terminal. Signing out, switching accounts or quitting the host app also ends sharing.
- **CLI target:** Use the [standard installer](../../../packages/docs/cloud/cli.mdx#install) on Linux, macOS or Windows (x64 or arm64). Run `openwork computers enroll --pairing-code` with a code from a trusted computer, or sign in to your self-hosted instance and run `join` in an interactive terminal. Confirm the prompt and keep the command running in the foreground. `Ctrl+C` stops sharing. For persistent chat access, use [browser enrollment](../../../packages/docs/cloud/cli/computers.mdx#enroll).

  ```sh
  openwork auth login --profile self-hosted --base-url https://openwork.example.com
  openwork computers join --profile self-hosted --name "Build box"
  ```

- **Viewer:** Sign in as the same member of the same organization. In the desktop's **Settings → Devices**, select a sharing computer and enter its code. In the CLI, pass the computer ID and enter the code when prompted:

  ```sh
  openwork computers terminal COMPUTER_ID --profile self-hosted
  ```

  `COMPUTER_ID` is the target's device ID. The host's CLI displays it, and `GET /v1/computer-terminals` returns it as `id` for the signed-in member's actively sharing targets. The label given to `join` is for display.

Use `Ctrl+]` in the CLI or detach in the desktop viewer to leave the shell running. Reopen the same sharing computer with the same code to return to that process and its recent output. To end the shell itself, exit it or close the terminal from the desktop viewer. To revoke access, stop sharing on the host. Starting a new share issues a new code.

## Let a chat run native shell commands

1. On the host, go to **Settings → Devices → Computer terminals** and opt in to agent access for one named source computer you own. Or, on the host, use the native runner with a member sign-in in the same organization and confirm the grant:

   ```sh
   openwork computers join --name 'Studio Mac' --from MacBook
   ```

   `MacBook` is the source computer, not the host. Keep Desktop running or leave `join` running in the foreground. Stop sharing on the host (Ctrl+C for `join`) to revoke the grant. Sharing an interactive terminal, knowing its code, or having sandbox access does not grant agent access.
2. On MacBook, ask for a one-off check on Studio Mac to keep the current selection. To switch the chat, choose **Studio Mac · Native shell** in the computer picker or confirm the proposed switch in chat.

3. For example, ask "Which macOS version and Blender version are installed?" On a Mac with Blender in Applications, the proposed command could be `sw_vers && /Applications/Blender.app/Contents/MacOS/Blender --version`. Check the computer and command on the approval card. To switch back, pick the laptop in the same chat.

For a host without a member sign-in, run `openwork computers pair` on the trusted computer and follow the [pairing instructions](../../../packages/cli/README.md#pair-a-computer-without-signing-in-on-it). The source checks that the new computer is sharing with the requested desktop.

## Command approvals

Start with **Ask**. When a foreground native command pauses, choose **Allow once** or **Deny** without setting anything up. Choose **Allow and use Auto for this chat** to approve the displayed command once and let routine checks run on that computer for the rest of the chat. Use **Show command** to inspect a recognized check. Other commands appear in full. The current command still needs your permission. The new setting activates only when that request reaches dispatch, not when you open the card or if you decline it.

The composer shows the current mode for the selected native computer. Click it to change or revoke access between turns. To configure another computer without moving the chat, open the computer menu and choose a host under **Command approvals in this chat**.

| Above the composer | Mode menu for the selected computer |
| --- | --- |
| ![Approve the current command once and choose Auto for the chat](native-inline.png) | ![Change the approval mode from the composer](native-mode.png) |

| Setting | Which commands skip the native prompt? |
| --- | --- |
| Ask | None. Review every action requiring permission. This is the default. |
| Auto | Safe, in-scope foreground checks. Anything uncertain asks, even after a successful one-time approval. |
| Full access | Skip discretionary prompts, subject to organization policies. Commands can read, change or delete files and use the network as the host user. |

On macOS and Linux, Auto checks every operation in a substitution such as `echo "Build 4 on $(hostname) at $(date '+%H:%M:%S %Z')"`. Changing the message doesn't require approval. A nested write, a redirect, dynamic evaluation or an explicit working directory does. Windows uses a separate set of literal `cmd.exe` inspections, including `ver` and `dir /b`. Background jobs, file tasks and private shells ask in Auto. Existing **Allow basic checks** settings fall back to **Ask**; choose Auto explicitly to broaden access.

Both the selected host and one-off jobs use the same [OpenCode permission model](https://opencode.ai/docs/permissions/). The source passes the original command and scanned POSIX resources to the engine, without saved patterns. The shared `decideAgentPermission` evaluator applies ordered rules to each resource and takes the strictest result. A native pass only removes the additional confirmation; it never changes an engine or organization denial. The source checks the grant and approval revision again at dispatch.

The plugin API exposes permission assertions but not scanning. `node apps/server/scripts/sync-opencode-scan.mjs` copies the standalone MIT scanner from the pinned V2 release without importing Core's runtime and native dependencies. When updating the pin, review the scanner and license, update the digest, regenerate and run the native routing tests.

Choose 15 minutes, one hour, this chat, or **Until revoked**. Only the last option saves the approval mode across source restarts. It applies to this chat and the current host grant. Restarting sharing requires a fresh decision. **Revoke access** restores prompts for future commands. To stop sharing, end it on the host. Organization and chat policies still apply. Native commands are unavailable when OpenWork Sandbox is on or required.

In this example, MacBook stays selected. Full access applies only to Windows PC. If sharing changes while the dialog is open, reopen the menu to choose the current computer.

| Confirm the scope | The host is no longer available |
| --- | --- |
| ![A 15-minute grant for Windows PC](native-full-access.png) | ![A stale grant cannot be approved](native-grant-changed.png) |

![MacBook stays selected with Full access on Windows PC](native-active.png)

Switching to a native shell and renaming a computer each need a separate decision in the main chat. Renaming changes the OpenWork display name only.

![Separate one-time prompts for switching and renaming](native-confirmations.png)

## Running and resuming work

Ordinary commands start a fresh `/bin/sh` on macOS and Linux or `cmd.exe` on Windows. The starting directory is the host's working directory unless specified. Use full paths for programs outside the host's `PATH`. Neither the interactive viewer's shell state nor the laptop's environment is forwarded.

- Foreground commands default to 120 seconds. Set `timeout` in milliseconds for a longer build. For output beyond the first 32,000 bytes, pass the returned run ID and byte `offset` to `follow`. Updated hosts keep overflow in private temporary files until sharing ends.
- `background: true` returns a run ID. Use `follow` to check results or `cancel: true` to request a stop. On updated hosts, omit `timeout` to run until completion or cancellation while the source stays connected. Results remain available in the same running source server, chat and grant. Stopping cannot undo changes already made.
- Use `session: "start"`, `"resume"` or `"close"` for a private shell that retains its directory and variables without an idle timer. Each command needs approval unless Full access is active. Changing approvals or sharing prevents resuming the previous shell. Close it when finished.
- Use `readFile` for text or, on updated hosts, `searchFile` or `editFile` for a streaming literal search or a single exact replacement in a regular UTF-8 file. Supply absolute paths. Each search or replacement string can contain up to 32,000 UTF-16 units within the request size limit.

Updated hosts accept up to 16 simultaneous independent commands per grant, with no lifetime request cap. Issue one command at a time in a given private shell.

## What you should see

The computer menu used to offer only a switch (left). Now you can change approvals for **Build box** while **Travel MacBook** stays selected (right).

![The same chat's computer menu before and after adding per-host approvals](native-before-after.png)

With **Auto** enabled, the one-off `pwd` returned the build computer's directory. After the owner chose **Revoke access**, the next directory check asked for approval again.

![Build box returns its working directory while the chat stays on Travel MacBook](native-one-off.png)

![The next check asks for permission on Build box after revocation](native-revoked.png)

In this Desktop test, the owner chose **Build box** in an existing chat. The host ran `uname -s && cat build.txt | tee receipt.txt` only after approval. The chat showed `Darwin` and the host's unique build ID. Switching back to **Travel MacBook** let the owner write a different local receipt. The test used a real CLI and Desktop on one Mac, with separate working directories and a disposable self-hosted Den.

| Pick the host | Check the command |
| --- | --- |
| ![Build box appears as Native shell](native-picker.png) | ![Approval names Build box and shows the pipeline](native-approval.png) |

![Release checks back on Travel MacBook, with both results](native-return.png)

### Interactive terminal

| Before enabling terminals | After the owner starts sharing |
| --- | --- |
| ![Devices without a terminal section](before.png) | ![Devices lists Studio Mac with an Open terminal button](devices.png) |

In the example below, `echo $$` prints the same shell process ID before and after detaching. When the host stops sharing, the viewer shows the last output and lets you close the window.

![Reconnected shell and the same viewer after revocation](session.png)

## Lifecycle and limits

- There is one interactive terminal per sharing target. Only the owner can list or open it; admin privileges and team grants do not give access. Shared computers and OpenWork-managed cloud computers are not eligible targets. The optional agent grant is separate and does not give agents or MCP tools access to the interactive terminal. The CLI flow requires an interactive terminal and a member sign-in.
- The target polls Den over outbound authenticated HTTPS. Polling is faster while a viewer is attached; the attached status lapses after five seconds without viewer activity. Detaching leaves the shell alive as long as the host is still sharing.
- The host tears down the terminal on a definitive refusal or after 12 seconds without a successful exchange. A share drops from the active list after 15 seconds without a successful host exchange. A healthy stop revokes it immediately; if the stop can't reach Den, the remaining lease expires on its own.
- Den keeps a hash of the access code and bounded buffers for live input and recent output. OpenWork does not save the interactive viewer's transcript after the host shell ends. Native shell commands and results in a chat are part of that conversation. Programs can make lasting changes, including writing their own history.

## Recover a connection

| Symptom | What to check |
| --- | --- |
| Terminal route returns 404 | Check both feature flags for the selected organization and member, as well as any deployment override. |
| Computer is missing or attach returns 403 or 410 | Confirm the host is awake and sharing, both clients are signed in as the same owner in the same organization, the computer isn't disconnected, and the organization policy permits native terminals. Use the current code from the target. |
| The CLI can't start a native terminal | Reinstall the latest CLI and check that Node is running on a supported OS and CPU architecture. |
| The host stops after losing Den | Restore the network, TLS or Redis connection as needed, then start sharing again on the target. The previous code and shell can't be recovered. |
| Viewer loses contact after sending input | Reattach while the share is live and check the shell before sending the input again. The previous write may have reached the shell. |

## Verification

Run the focused relay/PTY integration test and CLI tests from the repository root:

```sh
pnpm --filter @openwork-ee/den-api exec node --conditions=development --import tsx --test test/computer-terminals-integration.test.ts
pnpm --filter @openwork-ee/den-api exec node --conditions=development --import tsx --test test/native-chat-integration.test.ts
pnpm evals:e2e native-computer-chat --local --engine v2 --surface electron
pnpm --filter @openwork/cli test
```

The relay integration test skips its native PTY case if the desktop's binding is unavailable. The [portability workflow](../../../.github/workflows/computer-terminals.yml) requires the native PTY on Linux, macOS and Windows.

For an operator smoke test, use an isolated self-hosted Den:

1. Check that authenticated terminal routes return 404 with the flag off and reject access with the organization policy disabled.
2. Enable the flags and policy. Start sharing, attach from another device, set a shell variable, detach, and check that the variable survives reattachment.
3. Check that a different member cannot see the target in their list or attach to it even with its code.
4. Stop sharing and confirm the same code is refused. Start a fresh share, cut the host's connection to Den, and confirm that the share disappears after the lease expires.
5. On a multi-replica setup, check that host and viewer can exchange data through different replicas.
