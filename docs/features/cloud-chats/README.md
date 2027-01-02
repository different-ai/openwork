# Cloud chats on workerd

**Flag:** `cloudChats` · Cloud only · off by default. Joined members with Web access assigned can chat without a Web subscription when the deployment offers Web and the workspace permits managed models and free inference. Otherwise the existing Web entitlement applies. Model use still requires an available model and its own authorization. Computer execution also checks `computers` and the grant for that computer. A chat service outage never starts a Web VM.

## Getting started on a phone

On the [homepage](https://openworklabs.com/) or the Free plan on [Pricing](https://openworklabs.com/pricing), tap **Try OpenWork free** to open [OpenWork Web](https://web.openworklabs.com/) in the same tab. To email yourself a download link instead, expand **Get the desktop app** on the homepage.

![The phone homepage, Free pricing card and Web welcome screen](phone-entry.png)

From the [welcome screen](./phone-welcome.png), choose **Write a draft first** to type a question or pick an example. Sign in, review the draft and tap **Send**. Return starts a new line. Opening an old link still requires the account that owns the conversation. A request brought over from Slack has a separate review step; sending it in chat and sharing a reply to Slack are separate choices.

Open [Get set up](./phone-setup.png) to connect an app, invite teammates or get the desktop app. You can leave and resume setup. Copying a download link leaves the desktop step open until OpenWork sees the sign-in. A paid invitation shows the monthly increase before you confirm it.

Eligible billing managers can review a Cloud computer or OpenWork Models in Stripe. The [price review](./phone-models-review.png) shows the selected product and the combined monthly cost when the workspace already pays for the other product. If the existing price, payment or quantity is uncertain, the second offer waits. Completing payment leaves the draft unsent. Starting a computer or changing models takes a separate action.

Phone draft recovery uses this tab for up to one hour. For a draft with attachments, the recovery limit is 2 MiB in total. If the tab cannot preserve the draft, return to chat and send it or remove the attachments before checkout. Signing out clears saved drafts and handoffs.

## One app, two runtimes

`AppRoot` chooses a runtime once from the route. Both paths use the same boot state, Den identity, organization settings, preferences, shell configuration, route controls and activation gate. The workspace runtime mounts the local server and runner bridges. The durable runtime must be able to open a chat without a workspace, Computer or personal VM. Preserve `/cloud-chats?chat=…` for durable conversations and `/cloud-chats?task=…` for remote commands. Choosing a Computer does not change a chat's identity.

Move shared behavior into the common session surface before adding another Web-specific component. The next boundary is the send and retry contract: one turn ID for creation, follow-up and recovery, with authorized file references and an optional target revision. A future default route change must preserve existing links and allow returning to the previous route without rewriting history.

## The Desktop chat on the cloud engine

An owned Cloud chat renders in `SessionSurface`, the same component a local Desktop session uses. `CloudNativeSurface` mounts it with no local OpenWork server and no workspace folder. The scope key `cloud:<orgId>` stands in where a local session passes a workspace ID. Nothing shows the member a Cloud workspace.

The chat reads history, status, questions and approvals through Desktop's OpenCode V2 adapter. The adapter talks to the member's own engine at `/v1/cloud/chats/engine/opencode2`. Den checks membership, the `cloudChats` feature, Web access and a bearer token, then forwards to the member's cell and marks the request as coming from a member. For those requests the worker accepts only these native routes:

| Purpose | Routes |
| --- | --- |
| Read | session, session list, messages, active status, inbox, permissions, forms, models, running jobs |
| Live updates | `GET /api/event`. Only `session.*`, `permission.*`, `form.*` and `server.connected` events pass. Private prompt context is removed. At most eight streams per member, each closed after four minutes |
| Change | rename and archive (`PATCH` title or archived only), delete an idle root chat, fork, chat-only revert and restore, stop, question and one-time approval replies, model |

**Side chats** use the same private chat directory as independent chats. Starting a side chat sends `POST /api/session/:parentID/side-chat` with an optional title and ownership flag. The member's engine checks the parent and the nesting limit, then creates an independent session with an `openworkSessionLink`. A side chat has its own transcript and approvals. It can continue while its parent runs. The native `parentID` field remains reserved for delegated sessions.

Moving a side chat to the top level or returning it uses `PATCH /api/session/:id/side-chat` with the existing parent ID and an ownership flag. The client rereads the result. A caller cannot choose a new parent or set arbitrary metadata. Deploy the chat worker before rolling out a client that uses these routes.

**Delete session** removes the selected Cloud chat and its messages. Finish or stop the task and clear queued messages first. Forks and files saved on the Computer stay available. A delayed create request cannot reopen a deleted chat.

Everything else returns 404, including config, credentials, plugins, terminals, shell and arbitrary metadata.

Sending does not use the native prompt route. `useCloudSurfaceProps` sends each turn through the existing Cloud send action, so attachments, the selected Computer revision and the run journal behave as before. While a turn runs, the composer can queue another message or steer the running turn. A send with no delivery choice is still refused while the chat is busy. Fork and revert wait for the current and queued turns to finish. Revert never undoes work a Computer already did.

The member engine route `POST /api/session/:id/interrupt` optionally takes `{ "withdrawInboxIds": ["msg_example"] }` for a root chat. It stops the running turn and removes the listed pending user messages before the Cloud queue can start another turn. The response is `{ "interrupted": true, "withdrawnInboxIds": ["msg_example"] }`; only messages actually withdrawn are listed. Without the field, the request keeps its existing response and leaves queued messages alone.

If the engine route is missing, for example an older server, the chat falls back to the read-only transcript viewer.

## One chat, optional Computer

Open the same Cloud chat in both windows. A message sent in either window and its reply appear in the other window. Unsent drafts stay on the device where you type them. Local-only sessions stay local. The member status request stays open while the chat is visible, including when idle. Den signals accepted sends, answers and stops. The worker reports native completion and permission events through the private relay. A wake-up carries only the scoped chat reference; each viewer rereads the verified conversation. Bounded status checks still recover missed events. Visible clients also read a short-lived preview of the running assistant message. OpenCode text events are coalesced in memory on the owner's cell. The gateway forwards the authenticated cursor to Den, which checks membership, feature and Web access. This view contains only assistant text and its native message ID, never reasoning, tool arguments or credentials. The view is limited to 32,768 characters, expires after two idle minutes and clears on completion. A lost preview falls back to verified history. The durable transcript remains authoritative, including for longer answers.

Desktop and Web use Den's chat directory and the same native session ID. Den authenticates membership and derives the owner from the organization and user. Only the server knows the private chat cell address and service token. Each owner has a SQLite-backed Durable Object running `@opencode/sdk/workerd` 2.4.6. On hosted Web with Cloud chats and Chat and Projects enabled, `/cloud-chats` and valid `?chat=…` links open the shared sidebar after sign-in and Web access checks. The shared route keeps the native chat ID and uses the member's Cloud engine without starting a Computer. Task links stay in the task view. Existing Classic and Projects choices still apply.

With `cloudChats` enabled for the member, `remote-session:create` with the default or Cloud target creates a chat in this directory. Its `ses_owcloud` ID routes follow-ups, status and events to the same cell, even for callers that only retain the ID. Den checks access on each request. If the cell is unavailable, the handoff reports the error instead of provisioning a separate Web instance. Existing Web sessions keep their original route.

![Desktop and Web showing the same Cloud chat after a send from each window](./paired-sync.png)

In **New session**, choose **Run in Cloud** instead of **This device**. The same editor handles the first message, follow-ups, split view and Web. The [Computer menu](#choose-a-computer-before-the-first-task) shows where tools will run. On Web, choose **New session** to start without naming a chat first. After acceptance you can close Desktop and continue on Web.

Attach files with the plus menu, paste or drop. Files stay in the draft until send. A workspace file picked with `@` needs confirmation before its contents leave the workspace. Typing a path in plain text grants no access. Each turn accepts up to 20 files totaling 20 MiB. Files belong to the private chat, not to a Computer. Click a file in the transcript to download the original after reopening the chat. Large files are stored in chunks and the model receives a bounded preview where available. Word, PowerPoint, Excel and text-based PDF previews are not full document editors. Binary and image understanding depends on the selected model.

Cloud offers Build and read-only Plan. The model picker uses the member's gateway catalog. A follow-up restores the last explicit selection from run history. If that model is no longer available, choose another one. The picker does not import local provider keys, local commands or device-only agents. Only one turn runs at a time. The inbox keeps queued messages in order across windows and restarts. Remove a message from the inbox to keep it from running. Stop interrupts the current turn; messages still in the inbox continue unless you remove them. Steer adds input at the next model step. If the turn ends first, or the instruction needs a different model or agent mode, it goes ahead of ordinary queued messages.

If the provider denies access, Cloud stops on the first refusal. Choose **Change model** to continue in the same chat. Check which steps already finished before asking the next model to continue.

![Cloud chat offers Change model after an access refusal](./model-access.png)

The Web sidebar is a flat private history. Search matches loaded titles; use **Search older chats** to load another page. There is no workspace or group to configure. A Computer is an optional, independently authorized tool target, not the owner of the chat.

![A private Web chat reopened in a second browser, with searchable history and the same composer](./flat-history.png)

## When models can&rsquo;t be loaded

Chat history and Computers still load. The model control says models are unavailable and offers **Retry**. You can't send a message until a model is available.

| API error code | HTTP status | Retryable | Meaning |
| --- | --- | --- | --- |
| `no_models_available` | 409 | No | The member has no usable Cloud chat model. |
| `cloud_catalog_unavailable` | 503 | Yes | The model list could not be built right now. |
| `cloud_model_not_configured` | 503 | No | The deployment has no default model (`OPENWORK_CHAT_MODEL_ID`). |
| `cloud_runtime_unreachable` | 503 | Yes | Den could not reach the chat cell. |
| `cloud_runtime_failed` | 503 | Yes | The chat cell answered with a server error. |

For managed catalogs, new chats prefer an authorized workspace default, then an available model in the same group, then another ordinary workspace model. Eligible members can also choose Free Auto and enabled OpenWork Models. If there is no workspace default available, Free Auto takes precedence over the paid fallback. A failed catalog lookup never redirects a request to Free Auto. Reaching the free allowance shows when it resets and leaves the choice of another model to the member.

Free Auto uses a one-minute grant restricted to the member Responses route. Paid OpenWork Models use the member's authenticated Chat Completions route after provider activation. Catalog reads issue no credentials. Den rechecks eligibility at inference time and the gateway enforces member and organization allowances. Turning off Cloud chats or withdrawing the member's Web assignment blocks chat access. See [Service boundaries and rollback](#service-boundaries-and-rollback) for the deployment order and compatibility checks.

Den logs the route, error code and organization ID, but no chat content. After a failed catalog lookup, the cell waits 15 seconds before another background attempt. Members can retry immediately from the model picker without starting a chat or resending a message.

## Tools shared with Desktop

Cloud chats get OpenWork tools from the same server code as Desktop. Each tool is shared, covered by a Cloud tool, or excluded for a stated reason. A test fails if a tool has no classification. An asterisk stands for the ID of a saved Workflow view.

| Tool | In Cloud chats | Why |
| --- | --- | --- |
| `search_capabilities` | Shared | Search finds artifact launch tools; connected accounts use the Cloud connector tools. |
| `prepare_app` | Shared | Prepare a starter for building an artifact. |
| `read_app` | Shared | Read an artifact's source before editing. |
| `execute_capability` | Shared | Artifact launches only in this release; connected accounts use the Cloud connector tools. |
| `create_app` | Shared | Create a private artifact from a chat. |
| `update_app` | Shared | Save a new revision of an artifact from a chat. |
| `list_skills`, `get_skill` | Covered by `cloud_skill_list`, `cloud_skill_get` | Cloud chats use their own Library tools to list and read skills. |
| `create_skill` | Shared | Save a private Library skill in a new plugin after approval. |
| `update_skill` | Shared | Publish a new version of a skill you can edit after approval. |
| `execute_capability_script` | Excluded | Cloud chats do not run capability scripts that compose multiple actions. |
| `harness_feedback` | Excluded | Reporting harness problems is outside the artifact tool bridge. |
| `agent_remember`, `agent_note_progress`, `agent_update_self` | Excluded | Saving personal agent state requires an active personal agent run. |
| `request_agent_connector_access` | Excluded | Requesting access on behalf of a personal agent requires that agent's run. |
| `request_check` | Excluded | Extra background checks belong to the personal agent schedule. |
| `list_mcp_events` | Excluded | This tool finds events for the hosted-thread watch system, which the Cloud chat bridge does not expose. |
| `list_mcp_event_subscriptions` | Excluded | This tool lists watches bound to a hosted MCP thread, not a Cloud chat. |
| `subscribe_mcp_event` | Excluded | This tool schedules follow-up turns in a hosted MCP thread, not a Cloud chat. |
| `unsubscribe_mcp_event` | Excluded | This tool stops watches bound to a hosted MCP thread, not a Cloud chat. |
| `connection_action`, `connection_action_intent` | Excluded | This tool is only called by the connection action card. |
| `read_app_data` | Excluded | Reading stored artifact rows directly from the chat is not enabled in this release. |
| `write_app_data` | Excluded | Changing stored artifact rows directly from the chat is not enabled in this release. |
| `remote_session_targets`, `remote_session_stop`, `remote_session_create`, `remote_session_send`, `remote_session_read`, `remote_session_status`, `remote_session_answer`, `remote_session_attach`, `remote_session_list` | Excluded | Cloud chats can select a Computer for tool calls but do not control separate sessions. |
| `render_workflow_artifact` | Excluded | This tool renders retained Workflow results rather than launching a built artifact. |
| `read_artifact_view`, `save_artifact_view`, `activate_artifact_view_revision`, `retire_artifact_view` | Excluded | This tool manages legacy Workflow views, not artifacts built in Cloud chats. |
| `render_artifact_*` | Excluded | This tool is generated for a saved Workflow view and renders its retained data. |
| `preview_artifact_*` | Excluded | This tool is generated for a saved Workflow view to preview its draft revision. |
| `run_artifact_*` | Excluded | This tool is generated for a live Workflow view and runs its Workflow. |

**Known differences in this release:**
- Connected-account reads and changes use the Cloud connector tools. `search_capabilities` finds existing artifacts and saved Workflows only.
- Creating or updating an artifact always asks for approval first, and the card names what the artifact can use.
- Make an artifact public from the Artifacts page. A public artifact cannot be updated from a Cloud chat.
- An artifact made in a Cloud chat cannot load a tool without a click.

### Saving skills

In Build, ask the chat to save instructions as a private Library skill or edit an existing skill. Each save needs **Allow once**, even in Auto. Plan stays read-only. No Computer is required.

Creating a skill creates a private plugin. Updates publish a new version immediately for everyone who already has access. Earlier versions and sharing permissions stay intact. An edit keeps supporting files by default. Sending a replacement list replaces them all, and an empty list removes them. The Cloud chat request, including the instructions and any encoded files, must fit in 256 KiB.

### Private session messaging for extensions

An installed extension with a `sessions` purpose can propose a channel under the existing `openworkModules` and `cloudChats` gates. Only the member's existing private chats created by that extension can join. The host shows the approved extension name and purpose, the proposed participants and roles, and the verified chat titles. The member's approval binds the exact roster and installed release. The extension owns any room, roster or DM policy; Cloud owns only the approved session channel. No ordinary chat, Personal Agent, Slack conversation, local session or guest gets a peer messaging grant.

- The page uses the [sessions channel API](../../../packages/docs/extensions/install.mdx#let-private-cloud-chats-message-each-other). Den resolves extension refs to native sessions and derives the channel from the member, pinned release, channel key and canonical roster. The page cannot supply native session IDs. Den talks to the owner cell over the service-only `/internal/session-channels` route. The cell rechecks the member, feature access, assignment, sessions permission and exact release pin through Den's `/v1/internal/cloud-chats/channel-access` callback before dispatch, including queued dispatch after restart. Missing access or an unavailable check fails closed.
- A `sessions.send` with `channelId` starts a member turn using the normal serialized Cloud queue. Only a linked root Build turn can use `message_peer({ to, text, requestId })` and `reply_to_peer({ inReplyTo, text, requestId })` when in scope. The cell derives the sender from the active turn. The target keeps its own model and permissions; peer text is attributed input, not a new instruction from the member. A tool receipt is not an answer. A request can have one explicit reply, which returns to the sending session. Replies do not generate automatic replies. Circular requests in the same chain are rejected and unattended calls are bounded per originating member turn.
- The owner cell stores channel grants, message text and receipts, not auth tokens. Activity reads are limited to that channel's messages; no transcript, files or final answers are copied automatically. Stop makes the grant terminal and prevents pending dispatch, but does not delete activity, interrupt already-running work or undo completed actions. Removing the member's access or replacing the pinned release blocks further use of the old grant. The chats and their native history remain separate.

## Shared server behavior

See [Agent rules shared by Desktop and Cloud](../agent-rules/README.md) for the rules both runtimes use and where they differ.

Both runtimes use `packages/agent-rules` to replace the engine's stock identity line and supply the wording for blocking questions. They also use the working guidance in `packages/types/src/openwork-agent-guidance.ts`. Den builds the current member's organization instructions, UTC date, connection inventory and skill index on a new turn. The worker adds this to the system context for that turn only, and it stays identical within a day while those inventories are unchanged. The worker adds the exact UTC time to the user's turn, as Desktop keeps the time out of its system prompt. User selections and attachment previews remain user input. Neither context field is displayed in the public transcript.

`DurableChat` in `ee/apps/headless-runner/cloud-chats/durable-chat.mjs` owns the OpenCode host lifecycle, serializes changes per session and reopens the same stores after a restart. The HTTP adapter does not own the conversation. Each message has an admission receipt and a separate dispatch marker. If a receipt survives without any native evidence, the server checks for pending questions, permissions, suspended work, inbox entries and transcript messages before releasing the chat. It never automatically resends a turn with an uncertain outcome.

Library discovery and reads recheck access, including the manifest of the selected version for supporting files. Searching the connector catalog never prompts. Reading data from a connected account follows the [chat approval mode](#approvals); neither mode bypasses access checks. In Build, a request to change a connected account searches for eligible actions and asks for one-time approval before each change. Plan stays read-only.

Reconnecting the client keeps an outstanding decision; if workerd restarts during a tool call, the SDK can interrupt the action and expire the old approval. The model receives the interruption, not a successful result. A new request that requires approval needs a new decision.

![Run in Cloud in the Desktop composer with no Computer selected](./cloud-chats.png)

![A new file attached to the same chat in the Web composer](./web-composer.png)

![The same chat on Web after a full reload, with both runs in history](./reopened.png)

A private conversation has its own durable ID, creator, native session ID and a reserved, empty native project field. [Projects](../chat-and-projects/README.md) file the chat separately in the member's private chat storage. Each turn records who requested it, the selected Computer, folder reference, selection revision, time and status. **Run history** shows the most recent 100 turns. Changing the selection affects the next turn only. Wait for active and queued turns to finish before changing computers. If the selection changes automatically before a queued message starts, the inbox holds the message instead of using a different computer. Remove the held message and send it again from your draft to use the current selection. Retrying an accepted message ID does not start a second run; different input conflicts. An interrupted turn is not replayed after a restart. This is not a shared project or a sync of local files.

Open the Computer picker in the top bar before sending. On a new chat, choose **Start a session on a computer** to send a text task to an online, registered computer that allows remote sessions. It uses that computer's active workspace and default model. This starts a separate session, not a Cloud chat. To keep the conversation in Cloud, select a Computer as a tool target instead. In an existing Cloud chat, the picker changes only the next turn's tool target. **Run history** shows which computer handled each turn. Offline and unavailable rows cannot run tasks.

Native remote sessions run the conversation on a remote target. A Cloud chat stays in workerd and delegates only approved tool calls. Signing in to a VM or seeing it in the device list does not grant access to its files or make it a Cloud chat target. **No computer** does not fall back to **This device**.

If you already have a Web computer, select it in the Computer menu to work with its files. Listing or selecting it leaves it asleep. The first tool request wakes the same computer, even if the provider archived it. If that computer cannot start, the tool reports it as unavailable and leaves the computer and its storage in place.

On a phone, each new chat starts with **No computer**. On desktop, a confirmed preference applies only while that computer is available. Changing the computer keeps the same conversation.

If a file task stops because you haven't selected a computer, choose one you own or set one up. Review the folder before continuing. Only the latest request in the original chat can resume, and its original attachments must still be available.

![A local Cloud chat writing and reading a file on the selected test workspace](./selected-workspace.png)

For a private Linux VM, choose **Add a computer → Register sandbox**. Enter the Daytona ID or Freestyle slug, then copy the displayed `openwork-cloud-chat` value into the VM's labels (Daytona) or metadata (Freestyle). Allow access, save the working folder and select the verified VM in the picker. The deployment needs access to the provider account via its Daytona configuration or `CLOUD_CHAT_FREESTYLE_API_KEY`. Other providers are inventory only. The working folder maps to `/shared`; commands have access to the entire VM and its network.

On the Computer you want to use, open **Settings → Devices**, turn on **Computer sharing** and explicitly allow **Cloud chats**. Workbot access does not count. Den checks the grant again at pickup; the incoming runner enforces local settings and sandbox permissions. A missing grant, offline target, rejection or unknown outcome never redirects work elsewhere.

**Laptop** and **Studio** in the local launcher are separate microsandboxes on one host, not physical devices. Each gets a separate editable test folder.

![Reads of the same path on two different Computers. The header shows the second Computer.](./registered-computers.png)

### Sandbox execution contract

Desktop records Cloud folder consent for the verified account, organization and runner. If a different account changes the folder list or access modes, or an older opt-in lacks a matching folder list, review the folders under Devices and turn Cloud chats back on. A sandbox-only opt-in needs no personal folders.

Local sandbox sessions, routed Computer calls and Cloud sandbox-backed Computer calls use the same implementation of `read`, `write`, `edit`, `glob`, `grep` and `shell`. That implementation handles UTF-8 file reads and paged directory listings, exact edits, search matching and limits, and POSIX `sh` with bounded output. Cloud file tools accept `path` or `filePath`; an omitted shell `cwd` or search `path` defaults to `/shared` before validation and approval. A completed tool call does not imply a successful command: check the shell exit code, stderr and whether output was truncated. Cloud receipts retain the bounded output (including stderr when present), exit code and truncation flag for the same call ID; a duplicate does not redispatch. Known refusals and tool failures are reported separately from an unconfirmed outcome, without forwarding raw runner diagnostics.

On an updated, verified Desktop, `/shared` is always the private writable Cloud workspace for the signed-in account and organization on that Computer. Optional personal folders are separate mounts at their own paths, with their configured read-only or editable access. Tools can address an approved folder by its absolute path. Changing the grants or their order can make a selection stale. Reselect the Computer before trying again. Neither updating Desktop nor reselecting moves existing files: files written in an old first-folder binding stay in that folder, and files in the private workspace stay there. An older Desktop that still advertises the first approved folder as its root retains that mapping until it updates.

For a long build or render, pass `background: true` to `shell`. The launch returns a process group and paths to a log and exit code in the guest. Use `shell` on the same Computer to check them. The foreground timeout applies to the launch, not the job. A launch receipt does not mean the job finished. While the runner is connected, it checks the original supervisor to keep the guest active. Idle shutdown resumes after the process exits. Save outputs in the working folder. Restarting the guest, changing mounts or revoking access can end the job. Desktop sizes each new guest for the host, up to four CPUs and 8 GiB of memory.

The shared implementation does not make the environments identical:

* **Mounts and paths:** Local sandbox sessions keep their own workspace and mount rules. On registered provider VMs (and legacy Desktop bindings), `/shared` can be a tool-path alias, not a real guest path. Shell command text is not translated; use paths relative to the command's working directory. Cloud Desktop output can redact shared host paths. [File previews](#open-a-file-from-the-chat) have separate access and size limits.
* **Network and image:** A verified incoming Cloud workspace on Desktop, the local Cloud launcher and an explicitly selected Local sandbox have outbound internet access without a destination allowlist. Desktop's separate Use and Force sandbox modes and non-Cloud incoming desktop shares stay offline. Provider guests use the provider's network and permission policy. The default [Desktop guest image](../sandbox-tools/README.md#update-guest-images) and hosted workspace include Git and HTTPS certificates. Other packages vary by image.
* **Execution and consent:** Sandbox tools are not an unrestricted host shell. Cloud directly supports only the tools and policies exposed for the chat, including read-only Plan. Direct shell drafts are not supported, and reverting the chat does not revert files. Verify the Computer selection and approval mode in a fork before using tools there. Cancellation, relay or provider timeouts, and lost replies can leave an outcome unknown even when a command already changed files. Cloud does not automatically resubmit such a call. Check the target before retrying.

The Web sidebar uses the Desktop search dialog, navigation controls, account menu and conversation rows. The row menu and right-click menu share actions. Pins and unread marks are local to this device and account; copying a chat link does not grant another person access. Cloud chats have no workspace or group menu. A cold open uses the Desktop conversation loader after 150 ms; a verified warm transcript stays visible during refresh.

![Cloud chat sidebar and session actions](./sidebar-actions.png)

### Approvals

**Auto** is the default. Ordinary Computer actions, connector searches and authorized connector reads do not prompt at the chat layer. Eligible connector writes still require one-time approval, and script evaluation can prompt independently. A command that looks risky also pauses in Auto: bulk deletes, discarding uncommitted work, pushing or publishing, administrator rights, sending data to another machine, running a downloaded script, broad permission changes, stopping programs and writing to a device. The pause says why it stopped and shows the whole command. The check matches patterns in the command text; it is a safety net, not the sandbox boundary.

The shield in the composer switches the chat to **Ask before actions**, which pauses before Computer tool calls and connector reads. Looking up available actions, including actions that could make changes, does not run them or require approval. The choice belongs to the chat, survives restarts and does not change the Computer selection or its revision.

An organization can also require approval for a particular tool. You can find that tool in either chat mode. If OpenWork asks for separate approval, review the request in Desktop, then ask the chat to try again. Approving the request alone does not run the action.

![Auto and Ask before actions in the composer](./approval-modes.png)

![A risky command pauses with its reason and the whole command](./risky-pause.png)

Approval appears inside the composer. The request names the Computer and path, with **Deny** and **Allow once**. The decision applies only to the current request.

### Add a folder

In a Cloud chat, the plus menu has **Add a folder** directly under **Attach a file**. Dropping a folder on the composer does the same. This is part of the `cloudChats` feature and is not offered in local or remote sessions.

The same applies to the Cloud workspace on hosted Web, for a new session and for a follow-up. That workspace has no worker inbox, so attached files and folder files travel inline in the Cloud send with the same limits and messages. A workspace with a server still copies attachments to its inbox.

Each file in the folder becomes its own attachment and keeps its path inside the folder, such as `site/css/style.css`. The model sees that path as the file name, and the transcript shows the same path after a reload. Remove a single file from the draft with its chip. Downloading a file from the transcript saves it under its own file name.

Before anything is attached, a confirmation names the folder, the number of files and their total size. A copy is sent with the message. Later changes on the device are not synced, and nothing is written back to the device.

Hidden files and folders are left out, along with `node_modules`, `__MACOSX`, `Thumbs.db` and `desktop.ini`. The confirmation says how many items were left out.

A folder counts toward the same limits as other attachments: 20 files and 20 MiB for each message, including files already in the draft. A path can be 512 characters and 16 folders deep, and each name follows the same rules as an attached file. A folder over any limit is refused whole, with nothing attached. Choose a smaller folder or attach fewer files. Add one folder at a time.

Attachments stay in the private chat. Sending a message does not copy them to a Computer.

If you can use a computer in Workbot, select an available Web computer in this chat and choose **Copy to computer** beside the attachment. Check the computer name before copying. The computer may wake up. OpenWork places a copy of the original file in a new folder inside the computer inbox. Select the path shown under the attachment to use it in the chat, or find the copy in **Working folder**. Every copy has its own path, even when two files have the same name. Changes on disk leave the chat attachment intact.

If the computer disables inbox uploads, you can still download the attachment. After changing computers, check the original inbox before trying a copy again.

### Open a file from the chat

Click a file name in a reply to open it beside the chat, in the same file panel local chats use. The file is read live from the selected Computer, so **Reload file** shows what is on disk now. After changing Computers, reopen the file from the new working folder. A web page opens running: its own stylesheets and scripts from the shared folder are inlined and the page runs in a sandboxed frame. Markdown renders as a document. Pages and Markdown have **Preview** and **Code** views, and **Code** shows the file as written. A CSV opens as a table and other text opens as code.

If you can use a computer in Workbot, select an available Web computer you own and open **Working folder** to browse its shared files. You can also type `@` and part of a name. Computer matches start with `/shared/`. Earlier attachments still refer to the chat copy. Searching the computer or opening its folder can wake it.

You can edit supported files on that Web computer. If another edit or a selection change interrupts a save, check the original file and reopen it before trying again. On older computers, a folder name that the server interprets as a workspace alias can prevent the file from opening. Other computer types keep their existing view-only access.

Only the member who owns the chat can open files, and only from the folder shared with that chat. A path outside the shared folder, a stale Computer selection and a missing file are refused with a plain message. What opens depends on the Computer:

| Computer | Opens | Limit | Download |
| --- | --- | --- | --- |
| Existing Web computer | Shared files, including editable text and spreadsheets | 12 MB to read, 5 MB to save | Original file up to 12 MB |
| Cloud sandbox | PowerPoint, Word, Excel, images, PDF, pages, Markdown, CSV and other text | 12 MB per file. Text is shown up to 1 MB | Any file type up to 12 MB |
| Registered Desktop sandbox | Office files, images, PDF and text | 12 MB per file. Text previews use the 128 KB read tool | Original file up to 12 MB |
| Local test bridge | UTF-8 text only | 128 KB | A copy of the text |

Office files, images and PDFs render in the browser from the file's bytes, with the same previews local chats use. If a file is missing, check whether the task finished writing it to the selected Computer. A file over the limit is refused with "This file is too large to open here. Files up to 12 MB can be opened." Older Desktop runners need an update to return files.

For Desktop, Den sends a read request for the selected private `/shared` workspace through the existing runner queue. The claiming runner reads the file inside the guest and returns the bytes separately from tool output. Den passes them to the waiting request through a single-use transfer that expires after 60 seconds. Den checks the grant and chat selection again before returning the file. File contents stay out of the command table and transcript.

`POST /v1/cloud/chats/:sessionId/computer/file/bytes` takes the same `path` and `revision` as the text route. It needs `cloudChats`, `computers`, chat access and permission to use the selected computer. It asks for no approval and writes no receipt. The member's cell checks that the chat is theirs, that the revision is current and that the path stays inside the shared folder, using the same code as the text route, and returns only the Computer and the resolved path. Den then reads the file itself. The response has a content type chosen from the file name, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff` and a sandboxing content security policy.

For the Cloud sandbox, Den reads from storage, not from a guest: it finds the file in the workspace manifest, checks its size, loads the stored archive, checks the archive's SHA-256, takes the file out of it and checks the file's SHA-256 from the manifest. Opening a file never creates or starts a guest, and works after the guest is gone. The one exception is a change that ran but could not be saved, for example a workspace over its size limit: until the next successful save, Den reads the file from the guest that holds it through the sandbox provider's file API. Each open loads the whole workspace archive, up to 64 MB. The client also reads text from the Cloud sandbox through this route, so a page with its stylesheets and scripts opens without a guest.

![A landing page running beside the chat after its button was clicked](./file-preview.png)

![A one-time read in the Cloud composer](./read-approval.png)

[Approval at phone width](./read-approval-mobile.png)

## Run locally on Apple silicon

Requires workspace dependencies, Node 24.24.0, loopback MySQL with local test schema permissions, a cached pinned microsandbox image and working virtualization. Use a local Ollama server with `qwen3:4b`, or set `OPENWORK_CHAT_MODEL_URL` to a loopback OpenAI-compatible `/v1` URL and `OPENWORK_CHAT_MODEL_ID` to its model. No external inference key is needed. The launcher uses the local Den development harness and a dedicated `den_local_chat_…` database, not production. Do not expose it to the network.

From the repo root, install isolated SDK dependencies once if not already present:

```sh
npm install --prefix "$HOME/Library/Application Support/OpenWork Local Cloud/sdk" --ignore-scripts --no-audit --no-fund --no-package-lock --workspaces=false --save-exact @opencode/sdk@2.4.6 @opencode/plugin@2.4.6 @cloudflare/workerd-darwin-arm64@1.20261205.1
```

Start or resume the local profile:

```sh
sh ee/apps/headless-runner/cloud-chats/run.sh
```

Use the printed `/local-cloud-sign-in` URL and the local account in the private `signin.json` file. Never use production credentials or share the file. The Web route is `/cloud-chats?chat=<native session id>`. Use **Prepare Desktop sign-in** only with an isolated dev profile built from this checkout, not your normal installed client. In Desktop expand **Cloud chats**, then choose a title. In Web use the refresh button if a just-created chat is not listed yet. Open chats check for new turns and refresh on reconnect. This is not token-by-token mirroring.

The default directory is `~/Library/Application Support/OpenWork Local Cloud/Chat Lab`. Stop with Ctrl-C or SIGTERM. The same profile preserves Den identity, SQLite, model selection, Web port, Computer selection, receipts and `Laptop/shared` and `Studio/shared`. Do not run two launchers against the same directory. For a separate profile use `CLOUD_CHAT_ROOT` pointing to an empty, private directory outside the repo. Do not remove the MySQL schema or profile independently: the data is keyed to the original owner. The local launcher is a development tool, not a production identity or backup service.

### Run the Desktop renderer beside Web

With the local launcher running, substitute its printed Web origin (without a path) and Den API origin below. Do not put credentials in the URLs. Start in a checkout with no existing `dev-app-web` world, so an older connection is not reused.

```sh
WEB_ORIGIN="http://127.0.0.1:<web-port>"
DEN_URL="http://127.0.0.1:<den-port>"
OPENWORK_REMOTE_ACCESS=0 VITE_HOST=127.0.0.1 \
OPENWORK_DEV_DEN_PROXY_TARGET="$WEB_ORIGIN" OPENWORK_DEV_HEADLESS_DEN_API_TARGET="$DEN_URL" \
VITE_DEN_BASE_URL="$WEB_ORIGIN" VITE_DEN_API_BASE_URL=/api/den \
VITE_DEN_REQUIRE_SIGNIN=1 VITE_OPENWORK_DEPLOYMENT=desktop \
pnpm world up dev-app-web --detach
```

At the printed renderer address, visit `/signin`. Use **Paste sign-in code** with the handoff from **Prepare Desktop sign-in** on the local sign-in page. Keep this out of the installed desktop profile. Stop only the renderer with `pnpm world down dev-app-web`.

## Verification

From the repo root, with root and evals dependencies installed, run the shared-tool regression on a microsandbox-capable Apple silicon Mac with a cached pinned guest image. The other commands exercise the existing Desktop grant/runner and Den dispatch paths without requiring a live guest:

```sh
MICROSANDBOX_LIVE=1 pnpm --dir evals test:pr sandbox-tool-parity.live.vitest.test.ts
pnpm --dir evals test:pr cloud-chat-sharing-scope.vitest.test.ts incoming-runner.vitest.test.ts
pnpm --dir ee/apps/den-api exec node --conditions=development --import tsx --test test/cloud-chat-dispatch.test.ts
```

The live test is in `apps/server/test/sandbox-tool-parity.live.vitest.test.ts`. These checks do not establish end-to-end parity across provider images, older Desktop versions or production deployments.

For the worker and integration checks, from `apps/server`, set `NODE_PATH` to the isolated SDK's `node_modules`, `WORKERD_BIN` to `$NODE_PATH/@cloudflare/workerd-darwin-arm64/bin/workerd`, and `DEN_API_TEST_MYSQL_URL` to your local test MySQL origin. Leave model overrides unset for the deterministic integration test.

```sh
C=../../ee/apps/headless-runner/cloud-chats
OPENWORK_CHAT_BRIDGE_LIVE=1 OPENWORK_CHAT_REGISTERED_LIVE=1 node --conditions=development --import tsx --test --test-concurrency=1 "$C"/*.test.mjs
node --conditions=development --import tsx --test --test-concurrency=1 "$C/integration.mjs" "$C/attachments-integration.mjs"
node --conditions=development --import tsx --test --test-concurrency=1 "$C/managed-integration.mjs" "$C/managed-files-integration.mjs"
OPENWORK_CHAT_OFFICE_LIVE=1 node --conditions=development --import tsx --test "$C/managed-office-integration.mjs"
node --conditions=development --import tsx --test --test-concurrency=1 "$C/sync-integration.mjs" "$C/live-integration.mjs"
```

`sync-integration.mjs` checks that idle viewers receive accepted turns and completed replies. `live-integration.mjs` checks growing text through Den and the Web gateway, including owner isolation. With the deterministic launcher and two Web profiles, run `browser-proof.mjs --stream` to reload the sender mid-answer. The peer's private draft must survive, and the partial and final answer must have the same ID in both profiles.

`managed-integration.mjs`, `managed-files-integration.mjs` and `managed-office-integration.mjs` cover the [managed sandbox](#managed-sandbox) and need no host folder. `integration.mjs` uses a deterministic model and verifies restarts, retries, actor isolation, immutable history, different guest files at the same path, denial and revocation while waiting for approval. The registered test Computer uses a disposable runner identity and a real sandbox read through Den. `browser-proof.mjs --help` describes the separate two-profile test. Use `--native-composer --files` to send a file from Desktop, close that profile, send a second file from Web, reload and compare message IDs, run history and downloaded bytes. `attachments-integration.mjs` also checks text, CSV, Markdown and Word content in the model request, file isolation, changed-payload retries, large binary attachments and recovery after a workerd restart. This exercises the Desktop renderer in headless Chrome.

`evals/proofs/phone-web-chat.proof.test.ts` uses an isolated Den, a local workerd chat worker and a deterministic model. It checks that an unpaid member can restore a draft, send one private message, reopen setup and return to the same reply. It requires `WORKERD_BIN` and `NODE_PATH` for the worker dependencies.

![The same unpaid test workspace on a phone: the previous subscription prompt, the new composer and the reply from a local model after Send.](./phone-chat.png)

### Choose a Computer before the first task

In the Cloud workspace, open **New session** and use the Computer menu in the top bar. On desktop, your confirmed choice becomes the preference for this browser, account and organization. If that Computer is unavailable, new chats use **No computer**. An existing chat or a Computer you explicitly picked for this draft never switches automatically. If the selection cannot be confirmed, the message stays unsent. Choose **No computer** to turn off computer tools for this chat and clear the preference.

![The Computer menu on a new Cloud session with an unsent draft](./first-task-computer.png)

Press Enter to see the [first message](./first-send-pending.png). It stays in place as [the reply arrives](./first-send-reply.png). If the selected Computer [goes offline before sending](./first-send-offline.png), choose an available Computer beside the message and click **Retry**.

From `apps/server` on a sandbox-capable Apple silicon Mac with Chrome and the local prerequisites above, run `node --conditions=development --import tsx ../../ee/apps/headless-runner/cloud-chats/bench-hosted-computer.mjs`. The proof checks the first message stays in place through a delayed send, reads a registered runner's private note, reloads, then checks the next chat uses that runner. It takes a preferred Computer offline, checks that no substitute is selected and verifies recovery when it returns.

In an idle chat, a [follow-up appears in the conversation](./follow-up-enter.png) as soon as you send it. During a run, the [new message appears in the queue](./follow-up-queued.png) until the chat takes it. If the server rejects the send, the [draft returns to the composer](./follow-up-restored.png).

Run `node --conditions=development --import tsx ../../ee/apps/headless-runner/cloud-chats/bench-hosted-follow-up.mjs` from `apps/server` to hold each request in Chrome and check the visible message before delivery, after a reload and on rejection.

Run `node --conditions=development --import tsx ../../ee/apps/headless-runner/cloud-chats/bench-hosted-handoff.mjs` from `apps/server` to delegate through MCP with Web already open. The proof opens the new Cloud sidebar row without reloading, sends a follow-up in Web and reads the reply through MCP.

![A delegated task and its Web follow-up in the same Cloud conversation](./delegated-chat.png)

From the same directory, run `node --conditions=development --import tsx ../../ee/apps/headless-runner/cloud-chats/bench-hosted-artifacts.mjs` to check Artifacts without a connected Computer. The browser opens two private artifacts, saves a note with one click and checks it after refresh and reopening. The proof uses local storage and checks that no Web VM starts.

### Verify execution on two Computers

On a sandbox-capable Apple silicon Mac, use the local prerequisites above, including Google Chrome (or set `CHROME_BIN` to its absolute executable path). From `apps/server`, with model overrides unset, run:

```sh
node --conditions=development --import tsx ../../ee/apps/headless-runner/cloud-chats/bench-open.mjs --computers
```

The proof starts a disposable local profile and two test runners, each with a different synthetic marker in its private `/shared/notes.txt` and a separate read-only mount. It reads the first marker on **Test notebook** in Auto without a prompt. In the same chat it switches to **Test workstation** and **Ask before actions**, checks that the read approval names the target and path, and clicks **Allow once** to get the second marker. A passing run prints `BENCH_COMPUTERS new chat, follow-up, switch and reload passed` after verifying both markers and the last selection survive reload. A picker row or an approval card is not proof that a read ran.

This verifies Cloud chat reads through dedicated local test runners, not a live account, the Desktop sharing switch, or native remote sessions. The [Cua parity World](../../../worlds/lib/cua/README.md#compare-desktop-and-cloud-chats) is a separate Desktop and Web comparison.

### Measure chat opening

With the same local dependencies, run `node --conditions=development --import tsx "$C/bench-open.mjs"` from `apps/server`. Leave external model overrides unset. The benchmark builds the Web client in production mode, starts an isolated local Den and workerd, seeds two chats with an offline model, and uses a fresh headless Chrome profile. Set `BENCH_PRODUCTION=0` for the development renderer. It does not call a hosted model.

Read `warm.visibleFrame` for click to visible assistant text. The next frame is reported separately as `afterPaintOpportunity`. Measurements start at the trusted click, not the first pointer movement. The first visit to each transcript is measured separately from 20 alternating returns. A title, a skeleton or text belonging to another chat is not a successful open. The test reports a target, not a network latency guarantee.

A signed-in client can reuse up to eight recent transcripts in memory for 30 seconds. Only the latest page is eligible. Pending decisions and attachment bytes are not stored. Switching account, server or organization, losing access, or changing a chat invalidates the relevant copy. Opening a link still verifies the session and refreshes the conversation. No new feature switch is needed inside the existing Cloud chats pilot.

## Managed sandbox

A third Computer kind, **Cloud sandbox**, gives a Cloud chat a place to work with no machine of the member's own. It sits behind the existing `cloudChats` and `computers` checks, adds no feature flag, and is not enabled in any deployment by this change: Den lists it only after a host process calls `configureManagedSandbox`, and only the local launcher does.

Three things stay separate:

| Thing | Lives in | Lifetime |
| --- | --- | --- |
| Conversation | The member's chat cell | Durable |
| Workspace files | Object storage, one archive and one manifest per workspace | Durable |
| Guest | The sandbox provider | Disposable |

Chatting, listing Computers, opening history, opening or downloading a file and selecting **Cloud sandbox** never touch the provider. The first tool call that needs a guest creates it. The cell still makes only its two calls to Den, list and execute, with the same revision check, receipts, approval mode and risky-command pause as any other Computer. The directory entry is `managed`, label **Cloud sandbox**, folder `/shared`.

`ee/apps/den-api/src/computers/managed-sandbox.ts` runs each call in Den:

1. Read the workspace manifest from storage.
2. Find, create or start the guest with `ensureRunning`. A guest stops itself after 15 idle minutes.
3. Compare the generation written inside the guest with the stored one. If they differ, empty `/shared`, unpack the stored archive after checking its SHA-256, and write the generation.
4. Run the tool through the sandbox tool host with `/shared` as the working folder. `/shared` is a real folder in the guest, so an absolute path in a shell command reaches the same file the read tool sees.
5. After `write`, `edit` or `shell`, hash a tar of `/shared` in the guest. If it differs from the stored fingerprint, pack `/shared`, store the archive as the next generation, then store the manifest, and only then report success. A call that changes nothing stores nothing.

The save is synchronous. There is no debounce and no dirty state to lose, so destroying the guest right after a successful write loses nothing. A save that fails reports the call as failed and says the change was not kept.

Calls for one workspace run one at a time. The workspace key is a parameter of the executor. Den passes `<organization>/<member>`, so every Cloud chat of one member shares one personal workspace and no other member can reach it. Storage keys are `<workspace>/manifest.json` and `<workspace>/generation-<n>.tar.gz`. The manifest records the workspace, the generation, the archive size and hash, and the size and SHA-256 of every file. The previous archive is deleted after the next manifest is stored.

### The default Computer

The new chat picker checks the signed-in member's available Computers. Only a confirmed preference can select a member's Web computer, registered VM or desktop for a new chat. With no preference, the first send can proceed without waiting for the computer directory.

With no selection, a file or shell request stops before any guest starts. To use the managed Cloud sandbox, select it in the Computer menu. The worker records that choice with a revision and checks it again before execution. **Run history** keeps the computer used for each turn. Choosing **No computer** stores an empty selection with a fresh revision.

The approval menu appears once the chat has a selection. A file opened before the window has seen the new selection asks for it first.

### Guest image

The image is an input of the provider that the host passes to `createManagedSandbox`; the executor asks the provider for it with `currentImage()`. Production must use an image that has `tar`, `gzip`, `find`, `stat` and `sha256sum`, and the tools an agent needs to make documents: `python-pptx`, `python-docx`, `openpyxl`, `pptxgenjs` and LibreOffice. The Workbot image in `ee/packages/headless-computer/src/image.ts` and `requirements-desktop.in` already installs them.

The default local guest includes Git and can install packages with `apk`. Add `--office-tools` for a Python guest with document libraries:

```sh
sh ee/apps/headless-runner/cloud-chats/run.sh --managed-sandbox --office-tools
```

This uses `python:3.12-alpine`, pinned by digest in `office-tools.json` and pulled from Docker Hub by microsandbox with no Docker. On each new guest the launcher copies eight pinned wheels into it and installs them offline, which takes about two seconds: `python-pptx`, `python-docx`, `openpyxl`, `XlsxWriter`, `lxml`, `pillow`, `et-xmlfile` and `typing-extensions`, at the versions in the Workbot lock file. The wheels are downloaded once from PyPI on the host, checked against their SHA-256 and kept in `~/Library/Application Support/OpenWork Local Cloud/office-tools`. The optional Python image has a different package set from the default Git image.

Limits: 2,000 files and 64 MB per workspace, and the tool host's 128 KB per file read or written. A file name with a line break or a backslash cannot be saved. Over a limit, the command has already run in the guest but the save is refused with a plain message until files are removed.

Each save uploads the whole archive, so a small edit in a 20 MB workspace costs about a second locally. The check for a command that changed nothing took about 150 ms at that size.

### Try it locally

```sh
sh ee/apps/headless-runner/cloud-chats/run.sh --managed-sandbox
```

The guest is a microsandbox with outbound network access and no host folder mounted. Archives are files under `cloud-workspaces` in the profile directory. Stopping the launcher destroys its guests; the saved files stay.

`managed-integration.mjs` proves the behavior on that stack: no guest for a chat-only turn or a selection, a guest on the first write, the same file from a new guest after the first is destroyed and workerd restarts, the same file from a second chat of the same member and not from another member, and a shell write by absolute path that the read tool sees.

`managed-files-integration.mjs` checks that both an unbound chat and an explicit **No computer** choice prevent file execution. After selection, tool calls make a real `.pptx`, a `.png`, a text file, a file of exactly 12 MiB and one a byte larger. The byte route returns each permitted file with the same SHA-256 and the right content type while no guest is running. It refuses the larger file, paths outside `/shared`, a stale selection, another member and a local test Computer. The same bytes come back after the guest is destroyed and workerd restarts.

`managed-office-integration.mjs` runs with `OPENWORK_CHAT_OFFICE_LIVE=1` and needs the network on its first run. The agent writes a Python script and runs it; the script makes a `.pptx`, a `.docx` and an `.xlsx`, and each opens through the byte route and is read by the Office preview reader.

### What production still needs

* A provider factory for the hosted sandbox service, with the image described in [Guest image](#guest-image).
* An object storage implementation of `put`, `get` and `delete`. The S3 store in `ee/apps/headless-runner/src/blobs.ts` has this shape.
* One owner per workspace when Den runs more than one instance. The queue that orders calls is in process memory.
* A startup call to `configureManagedSandbox` behind deployment configuration, and removal of guests and stored files when a member leaves.
* One stored object per file, or a cache of the unpacked archive, if opening a file from a large workspace is too slow. Today each open downloads the whole archive.
* Byte reads from registered Computers, which need a transfer path that is not the 32 KB tool output channel.

## Service boundaries and rollback

The [private fleet](../../../ee/apps/headless-runner/cloud-chats/fleet/README.md) uses an isolated R2 prefix and a loopback relay to Den. The configured alias is the initial model if the member has access to it. Managed inference uses the member's current gateway grant for Chat Completions, Responses, Anthropic Messages or Google GenerateContent. The worker never receives provider credentials. Stored model identifiers can reopen history when the catalog is unavailable; they do not authorize inference.

Apply `0269_product_checkout` before deploying Den. Deploy the gateway, Den and Web before rolling the Cloud chat worker separately. Keep the existing fleet audience. The worker checks the service credential and the member's admission on `GET /internal/capabilities` without opening a chat or contacting a computer. An admitted member on the preceding worker can still chat. Phone setup waits for file continuation support before offering a Cloud computer and for catalog refresh support before offering Models. Den checks again at checkout and before confirming access. If the service cannot verify the account, Web offers Retry and Sign out.

External MCP reads require a current grant, matching schema, a read-only non-destructive tool and applicable Den permissions. Discovery filters by grants and supported schemas and shows up to ten results. Eligible external MCP writes also require a current Connect write grant and one-time chat approval; neither substitutes for the other. Native account reads are limited to bounded Calendar and recent Gmail summaries for eligible Google accounts. Arbitrary native account operations and Microsoft 365 reads are not enabled here. Local tests substitute provider responses.

Run the fleet preflight and connector continuity check before rolling this build. Use the same script name, class and storage prefix for updates. Disable `cloudChats` to hide Desktop entry points and refuse new Cloud chat requests without deleting history. Existing local chats and unmarked remote tasks are unchanged.
