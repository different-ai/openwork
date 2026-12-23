import { freshSession } from "@openwork/behaviors";
import { queryDenDatabase, type Seed } from "@openwork/env";
import { isRecord } from "./library.ts";

export const automationSettingsPath = "/v1/org/automation-settings";

/** A real Den with two independent, still-valid but stale owner sessions. */
export async function organizationAutomationReauthWorld(seed: Seed) {
  const den = await seed.den({
    web: true,
    org: { name: "Automation settings example", admin: { name: "Fixture owner", email: "fixture-owner@example.test" }, members: {} },
    // The settings only check that a runner is configured; this test never runs an Automation.
    env: { DEN_HEADLESS_RUNNER_URL: "http://127.0.0.1:9", DEN_HEADLESS_RUNNER_TOKEN: "automation-settings-fixture-only-token" },
  });
  const database = den.database?.url;
  if (!database || new URL(database).hostname !== "127.0.0.1" || !new URL(database).pathname.startsWith("/openwork_eval_")) {
    throw new Error("This proof needs an isolated local Den database to age the owner sessions.");
  }
  // Sign in without looking up either token before aging it, so no fresh copy is in Den's session cache.
  const desktopSession = await freshSession(den.admin);
  const cloudSession = await freshSession(den.admin);
  await queryDenDatabase(database, "UPDATE session SET created_at = DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 3 HOUR)");
  const options = { den, startPath: "/dashboard/org-settings", headless: true, viewport: { width: 1280, height: 1000 } };
  const desktop = await seed.web({ ...options, signedInAs: desktopSession });
  const cloud = await seed.web({ ...options, signedInAs: cloudSession });
  const desktopWrites = await watchSettingsWrites(desktop.client.webSocketDebuggerUrl);
  try {
    const cloudWrites = await watchSettingsWrites(cloud.client.webSocketDebuggerUrl);
    return {
      den, desktop, cloud, password: den.admin.password,
      writes: { desktop: desktopWrites.read, cloud: cloudWrites.read },
      async [Symbol.asyncDispose]() {
        desktopWrites.close();
        cloudWrites.close();
      },
    };
  } catch (error) {
    desktopWrites.close();
    throw error;
  }
}

/** Keep only the statuses and reauth codes of real browser settings PUTs, never credentials. */
async function watchSettingsWrites(debuggerUrl: string | undefined) {
  if (!debuggerUrl) throw new Error("The settings proof needs the browser's CDP endpoint.");
  const socket = new WebSocket(debuggerUrl);
  const pending = new Map<string, number | undefined>();
  const responses: { status: number; reason: string | null }[] = [];
  let nextId = 1;
  const reads = new Set<number>();
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Could not attach the settings network observer.")), 10_000);
      socket.addEventListener("open", () => socket.send(JSON.stringify({ id: 1, method: "Network.enable" })), { once: true });
      socket.addEventListener("error", () => { clearTimeout(timer); reject(new Error("The settings network observer disconnected.")); }, { once: true });
      socket.addEventListener("message", ({ data }) => {
        const message: unknown = JSON.parse(String(data));
        if (!isRecord(message)) return;
        if (message.id === 1) {
          clearTimeout(timer);
          if (message.error) reject(new Error("Could not enable browser network observation."));
          else resolve();
        }
        if (typeof message.id === "number" && reads.delete(message.id)) {
          const result = isRecord(message.result) ? message.result : null;
          let reason: string | null = null;
          if (typeof result?.body === "string") {
            try {
              const body: unknown = JSON.parse(result.base64Encoded ? Buffer.from(result.body, "base64").toString("utf8") : result.body);
              if (isRecord(body) && body.error === "reauth" && typeof body.reason === "string") reason = body.reason;
            } catch { /* An unrecognized response stays visible as a 403 with no reauth reason. */ }
          }
          responses.push({ status: 403, reason });
        }
        const params = message.params;
        if (!isRecord(params) || typeof params.requestId !== "string") return;
        const id = params.requestId;
        if (message.method === "Network.requestWillBeSent" && isRecord(params.request)
          && params.request.method === "PUT" && typeof params.request.url === "string"
          && new URL(params.request.url).pathname.endsWith(automationSettingsPath)) {
          pending.set(id, undefined);
        } else if (pending.has(id) && message.method === "Network.responseReceived"
          && isRecord(params.response) && typeof params.response.status === "number") {
          pending.set(id, params.response.status);
        } else if (pending.has(id) && message.method === "Network.loadingFinished") {
          const status = pending.get(id);
          pending.delete(id);
          if (status === 403) {
            const commandId = ++nextId;
            reads.add(commandId);
            socket.send(JSON.stringify({ id: commandId, method: "Network.getResponseBody", params: { requestId: id } }));
          } else if (status !== undefined) {
            responses.push({ status, reason: null });
          }
        }
      });
    });
    return { read: () => [...responses], close: () => socket.close() };
  } catch (error) {
    socket.close();
    throw error;
  }
}
