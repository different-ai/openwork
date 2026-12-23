import { expect, test } from "bun:test"
import { groupByComputer } from "../src/react-app/domains/automations/automation-groups"
import { desktopRunIds } from "../src/react-app/domains/automations/desktop-run-sessions"

const desktop = { automation: { id: "di", state: "active" }, revision: { executionTarget: "desktop" as const } }
const cloud = { automation: { id: "ci", state: "active" }, revision: { executionTarget: "cloud" as const } }
const legacy = { automation: { id: "li", state: "inactive" }, revision: { executionTarget: null } }

test("desktop and legacy tasks stay under the disclosure, cloud stays visible", () => {
  expect(groupByComputer([desktop, cloud, legacy], true)).toEqual({ main: [cloud], desktop: [desktop, legacy] })
  expect(groupByComputer([cloud], true)).toEqual({ main: [cloud], desktop: [] })
})

test("flat view retains the order for search, archive and the original experience", () => {
  expect(groupByComputer([desktop, cloud, legacy], false)).toEqual({ main: [desktop, cloud, legacy], desktop: [] })
})

test("only an identified desktop execution hides its local conversation in the matching workspace", () => {
  const base = { id: 'a', threadKind: 'automation' as const, automationId: 'b', automationRunId: 'c', engineKind: 'local', executionLocation: 'desktop' as const, workspaceId: 'w', nativeThreadId: 'real' }
  const runs = desktopRunIds([{executionThread:base}, {executionThread:null}, {executionThread:{...base,workspaceId:null}}, {executionThread:{...base,nativeThreadId:'chat',executionLocation:'cloud'}}])
  expect(runs.get('w')).toEqual(new Set(['real']))
  expect(runs.has('another')).toBe(false)
})
