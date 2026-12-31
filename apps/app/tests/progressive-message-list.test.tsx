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

test("revealing the next reply keeps the same leading buffer above the reading position", () => {
  // Each group occupies 2,000px including its gap. The viewport is 600px tall.
  const at = (scrollTop: number) => [...openingGroups({ scrollTop, scrollHeight: 39_992, stickyBottom: () => false })]
  const before = at(11_391)
  const after = at(11_401)
  expect(after).toContain("message-7")
  expect(after[0]).toBe(before[0])
})

test("reopening mid-answer keeps the saved row, its neighbors, and the latest turn", () => {
  const rendered = openingGroups({ scrollTop: 10_200, anchorMessageId: "message-5", stickyBottom: () => false })
  for (const index of [4, 5, 6, 18, 19]) expect(rendered.has(groups[index])).toBe(true)
})

test("reserved space below shrinks as newer messages load into it", () => {
  const reserved = (count: number) => {
    const html = renderToStaticMarkup(
      <ProgressiveMessageList
        groups={groups.slice(0, count)}
        getGroupKey={key => key}
        getMessageIds={key => [key]}
        viewport={{
          sessionKey: "reserved", scrollRef: { current: null }, historyComplete: false, scrollHeight: 12_000,
          leadingHeight: 0, trailingHeight: 10_000, stickyBottom: () => false,
        }}
        renderGroup={key => <div>{key}</div>}
      />,
    )
    return Number(html.match(/data-thread-placeholder="history-suffix"[^>]*height:(\d+)px/)?.[1])
  }
  expect(reserved(4)).toBe(10_000)
  expect(reserved(20)).toBe(12_000 - 20 * 248)
})

test("short rows leave a viewport of messages ready on either side of the reader", () => {
  // 100px per group including the gap, with a 600px viewport.
  const rendered = openingGroups({ scrollHeight: 1992, scrollTop: 700, stickyBottom: () => false })
  for (const key of groups.slice(1, 19)) expect(rendered.has(key)).toBe(true)
})
