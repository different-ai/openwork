import assert from "node:assert/strict"
import { test } from "node:test"
import { SlackApiError } from "../src/slack-assistant/protocol.js"
import {
  composeSlackMessages,
  formatSlackMemberTables,
  markdownToSlackParts,
  postSlackMessage,
  SLACK_LIMITS,
  slackBlockProblems,
  slackComponentsSchema,
  type SlackOutgoingMessage,
  type SlackPart,
} from "../src/slack-assistant/rich-message.js"

/** One way from agent output to Slack blocks: Markdown and validated components in, messages inside Slack's limits out. */

const types = (message: SlackOutgoingMessage | undefined) => (message?.blocks ?? []).map((block) => block.type)
const compose = (markdown: string, options: Parameters<typeof composeSlackMessages>[1] = {}) =>
  composeSlackMessages(markdownToSlackParts(markdown, { directives: true }).parts, options)

function tableCharacters(message: SlackOutgoingMessage) {
  const cells = message.blocks.flatMap((block) => (block.type === "table" ? block.rows.flat() : []))
  return cells.reduce((sum, cell) => sum + (cell.type === "raw_text" ? cell.text.length : (cell.elements[0]?.elements[0]?.text.length ?? 0)), 0)
}

test("a Markdown answer becomes a header, text, a real table, a divider and a context line", () => {
  const [message, ...rest] = compose(
    [
      "# Open issues",
      "Three need you this week.",
      "",
      "| Issue | Owner | Days open |",
      "| --- | --- | ---: |",
      "| [ACME-12](https://linear.app/acme/issue/ACME-12) | Dana | 9 |",
      "| ACME-15 | Lee | 4 |",
      "",
      "---",
      "",
      "```slack",
      '{"type":"context","text":"From Linear, read just now"}',
      "```",
    ].join("\n"),
  )
  assert.equal(rest.length, 0)
  assert.deepEqual(types(message), ["header", "markdown", "table", "divider", "context"])
  const table = message?.blocks.find((block) => block.type === "table")
  assert.ok(table?.type === "table")
  assert.deepEqual(table.rows[0], [{ type: "raw_text", text: "Issue" }, { type: "raw_text", text: "Owner" }, { type: "raw_text", text: "Days open" }])
  assert.deepEqual(table.rows[1]?.[0], { type: "rich_text", elements: [{ type: "rich_text_section", elements: [{ type: "link", url: "https://linear.app/acme/issue/ACME-12", text: "ACME-12" }] }] })
  assert.deepEqual(table.column_settings, [{ align: "left" }, { align: "left" }, { align: "right" }])
  assert.deepEqual(slackBlockProblems(message?.blocks ?? []), [])
})

test("the fallback text carries the whole message for notifications and screen readers", () => {
  const [message] = compose("# Pipeline\n\n| Stage | Deals |\n| --- | --- |\n| Proposal | 4 |\n| Won | 2 |\n\n```slack\n{\"type\":\"buttons\",\"buttons\":[{\"text\":\"Open the board\",\"url\":\"https://example.com/board\"}]}\n```")
  assert.equal(message?.text, "*Pipeline*\n\n*Stage · Deals*\n• Proposal · 4\n• Won · 2\n\n<https://example.com/board|Open the board>")
  assert.deepEqual(message?.plain.blocks, [{ type: "section", text: { type: "mrkdwn", text: message?.text } }])
})

test("a table past Slack's limits continues in further messages, one table each, header row repeated", () => {
  const rows = Array.from({ length: 240 }, (_, index) => `| Row ${index} | ${"x".repeat(60)} |`)
  const messages = compose(["| Name | Note |", "| --- | --- |", ...rows].join("\n"))
  assert.ok(messages.length >= 3)
  for (const message of messages) {
    assert.deepEqual(types(message), ["table"])
    const table = message.blocks[0]
    assert.ok(table?.type === "table")
    assert.ok(table.rows.length <= SLACK_LIMITS.tableRows)
    assert.deepEqual(table.rows[0]?.[0], { type: "raw_text", text: "Name" })
    assert.ok(tableCharacters(message) <= SLACK_LIMITS.tableCharacters)
    assert.deepEqual(slackBlockProblems(message.blocks), [])
  }
  const shown = messages.flatMap((message) => (message.blocks[0]?.type === "table" ? message.blocks[0].rows.slice(1) : []))
  assert.equal(shown.length, 240)
})

test("two tables never share a message", () => {
  const table = "| A | B |\n| --- | --- |\n| 1 | 2 |"
  const messages = compose(`${table}\n\nBetween.\n\n${table}`)
  assert.deepEqual(messages.map(types), [["table", "markdown"], ["table"]])
})

test("a table Slack cannot hold stays Markdown instead of being cut", () => {
  const wide = `| ${Array.from({ length: 21 }, (_, index) => `c${index}`).join(" | ")} |\n| ${Array.from({ length: 21 }, () => "---").join(" | ")} |\n| ${Array.from({ length: 21 }, () => "v").join(" | ")} |`
  assert.deepEqual(compose(wide).map(types), [["markdown"]])
})

test("long text is split at Slack's Markdown limit and every message stays valid", () => {
  const messages = compose(Array.from({ length: 400 }, (_, index) => `Paragraph ${index} ${"word ".repeat(20)}`).join("\n\n"))
  assert.ok(messages.length > 1)
  for (const message of messages) {
    assert.deepEqual(slackBlockProblems(message.blocks), [])
    assert.ok(message.text.length <= SLACK_LIMITS.fallbackText)
  }
})

test("more blocks than Slack allows continue in the next message, with room kept for the caller's own blocks", () => {
  const parts: SlackPart[] = Array.from({ length: 120 }, (_, index) => ({ type: "context", text: `Line ${index}` }))
  const messages = composeSlackMessages(parts, { reservedBlocks: 2 })
  assert.deepEqual(messages.map((message) => message.blocks.length), [48, 48, 24])
})

test("mentions and broadcasts a model wrote never reach Slack as pings", () => {
  const [message] = composeSlackMessages([
    { type: "header", text: "Heads up @channel" },
    { type: "context", text: "cc <@U123ABC> <!here>" },
    { type: "fields", fields: [{ label: "Owner", value: "<!channel>" }] },
  ])
  const sent = JSON.stringify(message?.blocks)
  assert.equal(sent.includes("<@U123ABC>"), false)
  assert.equal(sent.includes("<!here>"), false)
  assert.equal(sent.includes("<!channel>"), false)
  assert.equal(sent.includes("@channel"), false)
  assert.equal(message?.text.includes("<@U123ABC>"), false)
})

test("a user mention the model wrote is shown as text everywhere, and a mention OpenWork adds still works", () => {
  const [message] = composeSlackMessages([
    { type: "mrkdwn", text: "<@U0TRUSTED> Your desktop finished:", trusted: true },
    { type: "mrkdwn", text: "Heads up <@U0VICTIM> and <@W0OTHER|boss>" },
    { type: "text", text: "Also <@U0VICTIM> in Markdown" },
    { type: "table", columns: ["Who", "What"], rows: [["<@U0VICTIM>", "review"]] },
  ])
  const sent = `${JSON.stringify(message?.blocks)} ${message?.text} ${message?.plain.body} ${JSON.stringify(message?.plain.blocks)}`
  assert.equal(sent.includes("<@U0VICTIM"), false, sent)
  assert.equal(sent.includes("<@W0OTHER"), false, sent)
  assert.ok(sent.includes("@\u200bboss") && sent.includes("@\u200bU0VICTIM"))
  assert.equal(message?.blocks[0]?.type === "section" && message.blocks[0].text?.text, "<@U0TRUSTED> Your desktop finished:")
  assert.ok(message?.text.startsWith("<@U0TRUSTED> Your desktop finished:"))
})

test("the text fallback keeps a table's links and, when it must be cut, still ends with the next step", () => {
  const [linked] = composeSlackMessages([{ type: "table", columns: ["Issue", "Owner"], rows: [["[ACME-12](https://linear.app/acme/issue/ACME-12)", "Dana"]] }])
  assert.equal(linked?.text, "*Issue · Owner*\n• <https://linear.app/acme/issue/ACME-12|ACME-12> · Dana")
  const [long] = composeSlackMessages([
    { type: "text", text: Array.from({ length: 80 }, (_, index) => `Sentence number ${index} of the long report body.`).join(" ") },
    { type: "text", text: Array.from({ length: 80 }, (_, index) => `More detail ${index} that does not fit in a notification.`).join(" ") },
    { type: "buttons", buttons: [{ text: "Open the report", url: "https://example.com/report" }] },
  ])
  assert.ok((long?.text.length ?? 0) <= SLACK_LIMITS.fallbackText)
  assert.ok(long?.text.endsWith("<https://example.com/report|Open the report>"), long?.text.slice(-120))
  assert.ok(long?.text.startsWith("Sentence number 0"))
})

test("the plain retry stays inside 50 blocks with the caller's own blocks, and text alone is the last resort", async () => {
  const [message] = composeSlackMessages(
    [
      { type: "mrkdwn", text: Array.from({ length: 48 }, (_, index) => `Paragraph ${index} ${"word ".repeat(560)}`).join("\n\n") },
      { type: "table", columns: ["A", "B"], rows: Array.from({ length: 40 }, (_, index) => [`Row ${index}`, "x".repeat(200)]) },
    ],
    { reservedBlocks: 1 },
  )
  assert.ok(message)
  assert.equal(message.blocks.length, 49)
  const calls: Record<string, unknown>[] = []
  const refuseBlocks = async (_method: string, body: Record<string, unknown>) => {
    calls.push(body)
    if (body.blocks) throw new SlackApiError("invalid_blocks")
    return { ok: true, ts: "1.1" }
  }
  const rejected: string[] = []
  const posted = await postSlackMessage(refuseBlocks, { channel: "C1" }, message, { after: [{ type: "context_actions" }], textPrefix: "<@U0MEMBER> ", onRejected: (code) => rejected.push(code) })
  assert.equal(posted.ts, "1.1")
  assert.deepEqual(calls.slice(0, 2).map((body) => (Array.isArray(body.blocks) ? body.blocks.length : null)), [50, 50])
  assert.deepEqual(rejected, ["invalid_blocks", "invalid_blocks"])
  const textOnly = calls.slice(2)
  assert.ok(textOnly.length >= 1 && textOnly.every((body) => body.blocks === undefined && String(body.text).length <= 39_000))
  assert.ok(String(textOnly[0]?.text).startsWith("<@U0MEMBER> Paragraph 0"))
  assert.ok(textOnly.map((body) => body.text).join("\n").includes("Row 39"), "the last resort carries the whole message as text")

  const overCaller: Record<string, unknown>[] = []
  await postSlackMessage(async (_method, body) => { overCaller.push(body); return { ok: true, ts: "1.2" } }, { channel: "C1" }, message, { before: [{ type: "divider" }], after: [{ type: "context_actions" }], onRejected: (code) => rejected.push(code) })
  assert.deepEqual(overCaller.map((body) => (Array.isArray(body.blocks) ? body.blocks.length : null)), [50], "a caller that adds more blocks than it reserved gets the plain version, still within the limit")
  assert.equal(rejected.at(-1), "blocks_over_limit")
})

test("an image shows only from an allowed host and is a link everywhere else", () => {
  const markdown = "![Signups this week](https://charts.example.com/a.png?secret=1)"
  assert.deepEqual(compose(markdown).map(types), [["section"]])
  const [allowed] = compose(markdown, { imageUrl: (url) => (new URL(url).hostname === "charts.example.com" ? url : null) })
  assert.deepEqual(allowed?.blocks, [{ type: "image", image_url: "https://charts.example.com/a.png?secret=1", alt_text: "Signups this week" }])
})

test("link buttons need https and a known OpenWork place resolves to its address", () => {
  const [message] = composeSlackMessages(
    [{ type: "buttons", buttons: [{ text: "Open in OpenWork", open: "automations" }, { text: "Docs", url: "https://docs.example.com" }] }],
    { places: { automations: "https://app.example.com/dashboard/automations" } },
  )
  const actions = message?.blocks[0]
  assert.ok(actions?.type === "actions")
  assert.deepEqual(actions.elements.map((button) => [button.text.text, button.url, button.action_id]), [
    ["Open in OpenWork", "https://app.example.com/dashboard/automations", "openwork_link:0"],
    ["Docs", "https://docs.example.com/", "openwork_link:1"],
  ])
  assert.equal(slackComponentsSchema.safeParse([{ type: "buttons", buttons: [{ text: "Run", url: "javascript:alert(1)" }] }]).success, false)
  assert.equal(slackComponentsSchema.safeParse([{ type: "buttons", buttons: [{ text: "Run", url: "http://example.com" }] }]).success, false)
})

test("choices are buttons only for the person they are for, in a message of their own", () => {
  const parts: SlackPart[] = [{ type: "text", text: "Draft ready." }, { type: "choices", prompt: "Send it to Dana?", options: ["Send it", "Don't send"] }]
  const [content, choice] = composeSlackMessages(parts, { choiceFor: "U0MEMBER" })
  assert.deepEqual(types(content), ["markdown"])
  assert.equal(choice?.choice, true)
  assert.deepEqual(choice?.blocks, [
    { type: "section", text: { type: "mrkdwn", text: "Send it to Dana?" } },
    {
      type: "actions",
      block_id: "openwork_choice:U0MEMBER",
      elements: [
        { type: "button", action_id: "openwork_choice:0", text: { type: "plain_text", text: "Send it", emoji: true }, value: "Send it" },
        { type: "button", action_id: "openwork_choice:1", text: { type: "plain_text", text: "Don't send", emoji: true }, value: "Don't send" },
      ],
    },
  ])
  assert.equal(choice?.text, 'Send it to Dana?\nReply with "Send it" or "Don\'t send".')

  const [unhandled, ...none] = composeSlackMessages(parts)
  assert.equal(none.length, 0)
  assert.deepEqual(types(unhandled), ["markdown", "section"])
  assert.equal(JSON.stringify(unhandled?.blocks).includes("button"), false)
})

test("the component schema refuses anything outside the vocabulary", () => {
  const refused = (value: unknown) => assert.equal(slackComponentsSchema.safeParse(value).success, false, JSON.stringify(value))
  refused([{ type: "section", text: { type: "mrkdwn", text: "raw Block Kit" } }])
  refused([{ type: "header", text: "x", block_id: "mine" }])
  refused([{ type: "header", text: "x".repeat(151) }])
  refused([{ type: "choices", options: ["Only one"] }])
  refused([{ type: "choices", options: ["A", "B"] }, { type: "divider" }])
  refused([{ type: "choices", options: ["Yes", "yes"] }])
  refused([{ type: "table", columns: ["A", "B"], rows: [["1"]] }])
  refused([{ type: "table", columns: ["A", "B"], rows: [["1", "2"]] }, { type: "table", columns: ["A", "B"], rows: [["1", "2"]] }])
  refused(Array.from({ length: 21 }, () => ({ type: "divider" })))
  refused([{ type: "image", url: "https://user:pass@example.com/a.png", alt: "x" }])
  assert.equal(slackComponentsSchema.safeParse([{ type: "table", columns: ["A", "B"], rows: [["1", "2"]] }, { type: "choices", options: ["A", "B"] }]).success, true)
})

test("a slack block that is not valid stays visible as written and is counted", () => {
  const result = markdownToSlackParts('Before.\n\n```slack\n{"type":"marquee","text":"x"}\n```\n\nAfter.', { directives: true })
  assert.equal(result.invalidDirectives, 1)
  assert.deepEqual(result.parts.map((part) => part.type), ["text"])
  assert.match(result.parts[0]?.type === "text" ? result.parts[0].text : "", /marquee/)
  const off = markdownToSlackParts('```slack\n{"type":"divider"}\n```')
  assert.deepEqual(off.parts.map((part) => part.type), ["text"])
})

test("code fences, deep headings and headings with links stay Markdown", () => {
  const { parts } = markdownToSlackParts("```\n# not a heading\n| a | b |\n| --- | --- |\n```\n\n### Small\n\n## See [the doc](https://example.com)")
  assert.deepEqual(parts.map((part) => part.type), ["text"])
})

test("when Slack refuses the blocks the same content is posted once as plain sections", async () => {
  const calls: Record<string, unknown>[] = []
  const slack = async (_method: string, body: Record<string, unknown>) => {
    calls.push(body)
    if (calls.length === 1) throw new SlackApiError("invalid_blocks")
    return { ok: true, ts: "1.1" }
  }
  const [message] = compose("# Title\n\n| A | B |\n| --- | --- |\n| 1 | 2 |")
  assert.ok(message)
  const rejected: string[] = []
  const posted = await postSlackMessage(slack, { channel: "C1" }, message, { after: [{ type: "context_actions" }], onRejected: (code) => rejected.push(code) })
  assert.equal(posted.ts, "1.1")
  assert.deepEqual(rejected, ["invalid_blocks"])
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[1]?.blocks, [{ type: "section", text: { type: "mrkdwn", text: "*Title*\n\n*A · B*\n• 1 · 2" } }, { type: "context_actions" }])
  await assert.rejects(postSlackMessage(async () => { throw new SlackApiError("channel_not_found") }, { channel: "C1" }, message), /channel_not_found/)
})

const WAU = { type: "chart" as const, kind: "line" as const, title: "Weekly active users", categories: ["Nov 2", "Nov 9", "Nov 16", "Nov 23"], series: [{ name: "Users", values: [1180, 1240, 1315, 1402] }], xLabel: "Week of", yLabel: "Active users" }
const SPEND = { type: "chart" as const, kind: "pie" as const, title: "Spend by model", segments: [{ label: "Atlas Large", value: 620 }, { label: "Atlas Fast", value: 255 }, { label: "Embeddings", value: 125 }] }
const chartsIn = (message: SlackOutgoingMessage | undefined) => (message?.blocks ?? []).filter((block) => block.type === "data_visualization")

test("a chart becomes Slack's data visualization block, and its numbers travel in the text", () => {
  const [line] = composeSlackMessages([WAU])
  assert.deepEqual(line?.blocks, [
    {
      type: "data_visualization",
      title: "Weekly active users",
      chart: {
        type: "line",
        series: [{ name: "Users", data: [{ label: "Nov 2", value: 1180 }, { label: "Nov 9", value: 1240 }, { label: "Nov 16", value: 1315 }, { label: "Nov 23", value: 1402 }] }],
        axis_config: { categories: ["Nov 2", "Nov 9", "Nov 16", "Nov 23"], x_label: "Week of", y_label: "Active users" },
      },
    },
  ])
  assert.equal(line?.text, "*Weekly active users* (Active users by Week of)\n• Nov 2: 1,180\n• Nov 9: 1,240\n• Nov 16: 1,315\n• Nov 23: 1,402")
  assert.deepEqual(line?.plain.blocks, [{ type: "section", text: { type: "mrkdwn", text: line?.text } }])
  assert.deepEqual(slackBlockProblems(line?.blocks ?? []), [])

  const [pie] = composeSlackMessages([SPEND])
  assert.deepEqual(pie?.blocks, [{ type: "data_visualization", title: "Spend by model", chart: { type: "pie", segments: SPEND.segments } }])
  assert.equal(pie?.text, "*Spend by model*\n• Atlas Large: 620 (62%)\n• Atlas Fast: 255 (25.5%)\n• Embeddings: 125 (12.5%)")

  const [grouped] = composeSlackMessages([{ type: "chart", kind: "bar", title: "Pipeline by stage", categories: ["Qualified", "Proposal"], series: [{ name: "Deals", values: [7, 4] }, { name: "Value ($k)", values: [96, 82] }] }])
  assert.equal(grouped?.text, "*Pipeline by stage*\n• Qualified: Deals 7 · Value ($k) 96\n• Proposal: Deals 4 · Value ($k) 82")
})

test("a chart outside Slack's limits is shown as a table with every number, never sent as a chart", () => {
  const series = (count: number) => Array.from({ length: count }, (_, index) => ({ name: `Team ${index + 1}`, values: [index, index + 1] }))
  const outside: SlackPart[] = [
    { type: "chart", kind: "bar", title: "Too many series", categories: ["Q3", "Q4"], series: series(13) },
    { type: "chart", kind: "line", title: "Too many points", categories: Array.from({ length: 21 }, (_, index) => `Day ${index + 1}`), series: [{ name: "Signups", values: Array.from({ length: 21 }, (_, index) => index * 3) }] },
    { type: "chart", kind: "bar", title: "A label over twenty characters", categories: ["Proposal sent to legal", "Won"], series: [{ name: "Deals", values: [3, 2] }] },
    { type: "chart", kind: "bar", title: "Two series with one name", categories: ["Q3", "Q4"], series: [{ name: "Deals", values: [1, 2] }, { name: "Deals", values: [3, 4] }] },
    { type: "chart", kind: "pie", title: "A slice of nothing", segments: [{ label: "Used", value: 10 }, { label: "Unused", value: 0 }] },
    { type: "chart", kind: "line", title: "A title that runs well past the fifty characters Slack allows", categories: ["Q3", "Q4"], series: [{ name: "Deals", values: [1, 2] }] },
    { type: "chart", kind: "line", title: "Axis", categories: ["Q3", "Q4"], series: [{ name: "Deals", values: [1, 2] }], yLabel: "y".repeat(51) },
  ]
  for (const part of outside) {
    assert.equal(slackComponentsSchema.safeParse([part]).success, true, `${part.type === "chart" ? part.title : ""} is accepted, then degraded`)
    const [message, ...rest] = composeSlackMessages([part])
    assert.equal(rest.length, 0)
    assert.deepEqual(types(message), ["section", "table"])
    assert.equal(chartsIn(message).length, 0)
    assert.deepEqual(slackBlockProblems(message?.blocks ?? []), [])
  }
  const [points] = composeSlackMessages([outside[1] ?? WAU])
  const table = points?.blocks[1]
  assert.ok(table?.type === "table")
  assert.equal(table.rows.length, 22)
  assert.deepEqual(table.rows[0], [{ type: "raw_text", text: "Item" }, { type: "raw_text", text: "Signups" }])
  assert.deepEqual(table.rows[21], [{ type: "raw_text", text: "Day 21" }, { type: "raw_text", text: "60" }])
  assert.ok(points?.text.includes("• Day 21: 60"))

  const [beside] = composeSlackMessages([outside[0] ?? WAU, { type: "table", columns: ["A", "B"], rows: [["1", "2"]] }])
  assert.deepEqual(types(beside), ["section", "table"], "next to a real table an oversize chart is text, so the message still holds one table")
  assert.match(beside?.blocks[0]?.type === "section" ? (beside.blocks[0].text?.text ?? "") : "", /^\*Too many series\*\n• Q3: Team 1 0 · Team 2 1/)
})

test("Slack draws two charts a message: a third is shown as a table, a fourth as text", () => {
  const chart = (title: string): SlackPart => ({ ...WAU, title })
  const [message, ...rest] = composeSlackMessages([chart("One"), chart("Two"), chart("Three"), chart("Four")])
  assert.equal(rest.length, 0)
  assert.deepEqual(types(message), ["data_visualization", "data_visualization", "section", "table", "section"])
  assert.deepEqual(slackBlockProblems(message?.blocks ?? []), [])
  assert.match(message?.text ?? "", /\*Four\* \(Active users by Week of\)\n• Nov 2: 1,180/)
  const three = [chart("One"), chart("Two"), chart("Three")].map((part) => composeSlackMessages([part])[0]?.blocks[0])
  assert.deepEqual(slackBlockProblems(three), ["3 charts, Slack allows 2"])
})

test("the block check refuses a chart whose points do not line up with its categories", () => {
  const block = (data: { label: string; value: number }[], extra: { name: string; data: { label: string; value: number }[] }[] = []) => [
    { type: "data_visualization", title: "T", chart: { type: "bar", series: [{ name: "A", data }, ...extra], axis_config: { categories: ["Q3", "Q4"] } } },
  ]
  assert.deepEqual(slackBlockProblems(block([{ label: "Q3", value: 1 }, { label: "Q4", value: 2 }])), [])
  assert.deepEqual(slackBlockProblems(block([{ label: "Q3", value: 1 }])), ["block 0: every series needs exactly one point for every category"])
  assert.deepEqual(slackBlockProblems(block([{ label: "Q4", value: 1 }, { label: "Q3", value: 2 }])), ["block 0: every series needs exactly one point for every category"])
  assert.deepEqual(slackBlockProblems(block([{ label: "Q3", value: 1 }, { label: "Q4", value: 2 }], [{ name: "A", data: [{ label: "Q3", value: 1 }, { label: "Q4", value: 2 }] }])), ["block 0: series names repeat"])
  assert.equal(slackBlockProblems([{ type: "data_visualization", title: "T", chart: { type: "pie", segments: [{ label: "x", value: 0 }] } }]).length, 1)
  assert.equal(slackBlockProblems([{ type: "data_visualization", title: "x".repeat(51), chart: { type: "pie", segments: [{ label: "x", value: 1 }] } }]).length, 1)
})

test("when Slack refuses a chart the same message is sent with the chart as a table, before falling back to plain text", async () => {
  const [message] = composeSlackMessages([{ type: "header", text: "Growth" }, WAU, { type: "context", text: "From the product database" }])
  assert.ok(message)
  assert.deepEqual(types(message), ["header", "data_visualization", "context"])
  const calls: Record<string, unknown>[] = []
  const noCharts = async (_method: string, body: Record<string, unknown>) => {
    calls.push(body)
    if (JSON.stringify(body.blocks).includes("data_visualization")) throw new SlackApiError("invalid_blocks")
    return { ok: true, ts: "1.1" }
  }
  const rejected: string[] = []
  await postSlackMessage(noCharts, { channel: "C1" }, message, { after: [{ type: "context_actions" }], onRejected: (code) => rejected.push(code) })
  assert.deepEqual(rejected, ["invalid_blocks"])
  assert.deepEqual(calls.map((body) => (Array.isArray(body.blocks) ? body.blocks.map((block: { type?: unknown }) => block.type) : [])), [
    ["header", "data_visualization", "context", "context_actions"],
    ["header", "section", "table", "context", "context_actions"],
  ])
  const table = Array.isArray(calls[1]?.blocks) ? calls[1].blocks[2] : null
  assert.deepEqual(table?.rows?.[0], [{ type: "raw_text", text: "Week of" }, { type: "raw_text", text: "Users" }])
  assert.deepEqual(table?.rows?.[4], [{ type: "raw_text", text: "Nov 23" }, { type: "raw_text", text: "1,402" }])
  assert.equal(calls[1]?.text, calls[0]?.text)

  const strict: Record<string, unknown>[] = []
  await postSlackMessage(async (_method, body) => { strict.push(body); if (JSON.stringify(body.blocks ?? []).match(/data_visualization|"table"/)) throw new SlackApiError("invalid_blocks"); return { ok: true, ts: "1.2" } }, { channel: "C1" }, message)
  assert.equal(strict.length, 3)
  assert.match(String(Array.isArray(strict[2]?.blocks) ? strict[2].blocks[0]?.text?.text : ""), /• Nov 23: 1,402/, "the plain retry still carries the numbers")

  const vague: string[] = []
  await postSlackMessage(async (_method, body) => { vague.push(JSON.stringify(body.blocks)); if (vague.length === 1) throw new SlackApiError("invalid_arguments"); return { ok: true, ts: "1.3" } }, { channel: "C1" }, message)
  assert.equal(vague.length, 2, "invalid_arguments on a message with a chart is taken as the chart being refused")
  assert.equal(vague[1]?.includes('"table"'), true)
  const [noChart] = composeSlackMessages([{ type: "header", text: "Growth" }])
  assert.ok(noChart)
  await assert.rejects(postSlackMessage(async () => { throw new SlackApiError("invalid_arguments") }, { channel: "C1" }, noChart), /invalid_arguments/, "without a chart that code is not about the blocks")
  await assert.rejects(postSlackMessage(async () => { throw new SlackApiError("channel_not_found") }, { channel: "C1" }, message), /channel_not_found/)

  const [withTable] = composeSlackMessages([WAU, { type: "table", columns: ["A", "B"], rows: [["1", "2"]] }])
  assert.deepEqual(withTable?.withoutCharts?.map((block) => block.type), ["section", "table"], "one table a message: beside a real table the chart retries as text")
})

test("the chart component refuses only what cannot be read as data", () => {
  const refused = (value: unknown) => assert.equal(slackComponentsSchema.safeParse([value]).success, false, JSON.stringify(value))
  refused({ type: "chart", kind: "line", title: "T", categories: ["Q3", "Q4"], series: [{ name: "A", values: [1] }] })
  refused({ type: "chart", kind: "line", title: "T", segments: [{ label: "A", value: 1 }] })
  refused({ type: "chart", kind: "pie", title: "T", categories: ["Q3"], series: [{ name: "A", values: [1] }] })
  refused({ type: "chart", kind: "pie", title: "T" })
  refused({ type: "chart", kind: "radar", title: "T", segments: [{ label: "A", value: 1 }] })
  refused({ type: "chart", kind: "pie", title: "T", segments: [{ label: "A", value: "1" }] })
  refused({ type: "data_visualization", title: "T", chart: { type: "pie", segments: [{ label: "A", value: 1 }] } })
  refused({ ...WAU, block_id: "mine" })
  assert.equal(slackComponentsSchema.safeParse([WAU, SPEND, WAU]).success, true)
})

test("a chart written in a slack block of a Markdown answer is drawn, and a mention in its labels notifies no one", () => {
  const markdown = ["Signups keep climbing.", "", "```slack", JSON.stringify({ ...WAU, title: "Users <@U0VICTIM>" }), "```"].join("\n")
  const [message] = compose(markdown)
  assert.deepEqual(types(message), ["markdown", "data_visualization"])
  assert.equal(JSON.stringify(message).includes("<@U0VICTIM>"), false)
})

test("scorecards keep unknowns, lower bounds, the reporting caveat and right-aligned measurements", () => {
  const [message] = composeSlackMessages([
    { type: "mrkdwn", text: "Reach grew by 53%. Check late reports. Historical coverage is incomplete." },
    { type: "table", columns: ["Daily", "East", "West"], rows: [
      ["People", "≥1", "≥58"], ["Companies", "≥1", "≥30"], ["Replies", "—", "≥1"],
    ] },
    { type: "chart", kind: "bar", title: "Weekly reach", categories: ["Previous", "Current"], yLabel: "People", series: [{ name: "Team", values: [94, 144] }] },
  ])
  const table = message.blocks.find((block) => block.type === "table")
  assert.deepEqual(table?.column_settings?.map((setting) => setting.align), ["left", "right", "right"])
  for (const value of ["≥1", "≥58", "—", "94", "144", "People", "coverage is incomplete"]) assert.ok(message.text.includes(value), value)
  assert.deepEqual(slackBlockProblems(message.blocks), [])
})

test("missing chart observations use a table and retain units instead of drawing a zero", () => {
  const parts = slackComponentsSchema.parse([
    { type: "chart", kind: "line", title: "Response time", categories: ["Mon", "Tue", "Wed"], yLabel: "ms", series: [{ name: "Team", values: [0, null, 1.25] }] },
  ])
  const [message] = composeSlackMessages(parts)
  assert.deepEqual(types(message), ["section", "table"])
  assert.match(message.text, /Tue: —/)
  assert.match(message.text, /Mon: 0/)
  assert.match(message.text, /Wed: 1.25/)
  assert.match(JSON.stringify(message.blocks), /ms/)
})

test("member scorecards preserve literal pipes, surrounding text and preformatted examples", () => {
  const example = ["| Group | Count |", "| --- | ---: |", "| A \\| B | ≥10 |"].join("\n")
  const intro = ["Keep this example", "```md", example, "```", "", "Daily totals"].join("\n")
  const summary = formatSlackMemberTables(`${intro}\n${example}\nData through Friday.`)
  assert.equal(summary, [intro, "```", "Group  Count", "A | B    ≥10", "```", "Data through Friday."].join("\n"))
  assert.equal(formatSlackMemberTables(summary), summary)
})

test("member tables never discard extra values, close their own fence or exceed the message budget", () => {
  const header = "| Product | Count |\n| --- | ---: |\n"
  for (const message of [
    "East | West",
    header,
    header + "| A | 10 | 8 |",
    header + "| A | ``` |",
    header + "| " + "x".repeat(100) + " | 5 |\n" + "| B | 1 |\n".repeat(60),
  ]) assert.equal(formatSlackMemberTables(message), message)
})
