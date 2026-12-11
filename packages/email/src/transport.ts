/**
 * How the connection to an SMTP server is protected.
 * - `starttls`: plain connection that must upgrade with STARTTLS (RFC 3207) before anything else is sent.
 * - `implicit`: TLS from the first byte (RFC 8314), usually port 465.
 * - `opportunistic`: upgrades with STARTTLS only when the server offers it. Only the legacy `SMTP_SECURE=false` setting selects it.
 * - `none`: never upgrades. Only for a relay on a trusted network, and never with credentials.
 */
export type SmtpTls = "starttls" | "implicit" | "opportunistic" | "none"

export type SmtpTransport = {
  kind: "smtp"
  host: string
  port: number
  tls: SmtpTls
  auth?: { user: string; pass?: string }
}

/** Amazon SES through its API. Credentials come from the AWS SDK's default chain, such as an IAM role. */
export type SesTransport = {
  kind: "ses"
  region: string
  configurationSet?: string
}

export type ResendTransport = {
  kind: "resend"
  apiKey: string
}

export type EmailTransport = SmtpTransport | SesTransport | ResendTransport

export type EmailUrlProblem =
  | "malformed"
  | "unsupported_scheme"
  | "missing_host"
  | "invalid_port"
  | "unsupported_option"
  | "credentials_incomplete"
  | "credentials_without_tls"
  | "credentials_not_allowed"
  | "invalid_region"

export type ParsedEmailUrl =
  | { ok: true; transport: EmailTransport }
  | { ok: false; problem: EmailUrlProblem }

export type ResolvedEmailTransport =
  | { status: "ready"; source: "url" | "legacy"; transport: EmailTransport }
  | { status: "invalid"; problem: EmailUrlProblem }
  | { status: "dev" }
  | { status: "none" }

export type EmailTransportSettings = {
  url?: string
  resendApiKey?: string
  smtp?: { host?: string; port?: number; user?: string; pass?: string; secure?: boolean }
  devMode?: boolean
}

const SMTP_SUBMISSION_PORT = 587
const SMTP_IMPLICIT_TLS_PORT = 465
const AWS_REGION = /^[a-z]{2}(?:-[a-z]+)+-\d{1,2}$/
const SES_CONFIGURATION_SET = /^[A-Za-z0-9_-]{1,64}$/

const problemDescriptions: Record<EmailUrlProblem, string> = {
  malformed: "it is not a URL such as smtp://user:password@smtp.example.com:587 or ses://us-east-1",
  unsupported_scheme: "use smtp://, smtps:// or ses://",
  missing_host: "name the mail server's host",
  invalid_port: "the port must be a whole number from 1 to 65535",
  unsupported_option: "smtp:// takes only ?tls=none, smtps:// takes no options, and ses:// takes only ?configurationSet=NAME",
  credentials_incomplete: "give both a user name and a password, or neither",
  credentials_without_tls: "a password is never sent without TLS: remove ?tls=none or the credentials",
  credentials_not_allowed: "ses:// takes its credentials from the AWS SDK's default chain, such as an IAM role, never from the URL",
  invalid_region: "name an AWS region, such as ses://us-east-1",
}

/** A sentence for operators. It never repeats the URL, which can hold a password. */
export function describeEmailUrlProblem(problem: EmailUrlProblem): string {
  return problemDescriptions[problem]
}

function invalid(problem: EmailUrlProblem): ParsedEmailUrl {
  return { ok: false, problem }
}

function decoded(value: string): string | null {
  try {
    return decodeURIComponent(value)
  } catch {
    return null
  }
}

function parsePort(raw: string, fallback: number): number | null {
  if (!raw) return fallback
  const port = Number(raw)
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null
}

function parseSmtpUrl(url: URL, implicitTls: boolean): ParsedEmailUrl {
  const host = url.hostname.replace(/^\[(.*)\]$/, "$1")
  if (!host) return invalid("missing_host")
  const port = parsePort(url.port, implicitTls ? SMTP_IMPLICIT_TLS_PORT : SMTP_SUBMISSION_PORT)
  if (port === null) return invalid("invalid_port")

  let tls: SmtpTls = implicitTls ? "implicit" : "starttls"
  for (const [key, value] of url.searchParams) {
    if (implicitTls || key !== "tls" || value !== "none") return invalid("unsupported_option")
    tls = "none"
  }

  const user = decoded(url.username)
  const pass = decoded(url.password)
  if (user === null || pass === null) return invalid("malformed")
  if (Boolean(user) !== Boolean(pass)) return invalid("credentials_incomplete")
  if (user && tls === "none") return invalid("credentials_without_tls")

  return { ok: true, transport: { kind: "smtp", host, port, tls, ...(user ? { auth: { user, pass } } : {}) } }
}

function parseSesUrl(url: URL): ParsedEmailUrl {
  if (url.username || url.password) return invalid("credentials_not_allowed")
  if (url.port) return invalid("unsupported_option")
  const region = url.hostname.toLowerCase()
  if (!AWS_REGION.test(region)) return invalid("invalid_region")

  let configurationSet: string | undefined
  for (const [key, value] of url.searchParams) {
    if (key !== "configurationSet" || configurationSet !== undefined || !SES_CONFIGURATION_SET.test(value)) return invalid("unsupported_option")
    configurationSet = value
  }
  return { ok: true, transport: { kind: "ses", region, ...(configurationSet ? { configurationSet } : {}) } }
}

/**
 * Parses `EMAIL_URL`, the one setting that names the mail transport:
 * - `smtp://[user:password@]host[:port]`: SMTP submission (RFC 6409) on port 587 by default, required to upgrade with STARTTLS.
 * - `smtp://host[:port]?tls=none`: a relay on a trusted network that takes no TLS and no credentials.
 * - `smtps://[user:password@]host[:port]`: TLS from the first byte (RFC 8314), port 465 by default.
 * - `ses://REGION[?configurationSet=NAME]`: Amazon SES's API with the AWS SDK's default credentials, such as an IAM role.
 * See https://datatracker.ietf.org/doc/html/rfc8314 for why TLS is required.
 */
export function parseEmailUrl(raw: string): ParsedEmailUrl {
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    return invalid("malformed")
  }
  if ((url.pathname && url.pathname !== "/") || url.hash) return invalid("malformed")
  if (url.protocol === "smtp:") return parseSmtpUrl(url, false)
  if (url.protocol === "smtps:") return parseSmtpUrl(url, true)
  if (url.protocol === "ses:") return parseSesUrl(url)
  return invalid("unsupported_scheme")
}

/**
 * Picks the transport: `EMAIL_URL` when set, then the legacy `SMTP_HOST`, then `RESEND_API_KEY`, then the
 * development sink. The legacy settings keep their exact behavior, including opportunistic STARTTLS.
 */
export function resolveEmailTransport(settings: EmailTransportSettings): ResolvedEmailTransport {
  const url = settings.url?.trim()
  if (url) {
    const parsed = parseEmailUrl(url)
    return parsed.ok ? { status: "ready", source: "url", transport: parsed.transport } : { status: "invalid", problem: parsed.problem }
  }

  const smtp = settings.smtp
  const host = smtp?.host?.trim()
  if (smtp && host) {
    return {
      status: "ready",
      source: "legacy",
      transport: {
        kind: "smtp",
        host,
        port: smtp.port ?? SMTP_SUBMISSION_PORT,
        tls: smtp.secure ? "implicit" : "opportunistic",
        ...(smtp.user ? { auth: { user: smtp.user, pass: smtp.pass } } : {}),
      },
    }
  }

  const apiKey = settings.resendApiKey?.trim()
  if (apiKey) return { status: "ready", source: "legacy", transport: { kind: "resend", apiKey } }
  return settings.devMode ? { status: "dev" } : { status: "none" }
}
