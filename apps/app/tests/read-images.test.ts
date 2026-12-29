import { expect, test } from "bun:test"
import type { UIMessage } from "ai"
import { getAggregateOnlyParts } from "../src/components/chat/utils"
import { textGroupSummary } from "../src/lib/text-activity"
import { foldReadImages, readImagesOf } from "../src/lib/tool-aggregate"

type Part = UIMessage["parts"][number]
const read = (id: string, path: string): Part => ({ type: "dynamic-tool", toolName: "read", toolCallId: id, state: "output-available", input: { filePath: path }, output: "Image read" })
const image = (owner: string, path: string): Part => ({ type: "file", mediaType: "image/png", url: `data:image/png;base64,${path}`, filename: path, providerMetadata: { openwork: { toolCallId: owner } } })
const message = (parts: Part[]): UIMessage => ({ id: "reply", role: "assistant", parts })

test("images the assistant read travel with their read and keep every read in order", () => {
  const folded = foldReadImages(message([read("1", "/w/a.png"), image("1", "/w/a.png"), read("2", "/w/b.png"), image("2", "/w/b.png"), read("3", "/w/a.png"), image("3", "/w/a.png")]))
  const parts = getAggregateOnlyParts(folded, true) ?? []
  expect(parts.flatMap(readImagesOf).map(({ key, name }) => [key, name])).toEqual([["1:0", "a.png"], ["2:0", "b.png"], ["3:0", "a.png"]])
  expect(textGroupSummary(parts, "past")[0]?.object).toBe("3 reads, 2 files")
})

test("images from other tools, unowned files and the person's attachments stay where they are", () => {
  const generated: Part = { type: "dynamic-tool", toolName: "draw_chart", toolCallId: "g", state: "output-available", input: {}, output: "" }
  const reply = message([generated, image("g", "chart.png"), image("gone", "old.png")])
  expect(foldReadImages(reply)).toBe(reply)
  const person: UIMessage = { id: "ask", role: "user", parts: [image("1", "mine.png")] }
  expect(foldReadImages(person)).toBe(person)
})

test("the same message folds to the same object, so finished replies do not render again", () => {
  const reply = message([read("1", "/w/a.png"), image("1", "/w/a.png")])
  expect(foldReadImages(reply)).toBe(foldReadImages(reply))
})
