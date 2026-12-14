import { rawRequest } from "./api.ts"
import { CliError, type Io } from "./io.ts"
import { field } from "./json.ts"

const DEVICE_CLIENT_ID = "openwork-cli"
const DEVICE_CODE_GRANT = "urn:ietf:params:oauth:grant-type:device_code"
const DEFAULT_INTERVAL_SECONDS = 5

type PollOptions = { waitSeconds: number } | { interval: number; deadline: number }
export type DeviceGrant = { accessToken: string; expiresAt: string | null }

function retryAfterMs(value: string | null): number {
  const seconds = value && /^\d+$/.test(value.trim()) ? Number(value.trim()) : 0
  return Math.min(seconds, 3600) * 1000
}

export async function startDeviceLogin(io: Io, baseUrl: string, interactiveFlow = false) {
  const started = await rawRequest(io, baseUrl, "/api/auth/device/code", { method: "POST", body: { client_id: DEVICE_CLIENT_ID } })
  const deviceCode = field(started.body, "device_code")
  const userCode = field(started.body, "user_code")
  const verificationUri = field(started.body, "verification_uri")
  const verificationUriComplete = field(started.body, "verification_uri_complete")
  if (started.status !== 200 || typeof deviceCode !== "string" || typeof userCode !== "string") {
    const message = `${baseUrl} did not start a sign-in (status ${started.status}).`
    throw new CliError("sign_in_failed", interactiveFlow ? message : `${message} Run \`openwork auth login --start\` again.`, interactiveFlow ? started.body : undefined)
  }
  const expiresIn = Number(field(started.body, "expires_in")) || 900
  return {
    deviceCode,
    userCode: userCode.length === 8 ? `${userCode.slice(0, 4)}-${userCode.slice(4)}` : userCode,
    verificationUri,
    verificationUriComplete,
    expiresIn,
    deadline: Date.now() + expiresIn * 1000,
    interval: Math.max(1, Number(field(started.body, "interval")) || DEFAULT_INTERVAL_SECONDS),
  }
}

export async function pollDeviceLogin(io: Io, baseUrl: string, deviceCode: string, options: PollOptions): Promise<DeviceGrant> {
  const interactiveFlow = "deadline" in options
  let intervalMs = (interactiveFlow ? options.interval : DEFAULT_INTERVAL_SECONDS) * 1000
  let delayMs = interactiveFlow ? intervalMs : 0
  let waitedMs = 0

  while (interactiveFlow ? Date.now() + delayMs < options.deadline : waitedMs + delayMs <= options.waitSeconds * 1000) {
    if (delayMs > 0) await io.sleep(delayMs)
    waitedMs += delayMs
    const polled = await rawRequest(io, baseUrl, "/api/auth/device/token", {
      method: "POST",
      body: { grant_type: DEVICE_CODE_GRANT, device_code: deviceCode, client_id: DEVICE_CLIENT_ID },
    }).catch((error: unknown) => {
      if (interactiveFlow) throw error
      throw new CliError("network_error", "Could not check for approval. Check your connection and run the same command again.")
    })
    const accessToken = field(polled.body, "access_token")
    if (polled.status === 200 && typeof accessToken === "string") {
      const lifetime = Number(field(polled.body, "expires_in"))
      return { accessToken, expiresAt: Number.isFinite(lifetime) && lifetime > 0 ? new Date(Date.now() + lifetime * 1000).toISOString() : null }
    }
    const error = field(polled.body, "error")
    if (error === "access_denied") {
      throw new CliError("sign_in_denied", interactiveFlow ? "The sign-in was denied in the browser." : "The sign-in was denied in the browser. Run `openwork auth login --start` to try again.")
    }
    if (error === "expired_token") throw expiredCode(interactiveFlow)
    if (polled.status === 429 || error === "slow_down") {
      intervalMs += 5000
      delayMs = Math.max(intervalMs, retryAfterMs(polled.headers.get("retry-after")), retryAfterMs(polled.headers.get("x-retry-after")))
      continue
    }
    delayMs = intervalMs
    if (error === "authorization_pending") continue
    const message = `Sign-in failed (status ${polled.status}).`
    throw new CliError("sign_in_failed", interactiveFlow ? message : `${message} Run \`openwork auth login --start\` to try again.`, interactiveFlow ? polled.body : undefined)
  }
  if (interactiveFlow) throw expiredCode(true)
  throw new CliError("authorization_pending", "Approve the sign-in in the browser, then run the same command again.")
}

function expiredCode(interactiveFlow: boolean): CliError {
  const command = interactiveFlow ? "openwork auth login" : "openwork auth login --start"
  return new CliError("sign_in_expired", `The code expired before it was approved. Run \`${command}\` again.`)
}

/**
 * OAuth 2.0 Device Authorization Grant (RFC 8628): show a link and a one-time
 * code on stderr, then poll until the person approves or denies it in the
 * browser, or the code expires. No password reaches this command.
 */
export async function deviceLogin(io: Io, baseUrl: string, json: boolean): Promise<DeviceGrant> {
  const started = await startDeviceLogin(io, baseUrl, true)
  const link = started.verificationUriComplete ?? started.verificationUri
  io.err(json
    ? JSON.stringify({ event: "device_authorization", verification_uri: link, user_code: started.userCode, expires_in: started.expiresIn })
    : `Open this link to sign in:\n\n  ${String(link)}\n\nand confirm the code ${started.userCode}. Waiting for approval...`)
  return pollDeviceLogin(io, baseUrl, started.deviceCode, { interval: started.interval, deadline: started.deadline })
}
