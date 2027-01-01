import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import type { PersistentRoute } from "@openwork/agent-rules/plugins/persistent";
import { modelBehaviorCatalog, nativeGatewayEffort, sha256 } from "@openwork/types/extensions";
import { z } from "zod";
import constants from "../../../constants.json" with { type: "json" };
import type { CloudProviderDenSession } from "./cloud-provider-sync.js";
import { engineListsModel, UNSET_API_KEY, type OpencodeV2ProviderSpec } from "./managed-opencode-v2.js";
import { isRecord } from "./workspace-kv-store.js";

const direct = z.array(z.strictObject({
  den: z.string().min(1),
  organizationId: z.string().min(1),
  memberId: z.string().min(1),
  providerID: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/),
  modelID: z.literal("gpt-6.3-astra"),
  endpoint: z.string().max(2048),
  keySha256: z.string().regex(/^[a-f0-9]{64}$/),
})).max(256);

export type DesktopRoute = PersistentRoute & { keySha256?: string };
type Actor = z.infer<typeof modelBehaviorCatalog>;
type Approval = NonNullable<Actor["persistent"]>;
export type PersistentHost = {
  version: () => string | undefined;
  providers: () => readonly OpencodeV2ProviderSpec[];
  directFile?: string;
};

async function readPolicy(file: string | undefined) {
  if (!file || !isAbsolute(file)) return [];
  const info = await stat(file);
  if (!info.isFile() || info.size > 262144) return [];
  return direct.parse(JSON.parse(await readFile(file, "utf8")));
}

function endpoint(base: string) {
  const url = URL.parse(base);
  if (!url || url.username || url.password || url.search || url.hash) return;
  const local = url.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(url.hostname);
  if (!local && url.protocol !== "https:") return;
  const result = url.href.replace(/\/+$/, "") + "/responses";
  if (url.hostname === "api.openai.com" && result !== "https://api.openai.com/v1/responses") return;
  return result;
}

function overridesAccount(headers: unknown) {
  if (headers == null) return false;
  if (!isRecord(headers)) return true;
  return Object.keys(headers).some(name => /^(authorization|api-key|x-api-key|openai-organization|openai-project)$/i.test(name.trim()));
}

function overridesRoute(settings: Record<string, unknown>) {
  return ["baseURL", "apiKey", "organization", "project"].some(key => Object.hasOwn(settings, key))
    || overridesAccount(settings.headers);
}

async function directRoutes(host: PersistentHost, den: string, actor: Actor, { pin, variant }: Approval): Promise<DesktopRoute[]> {
  const policy = await readPolicy(host.directFile);
  const providers = host.providers();
  return providers.flatMap(provider => {
    if (provider.native || /^(?:[il]pr_|openwork(?:$|-))/.test(provider.id) ||
        provider.package !== "@opencode/ai/providers/openai" || !provider.apiKey || provider.apiKey === UNSET_API_KEY ||
        provider.apiKey.startsWith("ow_gw_") || provider.settings?.transport !== "http" ||
        overridesRoute(provider.settings) || overridesAccount(provider.headers) ||
        providers.filter(item => item.id === provider.id).length !== 1) return [];
    const target = endpoint(provider.baseUrl ?? "https://api.openai.com/v1");
    if (!target) return [];
    const matches = policy.filter(rule => rule.den === den && rule.organizationId === actor.organizationId &&
      rule.memberId === actor.memberId && rule.providerID === provider.id && rule.endpoint === target);
    const rule = matches[0];
    if (matches.length !== 1 || !rule || createHash("sha256").update(provider.apiKey).digest("hex") !== rule.keySha256) return [];
    const models = provider.models.filter(item => item.id === rule.modelID);
    const [model] = models;
    if (!model || models.length !== 1 || !engineListsModel(provider, model) || overridesAccount(model.config?.headers) || model.config?.reasoning === false || model.config?.tool_call === false ||
        (model.config?.id !== undefined && model.config.id !== model.id)) return [];
    const options = isRecord(model.config?.options) ? model.config.options : {};
    if (Object.hasOwn(options, "transport") || overridesRoute(options)) return [];
    return [{ pin, variant, providerID: provider.id, modelID: rule.modelID, endpoint: target, keySha256: rule.keySha256, gateway: false }];
  });
}

export async function desktopRoutes(host: PersistentHost, session: CloudProviderDenSession, origin: string,
  fetcher: (url: string, init: RequestInit) => Promise<Response>, signal: AbortSignal): Promise<DesktopRoute[]> {
  if (host.version() !== constants.opencodeV2Version || !session.orgId) return [];
  const den = session.baseUrl.replace(/\/+$/, "");
  const response = await fetcher(den + "/v1/org/extensions/behaviors", {
    method: "GET", cache: "no-store", redirect: "error", signal,
    headers: { "x-openwork-native-gateway": "1", accept: "application/json", authorization: "Bearer " + session.token, "x-openwork-org-id": session.orgId },
  });
  if (!response.ok || response.redirected) {
    await response.body?.cancel();
    return [];
  }
  const catalog = modelBehaviorCatalog.parse(await response.json());
  const { organizationId, memberId, persistent } = catalog;
  if (organizationId !== session.orgId) return [];
  const ordinary: DesktopRoute[] = [];
  if (catalog.nativeGateways?.length) {
    const effort = await nativeGatewayEffort(organizationId, memberId);
    for (const { providerID, modelID } of catalog.nativeGateways) {
      ordinary.push({ providerID, modelID, ...effort, gateway: true,
        endpoint: origin + "/api/v1/providers/" + providerID + "/responses" });
    }
  }
  for (const { pin, variant, plan, gateways } of catalog.behaviors ?? []) {
    const digest = await sha256([organizationId, memberId, pin, plan.id].join(":"));
    if (variant !== "ow_behavior_" + digest.slice(0, 24)) return [];
    for (const { providerID, modelID } of gateways) {
      ordinary.push({ providerID, modelID, pin, variant, plan, gateway: true,
        endpoint: origin + "/api/v1/providers/" + providerID + "/responses" });
    }
  }
  signal.throwIfAborted();
  if (!persistent) return ordinary;
  const { pin, variant, gateways, scheduled } = persistent;
  if (variant !== "ow_persist_" + (await sha256([organizationId, memberId, pin].join(":"))).slice(0, 24)) return [];
  const local = persistent.gatewayOnly ? [] : await directRoutes(host, den, catalog, persistent).catch(() => []);
  signal.throwIfAborted();
  return [...ordinary, ...local.map(item => scheduled ? { ...item, scheduled } : item), ...gateways.map(({ providerID, modelID }) => ({
    providerID, modelID, pin, variant, ...(scheduled && { scheduled }), gateway: true, endpoint: origin + "/api/v1/providers/" + providerID + "/responses",
  }))];
}
