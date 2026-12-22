# Static artifacts: show people the document, not the file path

> **Status (2026-12-11):** proposal for discussion. Research only; no product
> code changes. Checked against `dev` at `cc08631a61`.

## Summary

OpenWork is for non-technical people, but when the agent finishes a report, a
summary or a plan today, it writes a file and tells the person where the file
is: "I saved it to `reports/summary.md`." That is not an accident of the
model. Our own prompt asks for it.

This proposal defines a **static artifact**: finished work the agent made for
the person to read, keep or pass on, shown in OpenWork as a titled document
instead of a file path. It recommends:

1. Change what the agent is told, so it links a document by its title and
   stops reciting paths. This is a small prompt change and most of it works
   with the UI we already have.
2. Give every delivered document a card under the reply, with a real title, a
   short excerpt and an **Open** button.
3. Make the reading view look like a document (title, readable column,
   proper tables) and give it **Copy**, **Export** and later **Share**.
4. Keep the file real. It stays in the person's folder, and "Show in folder"
   is one menu away for anyone who wants it.

Most of the plumbing exists. Markdown files already open as rendered text
with an editor and autosave; richer Word and PowerPoint previews shipped in
recent weeks; the personal-agent chats already show output cards with
friendly titles. The work is mostly joining those pieces and changing the
default.

## 1. Definition

**A static artifact is a finished piece of work the agent produced for the
person (a report, summary, plan, brief, draft, table or deck) that OpenWork
presents as a titled, readable document. It is a snapshot of content. It runs
no code, calls no tools and fetches no data when opened.**

Four properties make something a static artifact:

- **It is a deliverable.** The person asked for it or will keep it. Notes,
  scripts and intermediate data the agent made along the way are not.
- **It has a title.** People see "Q4 sales review", never
  `reports/q4-sales-review.md`.
- **It renders in the app.** Markdown is the default source format and is
  always shown rendered. Word, PowerPoint, Excel, PDF and CSV files the person
  asked for count too and use their existing previews.
- **It is still a file.** It lives in the workspace like any other file, so
  "your files stay where they already are" still holds. The path is a detail
  the app keeps, not something the person has to read.

### How it differs from a live artifact

OpenWork already uses "artifact" for interactive views built with
`create_app` (`DESIGN.md:107-109`). The two should stay distinct.

| | Static artifact (this proposal) | Live artifact (exists today) |
|---|---|---|
| What it is | A document: fixed content | A small app: dashboard, tracker, form |
| When opened | Shows saved content | Runs code, calls tools on the viewer's connections |
| Made with | The ordinary file tools | `prepare_app`, `create_app`, `update_app` |
| Stored as | A file in the workspace | An organization object with encrypted revisions (`ee/packages/den-db/src/schema/sharables/plugin-arch.ts:45-99`) |
| Needs Connect | No | Yes |
| Changes over time | Only when someone edits it | Whenever its data changes |
| Sharing | Not built; proposed as a view-only snapshot | Link that re-checks access and runs live for the recipient (`docs/features/artifact-share-links/README.md:7-36`) |
| Name in the UI | "Document" (proposed) | "Artifact", "Artifacts" |

**On the name.** "Static artifact" is a good internal name because it sits
next to "live artifact". It should not appear in the interface. `DESIGN.md`
C8 reserves "artifact" for interactive views, and every product people
already know calls this thing a document. The recommendation is **Document**
in the UI, and "report", "plan" or "brief" in the agent's own sentences. This
is the first open question in section 7.

## 2. Prior art

Collected on 11 December 2026 from current help pages and changelogs. Links
are the pages the research agents opened. Where a claim rests on a user
report or a single walkthrough, the row says so.

| Product | Pattern | Copy | Avoid |
|---|---|---|---|
| **Claude** (Artifacts, Claude Docs) | A titled card in the chat opens the work beside the conversation; everything is saved to an Artifacts library. Created when work is "significant and self-contained, typically over 15 lines" and likely to be edited or reused. Select text and choose "Edit with Claude". Export to Word, PDF, Markdown, HTML, plain text, Google Docs. Private by default. [Help][claude-artifacts], [Docs][claude-docs] | Trigger on reuse, not length alone. Card, then reader, then library. Passage-scoped edits. Exports labelled by format. | A hard line count. One word covering private documents, downloadable files and runnable apps. |
| **ChatGPT** (Canvas, writing blocks, generated files) | Canvas opened a separate editor automatically for writing. OpenAI trained and measured that trigger, favoring correct opens at the cost of some unnecessary ones, and reported 83% on its correct-trigger measure for writing ([launch post][canvas]). Newer models reportedly use inline "writing blocks" with an "Open editor" button ([help][chatgpt-blocks]). Generated files are a different thing: a link or attachment, with user reports of raw `sandbox:/mnt/data/...` text and expired links ([report][chatgpt-sandbox]). | Selection edits, "show changes", version back button, export to PDF, Word, Markdown. Measure wrong opens separately from missed ones. | Opening an editor during a discussion. A temporary link or raw path as the only way to the work. |
| **Gemini** (Canvas, Deep Research) | Canvas is chosen by the person, not automatic. Document beside chat; select a passage to suggest edits; change length and tone; "Export to Docs"; previous and next version. A finished research report gets an **Open** action in the chat. [Canvas][gemini-canvas], [Deep Research][gemini-dr] | One-click export to the tool people already use. A ready report offers Open instead of dumping text. | The chat being the only way back to the document. Exports that lose formatting. |
| **Google Docs** (Help me write, Help me create) | Generated text is offered for review (Insert, Refine, Retry) before it changes the document. A title, not a file name. Autosave. Version history with named versions. A Share button. Download as Word or PDF. [Side panel][gdocs-panel], [versions][gdocs-versions] | These are baseline expectations for office workers: title, autosave, versions, Share, Download. | AI controls that are hard to dismiss. |
| **Notion** (AI, Agent) | A long draft can stay in chat until the person chooses "Insert into this page". Created pages appear as an icon and title, with location shown as a named parent ("Private"), never a path. Undo sits under the reply. Markdown exists only as import and export. [Agent][notion-agent], [export][notion-export] | A creation receipt with a title. Undo right under the reply. Markdown behind Export. | Edits that silently reach beyond what was asked. Blurring "copy link", "grant access" and "publish". |
| **Microsoft 365 Copilot** (Pages, Office files) | "Edit in Pages" turns an answer into a named page beside the chat, kept in a Library, shareable without sharing the chat, exportable to Word or PDF, with restorable versions. Word, Excel and PowerPoint files open beside the chat and are saved to OneDrive. [Pages][copilot-pages], [Office agents][copilot-office] | Named card, document beside chat, Library entry, Share and Restore. These are the conventions enterprise staff already know. | Saying "saved" without saying where in words people recognize. Unusable sandbox links. |
| **Perplexity** (Deep Research, assets) | The answer is the report, with an Export menu (PDF, Markdown, DOCX) on it. Extra generated files get their own preview, versions and download. Publishing as a Page is currently retired. [Sessions][pplx-session], [assets][pplx-assets], [Pages status][pplx-pages] | Put export on the answer. Keep attached files in their own tray. | Publishing as the only way to share. A blank preview that strands the file. |
| **Gamma**, **Tome** | Gamma's Plan mode shows an editable outline and waits for approval before writing. Themes, cover and contents make output look finished. Tome shut down in April 2025 and hosted-only work was lost. [Gamma agent][gamma-agent], [Tome notice][tome-sunset] | An optional outline step before a long document. A document look by default. | A hosted link as the only durable copy. Assuming the export matches the editor. |
| **Lovable**, **v0**, **Bolt** | The result is shown first; files and code sit behind a toggle. Changes are summarized in plain language with details collapsed. Each reply is a restore point. One Share or Publish button. [Lovable][lovable-chat], [v0][v0-versions], [Bolt][bolt-code] | Result first, files behind a toggle. A restore point per reply. "Updated the recommendations" before any file count. | A log of file actions as the completion message. Sharing the chat to share the result. |
| **Cursor**, **Antigravity**, **Claude Code**, **Codex** | Antigravity calls its plans and walkthroughs "Artifacts": titled review documents with comments and PDF export. Cursor shows a plan card that opens an editable plan. Claude Code's terminal still reports "Wrote 2 lines to README.md". [Antigravity][antigravity], [Cursor][cursor-plan] | A titled card, an index of the conversation's documents, feedback on a passage. | Paths, raw Markdown or Git as the route to reading. This is the family OpenWork inherited its habit from. |
| **Linear**, **Craft**, **Bear**, **Obsidian** | Markdown is the storage format and rich text is what people see. Titles come from a title field or the first line. Craft separates Share from Export; Linear marks agent edits and lets you restore. [Linear][linear-editor], [Craft][craft-export], [Obsidian][obsidian-views] | Render first and hide the syntax. Title is not the file name. Readable line width. | Obsidian's file-name-as-title and folder tree for this audience. |
| **Slack canvases**, **Apple Notes** | A titled object, opened in split view, with one Share control. AI text is highlighted until Keep or Discard. Notes has no saving and no paths. Slack's API creates a canvas from a title and Markdown. [Canvas][slack-canvas], [API][slack-api], [Notes][apple-notes] | One Share control. For our Slack agent: deliver a document as a canvas or a file, not a path. | PDF hidden under Print. Widening the audience without saying who gains access. |
| **Manus**, **Genspark** | The final message carries a titled report card with a real excerpt, opening a viewer beside the chat. Genspark shows "N files produced" cards and keeps scratch files out of its Output list; a file can be shared without its chat. [Manus][manus], [Genspark][genspark] | An excerpt on the card. A delivered-only list. Sharing the file without the conversation. | Sandbox paths as receipts. Rollback that destroys later work. |
| **Claude Cowork**, **ChatGPT Work** | Desktop agents working in a real folder still hand back a result card with a preview beside the chat. Preview, "open the original" and "download a copy" are separate actions. Users report scratch scripts left next to the deliverable. [Cowork][cowork], [ChatGPT Work][chatgpt-work] | A card with Open, Show in folder and Download a copy. A final reply that is a link plus a short summary. | Scratch files beside deliverables. Labels that confuse opening an app with saving somewhere. |
| **Dia**, **Granola**, **Gemini Notebook** | The answer is a designed page, saved automatically and found by search. Granola notes get a private-by-default link and a formatted copy. Notebook reports export to Google Docs. [Dia][dia], [Granola][granola], [Notebook][notebook] | Quiet "office memo" styling. An automatic home with no save dialog. | A screenshot as the only handoff. Sharing that requires access to a parent container. |

### What the field agrees on

1. **Card in the chat, reader beside it, a list to find it again.** Claude,
   Copilot, Manus, Genspark and Antigravity all converge on this shape.
2. **The title is the identity.** Outside the coding tools, none of these
   products shows a path in the normal flow, including the ones that work in
   a real folder on the person's computer.
3. **Decide by reuse, not length.** Claude's published rule is about work
   people will edit, reuse or return to. Quick answers stay in the chat.
4. **The reply is a summary and a link, not a second copy of the document.**
5. **Working files are kept apart from deliverables.**
6. **Edits are scoped and reversible:** select a passage, see what changed,
   go back.
7. **Export sits on the document,** in formats named in plain words.
8. **Sharing is of the document, not the conversation,** and starts private.

Where they disagree is **opening automatically**. Claude, Perplexity and
Lovable open the result beside the chat by themselves, and a walkthrough of
ChatGPT Work shows the same. Cursor, Antigravity and Gemini's research
reports show a card and wait. Our own design rules currently
side with the second group (section 4.3).

## 3. Where OpenWork is today

### 3.1 The agent is told to hand over paths

The shared prompt in `apps/server/src/openwork-agent-prompt.ts:34-38`:

```text
- Prefer Markdown (.md), CSV (.csv) for simple tables, Excel (.xlsx) when the
  person asks for Excel, and PowerPoint (.pptx).
- After creating or updating a file, give its exact workspace-relative path
  in your final reply, such as reports/summary.md.
```

And line 7 of the same file closes the door on anything better: "Documents,
websites and application source stay workspace files."

The server puts this text in front of every request, on desktop and on cloud
workers (`apps/server/src/server.ts:1539-1588`,
`apps/server/src/opencode-v2-instructions.ts:108-118`). The path rule has
been carried through several prompt rewrites, most recently #7992. The
"stay workspace files" sentence came from #6984, which fixed a real problem:
"make me an artifact" used to produce a local HTML server instead of a live
artifact. That guard should stay.

One part of the product already does it differently. Personal-agent chats
tell the agent that "saved files and OpenWork artifacts appear as preview
cards directly under your reply and open beside the chat"
(`ee/apps/headless-runner/src/runner.ts:80`), and they render those cards
with a friendly title (`packages/artifacts/src/artifact-card.tsx:48-88`,
`packages/artifacts/src/artifact.ts:125-132`,
`docs/features/agent-chat-artifacts/README.md:7-17`). The main chat has no
equivalent.

### 3.2 What a person sees when they ask for a one-page brief

"Draft a document" is one of the four suggestions on the home screen
(`apps/app/src/react-app/domains/session/chat/session-empty-hero.tsx:50-54`).
Following it today:

1. **A work step reads "Wrote project-brief.md."** The label is the file
   name with its extension, and hovering shows the full path
   (`apps/app/src/lib/text-activity.ts:39-42,68-87`,
   `apps/app/src/i18n/locales/en.ts:1501`).
2. **The reply ends with a path.** If the agent wrote it as inline code, it
   becomes a clickable chip whose label is still the path
   (`apps/app/src/components/markdown/markdown-primitive.ts:534-546`). If it
   wrote plain prose, it is not clickable at all.
3. **Nothing else appears.** There is no card and no preview. The person has
   to know that the path is the document.
4. **Clicking the chip opens the side panel, and this part is good.** The
   Markdown is rendered, not shown as source, and there is an Edit button
   with autosave
   (`apps/app/src/react-app/domains/session/artifacts/artifact-panel.tsx:433-445,541-544`).
5. **But the panel is still a file viewer.** The header is the file name,
   `project-brief.md` (`artifact-panel.tsx:425`), and the Edit tooltip calls
   it an "artifact" (`artifact-panel.tsx:443`). The text fills the panel
   edge to edge with 16px padding and chat-sized type
   (`apps/app/src/react-app/domains/session/artifacts/preview.tsx:62-67`),
   while Edit mode already uses a centered 768px column
   (`artifact-text-editor.tsx:86`), so the page jumps when you switch. The
   menu offers Download, Show in folder and, with the newer menu, Copy path
   (`apps/app/src/components/ui/file-actions/build-file-actions.ts:40-74`).
6. **The Files list shows the folder in monospace** under each name
   (`apps/app/src/react-app/domains/session/panel/panel-empty.tsx:91-106`).
7. **There is no way to get it out as a document.** No PDF, no Word, no
   formatted copy from the panel, no link to send.

### 3.3 Pain points

| # | Pain | Where |
|---|---|---|
| 1 | The prompt requires a path in the final reply | `apps/server/src/openwork-agent-prompt.ts:38` |
| 2 | Finished work has no presence in the chat beyond a path or chip | `apps/app/src/components/chat/message-list.tsx:743-781` (no document branch) |
| 3 | Chips made from inline code are labelled with the path | `apps/app/src/components/markdown/markdown-primitive.ts:534-546` |
| 4 | Work steps name files by file name and extension | `apps/app/src/lib/text-activity.ts:39-42` |
| 5 | The reader's title is the file name | `apps/app/src/react-app/domains/session/artifacts/artifact-panel.tsx:425`, `open-target.ts:172-185` |
| 6 | The Files list prints the directory under every entry | `apps/app/src/react-app/domains/session/panel/panel-empty.tsx:91-95,103` |
| 7 | The rendered Markdown does not look like a document | `apps/app/src/react-app/domains/session/artifacts/preview.tsx:62-67` |
| 8 | The reader is a resizable side panel (520px by default) with no full-width view on desktop | `apps/app/src/react-app/domains/session/chat/session-page.tsx:684-687` |
| 9 | No PDF or Word export, no print path | none found in `apps/app` or `apps/desktop` |
| 10 | No way to share one document | live-artifact links only: `apps/app/src/react-app/domains/apps/built-app-share-link.tsx:54-67` |
| 11 | No version history for a document the agent rewrites | none found |
| 12 | Working files and deliverables are listed together | `apps/app/src/react-app/domains/session/artifacts/open-target.ts:416-457` |
| 13 | Menus speak in paths: "Copy path", "Reveal in Finder" | `apps/app/src/react-app/domains/session/artifacts/file-actions/copy-file-path.ts:17-32` |
| 14 | Onboarding teaches the habit: an email asks for `action-plan.md` | `packages/email/src/templates/lifecycle/onboarding-first-task.tsx:27-29` |
| 15 | "Artifact" is already used for plain files in the file panel | `artifact-panel.tsx:443`, `apps/app/src/react-app/domains/session/panel/panel-empty.tsx:274-277` |

### 3.4 What we can build on

- **Rendered Markdown with live editing and autosave** in the side panel
  (`artifact-text-editor.tsx:67-97`, `markdown-live-preview.ts:66-148`,
  autosave after 600ms at `artifact-panel.tsx:387`).
- **Previews for Word, PowerPoint, Excel, CSV, PDF, images and HTML**
  (`artifact-office-preview.tsx`, `artifact-pptx-preview.tsx`,
  `artifact-spreadsheet-editor.tsx`), the most recent in #8296.
- **A shared card and viewer package** with a title function, already used by
  personal-agent chats (`packages/artifacts`).
- **Reliable file identity.** The app already knows which files a run wrote,
  from the tool results, and verifies them before opening
  (`open-target.ts:416-457`, `docs/chat-file-resolution.md:35-75`).
- **A place to anchor cards in the transcript,** as created-skill cards do
  with their tool call (`apps/app/src/components/chat/message-list.tsx:1565-1569`).
- **Formatted copy** for assistant text, behind a flag that is off by default
  (`docs/features/assistant-prose-clipboard/README.md`).
- **Approved delivery of files** to Google Drive, OneDrive, Gmail and Outlook
  drafts, and Slack (`docs/approved-drive-uploads.md`,
  `apps/server/src/opencode-plugins/openwork-context-v2.ts:122-162`).
- **Audience checks and link handling** from live-artifact sharing.

## 4. Recommended experience

### 4.1 Principles

1. **Show the work, not directions to it.**
2. **A title everywhere a file name appears today.**
3. **The chat stays home.** The reply summarizes; the document holds the work.
4. **Files stay real and reachable,** one menu away.
5. **Nothing happens to a document that the person cannot undo.**

### 4.2 Creation

The agent decides using the rubric in section 5.2: a document when the person
asked for one or will keep the result, a chat answer otherwise. It writes an
ordinary Markdown file whose first line is a heading with a plain title, and
links it by that title in the reply.

The app shows a card when a file was written successfully in this turn, is a
document type (Markdown, Word, PowerPoint, Excel, CSV, PDF) and is not in a
scratch location. A title link in the reply is a strong signal and is merged
with the card so the document is not shown twice. The card comes from the
write, not from the reply text, so it still appears when a weaker model
forgets the link.

While the agent is still writing, the card is already there:

| State | What the card says |
|---|---|
| Being written | "Writing…" with the title as soon as it is known |
| Ready | Title, "Document", Open and Copy |
| Changed later in the chat | The same card under the new reply, "Updated just now" |
| Could not finish | "Couldn't finish writing" and Try again; the last good version stays openable |
| File moved or deleted | "This document is no longer available" and Recreate |

### 4.3 Display

**The card,** under the reply it belongs to:

```text
┌────────────────────────────────────────────────────────────┐
│ [doc]  Q4 sales review                     [ Open ] [Copy] │
│        Document                                      [...] │
│ ────────────────────────────────────────────────────────── │
│ Revenue grew 12% over Q3, led by the enterprise plan.      │
│ Three risks for Q1 are covered at the end.                 │
└────────────────────────────────────────────────────────────┘
```

The excerpt is the document's own opening lines, not a second summary, and
the card never scrolls inside itself (`DESIGN.md` S4). The `[...]` menu holds
Export, Share, Show in folder and Rename.

**The reader,** beside the chat:

```text
┌ Chat ──────────────────┬ Q4 sales review ─────────────────────────┐
│                        │ [Edit] [Copy] [Export v] [Share] [<>] [x] │
│ You: Write up Q4 for   │───────────────────────────────────────────│
│ the board.             │                                           │
│                        │        Q4 sales review                    │
│ OpenWork: Done. Revenue│                                           │
│ grew 12%. Three risks  │        Summary                            │
│ for Q1 are at the end. │        Revenue grew 12% over Q3, led by   │
│ ┌────────────────────┐ │        the enterprise plan.               │
│ │ Q4 sales review    │ │                                           │
│ │ Document    [Open] │ │        Region      Q3       Q4            │
│ └────────────────────┘ │        North       1.2M     1.4M          │
│                        │        South       0.8M     0.9M          │
│ [Ask for changes...  ] │                                           │
└────────────────────────┴───────────────────────────────────────────┘
```

`[<>]` expands the reader to the full window with a "Back to chat" control.
On a narrow window, Open goes straight to the full view.

**Document look.** The same Markdown renderer, with a reading profile:

- A centered column of about 65 to 70 characters, with generous margins.
- Larger reading type and line spacing than chat; a clear heading scale.
- The title shown once, taken from the first heading.
- Tables with a header row and thin rules, scrolling sideways on their own
  when wide. Images scaled to fit, never cropped.

`DESIGN.md` V1 sets 13px body text and headings up to 20px for the app. A
reading surface probably needs its own allowance, which is a question for
design (section 7).

**Titles.** In order: the first heading in the document, then the title the
agent used in its link, then the file name with the extension removed and
separators turned into spaces. `artifactTitle` already does the last step for
agent chats. The same title appears on the card, the reader, the tab, the
Files list and the work step ("Wrote Q4 sales review").

**Opening.** `DESIGN.md` S5 says: "Nothing auto-navigates, steals focus, or
opens a pane because a tool produced something. A result may *offer* an
inline action to open it." The recommended first version follows that rule:
the card shows a real excerpt, so the work is visibly there, and the person
clicks Open.

There is a case for a narrow exception, and it should be tested rather than
assumed: when the person asked for a document, exactly one was created, the
window is wide enough, they are not typing and they have not closed the
reader in this chat, open it once when the run ends. Live artifacts already
open their tab when a requested build finishes
(`apps/app/src/react-app/domains/apps/built-app-chat-preview.tsx:60-112`), so
there is a precedent. This needs a decision on S5 (section 7).

**Finding it again.** The Files list in the side panel becomes "Documents in
this chat", by title, with "Document" or "Spreadsheet" beneath instead of a
folder. A list across all chats is a later step.

### 4.4 Editing

Three ways, all on the same document:

- **Type in it.** The existing Edit mode, with "Saving…" and "Saved".
- **Ask for changes** in the chat. The agent updates the same file; the card
  under the new reply says "Updated".
- **Select a passage and ask** (later). The selection is attached to the
  message as a visible quote and the agent changes only that part.

Before the agent edits, the app saves any typing in progress so the agent
works from the current text. If the person edits while the agent is working,
neither side is overwritten: "You edited this document while OpenWork was
working. Your edits are safe," with a choice to review the agent's version or
have it retry on the latest text. Saves already carry the file's last-known
timestamp (`artifact-panel.tsx:249,293`), which is the hook for this.

**Versions** (later). One version each time the agent rewrites the document,
plus a checkpoint of the person's own edits before each rewrite. Shown as
"Version 3 of 3", with "See what changed" and "Restore this version".
Restoring adds a new version; it never deletes later ones.

### 4.5 Export

On the reader and in the card menu, in this order:

```text
Export v
  Copy with formatting
  Download as PDF
  Download as Word
  Save to Google Drive or OneDrive
  Download as Markdown
```

| Target | Today | Effort | Notes |
|---|---|---|---|
| Copy with formatting | In chat only, flag off (`message-clipboard.ts:27-45`) | Small | Reuse the same serializer on the document |
| Download as Markdown | Works (Download) | None | Rename the menu item |
| Download as PDF | Missing | Medium | Needs a print layout; Electron can print to PDF, web needs a fallback |
| Download as Word | Missing | Medium | No Markdown-to-Word writer in the tree; `packages/documents` only patches existing files |
| Save to Drive or OneDrive | File upload works with approval | Small as a file, medium as a native Google Doc | Uploading does not convert today |
| Attach to an email draft | Works with approval | Small | Never sends |
| Send to Slack | Works with approval | Small | A Slack canvas would read better than an `.md` attachment |

### 4.6 Sharing

Phase 3, and the part with the most open questions.

```text
Share "Q4 sales review"
  Who can open   [ Only me v ]   Only me / People at Acme / Anyone with the link
  They can       View
  Expires        [ 7 days v ]
  They see this version. Later edits stay private until you share again.
  [ Copy link ]                               [ Stop sharing ]
```

- A link shows **one saved version**, read-only, with no chat, no tools and
  no history. This is the opposite of a live-artifact link, which always
  shows the latest and runs on the recipient's connections.
- **Private by default.** Organization links require sign-in. Admins can turn
  off outside links, or all document links, including existing ones.
- A shared document can contain data that came from connected services.
  Having no tools at runtime does not make it safe to publish, so the dialog
  must say who gains access.
- Sharing means a copy leaves the person's computer and is stored by OpenWork
  Cloud. For a product whose promise is "your own files", that is a decision,
  not a detail (section 7).

### 4.7 Words

| Never in replies or labels | Say instead |
|---|---|
| a path, slashes, `.md` | The title: "Q4 sales review" |
| "saved to…", "located at…" | "Your Q4 sales review is ready." |
| "path", "directory", "workspace-relative" | "folder", and only when the person is choosing one |
| "Copy path" | "Show in folder" stays; "Copy path" moves to a developer setting |
| "Wrote summary.md" | "Wrote Q4 sales review" |
| "artifact" for a document | "document", "report", "plan" |

### 4.8 Other surfaces

- **Personal-agent chats** already have the card and viewer. The main chat
  should use the same package so there is one card, not three.
- **Slack.** The Slack agent answers in message text today and uploads files
  only as an approved desktop action
  (`ee/apps/den-api/src/slack-assistant/run.ts:417-444`,
  `docs/features/slack-file-uploads/README.md`). A document should arrive as
  a readable message, a canvas or a file, never a path the reader cannot
  open.
- **Remote and cloud sessions.** Previews already read through the owning
  server (`apps/server/src/routes/files.ts:724-735`). "Show in folder"
  becomes "Download" there, as it does today.

### 4.9 People who want paths

Developers working on code do want paths, and the prompt should keep giving
them when the work is code. For everyone else, a personal setting under
Advanced, "Show file paths in replies", restores today's behavior. The card
menu keeps Show in folder for all.

## 5. Agent and prompt changes

### 5.1 How the agent presents a document

Three mechanisms were compared.

| | A. Ordinary file plus a title link | B. A `present_document` tool | C. A tagged block in the reply |
|---|---|---|---|
| How | Agent writes Markdown with the normal tool and links it by title. The app builds the card from the successful write. | Agent calls a tool with title, file and summary. The app renders the result. | Agent wraps the document in a marker and the app lifts it out. |
| Weak models | Card still appears if the link is forgotten | Tool can be skipped or miscalled | Malformed or cut-off blocks leak into the chat |
| Engine changes | None. Prompt and app only | A plugin or MCP tool on every worker | None for display; storage and editing need new plumbing |
| Old clients | See a normal link | See a tool row | See raw markup |
| Intent | Inferred from the write, the file type and the link | Explicit | Explicit |

**Recommendation: A now.** It is the smallest change, it works on every
runtime, and the Markdown link with a title already renders as a labelled
chip (`markdown-primitive.ts:421-442`). Move to B only if measurement shows A
misses too many deliverables or promotes too many working files.

### 5.2 When to make a document

| Request | Default |
|---|---|
| Weekly report, project plan, research brief, memo, checklist | Document |
| Meeting notes into a summary | Chat for a quick recap; document for minutes to send round |
| Email draft | In the chat, ready to copy, or a draft in their mail app. Never sent by implication |
| Comparison table, quick answer, rewrite a sentence, brainstorm | Chat |
| Slide deck | A real PowerPoint file |
| Spreadsheet | A real Excel or CSV file |
| "Change the deadline in the plan" | Update the same document. No new file |
| "Keep it in the chat" or "make it a document" | Do what they said |

Rules behind the table:

- **Make a document** when the person asks for one, or when the result is a
  standalone piece they will share, edit, reuse or come back to.
- **Answer in the chat** for facts, explanations, feedback and anything
  read once.
- **Ask first** only when guessing wrong would waste real work: which
  existing document to change, or who it is for.
- **Update, do not duplicate.** Revise the same file. No `report-v2-final`.
  A new document only for a new deliverable or a new period.
- **Keep working files out of sight.** Notes, scripts and intermediate data
  go in a scratch location and are never linked.

Known ways this goes wrong, and the instruction that counters each:

| Failure | Counter |
|---|---|
| A document for a two-line answer | "Quick answers stay in the chat." |
| An empty reply that only says "done" | "Add two or three sentences on what it says." |
| The whole document repeated in the chat | "Do not paste the document into the chat." |
| Copies piling up | "Update the same file." |

### 5.3 Proposed prompt text

A draft replacement for the Files section of
`apps/server/src/openwork-agent-prompt.ts`. The wording needs to be tested
against real models before it ships, and the prompt has a 4,500-character
ceiling in `apps/server/test/openwork-v2-instructions.vitest.test.ts:15`.

```markdown
## Files and documents

- When the person asks for a report, plan, summary or brief, or the result is
  something they will keep, share or come back to, make it a document: a
  Markdown file whose first line is a heading with a plain title, such as
  "# Q4 sales review". Quick answers and short drafts stay in the chat.
- Give the file a short readable name, such as q4-sales-review.md, in the
  folder the person is working in. When they ask for changes, update the same
  file; do not make copies with v2 or final in the name. Keep notes, scripts
  and other working files apart from the person's documents.
- In your reply, link each finished file by its title, like
  [Q4 sales review](q4-sales-review.md), and add two or three sentences on
  what it says. Do not paste the document into the chat. Do not write a bare
  path or tell the person to go and find a file. OpenWork shows the document
  from the link.
- Use CSV for simple tables, Excel (.xlsx) when the person asks for Excel, and
  PowerPoint (.pptx) for slides.
- Make an HTML file or start a local web server only when the person asks for
  a website, web page or HTML file, or is working on a web project's source;
  then mention its http://localhost:<port> URL.
- When the person is working on code, plain file paths are fine.
```

And the last sentence of the Artifacts instruction (line 7) changes from
"Documents, websites and application source stay workspace files" to
something like "A document, website or application source is a file, not an
artifact", so the guard from #6984 stays without implying "so point at the
path".

### 5.4 Other text to bring in line

- The older prompt for the v1 engine and its `report.html` examples
  (`apps/server/src/openwork-runtime-config.ts:69-75`,
  `apps/server/src/opencode-plugins/workspace-file-destinations.ts:25-27`).
- The personal-agent and headless file instructions, so every surface makes
  the same promise (`ee/apps/headless-runner/src/runner.ts:80,123`,
  `ee/apps/den-api/src/personal-agents/standing-chat.ts:352-354`).
- The first-task onboarding email that asks for `action-plan.md`
  (`packages/email/src/templates/lifecycle/onboarding-first-task.tsx:27-29`).
- The home-screen suggestion "Draft a document", which should end in an
  opened document
  (`apps/app/src/react-app/domains/session/chat/session-empty-hero.tsx:50-54`).
- Organization instructions are appended after ours and can reintroduce
  paths; admins should be told about the change.

### 5.5 A safety net in the app

Models will still write a bare path sometimes. When a reply mentions a file
that was verified as written in this chat, the renderer shows a chip with the
document's title instead of the path. It leaves code blocks, source
locations and anything it cannot verify alone. This reuses the existing
path detection and file resolution; only the label changes.

### 5.6 Measuring it

Prompt tests today check wording, not behavior. Two kinds of proof are
needed:

- **Deterministic:** unit tests for the card, title and chip rendering beside
  `apps/app/tests/chat-file-context.test.tsx`, and a proof under
  `evals/proofs/` modelled on `file-action-menu.proof.test.ts`.
- **Live, across models:** a fixed set of about 18 everyday requests (weekly
  report, meeting summary, project plan, comparison, email draft, expense
  tracker, five-slide deck, "update the deadline", two documents at once,
  three quick questions that should produce nothing, one with scratch files).
  Each run is scored on: no bare path in the final reply; the right number of
  cards; a human title; no duplicate files; no working file shown as a
  document; the reply does not repeat the document.

The free default model matters most here (`docs/free-auto.md`). Smaller
models follow formatting instructions less reliably, which is the reason the
card is built from the write and not from the reply.

Ship behind one flag covering prompt and UI together, internal first, then a
few organizations, then everyone. Worth tracking without recording titles or
content: opens from a card against opens from a path, exports per document,
and how often Show in folder is used.

## 6. Phased plan

Effort is a rough read from the code, for one engineer, and has not been
sized with the team.

### Phase 0: stop asking for paths (1 to 2 days)

- Replace the Files section of the prompt and soften line 7.
- Update the prompt test and run the live request set on the default models.

A Markdown link to a file already renders as a chip labelled with the link
text (`markdown-primitive.ts:421-442`, exercised in
`apps/app/tests/chat-file-context.test.tsx:125`). So this alone should turn
"see `reports/summary.md`" into a chip that says "Q4 sales review" and opens
the rendered document, with no UI work. That is from reading the code; it has
not been run against a model yet. Low risk, and reverting is one commit.

### Phase 1: titles and a document look (about 1 week)

- Title from the first heading in the reader header, tab, Files list and
  work steps.
- Drop the folder line from the Files list.
- A reading profile for rendered Markdown: column width, type scale, tables.
- A full-width reading view on desktop.
- "Copy with formatting" in the reader.
- The safety-net chip for bare paths.
- Align the onboarding email and home suggestion.

### Phase 2: the document card and export (2 to 3 weeks)

- The card under the reply, built from successful writes, with its states.
- Reuse `packages/artifacts` so the main chat and agent chats share one card.
- Keeping working files off the list (needs an agreed scratch location).
- Download as PDF and as Word.
- Feature flag, proof and the live request set as a release gate.
- The auto-open experiment, if S5 is amended.

### Phase 3: versions, sharing, a home (4 to 8 weeks, separable)

- Version per agent rewrite, "See what changed", Restore.
- Select a passage and ask for a change.
- View-only share links for one version, with admin controls.
- A Documents list across chats.
- Slack delivery as a canvas or file; save as a native Google Doc.

### Not proposed

- Co-editing, comments or tracked changes.
- Publishing documents as public web pages that update themselves.
- Moving documents out of the workspace into app-managed storage.
- Putting documents on the Artifacts page.

## 7. Open questions for Ben

1. **The name.** "Document" in the interface, "static artifact" only
   internally? `DESIGN.md` C8 would otherwise need to change.
2. **Opening automatically.** Keep S5 as written (card with an excerpt, the
   person clicks Open), or allow the reader to open by itself when one
   requested document is finished? Competitors are split.
3. **Where documents go.** The folder the person is working in, a
   `Documents` folder inside the workspace, or wherever the agent judges
   best? The first keeps "your files stay where they are"; the second makes
   them easier to find and to separate from working files.
4. **Working files.** Is there, or should there be, one scratch location per
   chat that the app never lists?
5. **Sharing and local-first.** Is it acceptable that sharing a document
   uploads a copy to OpenWork Cloud? Organization-only at first, or outside
   links too?
6. **A home for documents.** A Documents list across chats, or is "in this
   chat" plus the folder enough for now?
7. **Markdown or Word by default.** For customers who live in Microsoft 365,
   should the agent write Word files directly, or write Markdown and export?
   Markdown is far easier to render, edit and version in the app.
8. **Developers.** A personal setting to keep paths, or detect a code
   workspace and switch automatically?
9. **Reading type.** May the document view use larger type than the 13px app
   standard in `DESIGN.md` V1?
10. **Slack.** Should the Slack agent deliver documents as canvases?

## Appendix: how this was researched

- 28 research agents ran in parallel on GPT-6.2 Sol, orchestrated and
  synthesized by Claude Fable 5.2: 14 on outside products, 8 on this
  codebase, 3 on design and 3 on agent behavior. Five were rejected by the
  model provider's prompt filter on the first attempt and were rerun with
  reworded briefs.
- Outside claims come from the pages linked in section 2. The Claude
  artifacts help page and OpenAI's Canvas launch post were re-read during
  synthesis; the other links are as the research agents reported them.
  Product behavior changes often and should be rechecked before it is relied
  on.
- Code references were collected by the research agents at `cc08631a61`.
  Most of those cited here were re-read during synthesis and several line
  ranges were corrected. A few are as reported and were not rechecked:
  `docs/chat-file-resolution.md`, the artifact share-link README,
  `apps/server/src/routes/files.ts` and the "none found" rows in section 3.3,
  which rest on searches rather than on reading every file.
- Nothing was run. No screenshots were taken and no models were tested with
  the proposed prompt.

[claude-artifacts]: https://support.claude.com/en/articles/9487310-what-are-artifacts-and-how-do-i-use-them
[claude-docs]: https://support.claude.com/en/articles/16923645-get-started-with-claude-docs
[canvas]: https://openai.com/index/introducing-canvas/
[chatgpt-blocks]: https://help.openai.com/en/articles/20001246-working-with-writing-blocks-and-code-blocks-in-chatgpt
[chatgpt-sandbox]: https://community.openai.com/t/error-downloading-docx-documents/792275
[gemini-canvas]: https://support.google.com/gemini/answer/16047321?co=GENIE.Platform%3DDesktop&hl=en
[gemini-dr]: https://support.google.com/gemini/answer/15719111?co=GENIE.Platform%3DDesktop&hl=en
[gdocs-panel]: https://support.google.com/docs/answer/14206696?co=GENIE.Platform%3DDesktop&hl=en
[gdocs-versions]: https://support.google.com/docs/answer/190843?co=GENIE.Platform%3DDesktop&hl=en
[notion-agent]: https://www.notion.com/help/guides/get-started-with-your-personal-agent-in-notion
[notion-export]: https://www.notion.com/help/export-your-content
[copilot-pages]: https://support.microsoft.com/en-us/microsoft-365-copilot/get-started-with-microsoft-365-copilot-pages
[copilot-office]: https://support.microsoft.com/en-us/office/365-copilot-app/get-started-with-word-excel-and-powerpoint-agents-in-microsoft-365-copilot
[pplx-session]: https://www.perplexity.ai/help-center/en/articles/10354769-what-is-a-thread
[pplx-assets]: https://www.perplexity.ai/help-center/en/articles/12528830-creating-assets-with-perplexity-overview
[pplx-pages]: https://www.perplexity.ai/help-center/en/articles/10352968-perplexity-pages
[gamma-agent]: https://help.gamma.app/en/articles/15002203-how-do-i-create-with-agent-in-gamma
[tome-sunset]: https://web.archive.org/web/20250410120512/https://tome.app/help/en/articles/10744234-tome-slides-is-sunsetting-on-april-30th-2025
[lovable-chat]: https://docs.lovable.dev/features/projects/chat
[v0-versions]: https://v0.app/docs/versions
[bolt-code]: https://support.bolt.new/building/code-view
[antigravity]: https://antigravity.google/docs/artifacts/
[cursor-plan]: https://cursor.com/blog/plan-mode
[linear-editor]: https://linear.app/docs/editor
[craft-export]: https://support.craft.do/en/import-and-export/export/document
[obsidian-views]: https://obsidian.md/help/edit-and-read
[slack-canvas]: https://slack.com/help/articles/203950418-Use-a-canvas-in-Slack
[slack-api]: https://docs.slack.dev/reference/methods/canvases.create
[apple-notes]: https://support.apple.com/guide/notes/share-notes-and-collaborate-apd4e6e2c9a6/mac
[manus]: https://manus.im/blog/manus-sandbox
[genspark]: https://www.genspark.ai/helpcenter/super-agent
[cowork]: https://claude.com/docs/cowork/overview
[chatgpt-work]: https://help.openai.com/en/articles/20001278-creating-and-editing-documents-spreadsheets-and-presentations-with-chatgpt-work
[dia]: https://www.diabrowser.com/release-notes/1-39-1-reports
[granola]: https://docs.granola.ai/help-center/sharing/sharing-notes
[notebook]: https://support.google.com/gemininotebook/answer/16206563?hl=en
