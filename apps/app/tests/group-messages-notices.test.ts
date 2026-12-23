import { expect, test } from "bun:test"
import type { UIMessage } from "ai"
import { groupMessages, isMessageGroup } from "../src/components/chat/utils"

const message = (id: string, role: UIMessage["role"]): UIMessage => ({ id, role, parts: [{ type: "text", text: id }] })
const isNotice = (item: UIMessage) => item.id.startsWith("notice")
const shape = (items: ReturnType<typeof groupMessages>) => items.map(item => isMessageGroup(item)
  ? `[${item.messages.map(({ message }) => message.id).join(" ")}${item.notices ? ` | ${item.notices.map(({ message }) => message.id).join(" ")}` : ""}]`
  : item.message.id)

const turn = [message("ask", "user"), message("a1", "assistant"), message("notice1", "system"), message("notice2", "system"), message("a2", "assistant"), message("notice3", "system")]

test("without a notice rule every system message splits the turn as before", () => {
  expect(shape(groupMessages(turn, "streaming"))).toEqual(["ask", "[a1]", "notice1", "notice2", "[a2]", "notice3"])
})

test("notices between replies join the turn; a trailing one joins only while it runs", () => {
  expect(shape(groupMessages(turn, "streaming", isNotice))).toEqual(["ask", "[a1 a2 | notice1 notice2 notice3]"])
  expect(shape(groupMessages(turn, "ready", isNotice))).toEqual(["ask", "[a1 a2 | notice1 notice2]", "notice3"])
})

test("other system messages, the next request and notices outside a turn still stand alone", () => {
  const mixed = [message("notice0", "system"), message("a1", "assistant"), message("notice1", "system"), message("error", "system"), message("a2", "assistant"), message("notice2", "system"), message("next", "user"), message("a3", "assistant")]
  expect(shape(groupMessages(mixed, "streaming", isNotice))).toEqual(["notice0", "[a1]", "notice1", "error", "[a2]", "notice2", "next", "[a3]"])
  expect(groupMessages(mixed, "streaming", isNotice).filter(isMessageGroup).map(group => group.messages.map(item => item.index))).toEqual([[1], [4], [7]])
})
