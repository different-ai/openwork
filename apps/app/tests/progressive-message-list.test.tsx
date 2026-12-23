import { expect, test } from "bun:test"
import * as React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { ProgressiveMessageList, type MessageListViewport } from "../src/components/chat/progressive-message-list"

const groups = Array.from({ length: 20 }, (_, index) => `message-${index}`)

function openingGroups(options: Partial<MessageListViewport> = {}) {
  const rendered = new Set<string>()
  renderToStaticMarkup(
    <ProgressiveMessageList
      groups={groups}
      getGroupKey={key => key}
      getMessageIds={key => [key]}
      priorityMessageId="message-18"
      viewport={{
        sessionKey: "history", scrollRef: { current: null }, historyComplete: true,
        scrollHeight: 40_000, stickyBottom: () => true, ...options,
      }}
      renderGroup={key => {
        rendered.add(key)
        return <div>{key}</div>
      }}
    />,
  )
  return rendered
}

test("opening at a long final answer skips the previous exchange on the first render", () => {
  expect(openingGroups()).toEqual(new Set(["message-18", "message-19"]))
})

test("short answers fill the opening viewport", () => {
  const rendered = openingGroups({ scrollHeight: 1_000 })
  for (const key of groups.slice(-12)) expect(rendered.has(key)).toBe(true)
})

test("reopening mid-answer keeps the saved row, its neighbors, and the latest turn", () => {
  const rendered = openingGroups({ scrollTop: 10_200, anchorMessageId: "message-5", stickyBottom: () => false })
  for (const index of [4, 5, 6, 18, 19]) expect(rendered.has(groups[index])).toBe(true)
})
