import { createContext, useContext } from "react";
import { readDenSettings, type DenClient } from "@/app/lib/den";
import { getVerifiedDenIdentity } from "@/react-app/kernel/den-auth-context";

export type WebSetupPage = "setup" | "apps" | "computer" | "models" | "desktop";
export type WebAccount = {
  client: DenClient;
  org: string;
  principal: string;
  scope: string;
};

export type WebSetupDetails = Awaited<ReturnType<DenClient["getChatSetup"]>>;
export const HostedAccountContext = createContext<WebAccount | null>(null);

export function currentWebAccount({ org, principal }: WebAccount) {
  const identity = getVerifiedDenIdentity();
  return readDenSettings().activeOrgId === org && identity?.organizationId === org && identity.principalId === principal;
}

export function monthlyPrice(cents: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: cents % 100 === 0 ? 0 : 2 }).format(cents / 100);
}

export type WebSetupActions = WebAccount & {
  open: (page: WebSetupPage) => void;
  sessionId: string | null;
  suggestSetup: boolean;
  hide: () => void;
};

export const WebSetupContext = createContext<WebSetupActions | null>(null);
export const useWebSetup = () => useContext(WebSetupContext);
