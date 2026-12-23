# Answer a sub-agent task's question here

> **GA:** Available without a feature flag. The former rollout key is retired.
> Off/on screenshots below are historical comparisons, not current deployment options.

Retired rollout key: `remoteSessionAnswers` · Deployments: Cloud and self-hosted · Status: generally available (no flag) · Author: [@benjaminshafii](https://github.com/benjaminshafii)

Task progress, conversation views and answers are generally available.

## What people get

A task the agent started on the cloud or another computer sometimes stops to ask a question or to ask for a permission. Older clients required the person to go to that computer.

By default:

- The row offers the options of a single-choice question as small buttons, plus `Other answer…`, which opens the task's conversation.
- The conversation beside the chat shows the question or permission as a text-only card above the follow-up box: number keys choose, Enter goes to the next question, ⌘Enter allows a permission once. A permission shows its command.
- When you answer, your choice appears above the message box and the task shows as working. If your answer doesn't go through, the card tells you why and whether to try again.

Historical before GA:

![The row only says it waits on the other computer](row-off.png)

Now the row offers the task's options:

![The row offers dev, main and Other answer…](row-options.png)

The question card in the task's conversation:

![Question from Studio Mac with numbered options](question-card.png)

A permission card, with its command:

![Permission on Studio Mac: Run a command, Deny or Allow once](permission-card.png)

The moment you answer, before the other computer has picked the answer up:

![You answered: main above the follow-up box, the task shown as working](answer-receipt.png)

An answer the other computer no longer waits for:

![That was already answered, or the task has moved on.](answer-refused.png)

After allowing it once, the task finishes:

![The task completed after the answers](answered.png)

## How it works

- The runner on the other computer (desktop app or `opencode-openwork`) reports what the session waits on (`pending`) with its progress and in transcript reads, and takes an `answer` request. It replies through the same native paths a local chat uses: v1 question and permission replies, v2 form replies by field key and option value, v2 permission replies. Answers are checked against the live request; a request that is no longer pending is refused (`stale_request`). A remote surface never sends "always".
- A v2 form is answered in each field's own type: yes/no fields offer Yes and No, number fields take a typed number, hidden fields keep their default. A field that applies only after certain answers is asked too, and its answer is left out when it does not apply. A form with a link to open is shown but takes no answer from here.
- A request from a helper the task started counts as the task's: the runner reads the helpers that still run, and the reply goes to the helper that asked.
- The desktop app also reports the computer-use approval a task waits on (run a script, hand files to an app or site, type a password or code, set up permissions) as a permission. The script, file names or site are shown whole, with hidden characters written as their code points; a request too long to show, and permission setup, can only be approved on that computer. "Allow once" never becomes a standing approval there.
- The runner journals the answer like a follow-up, idempotent by the pending requestId: a lost reply is replayed safely, because a native request is answered at most once.
- Den routes `answer` requests only to runners that register `remote_session_answer_v1`. Older runners get `answer_unsupported` and keep "Answer it on that computer".
- `remote-session:status` carries a short `pending` summary (question and option labels, or the permission's title); a new request changes the status version. The app also asks for the full request (`includePendingDetail`), so the card shows without a transcript read from the other computer.
- The app shows an answer as given the moment the person gives it, one attempt per request shared by the row and the card. A status that no longer shows that request ends the attempt; a refusal undoes it with the reason.
- The app calls `POST /v1/remote-sessions/answer` (owner-only). Agents get `remote-session:answer`, only in the member's own chat (never Automations, Workflows or Apps), and its instructions require asking the person first, every time.
- The OpenCode plugin host (2.0.26) has no question reply, so `opencode-openwork` answers permissions only; its questions still say to answer them on that computer.

## Try it

1. Connect a computer with a runner that supports remote answers.
2. Ask the agent to run a task on another computer that asks a question (for example one that needs a branch) or runs a command that needs approval.
3. Answer from the row or the task's conversation.

The proof `evals/proofs/remote-session-answers.proof.test.ts` drives this end to end against a real Den with a runner that speaks Den's runner protocol.

## Availability

Generally available. The rollout flag is retired; organization/member overrides,
operator locks and old kill-switch rows no longer disable this behavior.
Authorization, provider setup, consent and runtime compatibility still apply.

## What to watch

- `remote_session_request` rows with `action = 'answer'` and their outcomes (`stale_request`, `invalid_answer`, `answer_unsupported`, `ambiguous_answer`).
- Audit events `remote_session.request.answer` (app route) and `remote_session.answer` (MCP).
