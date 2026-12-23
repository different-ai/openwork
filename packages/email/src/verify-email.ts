import { GetAccountCommand, GetEmailIdentityCommand } from "@aws-sdk/client-sesv2"
import nodemailer from "nodemailer"
import { smtpTransportOptions, type EmailSendConfig } from "./send-email.js"
import { sesClientFor, type SesClient } from "./ses-client.js"
import { resolveEmailTransport, type SesTransport, type SmtpTransport } from "./transport.js"

/**
 * Live, read-only checks of the configured mail transport. Nothing is ever
 * sent: SMTP connects, upgrades, signs in and quits; Resend lists the
 * account's domains; Amazon SES reads the account and the sender's identity.
 * Results are fixed codes, never upstream error text.
 */
export type EmailTransportOutcome =
  | "verified"
  | "key_accepted"
  | "auth_failed"
  | "sender_unverified"
  | "sending_restricted"
  | "unreachable"
  | "timeout"
  | "unexpected_response"

export type EmailTransportCheck =
  | { provider: "smtp" | "resend" | "ses"; outcome: EmailTransportOutcome }
  | { provider: "dev" }
  | { provider: "none" }
  | { provider: "invalid" }

export type SmtpVerifyOptions = {
  host: string
  port: number
  secure: boolean
  requireTLS: boolean
  ignoreTLS: boolean
  auth?: { user: string; pass?: string }
  connectionTimeout: number
  greetingTimeout: number
  socketTimeout: number
}
export type SmtpVerifyTransport = { verify(): Promise<true>; close(): void }

export type VerifyEmailTransportOptions = {
  timeoutMs: number
  signal?: AbortSignal
  fetch?: (url: string, init: RequestInit) => Promise<Response>
  createTransport?: (options: SmtpVerifyOptions) => SmtpVerifyTransport
  sesClient?: (region: string) => SesClient
}

export const RESEND_DOMAINS_URL = "https://api.resend.com/domains"
const MAX_RESEND_BODY_BYTES = 262_144

class CheckTimeout extends Error {}

/** Checks the transport send-email.ts would use: EMAIL_URL > SMTP_HOST > RESEND_API_KEY > development sink. */
export async function verifyEmailTransport(config: EmailSendConfig, options: VerifyEmailTransportOptions): Promise<EmailTransportCheck> {
  const resolved = resolveEmailTransport(config)
  if (resolved.status !== "ready") return { provider: resolved.status }
  const { transport } = resolved
  if (transport.kind === "smtp") return { provider: "smtp", outcome: await verifySmtp(transport, options) }
  if (transport.kind === "ses") return { provider: "ses", outcome: await verifySes(transport, config.from, options) }
  return { provider: "resend", outcome: await verifyResend(transport.apiKey, config.from, options) }
}

function withDeadline<T>(operation: Promise<T>, timeoutMs: number, signal: AbortSignal | undefined, onDeadline: () => void): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  let abort: (() => void) | undefined
  const deadline = new Promise<never>((_resolve, reject) => {
    const expire = () => { onDeadline(); reject(new CheckTimeout()) }
    timer = setTimeout(expire, timeoutMs)
    if (signal?.aborted) expire()
    else if (signal) {
      abort = expire
      signal.addEventListener("abort", abort, { once: true })
    }
  })
  return Promise.race([operation, deadline]).finally(() => {
    clearTimeout(timer)
    if (abort) signal?.removeEventListener("abort", abort)
  })
}

function smtpOutcome(error: unknown): EmailTransportOutcome {
  if (error instanceof CheckTimeout) return "timeout"
  const code = error && typeof error === "object" && "code" in error && typeof error.code === "string" ? error.code : ""
  if (code === "EAUTH" || code === "ENOAUTH") return "auth_failed"
  if (code === "ETIMEDOUT") return "timeout"
  if (["ECONNECTION", "ESOCKET", "ECONNREFUSED", "ECONNRESET", "ENOTFOUND", "EAI_AGAIN", "EDNS", "ETLS", "EHOSTUNREACH", "ENETUNREACH"].includes(code)) return "unreachable"
  return "unexpected_response"
}

async function verifySmtp(transport: SmtpTransport, options: VerifyEmailTransportOptions): Promise<EmailTransportOutcome> {
  const timeout = Math.max(1, options.timeoutMs)
  const create = options.createTransport ?? ((settings: SmtpVerifyOptions): SmtpVerifyTransport => nodemailer.createTransport(settings))
  let transporter: SmtpVerifyTransport | undefined
  try {
    transporter = create(smtpTransportOptions(transport, timeout))
    const created = transporter
    await withDeadline(created.verify(), timeout, options.signal, () => created.close())
    return "verified"
  } catch (error) {
    return smtpOutcome(error)
  } finally {
    try { transporter?.close() } catch {}
  }
}

function errorName(value: unknown): string | null {
  return value && typeof value === "object" && "name" in value && typeof value.name === "string" ? value.name : null
}

async function boundedJson(response: Response, maxBytes: number): Promise<unknown> {
  if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type") ?? "") || !response.body
    || Number(response.headers.get("content-length")) > maxBytes) {
    void response.body?.cancel().catch(() => undefined)
    return undefined
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      size += chunk.value.byteLength
      if (size > maxBytes) return undefined
      chunks.push(chunk.value)
    }
    const bytes = new Uint8Array(size)
    let offset = 0
    for (const chunk of chunks) {
      bytes.set(chunk, offset)
      offset += chunk.byteLength
    }
    try {
      const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes))
      return parsed
    } catch { return undefined }
  } finally {
    void reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

/** The address and domain of EMAIL_FROM: `Name <user@domain>` or `user@domain`. */
export function emailSender(from: string | undefined): { address: string; domain: string } | null {
  const raw = from?.trim() ?? ""
  const address = /<([^<>]*)>\s*$/.exec(raw)?.[1]?.trim() ?? raw
  const at = address.lastIndexOf("@")
  if (at < 1) return null
  const domain = address.slice(at + 1).trim().toLowerCase().replace(/\.$/, "")
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(domain)) return null
  return { address: `${address.slice(0, at).trim()}@${domain}`, domain }
}

/** The domain part of EMAIL_FROM: `Name <user@domain>` or `user@domain`. */
export function emailSenderDomain(from: string | undefined): string | null {
  return emailSender(from)?.domain ?? null
}

function senderVerified(body: unknown, domain: string): boolean | null {
  if (!body || typeof body !== "object" || !("data" in body) || !Array.isArray(body.data)) return null
  return body.data.some((entry: unknown) => {
    if (!entry || typeof entry !== "object" || !("name" in entry) || !("status" in entry)) return false
    if (typeof entry.name !== "string" || entry.name.trim().toLowerCase().replace(/\.$/, "") !== domain) return false
    if (entry.status !== "verified") return false
    const capabilities = "capabilities" in entry ? entry.capabilities : undefined
    const sending = capabilities && typeof capabilities === "object" && "sending" in capabilities ? capabilities.sending : undefined
    return sending === undefined || sending === "enabled"
  })
}

async function verifyResend(apiKey: string, from: string | undefined, options: VerifyEmailTransportOptions): Promise<EmailTransportOutcome> {
  const request = options.fetch ?? ((url: string, init: RequestInit) => fetch(url, init))
  const controller = new AbortController()
  const abort = () => controller.abort()
  if (options.signal?.aborted) return "timeout"
  options.signal?.addEventListener("abort", abort, { once: true })
  try {
    return await withDeadline((async () => {
      const response = await request(RESEND_DOMAINS_URL, {
        method: "GET",
        headers: { accept: "application/json", authorization: `Bearer ${apiKey}` },
        redirect: "manual",
        signal: controller.signal,
      })
      if (response.status === 200) {
        const domain = emailSenderDomain(from)
        if (!domain) {
          void response.body?.cancel().catch(() => undefined)
          return "sender_unverified"
        }
        const verified = senderVerified(await boundedJson(response, MAX_RESEND_BODY_BYTES), domain)
        if (verified === null) return "unexpected_response"
        return verified ? "verified" : "sender_unverified"
      }
      let name: string | null = null
      if (response.status >= 400 && response.status < 500) name = errorName(await boundedJson(response, 16_384))
      else void response.body?.cancel().catch(() => undefined)
      if (response.status === 401 && name === "restricted_api_key") return "key_accepted"
      if (response.status === 401 || response.status === 403) return "auth_failed"
      if (response.status === 400 && name === "validation_error") return "auth_failed"
      if (response.status >= 500) return "unreachable"
      return "unexpected_response"
    })(), Math.max(1, options.timeoutMs), undefined, abort)
  } catch (error) {
    if (error instanceof CheckTimeout || controller.signal.aborted) return "timeout"
    return "unreachable"
  } finally {
    options.signal?.removeEventListener("abort", abort)
  }
}

const SES_CREDENTIAL_ERRORS = new Set([
  "CredentialsProviderError", "AccessDeniedException", "AccessDenied", "UnrecognizedClientException",
  "InvalidClientTokenId", "ExpiredToken", "ExpiredTokenException", "InvalidSignatureException",
  "SignatureDoesNotMatch", "IncompleteSignature", "MissingAuthenticationToken",
])
const NETWORK_ERRORS = new Set(["ECONNREFUSED", "ECONNRESET", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH", "EPIPE"])

function property(value: unknown, key: string): unknown {
  return value && typeof value === "object" && key in value ? Reflect.get(value, key) : undefined
}

function sesOutcome(error: unknown, aborted: boolean): EmailTransportOutcome {
  if (error instanceof CheckTimeout || aborted) return "timeout"
  const name = errorName(error) ?? ""
  if (SES_CREDENTIAL_ERRORS.has(name)) return "auth_failed"
  if (name === "TimeoutError" || name === "RequestTimeout" || name === "AbortError") return "timeout"
  const code = property(error, "code")
  if (typeof code === "string" && NETWORK_ERRORS.has(code)) return "unreachable"
  if (code === "ETIMEDOUT") return "timeout"
  const status = property(property(error, "$metadata"), "httpStatusCode")
  if (status === 401 || status === 403) return "auth_failed"
  if (typeof status === "number" && status >= 500) return "unreachable"
  return "unexpected_response"
}

async function sesIdentityVerified(client: SesClient, identity: string, signal: AbortSignal): Promise<boolean> {
  try {
    const found = await client.send(new GetEmailIdentityCommand({ EmailIdentity: identity }), { abortSignal: signal })
    return property(found, "VerifiedForSendingStatus") === true
  } catch (error) {
    if (errorName(error) === "NotFoundException") return false
    throw error
  }
}

async function verifySes(transport: SesTransport, from: string | undefined, options: VerifyEmailTransportOptions): Promise<EmailTransportOutcome> {
  const client = (options.sesClient ?? sesClientFor)(transport.region)
  const controller = new AbortController()
  const abort = () => controller.abort()
  if (options.signal?.aborted) return "timeout"
  options.signal?.addEventListener("abort", abort, { once: true })
  try {
    return await withDeadline((async (): Promise<EmailTransportOutcome> => {
      const account = await client.send(new GetAccountCommand({}), { abortSignal: controller.signal })
      const sender = emailSender(from)
      if (!sender) return "sender_unverified"
      let verified = await sesIdentityVerified(client, sender.address, controller.signal)
      const labels = sender.domain.split(".")
      for (let index = 0; !verified && index < labels.length - 1; index += 1) {
        verified = await sesIdentityVerified(client, labels.slice(index).join("."), controller.signal)
      }
      if (!verified) return "sender_unverified"
      if (property(account, "SendingEnabled") === false || property(account, "ProductionAccessEnabled") === false) return "sending_restricted"
      return "verified"
    })(), Math.max(1, options.timeoutMs), undefined, abort)
  } catch (error) {
    return sesOutcome(error, controller.signal.aborted)
  } finally {
    options.signal?.removeEventListener("abort", abort)
  }
}
