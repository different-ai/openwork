# Private values the agent never sees

A person keeps a password, a token, a one-time code or any other private
value in a password manager, or can print it with a command, or has it to
hand. When the agent needs that value, it never asks for it in chat and never
reads it. It names where the value comes from and where it goes. OpenWork asks
on a card unless the person or their organization already allowed that secret
for that kind of place. OpenWork uses it on the person's computer. The value
never goes to the agent or to the model provider.

**Where a value comes from**

- **A command that prints it.** No password manager is built in and there is
  no list of supported ones. Anything that prints a value works: 1Password
  (`op read …`), Bitwarden (`bw get …`), the macOS keychain
  (`security find-generic-password … -w`), `pass show …`, a cloud CLI, or a
  script of your own.
- **The person pastes it** into a private field on the card, when nothing
  prints it.

**Where a value can go**

| Place | How the agent asks | Needs |
| --- | --- | --- |
| A field on a website | the `fill_from` action of the built-in browser | an `https://` page open in the built-in browser |
| A program | `use_private_values` with `run`: an environment variable, or a private temporary file | nothing else |
| One https request | `use_private_values` with `request`: `{{NAME}}` in a header or the body | nothing else |

Anything else is refused: a value cannot be written into a command's
arguments, a URL, a file that stays, or another tool's input.

- Feature key: `privateValues`
- Deployments: cloud and self-hosted, off by default
- Author: `benjaminshafii`
- Surface: OpenWork desktop chats. The values are fetched, used and replaced
  in the desktop app, so a task with no desktop app (cloud, an Automation run
  in the cloud) has neither tool.

This is separate from [secret handles](./browser/secret-handles.md), where the
person saves a value in OpenWork first. Both can be on at once.

## Filling a field on a website

1. On an `https://` page, with the feature on, the agent is told that fields
   can be filled from a command or from a value the person pastes.
2. The agent sends a `fill_from` browser action for each field. It names the
   field and exactly one of two things: a `command`, as a program and its
   arguments, or `ask`, a short name for the value ("Billing password"). It
   passes no value. A command that needs a locked password manager's key can
   also name the variable that key goes in; see
   [A password manager that is locked](#a-password-manager-that-is-locked).
3. OpenWork checks each secret against the rules for the site. If it needs a
   decision or a paste, one card covers the whole call. It names the site and
   shows a private field for each value that needs a paste. Expand "Technical
   details" to read the source commands and the kind of field each value fills.
4. Once allowed, the desktop's main process runs each command just before its
   field is filled, so a one-time code is fresh. The command is started
   directly, with no shell, from the person's home folder, with no input.
5. What the command printed, less one final line break, or what the person
   pasted, is typed into the field. It is not written to disk, logs or the
   conversation.
6. The value is added to the same redaction set secret handles use. From then
   on, everything the browser tools return to the agent is checked for it, in
   the encodings a page could echo it in, and it is replaced before the agent
   reads it. A tab that received a value is not screenshotted again.

7. From the first value on, everything OpenWork sends to the model is checked
   the same way, whichever tool produced it: the instructions, every message
   in the conversation including older ones, tool inputs and tool results.
   A held value is replaced with `[secret]` before the request leaves. See
   [Everything sent to the model](#everything-sent-to-the-model).

## What an approval covers

"Allow once" covers the current call only. A longer approval covers a secret
and a kind of place, not the exact command or field shown on the card.

| Where it goes | Allow for this chat | Across chats |
| --- | --- | --- |
| A program | That secret for **any command** in this chat. | "Always allow in this workspace": that secret for any command in this workspace folder. |
| A request or a page | That secret for requests and page fields on this hostname in this chat. | "Always allow on example.com": that secret for requests and page fields on the named hostname. |

A command source is identified by the command **that prints the value**,
including its arguments. OpenWork fetches it again on each use. The agent
reuses the exact working source for the same project and value. A different
source, even one with the same variable name, needs its own permission.
Source commands start in the home folder, not the workspace. If an unscoped
`infisical secrets get` would miss a project configured only in the workspace,
OpenWork asks the agent to specify the project before showing a card. It checks
for configuration files without reading them or running the command.

A pasted or kept value is identified by its NAME, or by the `ask` label for a
page field.
A site approval follows the hostname, not the path, port, request body or
field. It does not extend to another hostname.

A new website asks unless a rule already allows the secret on that site.
For a program, each `http://` or `https://` host OpenWork reads from the
arguments needs its own approval as well as permission for programs. If
OpenWork cannot read a URL host, these transport programs can only be allowed
once: `curl`, `wget`, `http`, `https`, `ssh`, `scp`, `sftp`, `rsync`, `nc`,
`ncat`, `netcat`, `telnet` and `ftp`.

No approval skips a paste that is needed now. Hidden characters in the text
shown for a use, a request that seals part of its answer, and a value pasted
in place of a command can only be allowed once. Pasting instead never approves
the command that did not run.

### Who decides

1. **Everyone.** The last matching rule for Everyone sets the starting point.
   With no match, the member decides.
2. **Teams.** Each team's last matching rule replaces Everyone's, unless
   Everyone's rule is locked and the team's rule is not stricter. A team with
   no match counts as Everyone's answer. For a member on several teams, the
   strictest of those answers applies.
3. **The member.** Within that limit, OpenWork checks the person's saved
   approvals and any choice to be asked about the secret anyway. The person's
   Ask setting suggests a button. It does not grant permission.
4. **This chat.** OpenWork checks approvals for this chat and its hands-off
   switch. Neither can loosen a rule above it.

An existing agent permission still applies. "Ask first" still asks; a block
on a site, a source command or a receiving program still refuses the use. The
stricter answer wins. For a call with several secrets, the strictest limit
applies to the whole call. Every secret needs permission for every place it
goes. OpenWork checks the rules before each use and again after a card: a new
block stops the use, and a choice no longer available drops to once.

Chat approvals and hands-off mode stay in memory until OpenWork quits. An
always approval belongs to the verified, signed-in member on this computer.
Only a secret from a command that needs no pasted key can be approved across
chats. An exact "Always" from an earlier version still covers only its exact
source and use when the rules permit it. Settings lists it and any commands
remembered by earlier versions. A remembered command is a source, not an
approval. It can be forgotten. The card no longer offers to remember one.

### The card

One question names the secret and what it is for: "Use DEPLOY_TOKEN to run
deploy.sh?" A state line says where it comes from and where it goes. For
several values, each has its own row. A lock line names who set a limit, when
one applies. "Technical details" starts closed. It shows the source commands,
the command to run or the request method and address, and where each value
goes. The card says "The model never sees this value." Open "Why am I asked?"
to see all four layers, the deciding rule and who can change it.

"Don't allow" declines the call. The split primary button shows the suggested
choice. Its menu lists all choices, with a lock on unavailable ones. "Allow
once" is also a separate button when the suggestion is longer. If once is
suggested, the separate button offers the shortest longer choice. When no
longer approval is available, "Allow once" is the only approval button.

![The prompt for a first use: one question, and one primary button that holds the suggested choice and the menu of the others](private-values/prompt-split-button.png)

![The menu of choices, one line each, with a lock on the one that is not available](private-values/prompt-menu.png)

![With a locked "Ask every time" rule, the lock line names who set it and "Allow once" is the only choice](private-values/prompt-ask-every-time.png)

### Receipts and keys in the chat

Receipts record the last 50 decisions in this chat during this app session.
They are not saved with the conversation. A receipt names what was used and
where, or says the value was not used. A reported failure adds "(it did not
finish)". Open the key beside the composer for recent decisions and their
controls. Neither the transcript nor expanded steps show private input rows.
The count is active access, not the number of requests or one-time inputs.

| Decision | What the receipt says | Action |
| --- | --- | --- |
| Approved on a card | "You allowed once", "You allowed for this chat" or "You always allow this". | "Stop allowing" for a longer approval. None for once. |
| Used under the member's approval or hands-off mode | "Allowed by you for this chat", "Always allowed by you" or "Allowed by hands-off mode in this chat". | "Stop allowing" removes the approval or turns off hands-off mode. |
| Used under an admin rule | "Allowed by Engineering", for example. | "Ask me next time" sets an exception for the secret if the rule is not locked and the member's choices can be saved. |
| Blocked by an admin rule | "Engineering blocks this", for example. | "Request access" records the request. The receipt then says "Access requested." and offers "Undo". |
| Turned off or declined by the member | "Turned off by you" or "You said no". | None. |

After private-value activity, open the keys pill in the composer to see the
secrets allowed here, where they can go, who allowed them and the use count.
"Stop" removes a member approval. "Don't ask in this chat" turns on hands-off
mode for programs, even without a prior program approval. It starts off. The
switch is available only when the rules for programs allow at least a chat
approval. Each use is checked again. Hands-off never covers a new website,
hidden characters or a needed paste. It does not approve page fills or requests.

![Active access and recent private input activity under the composer key](private-values/input-pill.png)

## Private input

Use the ordinary signed-in command, project environment or connector when it
can do the work without revealing a value. When a missing sensitive input
would otherwise reach the model, supply it directly from a trusted CLI to
the receiving program or website, subject to existing rules. Do not target
`env` with private input. If the person needs to enter a value, a simple
manual request uses it once and clears the masked field.

![One-time verification code for a website](private-values/input-page.png)

## Pasting a value

The agent asks for a value by name when no command prints it, or when the
command it tried is not installed. When pasting is allowed, the person can
choose "Paste it instead" on a command row. That command is not run.

- **The paste field is private.** What is pasted is masked, is not part of the
  conversation, and goes from the card to the desktop's main process, which
  holds it as a value to replace before doing anything else with it.
- **Approval waits.** The buttons to allow the use stay off until every field
  that needs a pasted value has one.
- **The agent learns the outcome, not the value.** Its steps say `verified`
  or `failed` for each field, as with a command.
- **Allow for this chat.** On an authorization card that offers it, this choice keeps
  the paste in memory. A page fill finds it under the same name on the same
  origin in this chat. If the use is still allowed, no card is needed. If a
  card does appear, "Paste a different one" replaces the kept value for this
  use. "Allow once" does not keep a new paste for reuse.
- **The agent never asks for the value in the chat itself.** A value typed
  into a message would go to the model. The agent is told to use `ask`
  instead, and the card is the only place to give the value.
- **From a phone or another remote approval, a paste cannot be given.** A card
  that needs a pasted value can only be answered in the desktop app. A card
  whose values are all already kept can be approved remotely.

A value the person pastes that cannot be typed (shorter than 4 characters,
longer than 4,096, or with a line break into a one-line field) stops the whole
call before anything is typed or run, with `pasted_unusable`. No command runs
in its place and no kept value is used instead.

## A password manager that is locked

Some password managers print nothing until they are given a session key.
Bitwarden reads one from `BW_SESSION`; 1Password service accounts read
`OP_SERVICE_ACCOUNT_TOKEN`. The agent can say so on a command:

```json
{ "type": "fill_from", "ref": "e7",
  "command": ["bw", "get", "password", "example.com"],
  "unlock": { "env": "BW_SESSION", "ask": "Bitwarden session key" } }
```

- **The card asks for the key once.** It gets its own row under the fields,
  with the name the agent gave, the program it is for and the variable it goes
  in, and a private field to paste into. Several commands that read the same
  key share one row. Approval waits until the key is pasted or already kept.
- **The person gets the key themselves.** For Bitwarden, run `bw unlock --raw`
  in your own terminal and paste what it prints. OpenWork does not run an
  unlock command and never asks for a master password.
- **The key goes only to that program, for that run.** The desktop's main
  process sets the variable for the commands that named it and for nothing
  else. It is not written to disk, and it is held as a value to replace like
  any other, so it does not reach the agent or the model even if a tool
  prints it later.
- **Allow for this chat.** This keeps the key in memory for the same program,
  variable and key label in this chat. The key is not tied to a website, so
  another site can need approval without needing another paste. A kept key
  does not by itself approve any use.
- **No approval across chats.** A call that needs an unlock key can be
  approved for one chat at most.
- **Paste it instead still works.** If every command that reads the key is
  switched to a pasted value, the key row goes away and no key is needed.
- **Some variables are refused.** A name that decides which code runs (`PATH`,
  `HOME`, `NODE_OPTIONS`, anything starting `LD_` or `DYLD_`, and similar) is
  rejected before the person is asked.

A key that is too short, too long or more than one line stops the call before
anything runs, with `unlock_unusable`. A wrong or expired key shows up as the
source command failing. If the key was kept, forget it in Settings before
retrying so the next card asks for a fresh key.

## Giving a private value to a program or one request

If a signed-in CLI, connected tool or project command can do the task without
showing the agent a secret, the agent uses it directly. For example, a script
that already gets its key from the environment or a configured secret runner
doesn't need a second copy from OpenWork. A remembered source doesn't change
that choice. Normal command permissions and terminal restrictions still apply.

Before a command lookup would open a new program approval card, OpenWork
returns `check_existing_auth` to the agent by default. This also covers a
lookup wrapped in a shell. No program runs and no decision is recorded. A
workspace with an Infisical project gets a hint to check its existing scripts.
The agent must check for a permitted route without printing credentials or
repeating a side effect. If the normal route reported missing input, no
configured route fits, or the person explicitly chose the source, the agent
can state that reason in `programFallback`. The reason is not permission:
normal approvals still apply. Existing grants, denials, paste-only calls and
HTTPS requests do not need this extra step.

The agent calls `use_private_values` when OpenWork needs to supply a missing
value or keep a secret from an HTTPS response out of the conversation. No
browser is needed. The agent names up to six values, each by an UPPER_CASE
name and a source (`command` for a known source, `ask` for a kept value or
one only the person can provide), and exactly one place they go:

- **`run`**: a program and its arguments, started directly with no shell, in
  the chat's workspace folder. `run.command` allows up to 16 parts, including
  the program name, and 16,384 characters total when joined with spaces. This
  does not change the limits for commands that print a private value. Each
  value is in an environment variable of that name. With `as: "file"`, it is
  written to a private temporary file (readable only by you) that is deleted
  when the program ends, and the variable holds its path. Names such as `PATH`,
  `HOME`, `NODE_OPTIONS`, `LD_*` and `DYLD_*` that change how programs start are
  refused.
- **`request`**: one https request (`GET`, `POST`, `PUT`, `PATCH` or
  `DELETE`). Each value goes where `{{NAME}}` is written in a header or the
  body. Every value named must be placed, none may go in the URL, and
  redirects are not followed.

When the call needs a card, "Technical details" shows the command or the
request method and address. It lists where each value goes, for example "As
$DEPLOY_TOKEN" or "In the Authorization header". See [What an approval
covers](#what-an-approval-covers) before allowing more than one use.

For a value asked for by name, "Allow for this chat" both approves the use
and keeps the paste. The approval can cover any command, but the paste itself
is kept under its NAME and the receiving program's file name or the request's
origin. Another script run by the same program can reuse it without a card.
A different program that cannot find the paste still needs a card. Another
request to the same origin can find it even if the agent words `ask`
differently. Forgetting the value in Settings or quitting OpenWork means it
has to be pasted again. A pasted value cannot be kept across chats.

The agent gets back what the program printed (up to 32 KB) or the response
(up to 64 KB), with every value replaced by `[secret]`, including its
URL-encoded, JSON-escaped and base64 forms. It never sees the values.

The agent has `use_private_values` only while the feature is on. The engine
asks the desktop app when a chat's engine starts, so after the feature is
turned on the tool appears in the next chat or after a restart, and with the
feature off the agent is never told the tool exists. The feature is checked
again on every call.

A request is ruled by its address like a page, by "Fill private values on
websites". A program is ruled by "Give private values to programs". Activity
shows the program's file name or the website's hostname. The audit target is
`run <program's file name>` or `<METHOD> <origin>`, without arguments or a
request path.

### Sealing a secret the answer holds

A request can return a new secret, such as the access token from a token
endpoint. Without care, that token would reach the agent in the answer. The
agent lists it in `request.seal` instead, up to four entries:

- `name`: an UPPER_CASE name it is kept under, different from the request's
  own values.
- `from`: the dotted path of a string in the JSON answer, such as
  `access_token`, `data.token` or `items.0.key`.
- `for`: the one https origin it may later be sent to. It defaults to the
  request's own origin.

Each string found (4 to 4096 characters, one line) is taken out of the answer,
kept for this chat like a pasted value the person chose to keep, and replaced
by `[secret]` in the body and headers. The agent gets
`sealed: [{ name, for, kept }]`, never the value. If any seal is not found, or
the answer was cut at 64 KB, the whole body is withheld, since the secret may
be somewhere else in it.

To use it later, the agent writes a value `{ name, ask: "<SEALED NAME>" }` in a
request to the `for` origin. That use follows the rules for the sealed name
and that site. If a card is needed, the row is already kept; nothing is
pasted. A request to any other origin does not find it.

The sealing request itself needs a card every time. "Technical details" lists
what it keeps, where from and where it may go. Only "Allow once" is available.
The request is refused before the card when the member turned off keeping
values for the chat, or when "Fill private values on websites" blocks the
`for` site.

There is deliberately no way to write a value to a file that stays. The
agent could read that file afterwards, so the value would no longer be
private.

## Everything sent to the model

A value OpenWork has fetched can come back by another road: the agent prints a
file that contains it, a connector returns it, the person types it. So the
check is not tied to any one tool.

- **On the way out.** Just before each request to the model, the engine hands
  the request's text to the desktop app, which replaces every value it holds
  and hands it back. This covers the whole conversation each time, so a
  message saved before the value was held is also clean when it is sent again.
- **In the saved conversation.** When a tool finishes, its result is checked
  before it is saved, so the value is not written into the conversation.
- **If the check cannot run.** Once a value has been held, a request the app
  could not check is not sent. It fails with "OpenWork could not check this
  for private values, so nothing was sent. Try again in a moment."

The values stay in the desktop's main process. The engine never holds them; it
sends text and gets text back, over the app's own authenticated local
connection. It works the same on both chat engines.

The check starts when the first value is held and the feature is on, and then
stays on until OpenWork quits, including for values saved as secret handles.
Before that, requests are not touched.

## The person's own settings

Settings › Permissions shows "Private values" when the feature is on.
**Ask before using a private value** has three choices: "Ask every time",
"Ask once per chat" (the default) and "Ask once, then remember". They suggest
once, chat or always on the card. Changing the dial does not revoke approvals
or force a card for a use already allowed. The organization can cap the dial;
a narrower rule for a particular use can shorten the suggestion on its card.

![Settings with the Ask dial capped by the organization, the three switches and the list of secrets](private-values/settings.png)

Under **Where values come from**, three switches start on. They and the Ask
dial are saved on this computer and apply to every workspace and chat.

- **Get values from commands.** Off, a value that names a command is refused
  before any card. Turning it off removes chat approvals and the current
  member's saved approvals. When pasting is allowed, the agent can ask for the
  value by name instead.
- **Paste values into the card.** Off, a value asked for by name, or a key a
  command needs, is refused before any card. Kept values are forgotten.
- **Keep a pasted value for the chat.** Off, a new paste can only be used
  once. Values already kept for reuse in a chat are forgotten.

The lists below show names and decisions, never the values:

- **Secrets the agent can use** groups uses by secret and source: chat and
  always approvals, earlier exact approvals, remembered commands, kept pastes
  and uses allowed by the organization. "Stop allowing" removes a member
  approval; "Forget" removes a kept paste or remembered source. If the person
  used "Ask me next time" on a receipt, "Stop asking every time" clears that
  exception. The person cannot remove an organization's rule here.
- **Kept out of the agent's terminal** lists the programs and commands the
  agent named as sources. See [Keeping private-value programs out of the
  agent's own terminal](#keeping-private-value-programs-out-of-the-agents-own-terminal).
- **Activity** shows the last 50 decisions across chats since OpenWork
  started. It shows the time, secret, place, who decided and whether the use
  was automatic. The results are "Used", "You said no", "Blocked", "Turned
  off here" and "Did not finish".

A switch is locked, and says "Set by your organization", only where the
organization decided that same thing: blocking commands locks "Get values from
commands", and blocking pasting locks pasting and keeping. A block on websites
or on programs is said in the section's note and locks no switch, because
commands and pasting are still used for the other.

## What an admin controls

With the feature on, Members › Teams › Everyone › Browser and each team's
Browser tab have a "Private values" group below "Websites".

### When members are asked

![The admin's rules for Everyone: the default rule set to Ask every time and locked, and a preview of who decides](private-values/admin-rules.png)

"Any private value, anywhere" is the default rule. Use "Add a rule" for a
route: which secrets, where they go, and when to ask. Each list holds up to
50 rules. Put general rules first and exceptions below them. Use a team's
tab to override Everyone or return to Everyone's default. A lock on Everyone's
winning rule prevents a team from replacing it with an equal or looser rule.
A member or chat cannot exceed the winning limit, locked or not.

| Admin dial, strictest first | What members experience |
| --- | --- |
| Blocked | The use is refused before the member is asked. |
| Ask every time | Every use needs a card. No approval is remembered. |
| One chat at most | Members can approve once or for one chat. Nothing carries over to new chats. |
| Member decides | Members can approve once, for a chat, or always. This is the default. |
| Allow without asking | A matching use can run without a card. Members can choose to be asked about the secret anyway unless the rule is locked. |

A blanket "Allow without asking" lets programs run without asking. A website
still asks the first time. To allow a page or request without a first card,
the matching rule must name the website for each secret, for example
`site:api.example.com` or `site:*.example.com`. A pattern with `*` in either
of the last two hostname labels does not name a website. A program rule does
not give a program permission for a new host in its arguments.

| Part of a route | Patterns |
| --- | --- |
| Secret | `*` for any secret; `pasted` for a pasted or kept value; `source:op` for the file name of the program that prints it. Other patterns match the secret name or the source command line, for example `DEPLOY_*` or `op read op://Finance/*`. |
| Place: programs | `*` for anywhere; `programs` for any command; `program:deploy *` for a receiving command line. |
| Place: websites | `sites` or `site:<host pattern>` for both requests and pages; `requests` or `request:<host pattern>` for requests; `pages` or `page:<host pattern>` for page fields. Use a hostname, not a URL or path. |

Patterns are at most 300 characters. Use `*` for any text. Name, command and
host comparisons ignore case. Command lines match both as written and with
the program's folder removed. `source:` matches only a program's file name.

"Try a request" previews a secret, source and destination, for Everyone alone
or one team, with hands-off on or off. It shows whether the use asks, runs or
is blocked, the longest approval available and the layer that decided. It
does not run the command, contact the site or change a member's approvals.

### Where values can come from and go

These five existing permissions still apply alongside the rules above. An
allow here does not override a stricter rule. A block still stops the use.

| Permission | Choices | What it does |
| --- | --- | --- |
| Fill private values on websites | Member decides, Ask first, Block, and lists of websites | With Member decides, the rules above decide when to ask. Ask first requires a card for each use it covers. With Block, only websites in "Always allow" can receive values. A blocked website is refused whatever the source. |
| Get private values from commands | Allow, Block, and lists of commands | With Block, "Always allow" lists the only source commands that may run, for example `op read *`. A blocked source is refused even if the member approved it before. |
| Paste private values in the chat | On or off | Off stops pasting a value or an unlock key and forgets values kept for reuse. |
| Let the agent run its private-value programs in its own terminal | On or off, starts off | Off keeps source programs out of the agent's terminal. They can still supply values through the private-value tools. See the terminal rules below for general-purpose programs. |
| Give private values to programs | Allow, Block, and lists of commands | With Block, "Always allow" lists the only programs that may get a value in their environment or a private file, for example `deploy *`. Requests use "Fill private values on websites" instead. |

A command rule is compared with the command as the card shows it, and again
with the folder of the program removed, so `bw *` covers
`/opt/homebrew/bin/bw get password example.com`. A rule written that way
accepts any program of that name. To allow one exact program, write its full
path.

A rule that blocks a use stops it before the card. Nothing runs or is typed.
The agent is told who set the block. The desktop reads the rules from Den for
each use, without a restart. If it cannot read them, it refuses the use.

### Older apps

For a desktop with private-value tools but no `X-OpenWork-Private-Value-Layers: 1`
header, Den translates restrictions into the older permissions: a block stays
a block, and both "Ask every time" and "One chat at most" become an ask.
The translation broadens restrictions the older app cannot express and never
adds an allow. A block on a source command becomes a block on that command and
on pasting, since a pasted value could carry the same name. If the combined
list would exceed 2,000 rules,
Den blocks all private-value fills and runs instead, or refuses the
configuration if even those blocks do not fit.

An older Den sends no layered rules. Members then decide, with the existing
permissions still enforced. Missing rules are different from unreadable rules:
if a desktop receives layered rules it cannot read, nothing is used. A desktop
that predates the private-value tools does not receive these permissions.

### Keeping private-value programs out of the agent's own terminal

The agent decides which values are private: passwords, one-time codes, API
keys, tokens, account numbers, personal details, or anything the person would
not want it to read. Its instructions say to use `fill_from` for a page or
`use_private_values` for a program or request, never to run a source command
in its own terminal.

Every program the agent names in a `fill_from` or `use_private_values`
command, or as the program a pasted key unlocks, becomes fill-only. Naming it
is enough, even when the person declines the card. With the feature on, the
agent's own terminal then refuses that program unless an admin turns on "Let
the agent run its private-value programs in its own terminal". OpenWork never
checks a list of known secret stores: a vault CLI with any name is covered
once it has been used this way. The agent is told which team's setting refused
it, to use `fill_from` or `use_private_values` instead, where it never sees
what the program prints, and that the person can review the list in Settings.

**A general-purpose program is fill-only with its arguments, not whole.** A
shell, a language runtime, a text or file utility, or a transport tool
(`sh`, `bash`, `node`, `python3`, `cat`, `curl`, `ssh`, `openssl`,
`git` and the like) prints a private value only because of the arguments it
was given. Naming `cat ~/.config/tool/token` as a source keeps that command
out of the terminal, with those arguments, and leaves every other use of
`cat` alone. Refusing the whole program would take the agent's terminal
away. Any program not on that short list is taken to hold private values
itself and is refused whatever its arguments.

**The line is read the way a shell reads it.** A program is refused where the
line runs it: on its own, with or without its folder, inside `$(...)` or
backticks, after `&&`, `;` or `|`, behind `env`, `sudo`, `xargs` or
`timeout`, in the text handed to `sh -c` or `eval`, and in a here-document
fed to a shell. Its name inside quoted text, a comment, or a here-document
that is only data is not a command: `git commit -m "fix: cat and node"` and a
script passed to another language's `-e` are not refused. A line whose
program is computed, or that cannot be read to the end (an unclosed quote), is
read loosely instead: a fill-only name anywhere in it refuses the line.

The desktop keeps what is fill-only in its private app data, so a restart does
not let one back in: programs by file name only, and for a general-purpose
program the command with its arguments. It applies to every chat and
workspace on this computer.

An earlier version recorded every source as a program name alone. Those
entries are kept as they were written. A general-purpose one among them, such
as `cat` or `python3`, is no longer refused whole: only an exact command it
is named with from now on is refused.

Settings › Permissions lists all of it under "Kept out of the agent's
terminal", and says who set the block and which entries are not refused.
While the organization keeps these programs out, only a general-purpose
program recorded whole can be removed there. Every other entry stays until an
admin allows these programs in the terminal. Each removal is reported to the
audit log.

The switch alone decides: a Commands permission that allows a program does not
lift the refusal, and turning the switch on removes only these refusals.

Den sends this as one setting, not as command rules. Command rules of the
organization's own turn the OpenWork Sandbox off for the member; this setting
does not.

Limits:

- A program is fill-only only after it is named as a private-value source.
  Before then, its output in the agent's terminal can reach the model like
  any other. This is why the agent's instructions put the choice on it.
- A program copied under another name, or a script that calls it, is not
  recognized. A value it prints is still replaced once OpenWork holds that
  value.
- Commands that run inside the OpenWork Sandbox are not checked.
- A command whose program name is computed, such as `$TOOL get`, is refused
  only when a fill-only program's name appears as a word in the line.
- Both engines ask the desktop before each terminal command, so a change in Den
  applies without a restart. If the desktop cannot confirm its organization's
  rules, the command runs: the block is part of this feature, and a feature the
  desktop cannot confirm is off.
- A general-purpose program is matched by the arguments it was named with. The
  same file read another way, or the same script under another name, is not
  recognized.
- Which programs count as general-purpose is a fixed list in OpenWork. A
  cloud or developer CLI that also prints credentials, such as `gh`, `aws`
  or `kubectl`, is not on it and is refused whole once named.
- An entry recorded by an earlier version is a program name alone. For a
  general-purpose one the exact command is not known, so nothing of it is
  refused until the agent names a command with it again.

### Audit

Changes to these permissions are in the organization's audit log. A policy
change records rule IDs, dials, locks and route kinds before and after the
change. It withholds custom secret patterns, command and host patterns, and
note text.

A fill event names the member, time, secret name, destination, field, source
(command, paste or kept value) and source program's file name if applicable.
It records the approval scope (`once`, `chat` or `always`), who decided (layer
and name), and whether the use ran without a card. A destination is a website
origin, `run` and a program's file name, or a request method and origin. No
value, command arguments, workspace path, request path or body is reported.
A member's own switch turning a use off is not a fill audit event.

| Event | When it is reported |
| --- | --- |
| `private_value.filled` | A value was used. |
| `private_value.fill_declined` | The member declined the card. |
| `private_value.fill_refused` | An organization or team rule blocked the use. |
| `private_value.always_granted` | The member saved a new approval across chats, for a secret and place. |
| `private_value.always_revoked` | The member removed a saved approval, or turned off getting values from commands. |
| `private_value.command_remembered` | An earlier desktop remembered a source command. The current card does not offer this. |
| `private_value.command_forgotten` | The member forgot a remembered source command. |
| `private_value.terminal_source_removed` | The member removed an entry from the terminal list. |
| `private_value.hands_off_enabled` | The member turned on "Don't ask in this chat". |
| `private_value.hands_off_disabled` | The member turned it off, including through "Stop allowing" on a hands-off receipt. |
| `private_value.ask_setting_changed` | The member saved a new Ask dial setting. |
| `private_value.ask_anyway_set` | The member chose "Ask me next time" on an admin-allowed use. |
| `private_value.ask_anyway_cleared` | The member chose "Stop asking every time" for the secret in Settings. |
| `private_value.access_requested` | The member chose "Request access" on a blocked receipt. |
| `private_value.access_request_withdrawn` | The member chose "Undo" on that request. |

"Request access" only writes an audit event. There is no admin inbox for
requests. A chat approval has no separate grant event; a fill under it says
`chat`. Reading these events needs the usual audit permission.

Reporting is best effort. The local server tries Den up to three times for a
transient failure. A retry after a lost response can appear twice in the audit
log. A failed report does not undo a use. The use can still appear in the
member's Activity and chat receipts for this app session.

## What it protects, and what it does not

The private-value tools pass names and places to the model, not values.
OpenWork holds the value for redaction on this computer. It does not put it
in a tool call, a chat receipt or an audit event.

The page does receive it. Unlike a secret handle, the real value is typed into
the field, so the site's own scripts can read it, as they could if the person
typed it. Approve a command only for a site you trust with that value.

The receiving program runs as you and gets the real value. The agent chooses
the command. A program approval for a chat or workspace covers **any command**
using that secret, including a script the agent wrote after you approved.
OpenWork checks hosts written as URLs in the arguments and recognizes certain
transport tools. It does not inspect a script or control where it sends the
value. A script can save it or send it to a site OpenWork cannot see. If you
intend to trust only the current command, read "Technical details" and choose
"Allow once". Do not turn on hands-off or grant a longer program approval.

For a page fill, a pasted value goes to the site on the card. The agent
chooses the name shown next to the paste field. A web page can try to persuade
the agent to ask for a value the page should not have. Read the site's address,
not only the name of the value, before pasting.

## How to try it

Use a test organization, a test credential and local scripts you trust. Start
with "Member decides", no saved approvals and hands-off mode turned off.

1. Turn on `privateValues` in `/admin` › organization › Features. Start a new
   desktop chat so the engine has `use_private_values`.
2. Open a test sign-in page in the built-in browser. Ask the agent to fill the
   password from `op read op://Private/Example/password`. Check the site and
   source command in "Technical details" and choose "Allow once". The field
   fills. The agent sees the outcome, not the password.
3. Ask to fill a page field from a value you will paste instead of naming a
   source command. Paste into the card and choose "Allow for this chat".
   Repeat with the same label on the same site. No card or paste is needed.
   For a locked password manager, tell the agent which unlock variable it
   needs. Paste the key in its own row. "Allow for this chat" keeps the key;
   "Allow once" uses a new key without keeping it for reuse.
4. Ask the agent to run a local test script that reads `DEPLOY_TOKEN` from
   its environment. Give it the source `op read op://Private/Deploy/token`.
   Choose "Allow for this chat". Ask it to run a second local script with
   the same source and no website in its arguments. There is no second card.
   The receipt says "Allowed by you for this chat". Choose "Stop allowing"
   to remove that approval before the next step.
5. Open the keys pill in the composer. Turn on "Don't ask in this chat" and
   repeat the local program use. The receipt says "Allowed by hands-off mode
   in this chat". Ask for a request with that token to a test site it has
   never been allowed on. A card still appears. Choose "Don't allow".
6. In Members › Teams › Everyone › Browser, set the default under "When
   members are asked" to "Ask every time" and select "Save changes". With
   no team override, repeat the local program use twice. Each time, "Allow
   once" is the only approval. The lock names Everyone; the previous chat
   choice and hands-off cannot skip the card.
7. Leave Everyone's rule unlocked. On Engineering's Browser tab, add a route
   for `DEPLOY_TOKEN` going to programs, choose "Allow without asking" and
   save. Try the local script as a member of Engineering only. It runs without
   a card. The receipt says "Allowed by Engineering". On an unlocked rule,
   "Ask me next time" makes the same use ask again. Restore the test rules
   and remove the test approvals when finished.

## Turning it off

Turning the feature off, for the organization or with the kill switch, takes
effect within about a minute, without a restart:

- Pages are no longer described as fillable from a command or a pasted value.
- The `fill_from` action answers `values_unavailable`, runs nothing, and the
  agent hands the sign-in back to the person.
- `use_private_values` answers `values_unavailable` in a chat that already
  has it, and new chats are not given the tool.
- The feature is checked again before each command runs, not only when the
  person is asked.

Values already typed stay in the page. Redaction material for every value a
command printed or a person pasted stays in the main process until OpenWork
quits, so a later observation cannot expose an earlier echo. No value is
saved with an approval. Turning the feature off does not delete saved rules,
member approvals, remembered sources or the list kept out of the agent's
terminal. Turning the feature back on finds them again.

## What to watch

- `fill_from` steps report `verified` or `failed`. A failure names why, in
  OpenWork's own words: `command_not_found`, `command_timeout` (60 seconds;
  often a locked password manager), `command_empty`,
  `command_output_unusable`, `value_unusable`, `pasted_unusable`,
  `unlock_unusable`, `value_mismatch`, `credential_declined`,
  `site_not_secure`, `not_editable`.
- A policy refusal names who decided: `values_blocked` (the website),
  `value_run_blocked` (the receiving program), `value_command_blocked` and
  `value_paste_blocked` are organization or team rules. `value_commands_off`,
  `value_paste_off` and `value_keep_off` are the person's switches in Settings.
- After `command_not_found`, the agent is told to try again with `ask`, so the
  person gets a second card with a paste field rather than a question in the
  chat.
- A command that exits with an error returns its exit code and the first line
  it wrote to its error stream, at most 200 characters, with known values
  replaced. Nothing it wrote to its output is returned.
- The value must never appear in a log, an error, a tool result, or the
  conversation. Treat any sighting as a security bug and turn the feature off.

## Known limits

- **Only `https://` sites.** A page on `http://`, including a local one, gets
  `site_not_secure`.
- **Up to 6 fields in one call**, from commands, pasted values or both. A
  command is at most 16 parts and 1,000 characters; a name for a pasted value
  is at most 80 characters. A value is 4 to 4,096 characters; a value with a
  line break goes only into a multi-line field.
- **A pasted value is not checked against the name.** OpenWork cannot tell
  whether what was pasted is the "Billing password" the card asked for.
- **A value kept for a website field is tied to the name the agent used.** If
  the agent asks for the same value under a different name, or on a different
  site, the person pastes again. A value kept for a program or a request is
  found by its NAME instead.
- **Program approvals do not restrict what a script can do.** A chat or
  workspace approval covers any command using that secret. Hosts written as
  URLs in arguments and known transport tools are recognized. Destinations
  chosen inside a program are not. See [What it protects, and what it does
  not](#what-it-protects-and-what-it-does-not).
- **An always approval needs a verified, signed-in member.** "Always allow in
  this workspace" also needs a known workspace folder. If OpenWork cannot
  read the member's saved choices, it does not use a saved approval.
- **Den must be reachable.** Each use reads the organization's rules again,
  even without a card. If the desktop cannot confirm the rules with Den or
  cannot read them, it does not use the value.
- **The card omits a request's query.** The person sees the method, origin
  and path in "Technical details". A longer site approval covers the secret
  on the hostname, not one method, query, header or body.
- **One command, one field.** A command runs once for each field it fills.
  One that makes a new value every time it runs, such as a password
  generator, gives "Password" and "Confirm password" two different values.
  When signing up, save the new password in the password manager first, then
  fill both fields by reading it.
- **No other tool takes a value.** A value can be put into a website field, a
  program or one https request, because the desktop app itself does each of
  those, so the value never leaves its process except to where it is going. A
  connector (MCP) tool, a website's own tool, the computer-use tools and the
  agent's own shell, edit and fetch tools cannot be given a value by name:
  they run in the engine, which saves each tool call's input into the
  conversation and hands it to other plugins and to permission checks, so a
  value substituted there could reach the conversation or a log. Until one of
  those can be run by the desktop app, the answer is to use a program
  (`run`) or a request (`request`), which reach most of what such a tool
  does. A task in the OpenWork Sandbox, on another computer or in the cloud
  has no desktop app holding the values, and `use_private_values` answers
  `values_unavailable` there.
- **No vault inventory.** For a new source, the agent has to know, or be
  told, which command prints the value. OpenWork does not list vault items.
- **No shell.** Pipes, variables and redirection do not work. Put them in a
  script and name the script by its absolute path.
- **A command that prints the value to its error stream and then fails** would
  put that line in front of the agent. Password managers do not do this; a
  script of your own should not either.
- **A code split across several boxes**, one character each, does not fill:
  the step reports `value_mismatch` and the agent hands off.
- **Short values over-redact.** A 6-digit code stays in the redaction set
  until OpenWork quits, so the same digits elsewhere on a page read as
  `[secret]` to the agent.
- **One key per command, from one variable.** A program that needs two
  variables set, or a key in a file or an argument, needs a script of your
  own. The agent has to know which variable the program reads.
- **A key is not checked before the command runs.** A wrong or expired key is
  found out when the command fails, and the person pastes again.
- **A key cannot be given from a phone or another remote approval** unless it
  is already kept for the chat.
- **Windows:** a program installed as a `.cmd` or `.bat` shim cannot be
  started without a shell. Name the real executable.
- **Only values OpenWork holds are replaced.** If the agent runs a password
  manager in its own terminal before OpenWork has fetched that value, the
  output goes to the model like any other. Once OpenWork holds the value, the
  same output is replaced. The same holds for a value the person types into a
  chat message before ever pasting it into a card. By default the agent's
  terminal refuses every program already named as a source; see "Keeping
  private-value programs out of the agent's own terminal".
- **Receipts and chat choices do not survive a restart.** Chat approvals,
  hands-off, kept pastes and Activity are in memory. The Ask dial, the three
  switches and the terminal list stay on this computer. The verified member's
  always approvals, earlier remembered commands and per-secret choices to be
  asked also stay. These records hold no secret value.
- **Saved source commands can be shown to the model.** A new chat can be
  given source commands from always approvals and earlier remembered sources,
  including their arguments. Name a command that fetches a value, not one
  whose arguments contain it.
- **A fill's report can be lost.** If reporting fails after the use was
  allowed, the member may see the use in Activity without an audit event.
- **Pictures and files are not read.** A screenshot or an attached file that
  shows a value is sent as it is. The built-in browser does not screenshot a
  tab that received a value; other tools have no such rule.
- **Short values also change ordinary text.** If a held value is `1234`,
  every `1234` sent to the model, including in the person's own messages,
  reads as `[secret]` until OpenWork quits.
- **Older saved messages are not rewritten.** A message saved before the value
  was held keeps it on this computer; it is replaced each time it is sent.
- **After OpenWork restarts, nothing is held**, so nothing is replaced until a
  value is fetched again. Messages saved clean stay clean.
- **Conversation titles on the older chat engine** are written from the
  person's first message without this check.
- **A model's signed reasoning** that contained a value is changed by the
  replacement, and a provider may refuse it. Send the message again.
- **A runtime with no desktop app** (a cloud worker) holds no values, so its
  requests are not checked.
- **A program given a value can do anything with it.** It runs as you, and it
  could print the value in a form OpenWork does not recognize, send it
  elsewhere or save it. Approve only a program you recognize.
- **A response is read whole, then cut.** A response over 64 KB, or output
  over 32 KB, reaches the agent cut off. A request has no streaming.
- **No file that stays.** See "Giving a private value to a program or one
  request".
- Cloud: not available. There is no desktop app to fetch a value or show the
  card.
