# Private values: layered permissions (prototype)

A clickable prototype of a new way to decide when the agent may use a secret. It replaces "approve this exact
command line, again and again" with four layers that each decide inside the bounds of the layer above.

Three goals guide every surface:

1. **Freedom when wanted:** When a person or admin trusts a workflow, hands-off use feels natural and
   effortless, with no repetitive micro-prompts.
2. **Granular restriction when needed:** Boundaries can be drawn sharply by organization, team, secret,
   source/vault, destination (programs, API requests, browser pages, or a specific site), or personal
   preference, with locks turning defaults into hard bounds.
3. **Clear communication:** Plain English for non-technical readers. Every state immediately says what
   happens and who decided it.

Nothing here ships. The product code is not changed; the prototype only imports it.

## Run it

| Gallery | Start | Open |
| --- | --- | --- |
| Desktop (chat and Settings) | `cd apps/app && PORT=5199 pnpm exec vite --host 127.0.0.1` | http://127.0.0.1:5199/private-values-prototype.html |
| Admin (OpenWork Cloud) | `cd ee/apps/den-web && pnpm exec next dev --hostname 127.0.0.1 --port 3099` | http://127.0.0.1:3099/prototypes/private-values |

| Where | What |
| --- | --- |
| `prototypes/private-values/model.ts` | The layers, the dials, `resolve()`, and the fixtures every case uses |
| `apps/app/src/prototypes/private-values/` | Desktop gallery: `cases/` (one file per case), `kit/` (shared components) |
| `ee/apps/den-web/app/prototypes/private-values/` | Admin gallery: `_cases/`, `_kit/` |

## The problem today

Today's approval prompt in chat approves one exact command, argument for argument. An agent that writes three
helper scripts asks three times, and "Always" never helps because each command line is new. People stop
reading the prompt. Neither the member nor an admin can say "I trust this, run without asking": today's
product never lets a private value run automatically, so an admin can only tighten.

## The remap

### 1. Approve a secret going to a place, not a command line

The prompt asks whether the agent may use **this secret** in **this kind of place**:

| Place | "Allow for this chat" covers | "Always allow" covers |
| --- | --- | --- |
| A program | the secret, for any command in this chat (a new website still asks) | the secret, for any command in this workspace, across chats (a new website still asks) |
| An API request | the secret, on this site, in this chat (other websites still ask) | the secret, on this site, across chats (other websites still ask) |
| A page in the browser | the secret, on this site, in this chat (other websites still ask) | the secret, on this site, across chats (other websites still ask) |

A secret going to a **new website** is always a new question, even in a hands-off chat. That is what makes a
chat-wide approval safe to give.

Rules can also draw granular boundaries by destination: `programs` (or `program:<glob>`), `requests` (or
`request:<host>`), `pages` (or `page:<host>`), and `sites` / `site:<host>` (covering both API requests and
browser pages).

### 2. Four layers, outermost first

`Everyone` (the organization) → `team` → `the member` → `this chat`.

- An outer layer sets the bounds: block, require asking, cap how long an approval may last, or allow without
  asking.
- An inner layer is free inside those bounds. It can always be stricter. It can be looser only as far as the
  layer above allows.
- A **lock** on a rule turns it from a default into a hard bound: nothing under it can change it, in either
  direction.
- Across several teams, the strictest rule wins.
- Inside a single chat, a member can turn on **hands-off mode** (`chat.handsOff`) to let commands run without
  asking, always bounded by the organization's ceiling, overridden by the member's own `askAnyway` secrets,
  and never covering a new website.

### 3. Two dials, one vocabulary

The admin's dial, per rule (strictest first):

| Step | Compact label | Members experience |
| --- | --- | --- |
| Blocked | Blocked | Blocked before the member is asked |
| Ask every time | Ask every time | Asks the member before every use; approvals are not remembered |
| Member decides, one chat at most | One chat at most | Members can approve for one chat at most; nothing carries over to new chats |
| Member decides | Member decides | Members can approve once, for a chat, or always |
| Allow without asking | Don't ask | Runs automatically, without asking; members can still choose to be asked |

The member's own dial, inside whatever the admin left open: **Ask every time**, **Ask once per chat**,
**Ask once, then remember**. It picks the primary button when prompted. Choices the organization rules out
stay visible, locked, with who locked them.

### 4. A receipt instead of an interruption

A use that runs automatically still leaves one line in the transcript: what was used, where, who allowed it,
and one quiet action ("Stop allowing", "Ask me next time"). Fewer interruptions, the same record. Every use
still reaches the audit log.

### 5. What does not change

The model never sees a value. Output is still scrubbed. A value is never written to a file that stays.
A remembered approval never covers a request with hidden characters or a value marked production.

## The components

### The approval prompt (`SecretUseCard`)

Docked above the composer, in the same shell as today's prompt (32px icon tile, 13px title, 12px lines).

1. **Title, one question:** "Use `FREESTYLE_API_KEY` to run `summarize_vms.py`?" (`useQuestion(use)`), with
   the secret and the place in mono.
2. **One state line:** where the value comes from and where it goes, for example "From Infisical, into a
   script the agent wrote in this chat, on This Mac." With several secrets or a plan, one compact row per
   secret instead (name, source, place).
3. **Notice**, only when something is unusual (`notice`): one line, neutral or amber.
4. **Lock line**, only when a choice is locked: a lock and the reason ("Everyone at Acme limits approvals to
   one chat."). Neutral ink, never red.
5. **Technical details**, collapsed, label only: the full source command, the full command or request, and
   the variable or header the value goes into.
6. **"The model never sees this value."** One quiet line with the eye-off icon.
7. **Actions, right-aligned:** "Don't allow" (ghost, `esc`), one outline button, the primary button (`⏎`),
   and a small "More choices" menu.
   - The primary button is the choice in `outcome.suggested`.
   - The outline button is "Allow once", or the next longer available choice when the primary is already
     "Allow once".
   - "More choices" (the real `DropdownMenu`) lists every choice with what it covers. A locked choice stays in
     the list, disabled, with a lock and who locked it.
   - A quiet "Why am I asked?" on the left opens `WhyStack`.

No sentence on the prompt explains the interface. Compare with today's prompt: four paragraphs and five controls.

### The receipt (`UseReceipt`)

One row in the turn's rail: icon, sentence, who decided, time on the right, at most one action on hover or
focus.

| State | Sentence | Who decided |
| --- | --- | --- |
| used | Used FREESTYLE_API_KEY to run list_vms.py | Allowed by you for this chat / Allowed by hands-off mode in this chat / Allowed by Engineering / Always allowed by you |
| approved | Used FREESTYLE_API_KEY to run summarize_vms.py | You allowed once / You allowed for this chat |
| blocked | FREESTYLE_API_KEY was not used | Support blocks this (lock, neutral ink) |
| waiting | Waiting for you to allow FREESTYLE_API_KEY | |
| declined | FREESTYLE_API_KEY was not used | You said no |

### The layer stack (`WhyStack`)

The four layers in order, one row each: the layer's name, what it set, a lock when it bounds the rows under
it. The deciding row is marked. The last line says who can change the answer.

### The composer pill (`ChatSecretsPill`)

"2 keys" in the composer's pill row. It opens a popover listing each secret this chat may use, where, who
allowed it, how often it was used, with "Stop" per row and one switch, "Don't ask in this chat". When a rule
above rules that out, the switch stays, locked, with who locked it.

### The admin dial (`PolicyDialRow`), routes (`RouteRuleList`), and the check (`TryRequest`)

A rule is one row: label, a state line of what members experience, the five-step dial, and a lock. In a
team's scope an unset row reads "Uses Everyone's". A route narrows a rule to a source and a place ("dev keys
from Infisical, for programs: Allow without asking"). `TryRequest` answers "what happens for this member"
with the same trace the member sees.

## Today, and where each part goes

| Today | Proposed |
| --- | --- |
| Run / Send / Fill | Allow once |
| Always for this command in this chat (exact command) | Allow for this chat (the secret, for this kind of place) |
| Always, in every chat (exact command) | Always allow in this workspace / on this site |
| "Remember this command" checkbox | Gone: a secret used once is listed in Settings |
| "Keep for this chat" checkbox | Part of "Allow for this chat" |
| "Paste it instead" | Stays, under the row it applies to |
| Four lists in Settings | One list, "Secrets the agent can use" |
| Recent fills | Activity, with who allowed each use |
| Admin: Member decides / Ask first / Block | The five-step dial, with a lock |
| Admin cannot loosen | "Allow without asking" ("Don't ask"), per route, per team |

## Building a case

Each case owns exactly one file. Its header comment is its brief. Keep the `id`, `group`, `title` and
`summary`, set `built: true`, and replace `Unbuilt` with the case's component, defined in the same file.

- Edit only your own file. Do not edit the model, the kit, the registry, `case.tsx`, another case, or any
  product code. If the kit cannot do something, build it locally in your file and say so in your reply.
- Use the fixtures in the model (`SECRETS`, `PLACES`, `MEMBERS`, `POLICIES`, `CHAT`, `FIRST_USE`) and
  `resolve()` for every outcome, so the cases tell one story. Derive what you show from `resolve()`; do not
  hardcode an outcome it would contradict.
- Use real components. Desktop: `@/components/ui/*` (Button, Checkbox, Switch, Select, DropdownMenu, Popover,
  Collapsible, Tooltip, Skeleton…), `@/components/secret-field`, the settings layout in
  `@/react-app/domains/settings/settings-layout`, lucide icons. Admin: the Den kit in
  `app/(den)/_components/ui/*` (DenButton, DenSelect, DenSwitch, DenChip, DenNotice, DenInput, DenTable…) and
  `app/(den)/dashboard/_components/*`. Never hand-roll a control that exists. Read a component's file for
  its props before using it.
- Make it work: buttons answer, tabs switch state, and there is a way to replay. Local `useState` only; no
  network, no storage.
- Follow `DESIGN.md`: sentence case; verb-first labels; one focal element; title or description, never both;
  blocked is neutral ink with a lock and names who set it, red is for failures only; no card inside a card;
  no emoji; no decorative chips; tokens only (no hex colors); menus and popovers through the real primitives.
- Copy is for a non-technical reader: plain words, short sentences, no tool names, no ids. Command lines
  appear only in mono and only where the brief asks.
- Case chrome comes from `kit/case-layout` (`Compare`, `Stage`, `Notes`, `StateTabs`, `PolicyTabs`,
  `MemberTabs`, `Metric`). End each case with `Notes`: two to four lines that report what changed.

Each shared component also has a `Preview` listed under "Components" in its gallery.

See your case (both galleries are already running; do not start or stop a server):

- `prototypes/private-values/shot.sh desktop <case-id> <out.png> [width] [height]`
- `prototypes/private-values/shot.sh admin <case-id> <out.png> [width] [height]`

Typecheck one file's host (about two seconds):

- Desktop: `cd apps/app && pnpm exec tsc -p src/prototypes/private-values/tsconfig.json --noEmit`
- Admin: `cd ee/apps/den-web && pnpm exec tsc --noEmit --pretty false 2>&1 | grep prototypes/`

## Model notes

`prototypes/private-values/model.ts` now models:

- **Granular place matching:** `placeMatches()` supports `programs` / `program:<glob>`, `requests` /
  `request:<host>`, `pages` / `page:<host>`, and `sites` / `site:<host>` (which covers both requests and
  pages), so admins can set rules for API requests separately from browser pages.
- **Hands-off mode in `resolve()`:** When `chat.handsOff` is `true`, `resolve()` allows programs to run
  automatically (`result: "auto"`, `by: { layer: "chat", name: "This chat" }`,
  `summary: "Allowed by hands-off mode in this chat."`) whenever the organization ceiling allows at least
  chat-level approvals and the secret is not in the member's `askAnyway` list. New websites (`request` or
  `page`) still ask.

## Open questions

- Should "Always allow" for programs reach across workspaces, or stop at one workspace as drawn here?
- Is "Allow without asking" allowed for a pasted value, or only for values a command prints?
- Does a team's "Allow without asking" rule need a second admin to confirm when the route is broad?
- Where does a member's own "ask me anyway" live when the rule is locked: hidden, or shown locked as drawn?
- "Any command in this chat" is a wide approval for a script the agent wrote itself. Is the new-website rule
  enough, or should a script that opens the network be treated as a new place too?
