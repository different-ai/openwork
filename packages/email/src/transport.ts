export {
  EMAIL_SEND_TIMEOUT_MS,
  EmailSendError,
  sendEmail,
  type EmailProvider,
  type EmailSendConfig,
  type SendEmailInput,
  type SmtpEmailConfig,
} from "./send-email.js"
export {
  emailSenderDomain,
  RESEND_DOMAINS_URL,
  verifyEmailTransport,
  type EmailTransportCheck,
  type EmailTransportOutcome,
  type SmtpVerifyOptions,
  type SmtpVerifyTransport,
  type VerifyEmailTransportOptions,
} from "./verify-email.js"
export { emailSubjects, emailReplyTo } from "./template-metadata.js"
export type { EmailTemplate, EmailTemplateProps } from "./templates/index.js"
