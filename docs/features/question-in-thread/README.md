# Questions in the conversation (`questionInThread`)

> **Generally available:** `questionInThread` is retired; the behavior below is standard. See [the retirement guide](../ga-rollout-retirement/README.md).

## What people get

When an agent needs an answer, the question reads as the last lines of the
conversation, in the same column as the agent's text. There is no box, header
or footer around it. The person can scroll the conversation and keep using the
message box while the question waits.

![A single choice question at the end of the conversation](./after-single-choice.png)

- The question is plain text. Short options are a row of pills. Options that
  come with a description are a row each: the label, then the description in a
  quieter tone. A row is one line when the description fits and wraps when it
  does not, so a description is never cut off.
- The agent is told to explain before it asks: what it found, what each choice
  means and which it recommends go in its reply, above the question. The
  person sees the reply and the question, not the agent's thinking or tool
  output.
- **Something else…** opens a one line text field for a typed answer.
- Picking an option only selects it. **Send** sends the answer, and so does
  Enter in the text field. Multiple choice shows a check on each picked pill.
- **Skip** declines the question. Sending a message from the message box also
  skips the question first, then sends the message.
- Arrow keys move between single choice options. Nothing takes keyboard focus
  when a question arrives.

After an answer the question is replaced by one line, "You answered", with the
answer. A question that was skipped or stopped leaves one quiet line, "Not
answered", with the question. It is never shown as a failure.

## When a question goes away

A question is on screen only while the engine still has it pending. It clears
when it is answered or skipped, when the person sends a message instead, when
the person presses Stop, and when the engine drops it for any other reason.
The app checks the engine's list of pending questions when a run ends, when
the connection comes back, after Stop, and after an answer that the engine
refused, so a missed event cannot leave a question behind.

[How this was designed, what changed, and how real conversations were replayed to check it](./compact-inline-design.md).

## Forms from the agent (prototype)

With `OPENWORK_ASK_FORM=1` in the server's environment, agents get an
`ask_form` tool. It asks several things in one card: choices as rows, cards
with an icon and a short description, or tiles; a scale with labels at both
ends; a date; or free text. Options may be marked as cost, risk or safe.

It uses the engine's standard v2 form: each field is a `string` or
`multiselect` form field, and the layout rides in `metadata.form`. An app that
does not know the layout shows each field as a plain question. Answers come
back as one message, like `ask_without_waiting`.
