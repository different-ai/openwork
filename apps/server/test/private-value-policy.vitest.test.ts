import { afterAll, beforeAll, expect, test } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENT_PRIVATE_VALUES_CAPABILITY_HEADER } from "@openwork/types/den/agent-permissions";
import { managedDesktopPolicy } from "../src/managed-desktop-policy.js";
import { serve } from "../src/serve-node.js";
import type { ServerConfig } from "../src/types.js";

const ROUTE = "/managed-policy/private-values";
const VALUE_RULES = [
  { action: "private_value_fill", resource: "*", effect: "deny", source: "Everyone" },
  { action: "private_value_fill", resource: "*.example.com", effect: "allow", source: "Everyone" },
  { action: "private_value_command", resource: "security *", effect: "deny", source: "Everyone" },
  { action: "private_value_paste", resource: "*", effect: "deny", source: "Finance" },
];
const OTHER_RULES = [
  { action: "shell", resource: "rm *", effect: "deny", source: "Everyone" },
  { action: "webfetch", resource: "*.example.com", effect: "allow", source: "Everyone" },
];
const LAYERS = {
  version: 1, organization: "Acme",
  everyone: [{ id: "all-programs", secret: "*", place: "programs", dial: "member_chat", locked: true }],
  teams: [{ name: "Engineering", rules: [{ id: "deploy", secret: "DEPLOY_TOKEN", place: "site:example.com", dial: "ask_every_time" }] }],
};
const said: { privateValues: string | null; layers: string | null }[] = [];
const den: { features: { privateValues: boolean }; rules: unknown; status: number; member?: unknown; layers?: unknown } = { features: { privateValues: true }, rules: [...OTHER_RULES, ...VALUE_RULES], status: 200 };
const cleanup: (() => unknown)[] = [];
let temp = "";
let base = "";
let denUrl = "";
let config: ServerConfig;

beforeAll(async () => {
  temp = await mkdtemp(join(tmpdir(), "private-value-policy-"));
  const organization = await serve({ hostname: "127.0.0.1", port: 0, fetch: (request) => {
    const path = new URL(request.url).pathname;
    if (path === "/v1/org") return Response.json({ features: den.features });
    if (path !== "/v1/me/desktop-config") return new Response(null, { status: 404 });
    said.push({ privateValues: request.headers.get(AGENT_PRIVATE_VALUES_CAPABILITY_HEADER), layers: request.headers.get("X-OpenWork-Private-Value-Layers") });
    return den.status === 200 ? Response.json({ agentPermissions: { rules: den.rules }, browserUploadPermissions: den.member, privateValueLayers: den.layers }) : new Response(null, { status: den.status });
  } });
  cleanup.push(() => organization.stop());
  denUrl = `http://127.0.0.1:${organization.port}`;
  config = {
    host: "127.0.0.1", port: 0, token: "fixture-client", hostToken: "fixture-host", configPath: join(temp, "state", "server.json"),
    trustedDenOrigin: "http://127.0.0.1:1", approval: { mode: "auto", timeoutMs: 1000 }, corsOrigins: [],
    workspaces: [], authorizedRoots: [temp], readOnly: false, startedAt: Date.now(), tokenSource: "generated", hostTokenSource: "generated", logFormat: "json", logRequests: false,
  };
  const { startServer } = await import("../src/server.js");
  const server = await startServer(config, { deferManagedEngineStartup: true });
  cleanup.push(() => server.stop());
  base = `http://127.0.0.1:${server.port}`;
});
afterAll(async () => {
  for (const close of cleanup.reverse()) await Promise.resolve().then(close).catch(() => undefined);
  await rm(temp, { recursive: true, force: true });
});

async function read(headers: Record<string, string> = { authorization: `Bearer ${config.token}` }) {
  const response = await fetch(`${base}${ROUTE}`, { headers, signal: AbortSignal.timeout(15_000) });
  const json: unknown = await response.json().catch(() => null);
  return { status: response.status, json };
}

test("signed out, private values are off and the organization is never asked", async () => {
  expect((await read({})).status).toBe(401);
  expect(await read()).toEqual({ status: 200, json: { enabled: false, scope: null, rules: [], layers: null } });
  expect(said).toEqual([]);
});

test("advertises both capabilities and returns null layers with an older Den's private-value rules", async () => {
  await managedDesktopPolicy(config).setSession({ baseUrl: denUrl, orgId: "org_fixture", token: "fixture-den-token" });
  said.length = 0;
  expect(await read()).toEqual({ status: 200, json: { enabled: true, scope: null, rules: VALUE_RULES, layers: null } });
  expect(said.at(-1)).toEqual({ privateValues: "1", layers: "1" });
  den.rules = OTHER_RULES;
  expect(await read()).toEqual({ status: 200, json: { enabled: true, scope: null, rules: [], layers: null } });
});

test("passes the signed-in member's layered policy through and disables use if the next policy is malformed", async () => {
  const member = { enabled: true, organizationId: "org_fixture", memberId: "member_fixture" };
  Object.assign(den, { member, rules: VALUE_RULES, layers: LAYERS });
  try {
    await managedDesktopPolicy(config).setSession({ baseUrl: denUrl, orgId: member.organizationId, token: "fixture-den-token" });
    const scope = { baseUrl: denUrl, organizationId: member.organizationId, memberId: member.memberId };
    expect(await read()).toEqual({ status: 200, json: { enabled: true, scope, rules: VALUE_RULES, layers: LAYERS } });
    for (const malformed of [null, { ...LAYERS, version: 2 }, { ...LAYERS, everyone: [...LAYERS.everyone, { id: "partial" }] }, { ...LAYERS, unexpected: true }]) {
      den.layers = malformed;
      expect(await read()).toEqual({ status: 200, json: { enabled: false, scope: null, rules: [], layers: null } });
    }
    const empty = { ...LAYERS, everyone: [], teams: [] };
    den.layers = empty;
    expect(await read()).toEqual({ status: 200, json: { enabled: true, scope, rules: VALUE_RULES, layers: empty } });
  } finally { delete den.layers; delete den.member; }
});

test("with the rollout off, nothing is on and no rule is returned", async () => {
  den.rules = [...OTHER_RULES, ...VALUE_RULES];
  den.features.privateValues = false;
  try {
    expect(await read()).toEqual({ status: 200, json: { enabled: false, scope: null, rules: [], layers: null } });
  } finally { den.features.privateValues = true; }
});

test("rules that could not be read or understood are never an answer of on with no rules", async () => {
  for (const broken of [{ status: 500 }, { status: 403 }, { rules: "none" }, { rules: [{ action: "private_value_fill", resource: "*", effect: "sometimes", source: "Everyone" }] }]) {
    Object.assign(den, { status: 200, rules: VALUE_RULES }, broken);
    const answer = await read();
    expect(answer.status, JSON.stringify(broken)).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(answer.json)).not.toContain('"enabled":true');
  }
  Object.assign(den, { status: 200, rules: VALUE_RULES });
  expect(await read()).toEqual({ status: 200, json: { enabled: true, scope: null, rules: VALUE_RULES, layers: null } });
});

test("the member a kept choice belongs to is named only as the organization verified it for this sign-in", async () => {
  try {
    den.member = { enabled: true, organizationId: "org_fixture", memberId: "member_fixture" };
    expect(await read()).toEqual({ status: 200, json: { enabled: true, scope: { baseUrl: denUrl, organizationId: "org_fixture", memberId: "member_fixture" }, rules: VALUE_RULES, layers: null } });
    den.member = { enabled: true, organizationId: "org_other", memberId: "member_fixture" };
    expect(await read()).toEqual({ status: 200, json: { enabled: true, scope: null, rules: VALUE_RULES, layers: null } });
    den.features.privateValues = false;
    den.member = { enabled: true, organizationId: "org_fixture", memberId: "member_fixture" };
    expect(await read()).toEqual({ status: 200, json: { enabled: false, scope: null, rules: [], layers: null } });
  } finally { den.member = undefined; den.features.privateValues = true; }
});
