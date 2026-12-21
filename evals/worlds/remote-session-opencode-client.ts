import { mkdir, realpath } from "node:fs/promises";
import type { Seed } from "@openwork/env";
import { createRemoteRunnerController } from "../../packages/opencode-plugin/src/remote-runner.ts";
import { createNativeHost } from "../../packages/opencode-plugin/src/test-native.ts";
import { enableOrganizationCapabilities, seededOrganizationId } from "./organization-capabilities.ts";

/**
 * A member's OpenCode client on another computer, with no browser. Den is
 * real: its runner routes, work signal and feature switch. The client runs
 * the plugin's real remote runner (packages/opencode-plugin/src/remote-runner.ts)
 * with its real timing; only the OpenCode host under it is a fixture. Work for
 * the member is queued the way their agent queues it, through Den's MCP
 * gateway, as a task for the member's desktop.
 *
 * Den gives a task only to a computer whose owner has allowed tasks from
 * other devices, which an OpenCode client cannot report. So this world proves
 * how fast the client hears that work was queued for its owner, not that it
 * takes a task.
 */

const CLIENT = "Build box";
const DESKTOP = "Studio Mac";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function field(value: unknown, key: string): unknown {
  return isRecord(value) ? value[key] : undefined;
}

type WorkCheck = { startedAt: number; endedAt: number | null; held: boolean };

export async function remoteSessionOpenCodeClient(seed: Seed) {
  const den = await seed.den({ web: false, env: { DEN_DEPLOYMENT: "self_hosted" }, org: { name: "Release team", admin: { name: "Release Owner" } } });
  const organizationId = await seededOrganizationId(seed, den.admin);
  if (!organizationId) throw new Error("Could not resolve the seeded organization.");
  const disabled = await seed.api(den.admin, `/v1/admin/organizations/${organizationId}/capabilities`, {
    method: "PUT",
    body: JSON.stringify({ capabilities: { remoteSessionLiveSync: false } }),
  });
  if (!disabled.response.ok) throw new Error(`Opting out of live sync failed: HTTP ${disabled.response.status} ${disabled.text.slice(0, 300)}`);
  const apiUrl = den.ref.apiUrl;

  const tmp = seed.tmpPath("remote-session-opencode-client");
  await mkdir(tmp, { recursive: true });
  const host = createNativeHost(await realpath(tmp));
  host.credential = {
    type: "oauth", methodID: "code", access: den.admin.token, refresh: den.admin.token, expires: Date.now() + 6 * 60 * 60_000,
    metadata: { apiBaseUrl: apiUrl, orgId: organizationId },
  };

  // Every time the client asks Den for work: when it asked, when Den answered, and whether Den held the call.
  const checks: WorkCheck[] = [];
  const controller = createRemoteRunnerController({
    ctx: host.ctx, apiBaseUrl: apiUrl, label: CLIENT,
    fetch: async (url, init) => {
      if (new URL(String(url)).pathname !== "/v1/session-runners/work") return fetch(url, init);
      const check: WorkCheck = { startedAt: Date.now(), endedAt: null, held: false };
      checks.push(check);
      try {
        const response = await fetch(url, init);
        check.held = response.headers.get("x-openwork-work-wait") === "1";
        return response;
      } finally {
        check.endedAt = Date.now();
      }
    },
    acquireOwnership: async () => ({ release: async () => {} }),
  });
  controller.start();

  try {
    // The member's desktop, which takes the tasks queued below. Its owner allows tasks from other devices.
    const minted = await seed.api(den.admin, "/v1/session-runners/token", {
      method: "POST",
      headers: { "x-openwork-org-id": organizationId },
      body: JSON.stringify({
        runnerId: "studio-mac-runner", protocolVersion: 1, supportedExecutionTargets: ["desktop"], appVersion: "0.0.0-proof", platform: "darwin", concurrency: 1,
        capabilities: ["remote_session_v1", "remote_session_control_v1", "remote_session_recovery_v1", "remote_session_answer_v1", "remote_session_access_v1", "remote_session_choice_v1"],
      }),
    });
    const desktopToken = field(minted.body, "token");
    if (typeof desktopToken !== "string") throw new Error(`Desktop registration failed: HTTP ${minted.response.status} ${minted.text.slice(0, 300)}`);
    const desktop = async (path: string, body: unknown) => {
      const response = await fetch(`${apiUrl}${path}`, {
        method: "PUT", headers: { authorization: `Bearer ${desktopToken}`, "content-type": "application/json" }, body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error(`Desktop ${path} failed: HTTP ${response.status}`);
    };
    await desktop("/v1/session-runners/sessions", { access: "created", chosen: true, sessions: [] });
    await desktop("/v1/session-runners/inventory", {
      computer: { label: DESKTOP, platform: "darwin", appVersion: "0.0.0-proof" },
      workspaces: [{ workspaceId: "release-workspace", name: "Release", active: true, engine: "v2", defaultModel: null, models: [] }],
    });

    const issued = await seed.api(den.admin, "/v1/mcp/token", { method: "POST", headers: { "x-openwork-org-id": organizationId }, body: JSON.stringify({ scopes: ["mcp:read", "mcp:write"] }) });
    const mcpToken = field(issued.body, "token");
    if (typeof mcpToken !== "string") throw new Error(`MCP token failed: HTTP ${issued.response.status} ${issued.text.slice(0, 300)}`);
    const capability = async (name: string, body: Record<string, unknown>) => {
      const response = await fetch(`${apiUrl}/mcp/agent`, {
        method: "POST",
        headers: { authorization: `Bearer ${mcpToken}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "execute_capability", arguments: { name, body } } }),
      });
      const raw = await response.text();
      const line = raw.split("\n").find((entry) => entry.startsWith("data:"));
      const frame: unknown = JSON.parse(line ? line.slice(5) : raw);
      const content = field(field(frame, "result"), "structuredContent");
      if (!isRecord(content)) throw new Error(`${name} failed: ${raw.slice(0, 400)}`);
      return content;
    };
    const computers = async () => {
      const targets = await capability("remote-session:targets", {});
      return Array.isArray(targets.computers) ? targets.computers.filter(isRecord) : [];
    };
    const deadline = Date.now() + 60_000;
    let desktopId: string | null = null;
    for (;;) {
      const listed = await computers();
      const studio = listed.find((entry) => entry.label === DESKTOP);
      const client = listed.find((entry) => entry.label === CLIENT && entry.online === true);
      if (client && studio && typeof studio.computerId === "string") { desktopId = studio.computerId; break; }
      if (Date.now() > deadline) throw new Error(`The member's computers did not connect: ${JSON.stringify(listed).slice(0, 400)}`);
      await new Promise((resolve) => setTimeout(resolve, 250));
    }

    return {
      den, organizationId, client: CLIENT, desktop: DESKTOP,
      /** The client's work checks so far. */
      workChecks: () => checks.map((check) => ({ ...check })),
      /** Whether Den still lists the client as connected. */
      async clientOnline() {
        return (await computers()).some((entry) => entry.label === CLIENT && entry.online === true);
      },
      /** A platform admin turns live sync on for the organization in /admin. */
      async turnOnLiveSync() {
        await enableOrganizationCapabilities(seed, den.admin, { remoteSessionLiveSync: true }, organizationId);
      },
      /**
       * The member's agent queues a task for their desktop, at a moment of its
       * own choosing. Returns how long
       * after it was sent Den answered the first of the client's work checks
       * that could know about it: one Den was holding open, or the next one
       * the client started.
       */
      async queueWorkAtAnyMoment(): Promise<number> {
        // Work is queued at any moment, not in step with the client's checks.
        await new Promise((resolve) => setTimeout(resolve, 500 + Math.floor(Math.random() * 2_500)));
        const sentAt = Date.now();
        const created = await capability("remote-session:create", { target: "registered", computerId: desktopId, title: "Draft the release notes", prompt: "Draft the release notes." });
        if (typeof created.commandId !== "string") throw new Error(`remote-session:create failed: ${JSON.stringify(created).slice(0, 400)}`);
        const waitUntil = Date.now() + 15_000;
        for (;;) {
          const heard = checks
            .filter((check) => check.endedAt !== null && (check.startedAt >= sentAt || (check.held && check.endedAt >= sentAt)))
            .map((check) => (check.endedAt ?? 0) - sentAt)
            .sort((left, right) => left - right)[0];
          if (heard !== undefined) return heard;
          if (Date.now() > waitUntil) throw new Error("The client never heard about the queued task");
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
      },
      async [Symbol.asyncDispose]() { await controller.close(); },
    };
  } catch (error) {
    await controller.close();
    throw error;
  }
}
