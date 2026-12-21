import { expect, test } from "bun:test";
import { desktopAgentHost, sha256Digest } from "../src/agent-host.js";

test("Desktop host resolves current Library capabilities and verifies content", async () => {
  const content = "# Fixture";
  const url = "skill://fixture/SKILL.md";
  const skill = { name: "fixture", capability: "skill:fixture", description: "Filtered fixture", url, digest: sha256Digest(content) };
  const calls: unknown[] = [];
  let served = content;
  const fetcher: typeof fetch = async (_url, options) => {
    const request = JSON.parse(String(options?.body));
    calls.push(request);
    return Response.json(request.name === "openwork_skills" ? { skills: [skill] } : { contents: { [url]: served } });
  };
  const host = desktopAgentHost({ url: "http://localhost:1234/bridge", token: "fixture-token", fetcher });
  expect(Object.keys(host).sort()).toEqual(["listSkills", "readSkill"]);
  const signal = new AbortController().signal;
  expect(await host.listSkills({ query: "FILTERED" }, signal)).toEqual([skill]);
  expect(await host.readSkill({ name: skill.capability }, signal)).toEqual({ name: skill.name, content });
  expect(calls).toEqual([
    { name: "openwork_skills", input: {} },
    { name: "openwork_skills", input: {} },
    { name: "openwork_skill_read", input: { urls: [url], use: true } },
  ]);
  served = "tampered";
  expect(await host.readSkill({ name: skill.name }, signal)).toBeNull();
});
