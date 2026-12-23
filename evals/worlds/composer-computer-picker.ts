import { randomUUID } from "node:crypto";
import { mkdir, realpath } from "node:fs/promises";
import { denFetch } from "@openwork/behaviors";
import { browserScript } from "@openwork/cdp";
import { defaultDaytonaExec, execInSandbox } from "@openwork/hosts";
import { queryDenDatabase, type Seed } from "@openwork/env";
import { sessionComputerStateSchema } from "@openwork/types/computer-picker";
import { COMPUTER_SHELL_RUNNER_CAPABILITY } from "@openwork/types/den/computers";
import { remoteDeviceResponseSchema, type RemoteDeviceRegisterableProvider } from "@openwork/types/den/remote-devices";
import { z } from "zod";
import { seededOrganizationId } from "./organization-capabilities.ts";
import { denForAppWeb, signedInAppWeb } from "./signed-in-app-web.ts";
import { configureProvider } from "./chat.ts";

export async function composerComputerPickerWorld(seed: Seed) {
  const { den, webPort } = await denForAppWeb(seed, {
    env: { DEN_DEPLOYMENT: "cloud" },
    org: { name: "Picker Proof", admin: { name: "Organization owner" }, members: { member: { name: "Workspace member" } } },
  });
  if (!den.database && den.placement?.kind !== "daytona") throw new Error("The computer picker proof requires a disposable Den database.");
  const orgId = await seededOrganizationId(seed, den.admin);
  if (!orgId) throw new Error("The world has no organization.");
  const member = den.members.member;
  if (!member) throw new Error("The workspace member was not seeded.");

  async function putDen(method: "POST" | "PUT", path: string, body: object, token = member.token) {
    const result = await denFetch(member, path, {
      method,
      headers: { authorization: `Bearer ${token}`, "x-openwork-org-id": orgId },
      body: JSON.stringify(body),
    });
    if (!result.response.ok) throw new Error(`${method} ${path}: HTTP ${result.response.status} ${result.text.slice(0, 400)}`);
    return result.body;
  }

  async function registerVm(label: string, provider: RemoteDeviceRegisterableProvider) {
    return remoteDeviceResponseSchema.parse(await putDen("POST", "/v1/remote-devices", {
      provider, label, platform: "linux", externalId: `composer-proof-${randomUUID()}`, shared: false,
    })).device;
  }

  async function registerDaytonaVm(label: string, minutesAgo: number, choice: "allow" | "off" = "allow") {
    const device = await registerVm(label, "daytona");
    await putDen("PUT", `/v1/computers/${device.id}/access`, choice === "allow"
      ? { choice, scope: "whole_vm", folders: ["/workspace"] }
      : { choice });
    const sql = "UPDATE remote_device SET last_seen_at = TIMESTAMPADD(MINUTE, ?, CAST(? AS DATETIME(3))) WHERE organization_id = ? AND id = ?";
    const values = [-minutesAgo, observedAtUtc, orgId, device.id];
    if (den.database) await queryDenDatabase(den.database.url, sql, values);
    else if (den.placement?.kind === "daytona") {
      const args = Buffer.from(JSON.stringify(values)).toString("base64");
      await execInSandbox(defaultDaytonaExec, den.placement.sandboxId, `cd /workspace && node --input-type=module - <<"JS"
import { createRequire } from "node:module"
import { denEvalEnvironment } from "./evals/packages/hosts/src/den-stack.ts"
const mysql = createRequire("/workspace/ee/packages/den-db/package.json")("mysql2/promise")
const url = new URL(denEvalEnvironment().DATABASE_URL)
if (!["127.0.0.1", "localhost"].includes(url.hostname) || url.pathname !== "/openwork_den") throw Error("Expected the isolated Den database")
const db = await mysql.createConnection(url.href)
try {
  const [result] = await db.execute(${JSON.stringify(sql)}, JSON.parse(Buffer.from("${args}", "base64")))
  if (result.affectedRows !== 1) throw Error("Missing fixture device")
} finally { await db.end() }
JS`, { timeoutMs: 30000, context: "set activity time on the disposable picker fixture" });
    }
    return device;
  }
  const observedAtUtc = new Date().toISOString().slice(0, 23).replace("T", " ");
  const build = await registerDaytonaVm("Build box", 30);
  const duplicate = await registerDaytonaVm("Build box", 30);
  const scratch = await registerDaytonaVm("Scratch VM", 10 * 24 * 60);
  const lab = await registerDaytonaVm("Lab VM", 60, "off");
  const unsupported = await registerVm("Archive VM", "other");

  const runnerId = `composer-proof-${randomUUID()}`;
  const computer = { label: "Studio Mac", platform: "darwin", appVersion: "1.6.0" };
  await putDen("PUT", "/v1/remote-devices/this-computer", { ...computer, installId: runnerId, arch: "arm64" });
  const runner = z.object({ token: z.string() }).parse(await putDen("POST", "/v1/session-runners/token", {
    runnerId, protocolVersion: 1, supportedExecutionTargets: ["desktop"], platform: computer.platform,
    appVersion: computer.appVersion, concurrency: 1, capabilities: [COMPUTER_SHELL_RUNNER_CAPABILITY],
  }));
  await putDen("PUT", "/v1/session-runners/inventory", { computer, workspaces: [] }, runner.token);

  const remote = den.placement?.kind === "daytona";
  const directory = remote ? `/tmp/chooser-${randomUUID()}` : seed.tmpPath("composer-computer-picker");
  if (!remote) await mkdir(directory, { recursive: true });
  const clientToken = randomUUID();
  const hostToken = randomUUID();
  const { app, workspace } = await signedInAppWeb(seed, {
    den, webPort, as: "member", workspacePath: remote ? directory : await realpath(directory), name: "composer-computer-picker", engine: "v2", headless: true,
    env: { OPENWORK_TOKEN: clientToken, OPENWORK_HOST_TOKEN: hostToken, VITE_OPENWORK_HOST_TOKEN: hostToken, OPENWORK_DISABLE_FREE_INFERENCE: "1" },
    mocks: { agent: seed.mock({ isolatedProcessEnv: true, agentWorkloads: [{
      promptMarker: "Release notes", latestUserTurn: true, finalReply: "Release notes ready.", steps: [],
    }] }) },
  });

  async function fixtureRequest(path: string, body?: object) {
    const headers = { authorization: `Bearer ${clientToken}`, ...(body ? { "x-openwork-host-token": hostToken, "content-type": "application/json" } : {}) };
    const result = await seed.evalIn(app, browserScript(async (origin, url, headers, body) => {
      if (location.origin !== origin || new URL(url).hostname !== "127.0.0.1") throw new Error("Unexpected picker fixture origin");
      const response = await fetch(url, { method: body ? "PUT" : "GET", headers, redirect: "error", signal: AbortSignal.timeout(30_000), body: body ?? undefined });
      return { status: response.status, payload: response.ok && !body ? await response.json() : null };
    }, [new URL(app.webUrl).origin, `${app.openworkUrl}${path}`, headers, body ? JSON.stringify(body) : null]), { awaitPromise: true, timeoutMs: 35_000 });
    const reply = z.object({ status: z.number(), payload: z.unknown() }).parse(result);
    if (reply.status < 200 || reply.status >= 300) throw new Error(`Fixture ${path}: HTTP ${reply.status}`);
    return reply;
  }
  await fixtureRequest("/den-session", { baseUrl: den.ref.apiUrl, token: member.token, orgId });
  await fixtureRequest("/computers/runner", { baseUrl: den.ref.apiUrl, token: runner.token });
  const agent = app.mocks.agent;
  if (!agent) throw new Error("Picker fixture inference endpoint unavailable");
  await configureProvider(seed, app, workspace.workspaceId, "picker", "local-test", {
    model: "picker/local-test", small_model: "picker/local-test", enabled_providers: ["picker"],
    provider: { picker: { npm: "@ai-sdk/openai-compatible", name: "Picker fixture",
      options: { baseURL: `${agent.url}/v1`, apiKey: "offline" },
      models: { "local-test": { name: "Offline test model", tool_call: true } },
    } },
  }, "v2");
  const chat = await seed.session(app, { title: "Release notes" });

  return {
    app, chat, build, duplicate, scratch, lab, unsupported,
    async computerState() {
      const path = `/workspace/${encodeURIComponent(workspace.workspaceId)}/computers?sessionId=${encodeURIComponent(chat.sessionId)}`;
      const response = await fixtureRequest(path);
      const state = sessionComputerStateSchema.parse(response.payload);
      return { httpStatus: response.status, ...state };
    },
  };
}
