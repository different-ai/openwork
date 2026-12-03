# Sessions started from a session (`sessionTree`)

- **Feature key:** `sessionTree`
- **Deployments:** cloud and self-hosted (`everywhere`), off by default
- **Author:** @reachjalil

## What people get

A session can start other sessions. With the feature on, those sessions stay
attached to the one they came from instead of becoming unrelated rows.

| | Who starts it | What it knows | Reports back | Where it is listed |
|---|---|---|---|---|
| **Side chat** | The person: **Open side chat**, or **Start a side chat** on selected text ([`sideChatFromSelection`](../side-chat-from-selection/README.md)) | Nothing yet, plus a pointer to the main session, which it can read | No | A row of its own |
| **Session the agent starts** | The session's agent, with `session.create` | Only the task it was given | Yes, each time it finishes a turn | A row of its own |
| **Branch** | The person: **Branch in new chat** | A copy of the conversation up to a message | No | A row of its own, as before |

- **Sidebar.** Every session keeps a row of its own, side chats and
  sessions the agent started included. The sidebar does not nest them.
- **Side by side.** Each **Open side chat** opens a new side chat to the
  right of the chat, next to any already open. Each pane has its own
  composer, and closing one leaves the others open.
- **A way back.** An open side chat or started session shows **Back to _parent title_** in
  the header, the same control sub-agent chats have.
- **Reports.** When a session the agent started finishes a turn, the session
  that started it gets a note. The chat shows it as one row, for example
  "Session finished · Fix the login redirect", which opens that session. The
  agent reads the session's last reply (up to 4,000 characters) and can
  answer with `session.send`.

## How it works

- **The link** is `openworkSessionLink: { kind: "side" | "sub", parentID }` in
  the OpenCode session's metadata, written when the session is created. The
  engine keeps it with the session, so every window and device agrees. Only
  the v2 engine keeps session metadata; on v1 nothing is linked.
- The engine copies a session's metadata to its sub-agent sessions and forks.
  Those copies are not links: the app honors the key only on a session the
  engine lists as top level.
- **Limits on linking.** Same workspace only. Nothing links below the second
  level; a session started there is an ordinary session.
- **Rows.** Deleting or archiving a session never deletes or archives the
  sessions started from it.
- **Sessions the agent starts.** Before creating sessions, the server asks the
  app's `session.tree` query whether the calling session can be a parent
  (`canStartLinked`). The app registers that query only while the feature is
  on, so off means no links. A linked result carries `linked: true` and one
  line telling the agent that reports will come and not to poll.
  `session.tree { sessionId }` also lists the sessions started from a
  session, with kind, depth and status.
- **Reports** follow the engine's own format for a finished background
  sub-agent: a synthetic message with `source: "openwork-session"`, the
  session's id and how the run ended (`completed`, `error`, `cancelled`).
  - The note's id comes from the engine's record of when the run ended, so
    two windows that notice the same finish add one note.
  - A report starts the parent's next turn only when the parent's agent asked
    for that turn (the prompt carries `openworkSentBy`), this window saw it
    run, and no other session that parent started is still running or
    waiting. Otherwise the note waits for the parent's next turn. A turn the
    person typed in a nested session never starts the parent.
  - A parent is started by reports at most 12 times an hour. A finish older
    than 24 hours is not reported after the fact.
  - Reports are sent by an open app window, for the workspace it has
    selected. A session that finishes while no window is on that workspace is
    reported, without starting the parent, the next time one is.

Code: `packages/types/src/session-link.ts` (the link),
`apps/app/src/react-app/domains/session/sidebar/session-tree.ts` (the tree),
`.../session/links/` (reports),
`.../session/control/session-tree-query.ts` (the query), and
`createOpenWorkSessions` in
`apps/server/src/opencode-plugins/openwork-extensions-preview.ts`.

## Turning it off

With the feature off, or after the kill switch, nothing is deleted. Links
stay in session metadata. No new links are written,
`session.tree` goes away, and no reports are sent. Notes
already in a chat stay readable as rows.

One thing is written whether the feature is on or off: a message an agent
sends with `session.create` or `session.send` on the v2 engine records the
sending session as `openworkSentBy` in that message's metadata. Nothing shows
it.

## How to try it

1. Turn `sessionTree` on for an organization in `/admin` › Features.
2. In a session, open a side chat (**Open side chat** in the command palette)
   and send a message: the side chat gets its own row in the sidebar, and
   its header shows **Back to _parent title_**.
3. Ask the session to "start two sessions, one to list the open questions and
   one to draft a summary, then tell me what they found". Both appear in
   the sidebar, and each adds a "Session finished" row when it is done.

## Not shown or not covered yet

- No screenshot: the feature has not been run in the desktop app yet.
- Branches are not listed under the session they were branched from.
- Cloud workers and other hosts with no app window link nothing and send no
  reports.
