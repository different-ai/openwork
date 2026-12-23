# Compact inline questions: design note

How the in-chat question flow was reworked, why, and how it was checked.

## The three problems

1. **Agents ask too often.** Questions appeared for things the agent could
   decide, and for optional extras at the end of a reply.
2. **Questions stick.** A question could stay at the end of a conversation
   after the conversation was over, answered or cancelled.
3. **Questions are large.** The question was a boxed form about 280 to 390
   pixels tall, so it did not read as part of the conversation.

## Root causes

### Asking too often

| Cause | Where |
| --- | --- |
| The tool text said "never end your turn on a question written in the chat: ask with one of these tools instead". Every polite closing question became a question card. | `apps/server/src/opencode-plugins/openwork-agent-questions.ts` |
| The system prompt allowed a question "when the decision is theirs", with no need to first try to work it out or to weigh the cost of a wrong guess. | `apps/server/src/openwork-agent-prompt.ts` |
| The engine's own description of its `question` tool invites asking ("gather user preferences", "offer choices"). On the v2 engine nothing balanced it. | `apps/server/src/opencode-plugins/openwork-context-v2.ts` |
| "Do not ask again while a question is open" was only a sentence. Nothing in code stopped several open questions in one conversation. | `apps/server/src/opencode-v2-context-bridge.ts` |

### Questions that stick

The card is drawn from a local list of pending questions. Before this change it
was removed only when a "replied" or "rejected" event arrived, or when the tool
call it belonged to finished in the transcript.

| Cause | Where |
| --- | --- |
| When a run ended, the recovery check that re-reads pending questions switched itself off, because it only ran for sessions marked as waiting and the end of a run cleared that mark. A missed event then left the card for good. | `use-session-interactions.ts`, `session-activity-store.ts` |
| Nothing re-read the pending list when a run ended or failed. Permissions had this, questions did not. The legacy engine also had no re-read after a reconnect. | `session-sync.ts` |
| Stop withdrew the questions on the engine but never told the app which ones. On the legacy engine an aborted question is dropped with no event at all. | `opencode-interruption.ts` |
| Answering or skipping a question that the engine no longer had showed an error and kept the dead card. | `use-session-interactions.ts`, `session-question-dismissal.ts` |
| A question that arrived after its tool call had already finished was added and never removed. | `session-sync.ts` |
| A background question (`ask_without_waiting`) outlived its listener. After a day, a dropped stream or a restart, the card stayed but the answer went nowhere. | `apps/server/src/opencode-v2-background-questions.ts` |
| The legacy question list could answer "success" with only part of the list while an engine was being replaced. | `apps/server/src/server.ts` |
| A question that was skipped or stopped stayed in the transcript as "Format failed. This action couldn't finish." | `apps/app/src/components/tools/question.tsx` |

### Too much space

| Cause | Where |
| --- | --- |
| The in-conversation question was a bordered card with a "Needs your input" header, one full-width divided row per option, an "Other" row and a footer with a hint, Skip and Submit. Measured 283 px for three options and 362 px for five. | `question-modal.tsx` |
| While a question waited, the conversation kept blank space reserved under it for the running turn, so the card could float above an empty area. | `message-list.tsx` |

## ChatGPT as the reference

What we could check, stated plainly:

- The ChatGPT desktop app on the build Mac refuses automation ("protected
  app"), and chatgpt.com asked for a sign-in we do not have. So there are **no
  live captures of ChatGPT** in this work, and nothing below is claimed as
  observed in the running product.
- The reference is built from OpenAI's public pages instead. The closest
  published picture is the Plan mode example on
  [openai.com/chatgpt-work](https://openai.com/chatgpt-work/)
  ([image](https://images.ctfassets.net/kftzwdyauwt9/69tFVX5FdyA7TRHqJ1lYyl/339e7e84d87f3c125bed51cac48c073c/Card_6_-_opt_23.png)):
  one question at a time with a "1 of 3" counter, one line per option with the
  label then a short reason in a quieter tone, a "Recommended" mark, and a
  write-in row.

What we took from the public material:

| Principle | Source |
| --- | --- |
| Ask only when the answer matters. Weigh the cost of a wrong assumption against the cost of interrupting, and do useful work while waiting where possible. | [Model Spec, "Ask clarifying questions"](https://model-spec.openai.com/2026-10-29.html#ask_clarifying_questions) |
| Make the reasonable assumption, go on, and say what was assumed. | [GPT-5 prompting guide](https://cookbook.openai.com/examples/gpt-5/gpt-5_prompting_guide) |
| A bounded choice is a small card in the flow of the conversation: one question, one line per option, a way to answer differently. | [ChatGPT Work](https://openai.com/chatgpt-work/) |
| Inline cards fit their content, do not scroll inside, and carry at most two actions. | [Apps SDK design guidelines](https://developers.openai.com/apps-sdk/concepts/design-guidelines/) |
| Approval of a risky action and sign-in are separate from clarification. | [Cloud browser help](https://help.openai.com/en/articles/20001280) |

## The new flow

**When the agent asks.** The agent goes ahead on a reasonable assumption it can
undo, and says what it assumed. It asks only when all of these hold: the answer
changes the work, it cannot find the answer in the conversation or with its
tools, and a wrong guess would be costly or cannot be undone, or it needs a
sign-in, a permission or a preference only the person has. It never asks to
confirm a plan, to pick something it can choose, or whether to continue.
Optional next steps are plain text at the end of the reply. One question is
open at a time, and related decisions go in one question. Passwords and keys
are never collected in a question. Sending, posting, sharing, paying and
deleting still need the person to have asked for that action.

**What the person sees.**

| Before | After |
| --- | --- |
| ![Before: boxed card, 283 px](./before-single-choice.png) | ![After: inline, 93 px](./after-single-choice.png) |
| ![Before: multiple choice, 362 px](./before-multi-choice.png) | ![After: multiple choice](./after-multi-choice.png) |
| ![Before: a stopped question reads as a failure](./before-stopped.png) | ![After: a stopped question reads as not answered](./after-stopped.png) |

In a longer thread the question arrives after the agent's text, as the next
lines of the same reply:

![A question after a streamed reply, four turns into a thread](./after-mid-thread.png)

- The question is the last lines of the conversation, in the agent's text
  column. No box, header or footer, and no blank space under it.
- Short options are pills on one wrapping row. Options with a description are
  a row each, label then description. A row is one line when it fits and wraps
  when it does not; the description is never cut off (see "Asked without
  explaining" below).
- "Something else…" opens a one line text field.
- Picking only selects. Send sends. Skip declines. Typing a message in the
  message box skips the question and sends the message.
- Arrow keys move between single choice options. Nothing takes focus when a
  question arrives.
- Answered: one line, "You answered", with the answer. Skipped or stopped: one
  quiet line, "Not answered", with the question.

**When a question goes away.** A question is shown only while the engine has
it pending. The app re-reads the engine's pending list when a run ends or
fails, when the connection returns, every five seconds while a card is on
screen, after Stop, and after an answer or skip the engine refused. Anything
the engine no longer lists is removed. Anything it still lists stays, which
includes a background question that is meant to outlive the turn.

## What changed

| Area | Change |
| --- | --- |
| Policy | New wording for the system prompt, `ask_without_waiting`, `ask_form` and the native `question` tool on both engines. The engine's inviting description is replaced, not appended to. |
| Policy in code | One open background question per conversation. A second ask is not created and the agent is told to carry on. The global cap now counts asks that are still being created. |
| Card | The in-conversation question is flat and compact: 283 px to 93 px for three short options. Options with descriptions show them in full, 183 to 266 px in the replayed real asks. |
| Explain first | The wording tells the agent to say what it found and what each choice means in its reply before it asks, and to keep the explanation out of option descriptions. |
| Layout | A waiting question replaces the reserved blank space under the running turn. |
| Lifecycle, app | Re-read on run end, failure and reconnect for both engines. The recovery check keeps running while a card is shown. Stop reports which questions are gone. Answer and Skip on a question that is already gone clear the card without an error. A late question for a finished tool call is not shown. |
| Lifecycle, server | A background question is cancelled on the engine when its listener ends (a day, a lost stream, shutdown, a deleted conversation). An answer is delivered with a bounded retry. The legacy question and permission lists fail instead of returning part of the list. |
| Transcript | A skipped or stopped question is "Not answered", not a failure. |

No feature flag. `questionInThread` is already generally available, so this is
a density and correctness change to an existing surface, plus bug fixes.

## How it was checked

- **Real product, scripted model:** `evals/proofs/question-inline-lifecycle.proof.test.ts`
  runs the app, server and v2 engine and drives it like a person through five
  cases: a normal task with no question, a single choice question, answering,
  Stop then reload, and a multiple choice question. It asserts one card, inside
  the conversation, at most 130 px tall with no gap under it. On `dev` the same
  proof fails at 283 px. The first video is this proof with captions.
- **Real conversations, replayed:** `evals/proofs/question-real-threads.proof.test.ts`
  replays six threads taken from real OpenWork sessions on the build machine
  (see the next section). The model is scripted, the words are the real ones.
  It asserts, for every question: the reply text is on screen before any
  question exists, the question then sits after that text, all of it is in
  view, no option text is cut off, the whole question is at most 320 px
  (measured 183 to 266 px with two or three options whose descriptions run
  to two lines), and nothing is left open once it is answered, skipped,
  stopped or replaced by a message. The second and third videos are this
  proof with captions.
- **Unit and regression tests:** `question-panel`, `question-preceding-text`, `thread-question-above-reserve`,
  `session-question-reconcile`, `session-stop-clears-questions`,
  `session-question-dismissal`, `opencode-interruption-v2`,
  `unanswered-question-row` in `apps/app/tests`, and `background-questions`,
  `legacy-question-list-complete`, `agent-question-guidance` in
  `apps/server/test`.

## Replays of real conversations

The first video used invented prompts in threads of one turn. The second one
replays real exchanges, found by reading the local session history of the
build machine: 300 calls to the question tool in 171 sessions between February
and August 2026, 244 of them distinct. Six threads were picked to cover the
ways a question really ends. The person's messages, the agent's text before
the question, the question, its options and the reply after it are the real
ones. Tool calls and long listings are left out, and names, folders and
project names are replaced (`evals/fixtures/question-real-threads.ts`).

| # | Real thread | What it shows |
| --- | --- | --- |
| 1 to 4 | Disk space check, seven turns | Three plain turns with no question. On turn four the reply streams, then a multiple choice question appears under it. Two picks, Send, one "You answered" line, the cleanup result, and another turn after it. |
| 5, 6 | Finder would not launch | A long reply, then one choice with a description on each line. Answered, the thread finishes, and a reload shows no question. |
| 7 | Search dialog redesign | One ask that carries two questions, answered one at a time ("Question 1 of 2"). |
| 8, 9 | Node version, turns 28 and 29 of a long thread | A pick on one turn. On the next turn the person typed their own answer ("Something else…"). |
| 10, 11 | File formats | A real question about a "core fix" the agent had never described. The person replied in the message box instead of picking: the question becomes "Not answered" and the message goes. The agent asked again, still with nothing explained; it was dismissed: Skip, one quiet line. Only when asked a third time did the explanation arrive. |
| 12 | File formats, current wording | Not a replay: the same request answered as the wording now asks. The agent explains what it found and what it will change, says what it assumes, and keeps going with no question. |
| 13, 14 | Install script, turn 51 | The run was stopped while the question waited: no question left, also after a reload. The person then said "continue" and the agent went ahead with its recommended option. |

Two things the replays made visible:

- **The test harness was moving the conversation.** Looking for a piece of text
  with the harness scrolls that text to the middle of the screen, which pushed
  the question under the message box and brought up "Jump to latest". A person
  never does that, so the proof now reads the page without touching it. With
  that fixed, the app keeps the end of the reply and the question in view on
  its own.
- **A skipped or stopped question ends the turn.** The agent says nothing more
  until the person writes again, which is what the real sessions show too.

## What 244 real asks look like

Counted from the same history, before this change:

| | |
| --- | --- |
| Asks with one question / two / three or four | 169 / 40 / 35 |
| Questions in total | 356, nearly all with a description on each option |
| Options per question | two: 114, three: 185, four or more: 53 |
| Multiple choice asks | 11 |
| First option marked "Recommended" | 271 of 356 questions |
| Answered with the first option | 191 of 330 answered questions |
| Answered with typed text instead of an option | 77 of 330 |
| Dismissed / stopped while waiting | 16 / 2 asks |
| Asked on the first turn / on turn three or later | 87 / 122 asks |

So the usual real question has three options with descriptions, a recommended
first option that is taken more than half the time, and often comes late in a
thread after a stretch of text. That is the shape the second video shows. The
first video's pills without descriptions are the rare case.

**Would the new wording still ask them?** Two independent passes of a fast
reviewer model (GPT-6.2 Sol) read each of the 244 asks with the person's
message and the agent's text around it, and judged it against the new rule.

| Verdict | Both passes agree | 
| --- | --- |
| Still a question: costly or irreversible, or only the person can provide it | 58 (24%) |
| Should not be a question: the agent can decide, a plan or "shall I proceed" check, or an optional next step | 162 (66%) |
| The two passes disagree | 24 (10%) |

The most common reason by far is a choice the agent could have made itself
(about 100 asks), then optional next steps (about 33), "shall I proceed" checks
(about 20) and plan approvals (about 18). Of the eight questions replayed in
the video, the reviewers kept two: the disk cleanup and the Desktop cleanup,
both of which delete or move the person's files. The other six are questions
the new wording is meant to stop.

This is a reading of old transcripts by a model, on shortened context, from
one person's sessions, many of them in a repository whose own instructions
asked for plan approval. It says where the rule draws the line. It is not a
measurement of how a live model behaves under the new wording.

What is **not** proven:

- **How much less the agent asks with a live model.** Both videos use a scripted
  model, so they show the screen, not a model's judgment. The review of 244
  real asks above suggests about two thirds of them fall outside the new rule,
  but it judges old transcripts and does not run the new wording. A role-play sample
  of 16 tasks gave the same result with the old and the new wording: 5 asks,
  all on real blockers. That shows the new wording still asks where it should.
  It does not measure a drop. The live check described under "Asked without
  explaining" is built and has not been run.
- **Whether a live model now explains before it asks.** The wording asks for
  it and the tests pin the wording. No model has been run against it. The
  explained reply in the third video is written by hand.
- **Stuck questions end to end.** With the v2 engine and a healthy connection
  the old app also cleared the card on Stop. The stuck cases need a missed
  event or the legacy engine, which the local harness could not reproduce, so
  they are covered by the regression tests above rather than by the video.

## Asked without explaining

In the second video, cases 10 and 11 show a question whose choices ("Core fix",
"Yes, implement core fix") the agent had never described. It reads like being
asked about something you were never told. Three explanations were checked.

| Hypothesis | Verdict | Evidence |
| --- | --- | --- |
| The replay cut the explanation out | No | The original session (July 24, 2026) has the same words before each question as the replay: one lead-in sentence written before the tool calls (147 and 127 characters). The replay left out only tool calls, which carried file listings, not an explanation. The person's real reply to the first question was "tell me more so i understand the decision", and they dismissed the second. |
| The app hid text the agent wrote before the question | No, with one related fault | The step that asked holds no text at all: 55 seconds of thinking, then the question call, and nothing else (30 seconds for the second question). There was nothing to hide. `question-preceding-text.test.tsx` now checks three real step shapes, while the question waits and after the turn is over. The related fault was in this change: the compact card cut each option description to one line, and the description is often the only place the agent explained a choice. |
| The wording pushes the agent to ask, and to put its reasoning in the options | Yes | No version of the wording asked for an explanation before a question. The agent reasoned in its thinking and in tool results, which the person never sees, then went straight to the question tool. |

How often this happens, from the same local history (300 question calls,
February to August 2026):

| | |
| --- | --- |
| No text between the last tool call and the question | 79 (26%) |
| No text at all in the turn before the question | 27 (9%) |
| None of the options is named in any text of that turn | 76 of 299 (25%) |
| Every option is named in the text of that turn | 73 of 299 (24%) |
| Option descriptions, median length | 114 characters (1,269 options); 73% are longer than 80 |

"Named" is a word match between an option's label and the agent's text, so it
is a rough count. The 19 question calls from the week before this change
(December 7 to 11, under the November wording "keep a question short") are
worse: 17 came with no text between the last tool call and the question, 15
of them with no text in the whole turn. That wording made questions shorter
without moving the context anywhere else.

What the wording said at each point:

| When | Wording | Effect |
| --- | --- | --- |
| July 2026 | Only the engine's description: four reasons to ask, nothing about explaining. | Reasoning stays in thinking; the question carries the explanation in option descriptions. |
| November 2026 | "Keep a question short… write the link, code or plan in a chat message before you ask." | Covers a link or a plan the question points at, not what the choices mean. |
| This change, first version | "Default to acting… Keep each question short." | Fewer questions, and each one shorter still. |
| Now | "Explain before you ask… In the same reply, before the question, say in a few plain lines what you found, what each choice means and which you recommend… Never ask about something you have not shown them… the explanation belongs in the reply, not in option descriptions." Also one line in the system prompt. | The explanation is asked for where the person can read it. |

What changed in the card: a described option wraps instead of being cut.
In the first replayed ask 3 of 3 descriptions were cut off before; in all nine
replayed asks none is now, at 183 to 266 px.

Cases 10 and 11 stay in the third video as what really happened, with captions
that say so, and case 12 shows the same request answered the way the wording
now asks. Case 12 is written for the demo, not produced by a model.

![The real question from July: nothing above it says what a "core fix" is](./real-ask-unexplained.png)

![The same request under the current wording: the explanation, the assumption, and no question](./explained-first.png)

### Live model check: built, not run

`evals/scripts/question-ask-replay.ts` puts a real model back at the moment a
past session asked a question: the real conversation up to that step, the
system prompt and question tool text of a chosen version, and the tools that
session had. It records whether the model asks, keeps working or just
replies, how much it writes before a question, and how many of its options
that text names. It compares three versions: `dev`, this change before
"explain before you ask", and this change now.

It has only run against a stand-in endpoint (22 real moments, 132 calls, no
failures) and in unit tests. The run against a real model needs the team's
model gateway key, and the approval to use it was declined during this work,
so there are no live numbers. With a key:

```
AI_GATEWAY_API_KEY=… pnpm --dir evals question:ask-replay --moments <moments.json> --refs origin/dev,cc67a472ae,worktree --runs 2
```

The moments file holds real conversations and stays on the machine that
mined them. One call per moment is a single step, not a whole turn, so it
measures the decision to ask and what comes before it, not the end result.

## Decisions and follow-ups

- **Send stays explicit.** Picking an option does not send, as decided when the
  question moved into the conversation. One accidental click should not commit
  the agent to a path.
- **A background question can still outlive its turn.** That is its purpose:
  the answer starts a new turn. It now always has a live listener and is
  cancelled when it cannot be delivered.
- **Follow-up:** run `question:ask-replay` with a model key to measure, on live
  model calls, how often each wording asks and whether it explains first.
- **Follow-up:** when the person has scrolled up while a reply streams, a
  question can arrive below the fold. "Jump to latest", the "Waiting for you"
  line and the dot in the sidebar point to it, and the view is not moved for
  them. Bringing a nearby question into view was tried and left out of this
  change: it touches scrolling on small screens and deserves its own proof.
- **Follow-up:** the reserved sign-in question asks for `custom: false`, which
  the v2 engine may not carry through. Worth a check; it predates this work.
- **Follow-up:** the `ask_form` prototype card and the remote task answer card
  keep their current layout.
