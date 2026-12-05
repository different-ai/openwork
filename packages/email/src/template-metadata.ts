import type { EmailTemplate, EmailTemplateProps } from "./templates/index.js"

export const emailSubjects: { [Template in EmailTemplate]: (props: EmailTemplateProps[Template]) => string } = {
  verification: ({ verificationCode }) => `Your OpenWork verification code is ${verificationCode}`,
  passwordReset: () => "Reset your OpenWork password",
  organizationInvite: ({ invitedByName, organizationName }) => `${invitedByName} invited you to join ${organizationName} on OpenWork`,
  downloadLink: () => "Your OpenWork download link",
  feedback: ({ name, source }) => `OpenWork feedback from ${name}${source ? ` (${source})` : ""}`,
  claimReminder: ({ organizationName }) => `Claim ${organizationName} before it expires`,
  cloudCodingLinkGithub: () => "Link your GitHub account",
  cloudCodingAdminRequest: ({ requesterName }) => `${requesterName} asked to use Cloud coding`,
  teamNudge: ({ organizationName }) => `Bring your team into ${organizationName}`,
  sandboxTrialEnded: ({ organizationName }) => `Your ${organizationName} trial has ended`,
  notification: ({ title }) => title,
}

export const emailReplyTo: { [Template in EmailTemplate]: (props: EmailTemplateProps[Template]) => string | undefined } = {
  verification: () => undefined,
  passwordReset: () => undefined,
  organizationInvite: ({ supportEmail, invitedByEmail }) => supportEmail || invitedByEmail || undefined,
  downloadLink: () => undefined,
  feedback: ({ email }) => email,
  claimReminder: () => undefined,
  cloudCodingLinkGithub: () => undefined,
  cloudCodingAdminRequest: () => undefined,
  teamNudge: () => undefined,
  sandboxTrialEnded: () => undefined,
  notification: () => undefined,
}
