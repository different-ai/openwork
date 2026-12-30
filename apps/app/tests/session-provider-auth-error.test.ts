import { describe, expect, test } from "bun:test"
import { isProviderCredentialRejection, presentOpencodeSessionError, sessionErrorAction, taskRunErrorAnalytics } from "../src/react-app/domains/session/sync/session-error"

const requestId = "req_01j-gateway-auth"
const gatewayModel = {
  providerID: "ipr_01m88mmp6mee19my5q9e2rq8p9",
  modelID: "gwm_01m88mmp6mee19my5q9e2rq8pa_01m88mmp6mee19my5q9e2rq8pb_01m88mmp6mee19my5q9e2rq8pc",
}

function gatewayFailure(code: "provider_authentication_failed" | "provider_permission_denied" | "sandbox_trial_ended", message: string) {
  return {
    name: "APIError",
    data: {
      statusCode: code === "provider_authentication_failed" ? 401 : 403,
      message,
      responseHeaders: { "x-openwork-request-id": requestId },
      responseBody: JSON.stringify({ error: {
        source: "openwork_gateway", code, message, provider_id: "ipr_fixture",
      } }),
    },
  }
}

describe("AI Gateway provider credential failures", () => {
  test("shows organization-admin action and a copyable request ID after a rejected org credential", () => {
    const presentation = presentOpencodeSessionError(gatewayFailure(
      "provider_authentication_failed",
      "Acme rejected your organization's API credential. Ask your administrator to check the Acme connection in AI Gateway.",
    ), undefined, gatewayModel)
    expect(presentation.gatewayAuthorization).toBeUndefined()
    expect(presentation.kind).toBe("gateway-provider-authentication-failed")
    expect(presentation.description).toBe("Acme rejected your organization's API credential. Ask your administrator to check the Acme connection in AI Gateway.")
    expect(presentation.technicalDetails).toContain(`Request ID: ${requestId}`)
    expect(presentation.connectUrl).toBeUndefined()
  })

  test("classifies a provider permission denial without offering local provider settings", () => {
    const presentation = presentOpencodeSessionError(gatewayFailure(
      "provider_permission_denied",
      "Acme denied access for your organization's provider credential. Ask your administrator to check the Acme connection in AI Gateway.",
    ))
    expect(presentation.kind).toBe("gateway-provider-permission-denied")
    expect(presentation.description).toContain("Ask your administrator")
    expect(presentation.connectUrl).toBeUndefined()
  })

  test("explains how to restore an ended sponsored trial and keeps the request ID", () => {
    const presentation = presentOpencodeSessionError(gatewayFailure("sandbox_trial_ended", "This sandbox trial has ended."))
    expect(presentation.title).toBe("This sandbox trial has ended")
    expect(presentation.description).toContain("Ask a platform admin to reopen")
    expect(presentation.technicalDetails).toContain(requestId)
    expect(presentation.connectUrl).toBeUndefined()
  })

  test("a gateway model with an explicit API key rejection keeps the key recovery action", () => {
    const presentation = presentOpencodeSessionError({
      name: "APIError", data: { statusCode: 401, message: "Invalid API key" },
    }, undefined, gatewayModel)
    expect(presentation.gatewayAuthorization).toBeUndefined()
    expect(presentation.description).toContain("replace your API key")
  })

  test("leaves personal-provider API key copy unchanged", () => {
    const presentation = presentOpencodeSessionError({
      name: "APIError",
      data: { statusCode: 401, message: "Invalid API key", responseBody: JSON.stringify({ error: { message: "Invalid API key", code: "invalid_api_key" } }) },
    })
    expect(presentation.kind).toBe("provider-credentials")
    expect(presentation.gatewayAuthorization).toBeUndefined()
    expect(presentation.title).toBe("Your API key wasn’t accepted")
    expect(presentation.description).toBe("Check or replace your API key in model settings.")
  })
})

describe("personal provider recovery", () => {
  test.each([
    ["invalid_api_key", "Your API key wasn’t accepted"],
    ["api_key_expired", "Your API key has expired"],
  ])("a structured %s response without an HTTP status offers key replacement", (code, title) => {
    const error = { name: "APIError", data: { responseBody: JSON.stringify({ error: { code } }) } }
    const presentation = presentOpencodeSessionError(error)
    expect(presentation.kind).toBe("provider-credentials")
    expect(presentation.title).toBe(title)
    expect(presentation.gatewayAuthorization).toBeUndefined()
    expect(presentation.recoveryPrompt).toBeTruthy()
  })

  test.each([
    ["invalid_api_key", "Your API key wasn’t accepted"],
    ["api_key_expired", "Your API key has expired"],
  ])("a 403 with explicit %s evidence offers key replacement across transports", async (code, title) => {
    const { mapV2SessionError } = await import("../src/app/lib/opencode-v2-adapter")
    const responseBody = JSON.stringify({ error: { code, message: "private provider detail" } })
    for (const error of [
      { name: "APIError", data: { statusCode: 403, responseBody } },
      { status: 403, code },
      new Error(`Provider request failed with HTTP 403: ${responseBody}`),
      mapV2SessionError({ status: 403, data: { message: "Forbidden", code } }),
      mapV2SessionError({ status: 403, error: { code }, message: "Forbidden" }),
    ]) {
      const presentation = presentOpencodeSessionError(error)
      expect(isProviderCredentialRejection(error)).toBe(true)
      expect(presentation.kind).toBe("provider-credentials")
      expect(presentation.title).toBe(title)
      expect(sessionErrorAction(presentation)).toMatchObject({ target: "connection", request: { section: "providers" } })
      const analytics = taskRunErrorAnalytics(error, presentation)
      expect(analytics).toMatchObject({ reason: "provider_credentials", error_code: code, http_status: 403 })
      expect(JSON.stringify(analytics)).not.toContain("private provider detail")
    }
  })

  test("a native 401 keeps only recognized key codes", async () => {
    const { mapV2SessionError } = await import("../src/app/lib/opencode-v2-adapter")
    const mapped = mapV2SessionError({ status: 401, code: "EXPIRED_API_KEY", message: "Unauthorized" })
    expect(presentOpencodeSessionError(mapped).title).toBe("Your API key has expired")
    const unrelated = mapV2SessionError({ status: 403, message: "Forbidden", code: "private-provider-code" })
    expect(JSON.stringify(unrelated)).not.toContain("private-provider-code")
    expect(isProviderCredentialRejection(unrelated)).toBe(false)
  })

  test("a plain 403 or an explicit permission denial keeps Change model", () => {
    for (const data of [{}, { responseBody: '{"error":{"status":"PERMISSION_DENIED"}}' },
      { message: "An invalid API key might cause this" }, { responseBody: "invalid JSON: invalid_api_key" }]) {
      const error = { name: "APIError", data: { statusCode: 403, ...data } }
      const presentation = presentOpencodeSessionError(error)
      expect(isProviderCredentialRejection(error)).toBe(false)
      expect(presentation.kind).toBe("provider-access-denied")
      expect(sessionErrorAction(presentation)?.target).toBe("model")
    }
  })

  test("a gateway permission error wins over key wording", () => {
    const error = gatewayFailure("provider_permission_denied", "Invalid API key")
    expect(presentOpencodeSessionError(error).kind).toBe("gateway-provider-permission-denied")
    expect(isProviderCredentialRejection(error)).toBe(false)
  })

  test("a failed OAuth refresh without an HTTP envelope offers reconnection", () => {
    const presentation = presentOpencodeSessionError(new Error("Token refresh failed: 401"))
    expect(presentation.kind).toBe("provider-credentials")
    expect(presentation.description).toContain("Sign in to your provider again")
    expect(sessionErrorAction(presentation)).toMatchObject({
      target: "connection", request: { target: "settings", action: "open", section: "providers" },
    })
  })

  test("a provider outage takes precedence over credential text", () => {
    const error = { name: "APIError", data: { statusCode: 503, message: "OAuth refresh failed" } }
    expect(presentOpencodeSessionError(error).kind).toBe("provider-unavailable")
  })
})

test("a transport-wrapped 401 with a rejected key opens provider settings", () => {
  const presentation = presentOpencodeSessionError({ status: 401, code: "invalid_api_key" })
  expect(presentation.kind).toBe("provider-credentials")
  expect(presentation.title).toBe("Your API key wasn’t accepted")
  expect(sessionErrorAction(presentation)).toMatchObject({
    target: "connection", request: { target: "settings", action: "open", section: "providers" },
  })
})

test("an unrelated HTTP 401 is not a personal provider failure", () => {
  expect(presentOpencodeSessionError({ status: 401, message: "Workspace permission required" }).kind).toBe("generic")
})
