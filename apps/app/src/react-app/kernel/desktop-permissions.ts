import { attachmentDecisionPath, attachmentPassed, createExtensionPolicy, type ExtensionPolicy } from "@openwork/types/extension-points";
import { extensionResult, extensionTool, extensionViews, revision } from "@openwork/types/extension-manifest";
import { z } from "zod";
import { createContext, useContext, useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { createDenClient } from "@/app/lib/den";
import { readGatewayUsageScope, subscribeGatewayUsageScope } from "@/app/lib/gateway-usage-scope";

const operations = ["attachments.pick", "attachments.paste", "attachments.drop", "dictation.start"] as const;
type Operation = typeof operations[number];
type Surface = "session" | "text";
export type DesktopPermission = ExtensionPolicy<{ surface: Surface; operation: Operation }>;
type Check = (surface: Surface, operation: Operation) => boolean;
const unrestricted: Check = () => true;
export const DesktopPermissions = createContext<Check>(unrestricted);

export async function resolveDesktopPermissions(rules: readonly DesktopPermission[]): Promise<Check> {
  if (!rules.length) return unrestricted;
  const policy = createExtensionPolicy<{ surface: Surface; operation: Operation }>(
    { id: "desktop.permission", version: 1, kind: "policy" }, rules,
  );
  const surfaces = ["session", "text"] as const;
  const passed = new Set<string>();
  await Promise.all(surfaces.flatMap(surface => operations.map(async operation => {
    if (await policy.decide({ surface, operation }) === "pass") passed.add(`${surface}:${operation}`);
  })));
  return (surface, operation) => passed.has(`${surface}:${operation}`);
}

function useRuntime() {
  const account = useSyncExternalStore(subscribeGatewayUsageScope, readGatewayUsageScope, readGatewayUsageScope);
  const { organizationId, token, baseUrl, apiBaseUrl, generation } = account;
  const signedIn = Boolean(organizationId && token);
  const feature = useQuery({
    queryKey: ["den", "extension-runtime", organizationId, generation],
    enabled: signedIn, gcTime: 0, staleTime: 30_000, refetchInterval: 60_000, retry: false,
    async queryFn({ signal }) {
      if (!organizationId || !token) return false;
      const org = await createDenClient({ baseUrl, apiBaseUrl, token })
        .readOrganization({ organizationId, representation: "settings", signal });
      if (readGatewayUsageScope() !== account) throw new Error("Organization changed");
      return org.features.extensionRuntime === true;
    },
  });
  return { account, signedIn, enabled: feature.isSuccess ? feature.data : undefined };
}

const contributions = z.strictObject({ organizationId: z.string(), revision, views: extensionViews, tools: z.array(extensionTool) });
const confirmed = z.strictObject({ revision, value: z.boolean() });

function useContributions() {
  const { account, enabled } = useRuntime();
  const { organizationId, token, baseUrl, apiBaseUrl, generation } = account;
  const result = useQuery({
    queryKey: ["den", "extension-views", organizationId, generation],
    enabled: enabled === true, gcTime: 0, retry: false, refetchInterval: 3000, networkMode: "always",
    async queryFn({ signal }) {
      if (!organizationId || !token) return null;
      const client = createDenClient({ baseUrl, apiBaseUrl, token });
      const res = await client.requestOrganization(organizationId, "/v1/org/extensions", { signal }, 2500);
      if (!res.ok) return null;
      const value = await res.json();
      return value?.organizationId === organizationId && readGatewayUsageScope() === account
        ? contributions.parse(value) : null;
    },
  });
  if (!enabled || !result.isSuccess || result.isPlaceholderData || !result.data || !organizationId || !token) return null;
  const current = result.data;
  const key = `${generation}:${current.revision}`;
  async function post(operation: string, body: object, signal?: AbortSignal) {
    if (!organizationId || !token || readGatewayUsageScope() !== account) throw new Error("Organization changed");
    const client = createDenClient({ baseUrl, apiBaseUrl, token });
    const res = await client.requestOrganization(organizationId, `/v1/org/extensions/${operation}`, {
      method: "POST", signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, revision: current.revision }),
    }, operation === "switch" ? 6000 : 92000);
    if (!res.ok || readGatewayUsageScope() !== account) throw new Error("Unavailable");
    const data = await res.json();
    if (data?.revision !== current.revision || readGatewayUsageScope() !== account) throw new Error("Installation changed");
    return data;
  }
  return {
    ...current, key,
    async toggle(toggle: string, value?: boolean, signal?: AbortSignal) {
      return confirmed.parse(await post("switch", { toggle, value }, signal)).value;
    },
    async run(tool: string, prompt: string, wavBase64?: string, signal?: AbortSignal) {
      return extensionResult.parse(await post("run", { tool, prompt, wavBase64 }, signal)).output;
    },
  };
}

export type ExtensionRuntime = NonNullable<ReturnType<typeof useContributions>>;

export function useExtensionViews() {
  return useContributions()?.views;
}

function useAttachmentAdmission() {
  const { account, signedIn, enabled } = useRuntime();
  const { organizationId, token, baseUrl, apiBaseUrl, generation } = account;
  const result = useQuery({
    queryKey: ["den", "attachment-admission", organizationId, generation],
    enabled: signedIn && enabled !== false,
    gcTime: 0, retry: false, networkMode: "always",
    refetchInterval: 1500, refetchIntervalInBackground: true, refetchOnWindowFocus: "always",
    async queryFn({ signal }) {
      if (!organizationId || !token) return false;
      const client = createDenClient({ baseUrl, apiBaseUrl, token });
      const response = await client.requestOrganization(organizationId, attachmentDecisionPath, { signal }, 1800);
      return response.status === 200 && attachmentPassed(await response.json(), organizationId)
        && !signal.aborted && readGatewayUsageScope() === account;
    },
  });
  return (!organizationId && !token) || enabled === false || (result.isSuccess && result.data === true && !result.isPlaceholderData);
}

export function useComposerPermissions(surface: Surface) {
  const pass = useContext(DesktopPermissions);
  const attachments = useAttachmentAdmission();
  const runtime = useContributions();
  return {
    runtime,
    views: runtime?.views,
    attachments,
    pick: attachments && pass(surface, "attachments.pick"),
    paste: attachments && pass(surface, "attachments.paste"),
    drop: attachments && pass(surface, "attachments.drop"),
    dictate: pass(surface, "dictation.start"),
  };
}
