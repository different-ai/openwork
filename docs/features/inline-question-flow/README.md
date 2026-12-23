# Inline question flow

With `inlineQuestionFlow` enabled, a question in a desktop chat stays in the conversation and stays answerable until the person answers, skips or stops. The pending request decides this, not whether the assistant is still streaming.

- Picking a single choice moves to the next question. Back restores earlier answers and keeps later ones. Typed answers and checkboxes use Next. The last question always needs Send.
- Skip passes over one question. The assistant continues with the other answers, even when every question was skipped.
- A message typed in the composer answers the question on screen. Earlier answers are kept and later questions are skipped. Attachments, commands and mentions are sent as a normal message, which dismisses the question.
- Leaving the chat and coming back keeps the answers given so far. Reloading the app keeps the question, not the partial answers.
- A settled question becomes a read-only summary with each answer, "Skipped" or "Not answered".

Disable the flag to require Next on every step, make Skip dismiss the whole request, and fold answers into one line. Connection decisions use their own card and are independent of this flag.

## Examples

From the app with a scripted model: [resuming on the second question](pending.png), [a typed answer with a skipped question](settled.png) and [a stopped question after a reload](stopped.png). The [narrow reconnect card](branch-narrow.png) shows the separate sign-in decision at a 337 px viewport.
