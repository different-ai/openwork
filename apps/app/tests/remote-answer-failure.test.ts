import { expect, test } from "bun:test"
import { remoteAnswerFailure } from "../src/lib/remote-session-answers"

const cases = [
  ["stale_request", true, false, "That was already answered, or the task has moved on."],
  ["answer_unsupported", true, false, "Studio Mac can't take answers from here. Update OpenWork there, or answer it on that computer."],
  ["desktop_offline", true, true, "Studio Mac isn't connected. Open OpenWork there, then try again."],
  ["computer_offline", true, true, "Studio Mac isn't connected. Open OpenWork there, then try again."],
  ["desktop_request_pending", true, false, "Studio Mac hasn't confirmed your answer yet. Check the task before answering again."],
  ["ambiguous_answer", true, false, "Studio Mac hasn't confirmed your answer yet. Check the task before answering again."],
  ["desktop_request_expired", true, true, "Studio Mac didn't answer in time. Make sure OpenWork is open there, then try again."],
  ["request_failed", true, true, "Couldn't reach OpenWork. Check your connection and try again."],
  ["invalid_answer", false, true, "That answer doesn't fit the question. Choose again."],
  ["other_retryable", true, true, "Couldn't send your answer. Try again."],
  ["other", false, false, "Message from the computer"],
] as const
for (const [code, fromServer, retryable, message] of cases) {
  test(`an answer refused with ${code} shows the reason and the right way to recover`, () => {
    expect(remoteAnswerFailure({ code, retryable: fromServer, message: "Message from the computer" }, "Studio Mac")).toEqual({ code, retryable, message })
  })
}
