import { z } from "zod";
import type { Client } from "../../../app/types";
import { unwrap } from "../../../app/lib/opencode";
import { isOpencodeV2Client, type OpencodeV2Client } from "../../../app/lib/opencode-v2-adapter";
import { t } from "../../../i18n";

const browserAttempt = z.object({ attemptID: z.string(), url: z.string(), mode: z.enum(["auto", "code"]) });
const attemptStatus = z.object({ status: z.string(), message: z.string().optional() });
const registrationUnavailable = z.object({
  kind: z.literal("integration_authorization"),
  message: z.string()
    .startsWith("Dynamic Client Registration rejected")
    .includes("Dynamic registration is not available for this client."),
});

export async function authenticateChatMcp(
  client: Client,
  name: string,
  directory: string,
  openBrowser: (url: string) => Promise<void>,
  signal: AbortSignal,
) {
  if (!isOpencodeV2Client(client)) return unwrap(await client.mcp.auth.authenticate({ name, directory }));

  const { integrationID, methodID } = await client.mcpOAuthMethod(name, signal);
  const { integration } = client;
  const result = await integration.connectOAuth({ integrationID, methodID }, { signal });
  if (result.response.status === 400 && registrationUnavailable.safeParse(result.error).success) {
    return { status: "needs_client_registration" as const, error: t("mcp.auth.configure_registered_client") };
  }
  const parsed = browserAttempt.safeParse(unwrap(result));
  if (!parsed.success) throw new Error(t("mcp.auth.failed_to_start_oauth"));
  const { attemptID, url, mode } = parsed.data;
  const attempt = { integrationID, attemptID };
  let completed = false;
  try {
    signal.throwIfAborted();
    if (mode !== "auto") throw new Error(t("mcp.auth.failed_to_start_oauth"));
    await openBrowser(url);
    for (;;) {
      signal.throwIfAborted();
      const status = attemptStatus.parse(unwrap(await integration.oauthStatus(attempt, { signal })));
      if (status.status === "complete") {
        completed = true;
        break;
      }
      if (status.status !== "pending") throw new Error(status.message || t("mcp.auth.oauth_failed"));
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  } finally {
    if (!completed) await integration.cancelOAuth(attempt).catch(() => undefined);
  }

  for (let retry = 0; ; retry++) {
    signal.throwIfAborted();
    const status = unwrap(await client.mcp.status({ directory }, { signal }))[name];
    if (status && status.status !== "needs_auth") return status;
    if (retry === 6) return status ?? { status: "needs_auth" as const };
    await new Promise(resolve => setTimeout(resolve, 250));
  }
}

export async function logoutV2Mcp(client: OpencodeV2Client, name: string) {
  const { integrationID } = await client.mcpOAuthMethod(name);
  const result = await client.integration.disconnect({ integrationID });
  if (result.error || result.response.status !== 204) throw new Error(t("mcp.logout_failed"));
}
