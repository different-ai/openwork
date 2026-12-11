import assert from "node:assert/strict"
import { test } from "node:test"
import {
  groupPickerComputers,
  pickerComputerActivityAt,
  pickerComputerDifferentiators,
  pickerComputerType,
  type PickerComputerDifferentiator,
  type PickerComputerType,
} from "@openwork/computers/picker"
import { COMPUTER_RECENT_ACTIVITY_MS, type PickerComputer } from "@openwork/types/computer-picker"

function computer(id: string, options: Partial<PickerComputer> = {}): PickerComputer {
  return Object.freeze({
    name: "Build box",
    kind: "desktop",
    provider: "openwork_desktop",
    host: null,
    platform: "darwin",
    online: true,
    lastActiveAt: null,
    lastInteractedAt: null,
    selectable: true,
    unavailableReason: null,
    ...options,
    id,
  })
}

const now = Date.parse("2026-12-08T12:00:00Z")
const day = 24 * 60 * 60_000
const yesterday = new Date(now - day).toISOString()
const tenDaysAgo = new Date(now - 10 * day).toISOString()

test("pickerComputerType maps computer kinds, desktop platforms, and cloud providers", () => {
  type Input = Parameters<typeof pickerComputerType>[0]
  const cases: [Input["kind"], Input["platform"], Input["provider"], PickerComputerType][] = [
    ["this_computer", "darwin", "openwork_desktop", "this_computer"],
    ["local_sandbox", "linux", "microsandbox", "local_sandbox"],
    ["desktop", "darwin", "openwork_desktop", "mac"],
    ["desktop", "win32", "openwork_desktop", "windows"],
    ["desktop", "linux", "openwork_desktop", "linux"],
    ["desktop", null, "openwork_desktop", "desktop"],
    ["cloud_sandbox", "linux", "daytona", "daytona"],
    ["cloud_sandbox", "linux", "freestyle", "freestyle"],
    ["cloud_sandbox", "darwin", "mac_host", "mac_sandbox"],
    ["cloud_sandbox", null, "workbot", "workbot"],
    ["cloud_sandbox", null, "other", "cloud"],
    ["cloud_sandbox", null, "openwork_desktop", "cloud"],
    ["cloud_sandbox", null, "microsandbox", "cloud"],
  ]
  for (const [kind, platform, provider, expected] of cases) {
    assert.equal(pickerComputerType({ kind, platform, provider }), expected, `${kind}/${platform}/${provider}`)
  }
})

test("activity uses the newest valid timestamp, or null when neither timestamp is valid", () => {
  assert.equal(pickerComputerActivityAt(computer("active", { lastActiveAt: yesterday, lastInteractedAt: tenDaysAgo })), now - day)
  assert.equal(pickerComputerActivityAt(computer("interacted", { lastActiveAt: tenDaysAgo, lastInteractedAt: yesterday })), now - day)
  assert.equal(pickerComputerActivityAt(computer("mixed", { lastActiveAt: yesterday, lastInteractedAt: "not a date" })), now - day)
  assert.equal(pickerComputerActivityAt(computer("invalid", { lastActiveAt: "2026-02-30T12:00:00Z", lastInteractedAt: "not a date" })), null)
  assert.equal(pickerComputerActivityAt(computer("never")), null)
})

test("recent computers sort by interaction, then contact, case-insensitive name, and ID without mutating inputs", () => {
  const olderInteraction = computer("older-interaction", { lastInteractedAt: new Date(now - 2 * day).toISOString() })
  const recentInteractionWithContact = computer("with-contact", { lastActiveAt: tenDaysAgo, lastInteractedAt: yesterday })
  const recentInteractionWithoutContact = computer("without-contact", { lastInteractedAt: yesterday })
  const newestContact = computer("newest-contact", { lastActiveAt: new Date(now).toISOString() })
  const sameNameFirst = computer("a-mac", { name: "studio mac", lastActiveAt: yesterday })
  const sameNameSecond = computer("b-mac", { name: "Studio Mac", lastActiveAt: yesterday, lastInteractedAt: "invalid" })
  const earlierName = computer("scratch", { name: "Scratch VM", lastActiveAt: yesterday })
  const input = Object.freeze([
    sameNameSecond, newestContact, earlierName, olderInteraction, recentInteractionWithoutContact, sameNameFirst, recentInteractionWithContact,
  ])
  const snapshot = structuredClone(input)

  assert.deepEqual(groupPickerComputers(input, now), {
    recent: [recentInteractionWithContact, recentInteractionWithoutContact, olderInteraction, newestContact, earlierName, sameNameFirst, sameNameSecond],
    inactive: [],
  })
  assert.deepEqual(input, snapshot)
})

test("recent activity includes the exact three-day boundary and honors a custom cutoff", () => {
  assert.equal(COMPUTER_RECENT_ACTIVITY_MS, 3 * day)
  const atCutoff = computer("at-cutoff", { lastActiveAt: new Date(now - COMPUTER_RECENT_ACTIVITY_MS).toISOString() })
  const beyondCutoff = computer("beyond-cutoff", { lastActiveAt: new Date(now - COMPUTER_RECENT_ACTIVITY_MS - 1).toISOString() })
  const recentInteraction = computer("recent-interaction", { lastActiveAt: tenDaysAgo, lastInteractedAt: yesterday })
  const computers = [atCutoff, beyondCutoff, recentInteraction]
  assert.deepEqual(groupPickerComputers(computers, now), { recent: [recentInteraction, atCutoff], inactive: [beyondCutoff] })
  assert.deepEqual(groupPickerComputers(computers, now, day), { recent: [recentInteraction], inactive: [atCutoff, beyondCutoff] })
})

test("inactive computers are all retained and sorted by the same rule, including those never seen", () => {
  const never = computer("never", { name: "Build box", online: false })
  const invalid = computer("invalid", { name: "Scratch VM", lastActiveAt: "not a date" })
  const lastContact = computer("last-contact", { lastActiveAt: tenDaysAgo })
  const lastInteraction = computer("last-interaction", { lastInteractedAt: new Date(now - 11 * day).toISOString() })
  assert.deepEqual(groupPickerComputers([never, invalid, lastContact, lastInteraction], now), {
    recent: [],
    inactive: [lastInteraction, lastContact, never, invalid],
  })
})

test("differentiators exclude unique names and match duplicate names regardless of case and surrounding spaces", () => {
  const mac = computer("mac", { name: "  studio mac  ", lastActiveAt: yesterday })
  const vm = computer("vm", { name: "Studio Mac", kind: "cloud_sandbox", provider: "daytona", lastActiveAt: yesterday })
  const unique = computer("unique", { name: "Scratch VM" })
  assert.deepEqual(pickerComputerDifferentiators([mac, vm, unique]), new Map([
    ["mac", { type: "mac", host: null, lastActiveAt: null, idSuffix: null }],
    ["vm", { type: "daytona", host: null, lastActiveAt: null, idSuffix: null }],
  ]))
})

test("differentiators include the host for same-name local sandboxes on different computers", () => {
  const sandbox = { name: "Scratch VM", kind: "local_sandbox", provider: "microsandbox" } satisfies Partial<PickerComputer>
  const left = computer("left", { ...sandbox, host: "Studio Mac" })
  const right = computer("right", { ...sandbox, host: "Travel MacBook" })
  assert.deepEqual(pickerComputerDifferentiators([left, right]), new Map([
    ["left", { type: "local_sandbox", host: "Studio Mac", lastActiveAt: null, idSuffix: null }],
    ["right", { type: "local_sandbox", host: "Travel MacBook", lastActiveAt: null, idSuffix: null }],
  ]))
})

test("differentiators include last contact when same-name peers of the same type were active in distinct minutes", () => {
  const first = computer("first", { lastActiveAt: "2026-12-08T11:59:59Z" })
  const second = computer("second", { lastActiveAt: "2026-12-08T12:00:00Z" })
  assert.deepEqual(pickerComputerDifferentiators([first, second]), new Map([
    ["first", { type: "mac", host: null, lastActiveAt: first.lastActiveAt, idSuffix: null }],
    ["second", { type: "mac", host: null, lastActiveAt: second.lastActiveAt, idSuffix: null }],
  ]))
})

test("differentiators pick the shortest unique ID tail for same-minute or missing contacts", () => {
  const first = computer("build-left-01234", { lastActiveAt: "2026-12-08T11:59:14Z" })
  const second = computer("build-right-01234", { lastActiveAt: "2026-12-08T06:59:59-05:00" })
  const noContact = computer("build-5678")
  const invalidContact = computer("build-9876", { lastActiveAt: "not a date" })
  const sameNameOtherType = computer("vm-5678", { kind: "cloud_sandbox", provider: "freestyle" })
  const detail = (idSuffix: string): PickerComputerDifferentiator => ({ type: "mac", host: null, lastActiveAt: null, idSuffix })
  assert.deepEqual(pickerComputerDifferentiators([first, second]), new Map([
    [first.id, detail("ft-01234")],
    [second.id, detail("ht-01234")],
  ]))
  assert.deepEqual(pickerComputerDifferentiators([first, noContact, invalidContact, sameNameOtherType]), new Map([
    [first.id, detail("1234")],
    [noContact.id, detail("5678")],
    [invalidContact.id, detail("9876")],
    [sameNameOtherType.id, { type: "freestyle", host: null, lastActiveAt: null, idSuffix: null }],
  ]))
})

test("local sandboxes whose hosts differ only by case or spacing still get an ID suffix", () => {
  const left = computer("sandbox-left-0001", { name: "Local sandbox", kind: "local_sandbox", provider: "microsandbox", host: "Studio Mac" })
  const right = computer("sandbox-right-0002", { name: "Local sandbox", kind: "local_sandbox", provider: "microsandbox", host: " studio mac " })
  const details = pickerComputerDifferentiators([left, right])
  assert.equal(details.get(left.id)?.idSuffix, "0001")
  assert.equal(details.get(right.id)?.idSuffix, "0002")
})

test("this computer comes before another computer with the same activity", () => {
  const at = new Date(now).toISOString()
  const sandbox = computer("local-sandbox", { name: "Local sandbox", kind: "local_sandbox", provider: "microsandbox", host: "Studio Mac", lastActiveAt: at })
  const here = computer("this-computer", { name: "Studio Mac", kind: "this_computer", lastActiveAt: at })
  assert.deepEqual(groupPickerComputers([sandbox, here], now).recent.map(({ id }) => id), ["this-computer", "local-sandbox"])
  const used = { ...sandbox, lastInteractedAt: at }
  assert.deepEqual(groupPickerComputers([here, used], now).recent.map(({ id }) => id), ["local-sandbox", "this-computer"])
})
