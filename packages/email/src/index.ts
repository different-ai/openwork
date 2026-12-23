export {
  EMAIL_SEND_TIMEOUT_MS,
  EmailSendError,
  sendEmail,
  smtpTransportOptions,
  type EmailProvider,
  type EmailSendConfig,
  type SendEmailInput,
  type SmtpEmailConfig,
} from "./send-email.js"
export { renderEmailHtml } from "./render-email.js"
export { sesClientFor, type SesClient } from "./ses-client.js"
export {
  describeEmailUrlProblem,
  parseEmailUrl,
  resolveEmailTransport,
  type EmailTransport,
  type EmailTransportSettings,
  type EmailUrlProblem,
  type ParsedEmailUrl,
  type ResendTransport,
  type ResolvedEmailTransport,
  type SesTransport,
  type SmtpTls,
  type SmtpTransport,
} from "./transport.js"
export {
  emailSender,
  emailSenderDomain,
  RESEND_DOMAINS_URL,
  verifyEmailTransport,
  type EmailTransportCheck,
  type EmailTransportOutcome,
  type SmtpVerifyOptions,
  type SmtpVerifyTransport,
  type VerifyEmailTransportOptions,
} from "./verify-email.js"
export {
  emailSubjects,
  emailReplyTo,
  renderEmailTemplate,
  type EmailTemplate,
  type EmailTemplateProps,
  type ClaimReminderEmailProps,
  type DownloadLinkEmailProps,
  type FeedbackEmailProps,
  type OrganizationInviteEmailProps,
  type PasswordResetEmailProps,
  type SandboxTrialEndedEmailProps,
  type TeamNudgeEmailProps,
  type VerificationEmailProps,
} from "./templates/index.js"
