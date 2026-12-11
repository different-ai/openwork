import assert from "node:assert/strict"
import { test } from "node:test"
import { githubSkillSource } from "../src/routes/org/plugin-system/github-skill-source.js"

const input = { repositoryFullName: "example-org/example.repo", branch: "main", path: "skills/demo/SKILL.md" }
const root = "https://github.com/example-org/example.repo"

test("GitHub skill source encodes the branch as one segment and the path segment by segment", () => {
  for (const [branch, path, suffix] of [
    ["main", "skills/demo/SKILL.md", "blob/main/skills/demo/SKILL.md"],
    ["docs/current", "skills/Brand café/SKILL.md", "blob/docs%2Fcurrent/skills/Brand%20caf%C3%A9/SKILL.md"],
    ["docs#now", "skills/what?#/SKILL.md", "blob/docs%23now/skills/what%3F%23/SKILL.md"],
    ["x%2Fy", "skills/100%/SKILL.md", "blob/x%252Fy/skills/100%25/SKILL.md"],
    ["révision", "指南/SKILL.md", "blob/r%C3%A9vision/%E6%8C%87%E5%8D%97/SKILL.md"],
    ["a".repeat(300), input.path, `blob/${"a".repeat(300)}/${input.path}`],
  ]) {
    assert.equal(githubSkillSource({ ...input, branch, path })?.webUrl, `${root}/${suffix}`)
  }
})

test("unusable locators fall back to the configured branch without a file path", () => {
  for (const path of [null, "", "../SKILL.md", "skills/./SKILL.md", "skills//SKILL.md", "/SKILL.md", "skills\\demo\\SKILL.md"]) {
    const source = githubSkillSource({ ...input, branch: "docs/current", path })
    assert.equal(source?.webUrl, `${root}/tree/docs%2Fcurrent`, JSON.stringify(path))
    assert.equal(source?.path, undefined, JSON.stringify(path))
  }
})

test("invalid repository names and refs cannot produce an address", () => {
  for (const repositoryFullName of ["example.test/repo", "example/org/repo", "example/..", "example/.", "-example/repo", "https://example.test/repo"]) {
    assert.equal(githubSkillSource({ ...input, repositoryFullName }), undefined, repositoryFullName)
  }
  for (const branch of ["..", "HEAD", "x?y", "a b", "-topic", "topic.lock", "/topic", "docs//current", "a@{b", "a\\b"]) {
    assert.equal(githubSkillSource({ ...input, branch }), undefined, branch)
  }
})
