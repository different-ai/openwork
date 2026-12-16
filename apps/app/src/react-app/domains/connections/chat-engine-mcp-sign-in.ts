import { unwrap } from "../../../app/lib/opencode";
import type { OpencodeV2Client } from "../../../app/lib/opencode-v2-adapter";
import type { McpStatus } from "../../../app/types";
import { resolveMcpStatusByIdentity } from "./mcp-status-synchronization";

export type ChatEngineMcpSignIn = {
  status: McpStatus["status"] | "unsupported";
  error?: string;
  signedIn: boolean;
};

type SignInClient = Pick<OpencodeV2Client, "listMcpServers" | "integration" | "mcp">;

const POLL_MS = 500;
const AUTHORIZATION_POLLS = 1_200;
const CONNECT_POLLS = 40;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(signal.reason);
    }, { once: true });
  });
}

function oauthMethodID(integration: unknown): string | undefined {
  if (!isRecord(integration) || !Array.isArray(integration.methods)) return undefined;
  const method = integration.methods.find((entry) => isRecord(entry) && entry.type === "oauth" && typeof entry.id === "string");
  return isRecord(method) && typeof method.id === "string" ? method.id : undefined;
}

export async function signInThroughChatEngine(input: {
  client: SignInClient;
  identities: Array<string | null | undefined>;
  openUrl: (url: string) => void | Promise<void>;
  signal: AbortSignal;
}): Promise<ChatEngineMcpSignIn> {
  const { client, signal } = input;
  const servers = unwrap(await client.listMcpServers({ signal }));
  const server = resolveMcpStatusByIdentity(Object.fromEntries(servers.map((entry) => [entry.name, entry])), input.identities);
  if (!server) throw new Error(`MCP server not found: ${input.identities.find(Boolean) ?? ""}`);
  const integrationID = server.integrationID;
  if (!integrationID) return { status: "unsupported", signedIn: false };
  const methodID = oauthMethodID(unwrap(await client.integration.list({ signal })).find((entry) => isRecord(entry) && entry.id === integrationID));
  if (!methodID) return { status: "unsupported", signedIn: false };

  const attempt = unwrap(await client.integration.connectOAuth({ integrationID, methodID }, { signal }));
  if (!isRecord(attempt) || typeof attempt.attemptID !== "string" || typeof attempt.url !== "string") {
    throw new Error("OpenCode returned an invalid sign-in attempt.");
  }
  const ref = { integrationID, attemptID: attempt.attemptID };
  let settled = false;
  try {
    if (attempt.mode !== "auto") return { status: "unsupported", signedIn: false };
    await input.openUrl(attempt.url);
    for (let poll = 0; poll < AUTHORIZATION_POLLS && !settled; poll += 1) {
      const entry = unwrap(await client.integration.oauthStatus(ref, { signal }));
      const status = isRecord(entry) ? entry.status : undefined;
      if (status === "failed") {
        settled = true;
        return { status: "failed", ...(isRecord(entry) && typeof entry.message === "string" ? { error: entry.message } : {}), signedIn: false };
      }
      if (status === "expired") {
        settled = true;
        return { status: "needs_auth", signedIn: false };
      }
      if (status === "complete") settled = true;
      else await wait(POLL_MS, signal);
    }
    if (!settled) return { status: "needs_auth", signedIn: false };
  } finally {
    if (!settled) void client.integration.cancelOAuth(ref).catch(() => undefined);
  }

  let current: McpStatus | undefined;
  for (let poll = 0; poll < CONNECT_POLLS; poll += 1) {
    if (poll > 0) await wait(POLL_MS, signal);
    current = resolveMcpStatusByIdentity(unwrap(await client.mcp.status()), [server.name]);
    if (current?.status === "connected") return { status: "connected", signedIn: true };
  }
  return {
    status: current?.status ?? "needs_auth",
    ...(current && "error" in current ? { error: current.error } : {}),
    signedIn: true,
  };
}
