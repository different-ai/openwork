import assert from "node:assert/strict"
import { test } from "node:test"
import { memberPage } from "./member-page"

test("Members bounds cached renders, searches every page and clamps after removal", () => {
  const rows = Array.from({ length: 1000 }, (_, i) => ({ user: { name: "Person " + i, email: i + "@example.test" } }))
  const first = memberPage(rows, "", 0)
  assert.equal(first.rows.length, 50)
  assert.equal(first.pages, 20)
  const directory = Array.from({ length: first.pages }, (_, page) => memberPage(rows, "", page).rows).flat()
  assert.equal(directory.length, 1000)
  assert.deepEqual(directory, rows)
  assert.equal(memberPage(rows, "999@", 0).rows[0], rows[999])
  assert.equal(memberPage(rows, "", 19).rows.at(-1), rows[999])
  assert.equal(memberPage(rows.slice(0, 950), "", 19).page, 18)
  assert.deepEqual(memberPage(rows, "missing", 0).rows, [])
})

test("small directories keep order, name search resets to a valid page and uses the original member objects", () => {
  const rows = [{ user: { name: null, email: "one@example.test" } }, { user: { name: "Zoë", email: "two@example.test" } }]
  assert.deepEqual(memberPage(rows, "", 0), { rows, page: 0, pages: 1 })
  assert.equal(memberPage(rows, " ZOË ", 4).rows[0], rows[1])
  assert.equal(memberPage(rows, "null", 0).rows.length, 0)
})
