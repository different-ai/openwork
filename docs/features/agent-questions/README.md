# Agents ask and keep working (`agentQuestions`)

> **Generally available:** `agentQuestions` is retired; the enabled behavior is now standard. Permissions, organization settings and entitlements still apply. Any rollout, off-state or kill-switch instructions below describe the historical rollout; see [the retirement guide](../ga-rollout-retirement/README.md).

- **Feature key:** `agentQuestions`
- **Deployments:** cloud and self-hosted (`everywhere`), off by default
- **Author:** @reachjalil

## What people get

Agents go ahead with reasonable, reversible assumptions and tell you what they
assumed. They ask only when the answer changes the work, they cannot find it
on their own, and either guessing would be costly or irreversible or they need
something only you can provide. Related decisions go in one card; optional
next steps are plain text, not a question card. If you just need to finish a
step, the agent tells you what to do and checks the result itself.

- When nothing useful can continue until you answer, the agent uses the
  engine's own question tool, which waits for your answer, as before.
- When other parts of the task don't depend on the answer, it asks with
  `ask_without_waiting` and keeps working. The question shows in the usual
  question card above the composer, and the sidebar shows **Question**.
- Your answer is sent to the chat as a message from you. A running agent reads
  it at its next step; if the agent has already finished, the answer starts a
  new turn and it picks up from there.
- Dismissing the question sends nothing.

## How it works

- The renderer reports the feature to the desktop (`agentQuestionsSetEnabled`);
  the desktop's UI bridge answers `GET /agent-questions/enabled`. The engine
  plugin (`openwork-context-v2.ts`) checks it before each prompt, like
  `computerUse`, and offers `ask_without_waiting` only while it is on. Any
  other host, such as a cloud worker, leaves it off.
- The shared agent prompt (`openwork-agent-prompt.ts`) sets the default to
  acting. The native and background question tools use the same blocker and
  writing guidance (`openwork-agent-questions.ts`).
- The server's context bridge creates a v2 form through the engine's standard
  Form API, with the question tool's `metadata.kind: "question"` and no tool
  link, so the app shows it like any question and keeps it open after the tool
  call returns (`opencode-v2-background-questions.ts`). It listens for
  `form.replied` and sends the answer with the engine's `steer` inbox delivery.
- An open question waits for its answer for up to a day, while the engine runs.
  Restarting OpenWork drops the wait; the card may stay but the answer then
  does not reach the chat.

## How to try it

1. Turn on `agentQuestions` for your organization.
2. Ask an agent for something with an open choice that it can partly do first,
   for example "draft a release note and ask me which version number to use".
3. The question appears while the agent keeps drafting. Answer it, and the
   agent finishes with your choice.

## Turning it off

The tool is withdrawn from the next prompt. Questions already open stay
answerable, and their answers still reach the chat. Nothing is stored.
