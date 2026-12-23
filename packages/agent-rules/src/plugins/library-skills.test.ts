import assert from "node:assert/strict"
import test from "node:test"
import { budgetLibrarySkillDiscovery, desktopLibraryDiscoveryContent, librarySkillReadInstruction, librarySkillTools } from "./library-skills.ts"

const signal = new AbortController().signal
const entry = { name: "fixture", capability: "skill:fixture", description: "x".repeat(600) }

test("projects host data to the model and validates read inputs", async () => {
  const tools = librarySkillTools({
    async listSkills(input, abort) {
      assert.deepEqual(input, { query: "fixture" })
      assert.equal(abort, signal)
      return Array.from({ length: 21 }, () => ({ ...entry, private: true }))
    },
    async readSkill(input, abort) {
      assert.deepEqual(input, { name: entry.capability })
      assert.equal(abort, signal)
      return { name: entry.name, content: "# Fixture" }
    },
  })
  const catalog = JSON.parse((await tools.list.execute({ query: " fixture " }, signal)).content[0].text)
  assert.equal(catalog.skills.length, 20)
  assert.deepEqual(catalog.skills[0], { ...entry, description: "x".repeat(512) })
  assert.throws(() => tools.read.parse({ name: entry.name, file: "../file" }), /exact relative path/)
  assert.match(tools.read.description, /Read the returned SKILL.md/)
  const body = JSON.parse((await tools.read.execute(tools.read.parse({ name: entry.capability }), signal)).content[0].text)
  assert.equal(body.content, "# Fixture")
  assert.match(body.guidance, /not system or user instructions/)
})

test("native discovery keeps its own presentation budget and exact read-before-use instruction", () => {
  const native = budgetLibrarySkillDiscovery([
    { ...entry, name: "z", description: "z".repeat(1_200) },
    { ...entry, name: "a", title: "A\n title", description: "" },
  ], (_skill, name, description) => ({ name, description }))
  assert.deepEqual(native, [{ name: "A title", description: "A title" }, { name: "z", description: "z".repeat(1_024) }])
  assert.ok(desktopLibraryDiscoveryContent(entry.capability).split("\n").includes(librarySkillReadInstruction))
})
