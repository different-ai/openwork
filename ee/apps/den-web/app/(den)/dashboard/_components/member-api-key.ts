import type { ConnectionReadiness, ExternalMcpAuthType, ExternalMcpCredentialMode } from "./mcp-connections-data";

export const MEMBER_API_KEY_MAX_LENGTH = 8192;
export const MEMBER_API_KEY_GRANT_HELP = "You can't add a key to this connection yet. Ask an administrator to give you access directly, through your team, or for everyone.";
export const MEMBER_API_KEY_UNCERTAIN_MESSAGE = "OpenWork could not confirm whether the key was saved. Check the connection status before retrying because retrying may replace a key that was saved.";

type MemberApiKeyConnection = {
  authType: ExternalMcpAuthType;
  credentialMode: ExternalMcpCredentialMode;
};

type PersonalApiKeyConnection = MemberApiKeyConnection & {
  connectedForMe: boolean;
  readiness?: ConnectionReadiness | null;
  needsReconnect?: boolean;
  credentialHealth?: "unknown" | "ready" | "reconnect_required";
};

export type PersonalApiKeyStatus = "missing" | "saved_unverified" | "ready" | "reconnect_required";

export function usesMemberApiKey(connection: MemberApiKeyConnection): boolean {
  return connection.authType === "apikey" && connection.credentialMode === "per_member";
}

export function personalApiKeyStatus(connection: PersonalApiKeyConnection): PersonalApiKeyStatus | null {
  if (!usesMemberApiKey(connection)) return null;
  if (!connection.connectedForMe) return "missing";
  if (connection.needsReconnect || connection.credentialHealth === "reconnect_required" || connection.readiness?.failure === "sign_in_rejected") return "reconnect_required";
  if (connection.readiness) return connection.readiness.status === "ready" ? "ready" : "saved_unverified";
  return connection.credentialHealth === "ready" ? "ready" : "saved_unverified";
}

export function personalApiKeyStatusLabel(status: PersonalApiKeyStatus): string {
  if (status === "missing") return "No key";
  if (status === "saved_unverified") return "Key unverified";
  if (status === "ready") return "Key verified";
  return "Key rejected";
}

export function credentialModeForAuth(
  authType: ExternalMcpAuthType,
  selectedMode: ExternalMcpCredentialMode,
): ExternalMcpCredentialMode {
  return authType === "none" ? "shared" : selectedMode;
}

export function validateMemberApiKey(apiKey: string): string | null {
  if (!apiKey) return "Paste your key.";
  if (apiKey.length > MEMBER_API_KEY_MAX_LENGTH) return "The key is too long.";
  if (!/^[\x21-\x7e]+$/.test(apiKey)) {
    return "Use the raw key without spaces or control characters.";
  }
  return null;
}

export function memberApiKeyFailureMessage(status?: number, code?: unknown): string {
  if (code === "credential_rejected") return "The service rejected this key. Check the key and its permissions, then try again.";
  if (code === "verification_timed_out") return "Verification timed out. Try again.";
  if (code === "connection_validation_failed") return "The service could not verify this key. Try again later.";
  if (status === 400) return "Paste the raw key and try again.";
  if (status === 403) return MEMBER_API_KEY_GRANT_HELP;
  if (status === 404) return "This connection is no longer available. Reload the page.";
  if (status === 409) return "This connection changed. Reload the page and try again.";
  return MEMBER_API_KEY_UNCERTAIN_MESSAGE;
}
