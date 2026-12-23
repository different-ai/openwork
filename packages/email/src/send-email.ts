import { SendEmailCommand } from "@aws-sdk/client-sesv2"
import nodemailer from "nodemailer"
import { Resend } from "resend"
import { sesClientFor, type SesClient } from "./ses-client.js"
import type { EmailTemplate, EmailTemplateProps } from "./templates/index.js"
import { describeEmailUrlProblem, resolveEmailTransport, type SesTransport, type SmtpTransport } from "./transport.js"

export type EmailProvider = "dev" | "resend" | "nodemailer" | "ses"

export type SmtpEmailConfig = {
  host?: string
  port?: number
  user?: string
  pass?: string
  secure?: boolean
}

export type EmailSendConfig = {
  from?: string
  url?: string
  resendApiKey?: string
  smtp?: SmtpEmailConfig
  devMode?: boolean
  sendTimeoutMs?: number
  sesClient?: (region: string) => SesClient
}

/** How long one send may take before its outcome is reported as unknown. */
export const EMAIL_SEND_TIMEOUT_MS = 10_000

class EmailSendTimeout extends Error {
  constructor(timeoutMs: number) {
    super(`no answer from the email service within ${timeoutMs} ms`)
    this.name = "EmailSendTimeout"
  }
}

function withinSendTimeout<T>(operation: Promise<T>, timeoutMs: number, onTimeout: () => void): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      onTimeout()
      reject(new EmailSendTimeout(timeoutMs))
    }, timeoutMs)
  })
  return Promise.race([operation, timeout]).finally(() => clearTimeout(timer))
}

export class EmailSendError extends Error {
  readonly reason: "email_not_configured" | "resend_rejected" | "resend_network" | "nodemailer_rejected"
  readonly template: EmailTemplate
  readonly recipient: string
  readonly detail?: string

  constructor(input: {
    template: EmailTemplate
    reason: EmailSendError["reason"]
    recipient: string
    detail?: string
  }) {
    super(`[${input.template}] email for ${input.recipient} failed: ${input.reason}${input.detail ? ` (${input.detail})` : ""}`)
    this.name = "EmailSendError"
    this.reason = input.reason
    this.template = input.template
    this.recipient = input.recipient
    this.detail = input.detail
  }
}

function emailNotConfigured(input: {
  template: EmailTemplate
  recipient: string
  detail: string
}) {
  return new EmailSendError({
    template: input.template,
    reason: "email_not_configured",
    recipient: input.recipient,
    detail: input.detail,
  })
}

export type SendEmailInput<Template extends EmailTemplate = EmailTemplate> = {
  to: string
  template: Template
  props: EmailTemplateProps[Template]
  config: EmailSendConfig
  subject?: string
  headers?: Record<string, string>
}

type OutgoingMessage = {
  to: string
  subject: string
  replyTo?: string
  html: string
  text: string
  headers?: Record<string, string>
  template: EmailTemplate
  config: EmailSendConfig
}

const SMTP_NOT_CONFIGURED = "SMTP transactional email requires EMAIL_FROM and SMTP_HOST, or configure EMAIL_URL or RESEND_API_KEY"

export async function sendEmail<Template extends EmailTemplate>(input: SendEmailInput<Template>) {
  const to = input.to.trim()
  if (!to) {
    return
  }

  const { emailReplyTo, emailSubjects, renderEmailTemplate } = await import("./templates/index.js")
  const subject = input.subject ?? emailSubjects[input.template](input.props)
  const replyTo = emailReplyTo[input.template](input.props)?.trim() || undefined
  const resolved = resolveEmailTransport(input.config)

  if (resolved.status === "dev") {
    console.info(`[email] dev email payload for ${to}: ${JSON.stringify({ template: input.template, subject, replyTo, props: input.props })}`)
    return
  }
  if (resolved.status === "invalid") {
    throw emailNotConfigured({ template: input.template, recipient: to, detail: `EMAIL_URL is not valid: ${describeEmailUrlProblem(resolved.problem)}` })
  }
  if (resolved.status === "none") {
    throw emailNotConfigured({ template: input.template, recipient: to, detail: SMTP_NOT_CONFIGURED })
  }

  const { render } = await import("@react-email/render")
  const component = renderEmailTemplate(input.template, input.props)
  const [html, text] = await Promise.all([
    render(component),
    render(component, { plainText: true }),
  ])
  const message: OutgoingMessage = { to, subject, replyTo, html, text, headers: input.headers, template: input.template, config: input.config }
  const { transport } = resolved

  if (transport.kind === "resend") {
    await sendViaResend(message, transport.apiKey)
    return
  }
  if (transport.kind === "ses") {
    await sendViaSes(message, transport)
    return
  }
  await sendViaSmtp(message, transport)
}

async function sendViaResend(input: OutgoingMessage, apiKey: string) {
  const from = input.config.from
  if (!from) {
    throw emailNotConfigured({
      template: input.template,
      recipient: input.to,
      detail: "Resend transactional email requires EMAIL_FROM and RESEND_API_KEY",
    })
  }

  try {
    const resend = new Resend(apiKey)
    const result = await withinSendTimeout(resend.emails.send({
      from,
      to: input.to,
      subject: input.subject,
      replyTo: input.replyTo,
      html: input.html,
      text: input.text,
      ...(input.headers ? { headers: input.headers } : {}),
    }), input.config.sendTimeoutMs ?? EMAIL_SEND_TIMEOUT_MS, () => undefined)

    if (result.error) {
      throw new EmailSendError({
        template: input.template,
        reason: "resend_rejected",
        recipient: input.to,
        detail: result.error.message,
      })
    }
  } catch (error) {
    if (error instanceof EmailSendError) {
      throw error
    }
    const message = error instanceof Error ? error.message : "Unknown error"
    throw new EmailSendError({ template: input.template, reason: "resend_network", recipient: input.to, detail: message })
  }
}

/** Nodemailer options for one SMTP transport. The legacy settings map to exactly the options they always had. */
export function smtpTransportOptions(transport: SmtpTransport, timeoutMs: number) {
  return {
    host: transport.host,
    port: transport.port,
    secure: transport.tls === "implicit",
    requireTLS: transport.tls === "starttls",
    ignoreTLS: transport.tls === "none",
    auth: transport.auth,
    connectionTimeout: timeoutMs,
    greetingTimeout: timeoutMs,
    socketTimeout: timeoutMs,
  }
}

function senderOrThrow(input: OutgoingMessage, detail: string): string {
  if (input.config.from) return input.config.from
  throw emailNotConfigured({ template: input.template, recipient: input.to, detail })
}

function mailOptions(input: OutgoingMessage, from: string) {
  return {
    from,
    to: input.to,
    subject: input.subject,
    replyTo: input.replyTo,
    html: input.html,
    text: input.text,
    ...(input.headers ? { headers: input.headers } : {}),
  }
}

function nodemailerRejected(input: OutgoingMessage, error: unknown) {
  const message = error instanceof Error ? error.message : "Unknown error"
  return new EmailSendError({ template: input.template, reason: "nodemailer_rejected", recipient: input.to, detail: message })
}

async function sendViaSmtp(input: OutgoingMessage, transport: SmtpTransport) {
  const from = senderOrThrow(input, SMTP_NOT_CONFIGURED)
  const timeoutMs = input.config.sendTimeoutMs ?? EMAIL_SEND_TIMEOUT_MS
  try {
    const transporter = nodemailer.createTransport(smtpTransportOptions(transport, timeoutMs))
    await withinSendTimeout(transporter.sendMail(mailOptions(input, from)), timeoutMs, () => transporter.close())
  } catch (error) {
    throw nodemailerRejected(input, error)
  }
}

async function sendViaSes(input: OutgoingMessage, transport: SesTransport) {
  const from = senderOrThrow(input, "Amazon SES email requires EMAIL_FROM, an address or domain verified in SES")
  const timeoutMs = input.config.sendTimeoutMs ?? EMAIL_SEND_TIMEOUT_MS
  try {
    const sesClient = (input.config.sesClient ?? sesClientFor)(transport.region)
    const transporter = nodemailer.createTransport({ SES: { sesClient, SendEmailCommand } })
    const ses = transport.configurationSet ? { ses: { ConfigurationSetName: transport.configurationSet } } : {}
    await withinSendTimeout(transporter.sendMail({ ...mailOptions(input, from), ...ses }), timeoutMs, () => transporter.close())
  } catch (error) {
    throw nodemailerRejected(input, error)
  }
}
