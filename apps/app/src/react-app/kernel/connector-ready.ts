import { connectionNeedsReconnect } from "@openwork/types/den/connection-state";
import type { DenExternalMcpConnection } from "@/app/lib/den";

type Connection = Pick<DenExternalMcpConnection, "credentialMode" | "connected" | "connectedForMe" | "needsReconnect" | "missingFeatures">
  & Partial<Pick<DenExternalMcpConnection, "authType" | "credentialHealth">>;

export function isOrgMcpConnectionReady(connection: Connection) {
  if (connection.credentialMode === "per_member" && connection.authType === "apikey") {
    return connection.connectedForMe && connection.credentialHealth !== "reconnect_required" && !connectionNeedsReconnect(connection);
  }
  return connection.credentialMode === "shared" ? connection.connected : connection.connectedForMe && !connectionNeedsReconnect(connection);
}
