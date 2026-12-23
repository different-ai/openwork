import { desktopChallenge, desktopProofRequired } from "../desktop-access.js"
import { CLOUD_CHAT_FREE_GRANT_HEADER, DESKTOP_FREE_SESSION_HEADER, WORKBOT_FREE_GRANT_HEADER } from "@openwork/free-auto"
import { sha256Hex, verifyCloudChatFreeGrant, verifyWorkbotFreeGrant } from "@openwork/free-auto/node"
import { checkDesktopFreeRequest } from "../guest/gate.js"
import { resolveAnonymousClientAddress, verifyAnonymousToken } from "../guest/identity.js"
import type { Context } from "hono"
import { freeAutoJourneyHash, linkFreeAutoGuest } from "@openwork-ee/den-db"
import { freeAutoDatabase } from "../../db.js"
import { DESKTOP_FREE_MODEL_ID, DESKTOP_FREE_PROVIDER_ID, MEMBER_FREE_CHAT_PATH, MEMBER_FREE_RESPONSES_PATH, MEMBER_FREE_MODELS_PATH, MEMBER_FREE_STATUS_PATH,
  type DesktopFreeAccessStatus } from "@openwork/free-auto"
import { INFERENCE_FREE_MODEL_ID, managedModelCatalog } from "@openwork/types/den/inference"
import { ManagedModelsPolicyError } from "@openwork/types/den/managed-models-policy"
import { HEADLESS_SESSION_HEADER, parseHeadlessSessionHeader } from "@openwork/types/den/workbot-usage"
import { createInferenceEgressFetch } from "@openwork-ee/gateway-upstreams"
import { createFreeAllowanceStore, type FreeAllowanceStore } from "../shared/allowance.js"
import { FREE_OPENAI_CHAT_URL, FREE_OPENAI_RESPONSES_URL, type AutoConfig } from "../shared/config.js"
import { dispatchFreeCompletion } from "../shared/dispatch.js"
import { freeError, FreeRequestError } from "../shared/errors.js"
import { findMemberFreePrincipal, freeSafetyIdentifier, readFreePrincipalDefaultPinned } from "../shared/principal.js"
import { FreeAutoBusyError } from "../shared/capacity.js"
import { prepareFreeRequest, readFreeRequest } from "../shared/request.js"
import type { InferenceKeyRow } from "../../middleware/inference-auth.js"
import { safeInferenceReporter, sentryInferenceReporter, type InferenceReporter } from "../../inference-reporting.js"
import { createRequestLogRecorder, insertRequestLogIntoDb, updateRequestLogInDb, type InsertRequestLog, type UpdateRequestLog } from "../../request-log.js"
import { env } from "../../env.js"

export type FreeMemberDependencies = {
  config: AutoConfig;
  store: FreeAllowanceStore;
  fetch: typeof fetch;
  findMember: typeof findMemberFreePrincipal;
  defaultPinned: typeof readFreePrincipalDefaultPinned;
  requireDesktop?: (config: AutoConfig) => boolean;
  clientAddress?: (c: Context) => string | null;
  linkGuest?: (input: Parameters<typeof linkFreeAutoGuest>[1]) => Promise<void>;
  usageLog?: { insert: InsertRequestLog; update?: UpdateRequestLog; reporter?: InferenceReporter };
}
function defaults(): FreeMemberDependencies {
  const config = env.freeAuto
  return { config, requireDesktop: desktopProofRequired, clientAddress: c => resolveAnonymousClientAddress(c, config), store: createFreeAllowanceStore(config, "member"), fetch: createInferenceEgressFetch(), findMember: findMemberFreePrincipal,
    defaultPinned: readFreePrincipalDefaultPinned, linkGuest: (input) => linkFreeAutoGuest(freeAutoDatabase(), input),
    usageLog: { insert: insertRequestLogIntoDb, update: updateRequestLogInDb } }
}
function disabled() {
  return Response.json({ error: { message: "OpenWork Models are not enabled for this organization.", type: "invalid_request_error", code: "inference_disabled" } },
    { status: 403, headers: { "cache-control": "no-store" } })
}

export function createFreeMemberHandler(dependencies: FreeMemberDependencies = defaults()) {
  const { config, store } = dependencies
  return async (c: Context, key: InferenceKeyRow): Promise<Response> => {
    if (!config.memberEnabled) return disabled()
    try {
      const principal = await dependencies.findMember(key)
      if (!principal) return disabled()
      const path = c.req.path, method = c.req.method
      if (new URL(c.req.url).search) return freeError(400, "invalid_request")
      const strict = (dependencies.requireDesktop ?? desktopProofRequired)(config)
      let desktopHash: string | undefined
      const claims = { keyId: key.id, organizationId: key.organization_id, memberId: key.org_membership_id }
      const hosted = Boolean(config.workbotGrantSecret && (
        verifyWorkbotFreeGrant(config.workbotGrantSecret, c.req.header(WORKBOT_FREE_GRANT_HEADER), claims)
        || (method === "POST" && path === MEMBER_FREE_RESPONSES_PATH
          && verifyCloudChatFreeGrant(config.workbotGrantSecret, c.req.header(CLOUD_CHAT_FREE_GRANT_HEADER), claims))
      ))
      const verifyDesktop = async (bodyHash: string) => {
        if (!strict || hosted) return null
        const address = dependencies.clientAddress?.(c)
        const token = c.req.header(DESKTOP_FREE_SESSION_HEADER)
        const auth = c.req.header("authorization")
        if (!address || !token || !auth?.startsWith("Bearer ")) return desktopChallenge(config.minimumVersion)
        const session = verifyAnonymousToken(token, address, config)
        if (!session || session.credentialHash !== sha256Hex(auth)) return desktopChallenge(config.minimumVersion)
        const gate = await checkDesktopFreeRequest(c.req.raw, bodyHash, { config, consumeNonce: store.consumeNonce }, session)
        if (gate.error) return gate.error
        if (gate.proof.version !== 3 || gate.versionError) return desktopChallenge(config.minimumVersion)
        desktopHash = session.installationHash
        return null
      }
      if (method === "GET") {
        const denied = await verifyDesktop(sha256Hex(""))
        if (denied) return denied
      }
      const journeyHash = freeAutoJourneyHash(c.req.header("x-openwork-free-journey"))
      if (journeyHash && method === "GET" && path === MEMBER_FREE_STATUS_PATH) await dependencies.linkGuest?.({ journeyHash, userId: principal.id, organizationId: principal.organizationId, now: new Date() })
        .catch(() => console.warn("[free-auto] signed-in journey could not be recorded"))
      if (method === "GET" && path === MEMBER_FREE_MODELS_PATH) {
        return c.json({ object: "list", data: [{ id: DESKTOP_FREE_MODEL_ID, object: "model", created: 0, owned_by: "openwork" }] }, 200, { "cache-control": "no-store" })
      }
      if (method === "GET" && path === MEMBER_FREE_STATUS_PATH) {
        const status: DesktopFreeAccessStatus = { currentVersion: "", minimumVersion: null, providerID: DESKTOP_FREE_PROVIDER_ID,
          modelID: DESKTOP_FREE_MODEL_ID, catalog: managedModelCatalog(), defaultPinned: await dependencies.defaultPinned(principal), ...await store.read(principal, desktopHash) }
        return c.json(status, 200, { "cache-control": "no-store" })
      }
      if (method !== "POST" || (path !== MEMBER_FREE_CHAT_PATH && path !== MEMBER_FREE_RESPONSES_PATH)) return freeError(404, "not_found", "Only Auto is available without an OpenWork Models subscription.")
      const controller = new AbortController()
      const signal = AbortSignal.any([controller.signal, c.req.raw.signal])
      const parsed = await readFreeRequest(c.req.raw, config.maxBodyBytes, AbortSignal.any([signal, AbortSignal.timeout(config.requestTimeoutMs)]))
      const denied = await verifyDesktop(parsed.bodyHash)
      if (denied) return denied
      const prepared = prepareFreeRequest(parsed.value, config, freeSafetyIdentifier(principal), path === MEMBER_FREE_RESPONSES_PATH ? "responses" : "chat")
      const usageLog = dependencies.usageLog
      const upstream = new URL(prepared.protocol === "responses" ? FREE_OPENAI_RESPONSES_URL : FREE_OPENAI_CHAT_URL)
      return dispatchFreeCompletion({ config, store, fetch: dependencies.fetch, principal, desktopHash, prepared, signal, controller, request: c.req.raw,
        startUsageLog: usageLog ? (requestId, stream) => {
          const recorder = createRequestLogRecorder({ insertRequestLog: usageLog.insert, updateRequestLog: usageLog.update,
            reporter: safeInferenceReporter(usageLog.reporter ?? sentryInferenceReporter), request: c.req.raw })
          recorder.start({ identity: { kind: "models", organizationId: key.organization_id, orgMembershipId: key.org_membership_id, inferenceKeyId: key.id },
            openworkRequestId: requestId, route: "openwork_free", protocol: prepared.protocol === "responses" ? "openai_responses" : "openai_chat", upstreamProviderId: "openai",
            upstreamHost: upstream.hostname, upstreamPath: upstream.pathname, method: "POST",
            requestedModel: INFERENCE_FREE_MODEL_ID, upstreamModel: INFERENCE_FREE_MODEL_ID, stream, signal,
            headlessSession: parseHeadlessSessionHeader(c.req.header(HEADLESS_SESSION_HEADER)) })
          return recorder
        } : undefined })
    } catch (error) {
      if (error instanceof FreeRequestError || error instanceof ManagedModelsPolicyError || error instanceof FreeAutoBusyError) return freeError(error.status, error.code, error.message)
      return freeError(503, "free_member_unavailable")
    }
  }
}
export type FreeMemberHandler = ReturnType<typeof createFreeMemberHandler>
