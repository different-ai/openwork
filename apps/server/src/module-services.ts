import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { ApiError } from "./errors.js";
import { readBoundedBody } from "./free-auto/http.js";
import { externalFetch, loopbackFetch } from "./server-fetch.js";
import { scopeSchema, type CorrectionScope } from "./module-speech.js";

const sourceId = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/);
const operation = z.string().regex(/^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+@[1-9]\d{0,3}$/).max(112);
const service = z.strictObject({
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  scope: scopeSchema,
  localAccount: z.strictObject({ organizationId: z.string().min(1), installation: z.string().min(1) }).optional(),
  member: z.string().min(1),
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  origin: z.url().refine(value => {
    const url = new URL(value);
    return url.origin === value && (url.protocol === "https:" || url.protocol === "http:" && url.hostname === "127.0.0.1");
  }),
  services: z.record(sourceId, z.array(operation).max(64)),
  provider: z.strictObject({ source: sourceId, name: z.string().min(1).max(90), action: operation }).nullable(),
});
const inventory = z.object({
  identity: z.object({ org: z.string(), member: z.string(), actor: z.string(), app: z.string().optional(), kind: z.literal("person") }),
  operations: z.array(z.object({ action: operation, effect: z.enum(["read", "write", "provider"]).optional(), requiresRequest: z.boolean().optional() })),
});
const call = z.strictObject({
  source: sourceId, operation, input: z.record(z.string(), z.unknown()),
  requestId: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_:-]{0,95}$/).optional(),
});
const invalid = () => new ApiError(400, "module_service_invalid", "Provide a source, operation, input object and a stable request ID for writes.");
function parseCall(bytes: Uint8Array) {
  let data: unknown;
  try { data = JSON.parse(new TextDecoder().decode(bytes)); }
  catch { throw invalid(); }
  const result = call.safeParse(data);
  if (!result.success) throw invalid();
  return result.data;
}
const denied = () => new ApiError(403, "module_service_denied", "This service is not available for your account.");

type Access = {
  accountPreview?: boolean;
  allowed(scope: CorrectionScope): Promise<boolean>;
  voice(): Promise<() => void>;
};

export function createServiceBroker(settings: string | undefined, access: Access) {
  return async (digest: string, request: Request) => {
    if (!settings) throw denied();
    try {
      const binding = service.parse(JSON.parse(settings));
      const { scope, origin, token, member, provider } = binding;
      if (digest !== binding.digest || !await access.allowed(scope)) throw denied();
      if (scope !== "local" && member !== scope.userId) throw denied();
      if (!!binding.localAccount !== !!access.accountPreview) throw denied();
      if (binding.localAccount && (scope !== "local" || !origin.startsWith("http://127.0.0.1:"))) throw denied();
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(25_000)]);
      const send = origin.startsWith("https:") ? externalFetch : loopbackFetch;
      async function serviceRequest(body?: string) {
        signal.throwIfAborted();
        const response = await send(origin + (body ? "/v1/call" : "/v1/actions"), {
          method: body ? "POST" : "GET", signal, redirect: "error", body,
          headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        });
        if (!response.ok) {
          await response.body?.cancel();
          if (response.status === 409) throw new ApiError(409, "service_conflict", "Check the record version or service limit.");
          if ([401, 403, 404].includes(response.status)) throw denied();
          throw new Error("Unavailable");
        }
        const raw = new TextDecoder().decode(await readBoundedBody(response.body, 1_048_576, signal));
        if (raw.includes(token)) throw denied();
        return JSON.parse(raw);
      }
      if (request.method !== "GET" && request.method !== "POST") throw denied();
      if (request.method === "POST" && request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") throw invalid();
      const payload = request.method === "POST" ? parseCall(await readBoundedBody(request.body, 1_048_576, signal)) : null;
      const { identity, operations } = inventory.parse(await serviceRequest());
      const org = scope === "local" ? binding.localAccount?.organizationId ?? "local" : scope.organizationId;
      if (binding.localAccount && identity.app !== binding.localAccount.installation) throw denied();
      if (identity.org !== org || identity.member !== member || identity.actor !== member) throw denied();
      const available = new Set(operations.map(item => item.action));
      const services = Object.fromEntries(Object.entries(binding.services).map(([key, list]) => [key, list.filter(action => available.has(action))]));
      if (!payload) {
        if (!await access.allowed(scope)) throw denied();
        return { provider: provider && services[provider.source]?.includes(provider.action) ? provider : null, services };
      }
      const { source, operation: action, input, requestId } = payload;
      if (!Object.hasOwn(services, source) || !services[source].includes(action)) throw denied();
      if (!requestId && operations.some(item => item.action === action && (item.effect === "write" || item.requiresRequest))) throw invalid();
      const verify = action === provider?.action || action === "daybook.transcribe@1" ? await access.voice() : undefined;
      if (!await access.allowed(scope)) throw denied();
      verify?.();
      const operationFamily = action.split(".")[0];
      const intent = createHash("sha256").update(JSON.stringify([
        "openwork.module.v1", scope === "local" ? "local" : scope.denOrigin,
        identity.org, identity.actor, identity.app, source, operationFamily, requestId ?? randomUUID(),
      ])).digest("hex");
      const result = await serviceRequest(JSON.stringify({ action, input, request: intent }));
      if (!await access.allowed(scope)) throw denied();
      verify?.();
      signal.throwIfAborted();
      return result;
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(502, "module_service_unavailable", "The approved service could not finish this request.");
    }
  };
}
