const PROVIDER_STATUS_DETAILS = {
  400: "provider_request_rejected",
  401: "provider_credentials",
  402: "provider_payment_required",
  403: "provider_access_denied",
  404: "provider_not_found",
  408: "provider_timeout",
  413: "provider_request_rejected",
  422: "provider_request_rejected",
  429: "provider_rate_limited",
  504: "provider_timeout",
}

const errorStatus = (error) => error?.status ?? error?.statusCode ?? error?.data?.statusCode

function isTimeout(error) {
  if (error?.name === "TimeoutError" || error?.code === "TimeoutError" || error?.body?.name === "TimeoutError") return true
  return typeof error?.body === "string" && /\btime(?:d )?out\b/i.test(error.body)
}

function requestFailureDetail(error, target) {
  if (error?.code === "invalid_response") return `${target}_invalid_response`
  if (Number.isInteger(errorStatus(error))) return `${target}_rejected`
  if (isTimeout(error)) return `${target}_timeout`
  if (error?.name === "HeadlessThreadError" || error instanceof TypeError) return `${target}_unreachable`
  return "unknown"
}

/**
 * Names why a model turn failed, from the engine's error name and HTTP status only.
 * The message is never read, so no provider text can reach analytics.
 */
export function automationTurnFailureDetail(error) {
  const name = error?.name
  if (name === "ContextOverflowError") return "context_overflow"
  if (name === "MessageOutputLengthError") return "output_limit"
  if (name === "StructuredOutputError") return "invalid_output"
  if (name === "ProviderAuthError") return "provider_credentials"
  if (name === "ProviderModelNotFoundError") return "model_unavailable"
  if (name === "MessageAbortedError" || name === "AbortError") return "interrupted"
  const status = errorStatus(error)
  if (Object.hasOwn(PROVIDER_STATUS_DETAILS, status)) return PROVIDER_STATUS_DETAILS[status]
  return status >= 500 && status <= 599 ? "provider_unavailable" : "provider_error"
}

/** Names why a scheduled run stopped, as one of a fixed set of privacy-safe values. */
export function automationFailureDetail(error, stage) {
  if (error?.failureDetail) return error.failureDetail
  if (error?.code === "model_access_lost") return "model_unavailable"
  if (error?.code === "runner_lease_lost") return "lease_lost"
  if (error?.code === "execution_runtime_unavailable") return stage === "workspace" ? "workspace_unavailable" : "runtime_unavailable"
  return requestFailureDetail(error, stage === "accept" || stage === "report" ? "cloud" : "local")
}

/** Says what a chat that ran out of time was doing, with one short read of its open requests. */
export async function automationTimeoutDetail(client, sessionId, snapshot, signal, probeTimeoutMs = 5_000) {
  if (!snapshot) return "status_unread"
  try {
    const waitingFor = await client.getThreadWaitingFor(sessionId, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(probeTimeoutMs)]),
    })
    if (waitingFor) return `waiting_${waitingFor}`
    return snapshot.status?.type === "retry" ? "provider_retrying" : "still_working"
  } catch {
    return "status_unread"
  }
}
