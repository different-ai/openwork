# Computers

`computers` is generally available on OpenWork Cloud and on by default on self-hosted deployments. Rollout overrides no longer apply on Cloud; self-hosted deployments can still turn Computers off. Owner: `benjaminshafii`.

A computer is a place work can run: a personal Mac, PC or Linux desktop, a registered cloud computer, or Workbot's cloud computer. When Computers is available, Den shows one row per computer, and a chat can use its file and shell tools on another computer the same person owns: their other laptop through its sandbox, or their registered cloud computer. Admins can set access rules, revoke access, and view access activity.

## Who can send work where

This table describes regular computer routing, not the separate [Native shell option](#native-shell-for-a-chat).

| From | To a personal computer | To a registered cloud computer |
|---|---|---|
| A desktop chat on another of my computers | Yes, in its sandbox, in the folders I shared with that computer | Yes, the whole computer once I allowed it (Daytona, Freestyle) |
| Workbot | Yes, in its sandbox, when I allowed Workbot on that computer | No |
| A cloud computer | Only Workbot's. A registered cloud computer runs no agent of its own, so it never sends work | No |

A computer can send and take work at the same time. Work never hops: a personal computer that takes regular routed work runs it in its sandbox, which has no network. Den refuses a call whose source and target are the same computer.

## The two Den pages

On a self-hosted deployment with `computers` off, My Computers lists every sign-in. The same MacBook signed in five times is five rows, and each Workbot conversation is a row.

![My Computers before](my-computers-before.png)

On OpenWork Cloud, or on a self-hosted deployment with `computers` on, it lists computers.

![My Computers after](my-computers-after.png)

The legacy admin page shows every sign-in, cloud computers that read "Not checked yet", and a separate OpenWork instances table.

![Computers before](computers-before.png)

The new admin page has tabs with counts, one line for the organization rules, and older computers behind **Show older**.

![Computers after](computers-after.png)

![Cloud tab](computers-cloud-tab.png)

![Former members tab](computers-former-members.png)

Columns, in order: Computer, Owner (admin page only), Status, Run code here, Send it tasks, Read its sessions. App version, added date and platform are in the row detail, which has three cards: Installed, Run code here, Sessions.

![Row detail](computer-detail.png)

### One row per physical machine

A row is a set of sign-ins that Den treats as the same machine. Folding is display only. It never moves access choices, grants, runners or sessions between sign-ins. The newest sign-in in contact is the row, and the others are counted in one line under the list. Each sign-in keeps its own sharing settings, so a folded row shows the sharing of whichever of its sign-ins takes work and lists that sign-in's sources.

Two sign-ins are the same machine when they have the same owner and one of these holds:

1. **Same machine key.** With the flag on, the desktop sends a SHA-256 of the operating system's hardware id (macOS `IOPlatformUUID`, Windows `MachineGuid`, Linux `/etc/machine-id`) under the domain `openwork.computers.machine.v1`. It is computed in the Electron main process and the raw id never leaves it. Den stores it hashed again with the organization id and never returns it.
2. **No key, same name, never in contact together.** Sign-ins without a key fold when the platform and name match and their contact periods overlap by no more than ten minutes. This covers every sign-in that existed before this change.

Limits:

- A replaced logic board, a reimaged Windows or Linux install, or a cloned virtual machine changes or duplicates the hardware id.
- The name rule folds two different computers of one person when they share a name and were never used in the same period, for example a replacement laptop restored from a backup. Two same-named computers that are both in use stay two rows.
- If two existing rows could both take a sign-in without a key, it stays its own row.
- The key is a hint for display. It is not a credential.

Workbot shows one computer per person. Conversation machines are not rows. OpenWork instances appear as rows in the Cloud tab.

### Names

A desktop names itself after the operating system's computer name. With the flag on, its owner can rename it from the row menu in Den or in **Settings > Devices**; a chosen name survives the desktop's own reports and must be unique among that person's computers. Two of a person's computers that are in use at the same time and report the same name are told apart with a number, "Studio Mac" and "Studio Mac (2)". Names are for people. Every permission check uses ids.

### Status

Status only says whether OpenWork is installed and reachable. Desktops are **Online** or **Offline** with the last time seen. Cloud computers are **Ready**, **Starts when needed** or **Has a problem**. A problem in another feature, such as missing Computer Use permissions, is a note on the row and in the detail. It never changes the status.

### The three capability columns

- **Run code here:** can an agent on another computer run commands and edit files here. A personal computer reads **In sandbox, N folders** only when its owner turned sharing on and at least one allowed computer or Workbot has a folder. Otherwise it reads **No**, with the reason: the organization turned it off, the owner has not turned it on, nothing is shared yet, access was revoked, or the computer can't run the sandbox. A registered Daytona or Freestyle computer reads **Yes, whole computer** once its owner allows it. **Not available yet** remains for Workbot's computer, OpenWork instances and registered computers OpenWork has no way to reach (`mac_host`, `other`).
- **Send it tasks:** can the owner's other devices send it a message. **On** or **Off**.
- **Read its sessions:** **None**, **Only ones it started** or **All sessions**.

Send and Read are two views of the one remote-tasks setting the owner chooses in **Settings > Devices** on that computer. Run code here is a separate choice in the same place.

## Sharing a personal computer

![Sharing in desktop Settings](devices-sharing.png)

On the computer that takes the work, **Settings > Devices > Run code from my other computers**:

- **Let my other computers run code here (in the sandbox).** Off by default.
- **Shared folders.** Each folder is **Read-only** unless its owner picks **Can edit**. A folder must exist, can't be the home folder itself or the root, can't overlap OpenWork's own storage, and can't sit inside another shared folder.
- **Who can run code here.** Each of the person's other signed-in computers, and Workbot, with a switch. Turning one off is the revoke.

A computer that can't run the sandbox shows one sentence saying what it needs instead of a switch. An organization that turned running code off shows the switch locked with the reason.

Turning this on does not change the person's own chats. Arriving work runs in its own sandbox, separate from the optional sandbox for local chats and from its setting.

### What the sandbox enforces

Arriving work runs in a microVM (microsandbox) that mounts exactly the shared folders, at the same paths, and has no network. A read-only folder is mounted read-only outside the guest: a root process in the guest that remounts it or mounts the share again still can't write, and links or `..` don't reach an unshared folder (`packages/sandbox-microsandbox/src/live.test.ts`, "guest root cannot make a read-only mount writable or follow a link out of its mounts"). Den also checks the path a call names, to refuse early with a clear sentence. That check is not the boundary: Den can't see which files a shell command touches. The mount is.

Before running anything it picked up, the computer checks its own settings again: sharing is still on, the sender is still in its list, and the folders Den named are still shared with at least that access. Mounts always come from the computer's own settings, never from Den.

![A command that leaves the shared folders or writes into a read-only one](sandbox-limits.png)

Every allowed sender gets the same folders. The sandbox runs Linux (Alpine) with POSIX `sh`, so a command sees the shared files but not the Mac's installed programs, and it can't reach the internet.

### Windows and Linux

- **Sending** work works from any desktop: macOS, Windows and Linux use the same code path and need no sandbox.
- **Taking work in Desktop** needs an Apple silicon Mac or Linux (x64 or arm64) with KVM.
- **Taking work without Desktop** uses the [headless chat target](../../../packages/cli/README.md#use-this-computer-from-an-existing-chat). It also supports Windows x64 with Windows Hypervisor Platform and the Windows sandbox preview enabled. The owner shares one project as `/workspace` with one desktop. After confirmation, select the target in the chat header.

## Rules, revoke and activity

![Computers rules](computer-rules.png)

**Organization settings > Computers** holds three rules. The Computers page shows them as one line with a link.

1. What other devices can do on computers. This is the existing remote-tasks setting.
2. Agents on other computers can run code on members' computers. Until an admin chooses, it follows the first rule, so nothing changes for existing organizations. Once chosen it is independent: an admin can allow sending a task to a Mac and block running tools on it.
3. Work sent through regular routing to personal computers runs in the sandbox. This requirement can't be turned off; the separate native shell option does not change it.

![Sources on a computer](computer-sources.png)

The Run code here card lists who may use the computer: each allowed computer by name, or Workbot, with its folders as Read-only or Can edit. Grants are per pair, one sender to one computer. The owner can revoke a sender in Den or by turning it off on the computer, and allow it again. An admin who may disconnect computers can revoke. A revocation made in Den holds through the computer's own reports, shows on that computer as revoked, and applies to queued work when it is picked up. The next call after a revoke is refused.

Accepted work writes an activity entry on the target: "Travel MacBook was allowed to run a command in /Users/maya/repo on Studio Mac for Maya Okafor". It names the sender, the kind of action, the folder, the target and the person. It never holds the command or file contents. Direct calls to a cloud computer are grouped within ten minutes.

## Doors, one core

Every door uses `packages/computers` (`decide`) and the same Den service.

- **A desktop chat.** Ask "Run this test on Windows PC and keep working on MacBook" or "Check the builds on my computers in parallel." A one-off run leaves the chat's selection alone. Ask to switch when you want subsequent tools to run there too.
- **Workbot.** `computers:list` shows computers and whether they take work from the chat. `computers:shell`, `computers:read`, `computers:write`, `computers:edit`, `computers:glob` and `computers:grep` send a call to a personal computer and return its result.
- **The chat header.** Open the picker from the computer icon in the chat header (desktop, web or mobile). The main header's icon also shows whether OpenWork is connected. In side-by-side chats, each pane has its own picker. You can also type `@` and the computer's name in the message box and choose it from the suggestions. Both ways set the same per-chat choice as `runs_on`, using the computer's id. The chat then sends shell, read, write, edit, glob and grep there. Calls to another computer go through the same checks and approvals below.

## Choosing a computer from the chat header

![The computer picker open below the computer icon in the chat header](header-picker.png)

**Run this chat on** is a short list of computers the chat can use: this computer, the local sandbox when available, and other desktops or cloud computers you've allowed. Each gets one line with a short label such as **This computer**, **On this computer**, **Online** or **Starts when needed**. An allowed computer that was recently active but is now offline stays visible in a muted row marked **Offline** and can't be picked. The local sandbox mounts the chat's project folder and has no network.

Computers you can pick that haven't been active or used in the last three days, including ones never seen, are behind **Show N more**. They appear under **Not recently active** when you expand it. The current choice stays visible, and age alone does not stop you from choosing a computer. In each group, the computers used most recently from this computer come first; ties go to the one seen last, then to this computer, then by name. The `@` suggestions leave out the current choice and computers that can't take work.

To tell same-name choices apart, the short label shows the kind, such as Mac or Daytona VM, and the host name for a local sandbox. If that's not enough, it shows the last active time when it tells them apart, or the end of the id when it doesn't.

Computers that need setup aren't in the picker, except the one the chat is already set to, which always stays visible. Computers that can't run a chat from this app, such as Workbot's own computer and cloud computers that can't run work, aren't listed in the picker or the setup dialog.

### Adding a computer

![The Add a computer dialog with the sandbox notice and three computers that need a step](add-computer-dialog.png)

**Add a computer…** at the bottom of the picker opens a dialog. It shows your other computers that need one more step, with their state and what to do next:

- **Cloud computer.** If you own a registered Daytona or Freestyle computer that you haven't allowed, choose **Allow access**. OpenWork asks once: allowing access lets your signed-in OpenWork apps run commands and read, change or delete files anywhere on that computer. The **Working folder** starts at `/workspace` and doesn't limit which files the apps can reach. Confirming saves the same permission as **Settings > Devices > Allow my OpenWork apps to access this entire computer**, then switches the chat to that computer when nothing else blocks the switch (a busy chat or OpenWork Sandbox being on). You can turn access off again in **Settings > Devices**. If OpenWork can't offer **Allow access**, the row offers **Open settings** instead.
- **Desktop.** The dialog names the setting you need to change on that computer. For example, if Studio Mac shows **Sharing off**, open **Settings > Devices** on Studio Mac and turn on **Let my other computers run code here (in the sandbox)**. Use **Copy steps** to take the instructions with you.
- **Organization settings.** If the organization turned off running code from other computers, the row says **Ask your admin**. Use **Copy steps** to copy a message you can send to your admin.
- **Sandbox.** If OpenWork Sandbox is blocking other computers, the dialog shows why. Use **Turn off Sandbox** or open **Sandbox settings**. If your organization requires the sandbox, only an admin can change that.

Under **Add another computer**, choose **Open Settings > Devices** to register a cloud computer. To add a desktop, open OpenWork on it and sign in with the same account. Choose **Check again** after making a change on another computer. As soon as a computer is ready, it shows up in the picker without reloading the app.

### Switching computers

You can't change computers while the chat is busy. The OpenWork Sandbox setting is for the whole app, not one chat. With **Use OpenWork Sandbox** on, normal tools still run on this computer and sandbox tools are added, so **This computer** stays checked. With **Force OpenWork Sandbox** on, everything runs in the local sandbox, so **Local sandbox** is checked. In both cases a one-line notice says **OpenWork Sandbox is on**. **Sandbox settings** in the notice opens **Settings > Permissions** without changing anything.

A chat can't run on another computer while the sandbox is on. Picking a different row asks first: **Turn off and switch** turns the sandbox off for all chats, then switches the chat. If a change to **Force OpenWork Sandbox** has to wait for current tasks to finish, pick the computer again after they finish. If your organization requires the sandbox, the notice says **Sandbox required by your organization** and nothing else can be picked. Only an admin can change that requirement.

The follow-up box for a task on another computer shows the computer's name as plain text, not a picker. The task stays on that computer; start a new chat to use another one.

If you choose a computer before sending the first message, OpenWork applies that choice to the new chat before sending. If the choice can't be applied, the message isn't sent.

For sorting by last use, OpenWork stores only a time per computer id on this computer. It does not store message or tool contents for this purpose. Times older than 90 days are dropped. With `computers` off, the picker and the `@` computer suggestions don't appear, and OpenWork doesn't request the list. The desktop header's plain computer icon is still there, but it isn't a button.

If the computers can't be checked, for example offline, a chat that was already pointed at another computer keeps showing it and the picker is locked until the list loads again. If `computers` is turned off, or the person signs out, a chat that was pointed at another computer or at the local sandbox goes back to running its tools on this computer, as it did before this picker existed for chats pointed with `runs_on`.

OpenWork Web instances are not listed. Regular routing applies to file and shell tools. If you've separately enabled [Native shell](#native-shell-for-a-chat), it appears as a distinct row. Connectors keep running where the chat is.

### One-off work

`runs_on` with `routes: true` lists the current selection, IDs, access modes and setup issues. Use `jobs` with up to eight exact target IDs, one operation per computer. The sandbox and native routes for the same device count as one computer. Use the ordinary shell alongside these jobs for the local part of a test when the chat is local. A refusal or failure on one target is reported separately. Never rerun a command whose outcome is unknown without checking the host first.

Each job takes a command or an absolute file path for a read, literal search or exact replacement. Regular jobs use the computer's existing folder grants and permissions. Native jobs require their own live grant. A one-off job never changes the saved chat selection.

Under **Settings > Devices > What other devices can do on this computer**, you choose whether other devices can start tasks here and open sessions you started here. The separate **Run code from my other computers** switch lets a chat on another of your computers run commands and use shared folders in the sandbox. Neither setting enables [Native shell](#native-shell-for-a-chat).

## Checks before work runs

The narrowest permission wins:

1. **Organization:** the run code rule above.
2. **Computer:** the owner opts in on that computer. A personal computer: the switch in **Settings > Devices**. A registered cloud computer: its edit dialog or its row detail in Den.
3. **Source:** a personal computer only takes work from its owner's other computers or Workbot, each one allowed by name. A registered cloud computer only takes work from its owner's signed-in OpenWork apps and has one working folder, which is a starting point, not an access limit.
4. **The chat's own approval.** A routed shell, write, edit, read, glob or grep call asks with the same permission keys as the local tool, as the session that made the call, before anything is sent. The card names the computer. Deny rules apply. A rejection never falls back to running locally. Because the keys are the same, **Allow for session** on a call to another computer also allows the same action on this computer, and the other way round.

![The approval card names the computer](approval-on-computer.png)

5. **The target again.** A personal computer re-checks its own settings before running a call, as described above.

A refusal says which check stopped it and who can change it, if anyone.

Remote MCP and connector tools keep running on the computer where the chat is, with that person's access. No connector secret, token or model key is copied to another computer.

## Outcomes

- Offline or asleep: "Studio Mac is offline, last seen 2 hours ago. Nothing ran there." Den treats a personal computer as reachable only while it is listening for work; one that stopped 45 seconds ago gets this answer at once.
- Not picked up: work a computer doesn't pick up within 30 seconds can never run. "Studio Mac didn't respond. It may be asleep; it was last seen 1 minute ago. Nothing ran."
- Not reached: "OpenWork couldn't reach Build box. Nothing ran there." Only when nothing can have been sent.
- Lost after sending: "OpenWork lost contact while sending work to Studio Mac. It may still run there. Check that computer before running it again."
- Picked up and not reported: the outcome is unknown, it may have finished, and the message says to check on that computer before running it again. The computer that picked it up can report late, and the result can then be read by its id.

## What follows the chat, and what doesn't

For regular computer routing (not [Native shell](#native-shell-for-a-chat)):

Follows: shell (foreground, up to two minutes), read, write, edit, glob (list) and grep (search). Files are UTF-8 text up to 128 KB, and output is capped at 32,000 bytes.

Stays on the computer where the chat is:

- Background commands. A routed shell call with `background` is refused: run it in the foreground.
- Attachments, the file browser, file links and artifacts.
- Skills. The skill is read where the chat is; the file and shell calls it leads to are routed.
- A subagent's model loop. Its file and shell calls use the computer its parent chat points at, and ask for approval as that subagent.
- `patch`, worktree, Drive, Gmail and Outlook draft tools. A chat pointed at another computer refuses these instead of running them on the wrong one.
- Connectors and remote MCP tools, as above.

OpenCode 2.2.6 has a per-session file and process seam only in its embedded host, not the `opencode2 serve` sidecar OpenWork runs, so OpenWork uses its own seam: the plugin re-registers tools and a tool host runs them.

## Reaching a cloud computer

Den decides on each routed call. Before contacting the member's own registered cloud computer, the local OpenWork server requires an explicit whole-computer authorization. Agents can run commands and reach files outside the working folder, within what the provider allows. The server uses the provider key from its own environment (`DAYTONA_API_KEY`, `FREESTYLE_API_KEY`) and starts the computer if stopped. Den stores no provider credentials.

### Adding a provider

`apps/server/src/computers/executors/` has one interface and one registry keyed by the computer's provider. To add one:

1. An adapter in `packages/sandbox-<name>` that implements `SandboxProvider` with the `run` and `files` blocks.
2. One entry in `executors/index.ts`: the provider's name, the environment key, how to build the adapter, and how the registered id becomes a ref.
3. The provider in `COMPUTER_EXECUTABLE_VM_PROVIDERS` (`packages/types/src/den/computers.ts`), which is what Den and the pages read.

`mac_host` and `other` have no adapter in the codebase, so those computers answer that they can't take work yet.

## What Den keeps

For work sent to a personal computer, Den keeps the call (the command, or the path and the text to write), the assignment and the result, including up to 32,000 bytes of output, for 15 minutes after it completes, or 15 minutes after its deadline if it never completed. Every 15 minutes Den deletes up to 100 rows past that window. A new call, a computer listing its queue and a caller checking a result also delete rows past the window. Calls a desktop chat sends directly to a registered cloud computer don't pass through Den.

## What is not built yet

- OpenWork instances as targets. They run chats themselves; open a chat on the instance.
- Registered `mac_host` and `other` computers as targets. No adapter exists.
- A cloud computer other than Workbot's as a sender.
- Workbot sending work to a registered cloud computer.
- Different folders for different senders. ![A command that leaves the shared folders or writes into a read-only one](sandbox-limits.png)

Every allowed sender gets the same folders.
- Internet access or the host's installed programs inside the sandbox.
- Windows Desktop as a receiving app for sandboxed work, Intel Mac sandbox hosts and Linux sandbox hosts without KVM. [Native shell](#native-shell-for-a-chat) does not need a microVM.
- Choosing a computer from the chat header in agent chats or Workbot. Those chats run in the cloud and have no per-chat computer; name the computer instead.
- Turning off the sandbox requirement for personal computers.
- A per-chat sandbox switch. The sandbox setting applies to every chat on this computer.
- Sending a request to another person, such as a computer owner or admin, from the picker. The setup dialog gives you steps or a message to copy instead.
- Background commands on regular routes, attachments, the file browser, skills and MCP read, write or search on another computer. Use a native job for background commands.
- Folding old sign-ins of two computers that share a name and were used in the same period.

## Native shell for a chat

Native shell is separate from sandboxed routing and interactive terminal viewing. On the host, open **Settings → Devices → Computer terminals** and explicitly allow agent access from one named computer you own in the same organization, or use `openwork computers join --name 'Studio Mac' --from MacBook` in the native runner. Keep sharing active; stopping on the host revokes access. Neither a regular computer grant nor a terminal access code grants this access. The `computers` and `computerTerminals` features and the `nativeTerminals` and `runCode` organization rules must allow it.

On the named source, choose **Native shell** in the chat's computer picker or confirm a switch in the main chat. You can also ask the chat to rename a desktop you own. The confirmation shows the old and new OpenWork names. The OS name stays the same.

Native shell asks for every command by default. The chat owner can set temporary approvals independently for each computer. Updated hosts support background jobs and private shells. See [Computer terminals](../computer-terminals/README.md#command-approvals) for limits and revocation.

## Try it

Open **My Computers** and **Manage > Computers** in Den. No rollout override is needed on OpenWork Cloud or on a self-hosted deployment using the default settings.

Laptop to laptop: sign in to OpenWork on two computers as the same person. On the one that takes work, open **Settings > Devices**, turn on **Let my other computers run code here (in the sandbox)**, share a folder and allow the other computer. On the other, ask "List the files in my website folder on Studio Mac" using your computer's name. The chat asks for approval as it would locally.

Cloud: set `DAYTONA_API_KEY` or `FREESTYLE_API_KEY` for the local server and register your computer. In its edit dialog or its row detail in Den, turn on access to the whole computer and set the working folder. Ask "List `/workspace` on my Build box".

![Access dialog in desktop Settings](devices-dialog.png)

## Turning it off on self-hosted deployments

To turn Computers off on a self-hosted deployment, set `DEN_FEATURE_COMPUTERS=false` (the Helm setting is `config.features.computers: false`) or turn it off in `/admin` when no operator lock is set. Both Den pages return to their previous screens and the settings sections disappear. Member, source and runner routes return 404. Within about half a minute, `runs_on` disappears on the next prompt and a computer that was taking work stops asking for it. A chat set to Native shell refuses commands until you explicitly choose another computer or restore access. The desktop stops sending the machine key and stops advertising that it can take work. Stored choices, rules, shared folders and machine keys stay.

On OpenWork Cloud, admins can still turn off running code from other computers in Organization settings, and owners can still revoke access to their own computers.

Watch for authorize refusals and provider errors in the local server log, and `computer_command` rows that end `expired` or stay `claimed` in Den.
