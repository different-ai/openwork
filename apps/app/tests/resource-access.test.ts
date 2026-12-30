import { expect, test } from "bun:test";
import {
  agentRules, combineTeams, externalRules, guestWrite, pathOf, permits, resourceRules, roleRules,
} from "@openwork/types/extension-workspace";

const folder = ["data", "projects", "launch", "documents"];
const file = pathOf({ parent: folder.slice(1, -1), collection: "documents", id: crypto.randomUUID() });

test("rules follow segment boundaries and default to no access, independently of order", () => {
  const rules = resourceRules.parse([
    { path: ["data"], access: "editor" },
    { path: folder, access: "none" },
    { path: file, access: ["read", "update"] },
  ]);
  for (const policy of [rules, rules.slice().reverse()]) {
    expect(permits(policy, folder, "create")).toBe(false);
    expect(permits(policy, [...folder, "another"], "read")).toBe(false);
    expect(permits(policy, [...file, "comments"], "update")).toBe(true);
    expect(permits(policy, file, "delete")).toBe(false);
    expect(permits(policy, ["data", "projects", "launch-2"], "create")).toBe(true);
    expect(permits(policy, ["agent"], "use")).toBe(false);
  }
  expect(permits(roleRules("limited"), file, "read")).toBe(false);
});

test("overlapping teams intersect at the same path and retain explicit exclusions", () => {
  const a = resourceRules.parse([{ path: folder, access: ["read", "update"] }]);
  const b = resourceRules.parse([{ path: folder, access: ["read", "create"] }, { path: file, access: "none" }]);
  for (const input of [[a, b], [b, a]]) {
    const rules = combineTeams(input);
    expect(permits(rules, folder, "read")).toBe(true);
    expect(permits(rules, folder, "create")).toBe(false);
    expect(permits(rules, folder, "update")).toBe(false);
    expect(permits(rules, file, "read")).toBe(false);
  }
});

test("guest rules cannot authorize host operations or malformed and ambiguous paths", () => {
  for (const path of [[], ["people"], ["conversation"], ["agent"], ["data", "a/b"], ["data", ".."], Array(17).fill("data")]) {
    expect(externalRules.safeParse([{ path, access: "viewer" }]).success).toBe(false);
  }
  const valid = { path: file, access: "viewer" };
  expect(externalRules.safeParse([valid]).success).toBe(true);
  expect(externalRules.safeParse([valid, { path: file, access: "none" }]).success).toBe(false);
  expect(externalRules.safeParse([{ path: file, access: ["delete"] }]).success).toBe(false);
  expect(externalRules.safeParse([{ path: file, access: "none" }]).success).toBe(false);
  expect(agentRules.safeParse([{ path: ["people"], access: "viewer" }]).success).toBe(true);
  const change = { op: "create", data: { title: "A draft" } };
  expect(guestWrite.safeParse({ ...change, path: ["data", "launch", "decisions"] }).success).toBe(true);
  expect(guestWrite.safeParse({ ...change, path: ["people", "directory"] }).success).toBe(false);
  expect(guestWrite.safeParse({ ...change, path: folder, workspaceId: crypto.randomUUID() }).success).toBe(false);
});
