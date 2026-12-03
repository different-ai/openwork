import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { z } from "zod";

import { DenApiError } from "../src/app/lib/den";
import { setMcpAppDocumentBackend, type McpAppDocumentBackend, type McpAppDocumentSize } from "../src/app/lib/mcp-app-document-store";

const ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined";
beforeAll(() => { if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" }); });
afterAll(async () => { if (ownsDom) await GlobalRegistrator.unregister(); });

const documents = new Map<string, string>();
const sizes = new Map<string, McpAppDocumentSize>();
let saves = 0;
const memory: McpAppDocumentBackend = {
  read: async (key) => documents.get(key) ?? null,
  save: async (html, size) => { saves++; documents.set(size.key, html); sizes.set(size.key, size); },
  sizes: async () => [...sizes.values()],
  remove: async (keys) => { for (const key of keys) { documents.delete(key); sizes.delete(key); } },
  clear: async () => { documents.clear(); sizes.clear(); },
};

beforeEach(async () => {
  setMcpAppDocumentBackend(memory);
  await memory.clear();
  saves = 0;
  const { forgetAgentDataWrites } = await import("../src/react-app/domains/agents/agent-saved-data");
  forgetAgentDataWrites();
  window.localStorage.clear();
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 10));
const thread = z.object({ turns: z.array(z.object({ message: z.string() })) });
const KEY = ["https://den.example.test", "personal-agents", "org_1", "mem_1", "standing-thread", "agent_1"];

test("a saved conversation reads back, and anything that no longer matches its shape is ignored", async () => {
  const { readAgentData, saveAgentData } = await import("../src/react-app/domains/agents/agent-saved-data");
  saveAgentData(KEY, { turns: [{ message: "Draft the weekly recap" }] }, { now: 1_000 });
  await settle();
  expect(await readAgentData(KEY, thread)).toEqual({ savedAt: 1_000, value: { turns: [{ message: "Draft the weekly recap" }] } });
  expect(await readAgentData(KEY, z.object({ items: z.array(z.string()) }))).toBeNull();
  expect(await readAgentData([...KEY.slice(0, 3), "mem_2", ...KEY.slice(4)], thread)).toBeNull();
});

test("the same answer is written once, and a reply in progress at most every interval", async () => {
  const { saveAgentData } = await import("../src/react-app/domains/agents/agent-saved-data");
  saveAgentData(KEY, { turns: [{ message: "a" }] }, { now: 1_000 });
  saveAgentData(KEY, { turns: [{ message: "a" }] }, { now: 2_000 });
  saveAgentData(KEY, { turns: [{ message: "ab" }] }, { now: 3_000, minIntervalMs: 10_000 });
  saveAgentData(KEY, { turns: [{ message: "abc" }] }, { now: 12_000, minIntervalMs: 10_000 });
  await settle();
  expect(saves).toBe(2);
});

test("signing in or out starts the write record over, so the next answer is saved again", async () => {
  const { saveAgentData } = await import("../src/react-app/domains/agents/agent-saved-data");
  const { denSettingsChangedEvent } = await import("../src/app/lib/den-session-events");
  saveAgentData(KEY, { turns: [] }, { now: 1_000 });
  await settle();
  await memory.clear();
  window.dispatchEvent(new CustomEvent(denSettingsChangedEvent, { detail: {} }));
  saveAgentData(KEY, { turns: [] }, { now: 2_000 });
  await settle();
  expect(documents.size).toBe(1);
});

test("only an unreachable cloud counts as offline; a refusal from Den does not", async () => {
  const { couldNotReachCloud } = await import("../src/react-app/domains/agents/agent-saved-data");
  expect(couldNotReachCloud(new TypeError("Failed to fetch"))).toBe(true);
  expect(couldNotReachCloud(new DenApiError(503, "unavailable", "Down"))).toBe(true);
  expect(couldNotReachCloud(new DenApiError(403, "forbidden", "No"))).toBe(false);
  expect(couldNotReachCloud(null)).toBe(false);
});

test("the last confirmed account is used offline only for the same server, organization and sign-in", async () => {
  const { rememberAgentScope, rememberedAgentScope } = await import("../src/react-app/domains/agents/agent-offline-scope");
  const scope = { denBaseUrl: "https://den.example.test", organizationId: "org_1", principal: "mem_1" };
  rememberAgentScope(scope, "token-a");
  expect(rememberedAgentScope({ denBaseUrl: scope.denBaseUrl, organizationId: "org_1", token: "token-a" })).toEqual(scope);
  expect(rememberedAgentScope({ denBaseUrl: scope.denBaseUrl, organizationId: "org_1", token: "token-b" })).toBeNull();
  expect(rememberedAgentScope({ denBaseUrl: scope.denBaseUrl, organizationId: "org_2", token: "token-a" })).toBeNull();
  expect(rememberedAgentScope({ denBaseUrl: "https://other.example.test", organizationId: "org_1", token: "token-a" })).toBeNull();
  expect(rememberedAgentScope({ denBaseUrl: scope.denBaseUrl, organizationId: "org_1", token: null })).toBeNull();
  expect(window.localStorage.getItem("openwork.agents.lastVerifiedScope.v1")).not.toContain("token-a");
});
