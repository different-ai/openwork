import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { isOpencodeV2Client } from "@/app/lib/opencode-v2-adapter";
import type { Client } from "@/app/types";
import { getReactQueryClient } from "./query-client";
import { t } from "@/i18n";

const connection = z.object({
  type: z.literal("credential"),
  id: z.string().min(1),
  method: z.enum(["key", "oauth"]),
  label: z.string(),
  status: z.object({ status: z.string() }).nullish(),
});
const integration = z.object({ id: z.string(), connections: z.array(z.unknown()) });
const environment = z.object({ type: z.literal("env"), name: z.string() });

export type ProviderAccount = { id: string; label: string; method: "key" | "oauth"; needsAuth: boolean };
type Access = { accounts: ProviderAccount[]; environment?: string };

export function providerAccounts(items: unknown[]) {
  const result = new Map<string, Access>();
  for (const item of items) {
    const parsed = integration.safeParse(item);
    if (!parsed.success) continue;
    const access: Access = { accounts: [] };
    for (const raw of parsed.data.connections) {
      const entry = connection.safeParse(raw);
      if (entry.success) {
        const { id, label, method, status } = entry.data;
        access.accounts.push({ id, label, method, needsAuth: status?.status === "needs_auth" });
      } else {
        access.environment ??= environment.safeParse(raw).data?.name;
      }
    }
    if (access.accounts.length || access.environment) result.set(parsed.data.id, access);
  }
  return result;
}

export function useProviderAccounts(client: Client | null, workspace: string | null, enabled: boolean) {
  const target = client && isOpencodeV2Client(client) ? client.forProviderWorkspace(workspace) : null;
  const query = useQuery({
    queryKey: ["provider-accounts", target?.baseUrl, workspace],
    enabled: enabled && !!target,
    retry: false,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      const response = await target?.integration.list({ signal });
      if (!response?.data) throw new Error("Couldn’t load saved accounts.");
      return providerAccounts(response.data);
    },
  });
  return target && enabled ? query.data : undefined;
}

export async function refreshDeviceAccounts() {
  const client = getReactQueryClient();
  await Promise.all(["local-provider-engine-states", "provider-accounts"].map(key => client.invalidateQueries({ queryKey: [key] })));
}

export function accountMethod(provider: string, account: ProviderAccount) {
  if (account.method === "key") return t("settings.ai.api_key");
  return provider === "openai" ? "ChatGPT" : t("settings.ai.account_sign_in");
}

export class ProviderAccessError extends Error {}

export function disconnectError(status: number) {
  if (status === 403) return t("settings.ai.disconnect_owner_only");
  if (status === 404) return t("settings.ai.disconnect_unavailable");
  if (status === 409) return t("settings.ai.disconnect_changed");
  if (status === 503 || status === 504) return t("settings.ai.disconnect_unreachable");
  return t("settings.ai.disconnect_unconfirmed");
}
