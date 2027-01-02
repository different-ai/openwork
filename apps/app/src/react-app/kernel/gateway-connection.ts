import type { GatewayUsableModel } from "@openwork/types/den/gateway";
import { gatewayMemberSignInMethod } from "@openwork/types/den/inference";

export type GatewayConnectProvider = {
  cloudProviderId: string;
  credentialSetId?: string;
  repair?: boolean;
  models?: GatewayUsableModel[];
  providerId: string;
  sourceProviderId?: string;
  name: string;
  authUrl: string | null;
};

export type GatewayConnectTarget = Pick<GatewayConnectProvider, "cloudProviderId" | "credentialSetId">;

export const gatewayConnectProviderKey = (provider: GatewayConnectTarget) =>
  provider.credentialSetId ? `${provider.cloudProviderId}:${provider.credentialSetId}` : provider.cloudProviderId;

export function gatewaySignInLabel(provider: Pick<GatewayConnectProvider, "sourceProviderId">) {
  switch (provider.sourceProviderId ? gatewayMemberSignInMethod(provider.sourceProviderId) : null) {
    case "google": return "Sign in with Google";
    case "microsoft": return "Sign in with Microsoft";
    case "aws_sso": return "Sign in with AWS";
    default: return "Sign in";
  }
}
