export const MCP_AUTHORIZATION_WINDOW_CLOSED_MESSAGE =
  "The sign-in tab closed before OpenWork confirmed the connection. Review the provider error, then try again.";

export const MCP_AUTHORIZATION_TIMEOUT_MESSAGE =
  "OpenWork could not confirm the connection. Review the provider error in this tab, then try again.";

export const MCP_AUTHORIZATION_UNCONFIRMED_CONNECTED_MESSAGE =
  "The provider responded, but OpenWork could not confirm this account connection. Review the provider configuration, then try again.";

export type McpAuthorizationPollOutcome = "connected" | "window_closed" | "timeout" | "pending";

export function hasFreshMcpAuthorization(
  connection: { connectedAt: string | null } | null | undefined,
  previousConnectedAt: string | null,
): boolean {
  const connectedAt = connection?.connectedAt;
  return Boolean(connectedAt && (!previousConnectedAt || connectedAt > previousConnectedAt));
}

export function resolveMcpAuthorizationPollOutcome(input: {
  connected: boolean;
  authorizationWindowClosed: boolean;
  elapsedMs: number;
  timeoutMs: number;
}): McpAuthorizationPollOutcome {
  if (input.connected) return "connected";
  if (input.authorizationWindowClosed) return "window_closed";
  if (input.elapsedMs >= input.timeoutMs) return "timeout";
  return "pending";
}

export async function pollMcpAuthorization(input: {
  authorizationWindow: Pick<Window, "closed"> | null;
  readConnected: () => Promise<boolean>;
  startedAt: number;
  timeoutMs: number;
  now?: () => number;
}): Promise<McpAuthorizationPollOutcome> {
  const authorizationWindowClosed = input.authorizationWindow?.closed ?? false;
  const connected = await input.readConnected();
  return resolveMcpAuthorizationPollOutcome({
    connected,
    authorizationWindowClosed,
    elapsedMs: (input.now ?? Date.now)() - input.startedAt,
    timeoutMs: input.timeoutMs,
  });
}
