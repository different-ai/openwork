import assert from "node:assert/strict"
import { test } from "node:test"
import { Browser, indexOrg, pageRows, pageTitle, related, type Row } from "./browse.ts"
import { buildOrgGraph, nodeId } from "./model.ts"
import { ACME } from "./test-org.ts"

const index = indexOrg(buildOrgGraph(ACME))
const links = (rows: readonly Row[]) => rows.flatMap((row) => (row.type === "link" ? [[row.label, row.detail]] : []))
const names = (id: string) => related(index, id).map((entry) => [entry.node.label, entry.via])

test("the first page lists the organization and every kind that has something in it", () => {
  assert.deepEqual(links(pageRows(index, { type: "home" })), [
    ["Acme Corp", "Organization"],
    ["Teams", "2"],
    ["People", "4"],
    ["Invited", "1"],
    ["Agents", "2"],
    ["Connectors", "2"],
    ["Models", "1"],
    ["Computers", "2"],
    ["Limits", "1"],
    ["Scheduled tasks", "2"],
    ["Permission sets", "2"],
  ])
})

test("a list shows every item of one kind in name order", () => {
  const rows = pageRows(index, { type: "list", kind: "member" })
  assert.deepEqual(rows[0], { type: "title", text: "People", tag: "4", kind: "member" })
  assert.deepEqual(links(rows).map(([label]) => label), ["Dana Reyes (you)", "noor@acme.test", "Priya Nair", "Sam Okafor"])
  assert.equal(pageTitle(index, { type: "list", kind: "routine" }), "Scheduled tasks")
})

test("a person shows what is theirs, what their team gives them and what everyone gets", () => {
  assert.deepEqual(names(nodeId("member", "m_dana")), [
    ["Engineering", ""],
    ["Bug triage", ""],
    ["Release notes", "for everyone"],
    ["Linear", "through Engineering"],
    ["Slack", "for everyone"],
    ["Dana's MacBook", ""],
    ["Everyone, $50 a week", "for everyone"],
    ["Morning bug digest", "run by Bug triage"],
    ["Member permissions", "for everyone"],
  ])
  assert.deepEqual(names(nodeId("member", "m_sam")), [
    ["Engineering", ""],
    ["Bug triage", "through Engineering"],
    ["Release notes", "for everyone"],
    ["Linear", "through Engineering"],
    ["Slack", "for everyone"],
    ["Everyone, $50 a week", "for everyone"],
    ["Inbox sweep", ""],
    ["Member permissions", "for everyone"],
  ])
})

test("the same item is reachable from every place it belongs", () => {
  const digest = nodeId("routine", "au_digest")
  assert.ok(names(nodeId("agent", "a_bugs")).some(([label]) => label === "Morning bug digest"))
  assert.deepEqual(names(digest), [["Bug triage", ""]])
  assert.ok(names(nodeId("team", "t_sales")).some(([label, via]) => label === "Sales permissions" && via === ""))
  assert.ok(names(nodeId("member", "m_priya")).some(([label, via]) => label === "Sales permissions" && via === "through Sales"))
  assert.ok(names(nodeId("permission", "ps_sales")).some(([label]) => label === "Sales"))
})

test("an item page shows its facts, then what it links to under one heading per kind", () => {
  const rows = pageRows(index, { type: "item", id: nodeId("routine", "au_digest") })
  assert.deepEqual(rows, [
    { type: "title", text: "Morning bug digest", tag: "Scheduled task", kind: "routine" },
    { type: "gap" },
    { type: "fact", key: "State", value: "Active" },
    { type: "fact", key: "Runs", value: "Weekdays at 9:00" },
    { type: "gap" },
    { type: "heading", text: "Agents", count: 1 },
    { type: "link", page: { type: "item", id: nodeId("agent", "a_bugs") }, label: "Bug triage", detail: "Active", kind: "agent", muted: false },
  ])
  const gone = pageRows(index, { type: "item", id: "agent:gone" })
  assert.equal(gone[0]?.type === "title" && gone[0].text, "No longer here")
  assert.equal(pageTitle(index, { type: "item", id: "agent:gone" }), "No longer here")
})

test("history goes back and forward, and a new visit drops what was ahead", () => {
  const browser = new Browser()
  assert.equal(browser.open, false)
  browser.visit({ type: "home" })
  browser.visit({ type: "list", kind: "member" })
  browser.visit({ type: "list", kind: "member" })
  browser.visit({ type: "item", id: nodeId("member", "m_sam") })
  assert.equal(browser.depth, 3)
  const list = browser.pages[1]
  assert.equal(browser.back(), true)
  assert.deepEqual(browser.current?.page, list)
  assert.equal(browser.canGoForward, true)
  assert.equal(browser.forward(), true)
  assert.equal(browser.depth, 3)
  browser.rewind(1)
  assert.deepEqual(browser.current?.page, { type: "home" })
  browser.visit({ type: "list", kind: "agent" })
  assert.equal(browser.canGoForward, false)
  assert.equal(browser.forward(), false)
  assert.equal(browser.back(), true)
  assert.equal(browser.back(), false)
  assert.equal(browser.open, false)
})

test("a page whose item was removed is dropped from the history", () => {
  const browser = new Browser()
  browser.visit({ type: "list", kind: "agent" })
  browser.visit({ type: "item", id: "agent:gone" })
  browser.visit({ type: "item", id: nodeId("member", "m_sam") })
  browser.prune(index)
  assert.deepEqual(browser.pages, [{ type: "list", kind: "agent" }])
})
