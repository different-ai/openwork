import { createElement, type ReactElement } from "react"
import { CloudCodingLinkGithub, type CloudCodingLinkGithubProps } from "./cloud-coding-link-github.js"
import { CloudCodingAdminRequest, type CloudCodingAdminRequestProps } from "./cloud-coding-admin-request.js"
import { NotificationEmail, type NotificationEmailProps } from "./notification.js"
import { DownloadLinkEmail, type DownloadLinkEmailProps } from "./download-link.js"
import { FeedbackEmail, type FeedbackEmailProps } from "./feedback.js"
import { ClaimReminderEmail, SandboxTrialEndedEmail, TeamNudgeEmail, type ClaimReminderEmailProps, type SandboxTrialEndedEmailProps, type TeamNudgeEmailProps } from "./lifecycle-reminders.js"
import { OnboardingFirstTaskEmail, onboardingFirstTaskSubject, type OnboardingFirstTaskEmailProps } from "./lifecycle/onboarding-first-task.js"
import { OnboardingConnectEmail, onboardingConnectSubject, type OnboardingConnectEmailProps } from "./lifecycle/onboarding-connect.js"
import { OnboardingUpgradeEmail, onboardingUpgradeSubject, type OnboardingUpgradeEmailProps } from "./lifecycle/onboarding-upgrade.js"
import { AutoAllowanceWarningEmail, autoAllowanceWarningSubject, type AutoAllowanceWarningEmailProps } from "./lifecycle/auto-allowance-warning.js"
import { GatewayLimitWarningEmail, gatewayLimitWarningSubject, type GatewayLimitWarningEmailProps } from "./lifecycle/gateway-limit-warning.js"
import { UsageSpikeEmail, usageSpikeSubject, type UsageSpikeEmailProps } from "./lifecycle/usage-spike.js"
import { HabitNudgeEmail, habitNudgeSubject, type HabitNudgeEmailProps } from "./lifecycle/habit-nudge.js"
import { FeatureRecapEmail, featureRecapSubject, type FeatureRecapEmailProps } from "./lifecycle/feature-recap.js"
import { OrganizationInviteEmail, type OrganizationInviteEmailProps } from "./organization-invite.js"
import { PasswordResetEmail, type PasswordResetEmailProps } from "./password-reset.js"
import { VerificationEmail, verificationEmailSubject, type VerificationEmailProps } from "./verification.js"

export type { DownloadLinkEmailProps } from "./download-link.js"
export type { FeedbackEmailProps } from "./feedback.js"
export type { NotificationEmailProps } from "./notification.js"
export type { ClaimReminderEmailProps, SandboxTrialEndedEmailProps, TeamNudgeEmailProps } from "./lifecycle-reminders.js"
export type { OnboardingFirstTaskEmailProps } from "./lifecycle/onboarding-first-task.js"
export type { OnboardingConnectEmailProps } from "./lifecycle/onboarding-connect.js"
export type { OnboardingUpgradeEmailProps } from "./lifecycle/onboarding-upgrade.js"
export type { AutoAllowanceWarningEmailProps } from "./lifecycle/auto-allowance-warning.js"
export type { GatewayLimitWarningEmailProps } from "./lifecycle/gateway-limit-warning.js"
export type { UsageSpikeEmailProps } from "./lifecycle/usage-spike.js"
export type { HabitNudgeEmailProps } from "./lifecycle/habit-nudge.js"
export type { FeatureRecapEmailProps } from "./lifecycle/feature-recap.js"
export type { OrganizationInviteEmailProps } from "./organization-invite.js"
export type { PasswordResetEmailProps } from "./password-reset.js"
export type { VerificationEmailProps, VerificationEmailPurpose } from "./verification.js"

export type EmailTemplateProps = {
  verification: VerificationEmailProps
  passwordReset: PasswordResetEmailProps
  organizationInvite: OrganizationInviteEmailProps
  downloadLink: DownloadLinkEmailProps
  feedback: FeedbackEmailProps
  claimReminder: ClaimReminderEmailProps
  cloudCodingLinkGithub: CloudCodingLinkGithubProps
  cloudCodingAdminRequest: CloudCodingAdminRequestProps
  teamNudge: TeamNudgeEmailProps
  sandboxTrialEnded: SandboxTrialEndedEmailProps
  notification: NotificationEmailProps
  onboardingFirstTask: OnboardingFirstTaskEmailProps
  onboardingConnect: OnboardingConnectEmailProps
  onboardingUpgrade: OnboardingUpgradeEmailProps
  autoAllowanceWarning: AutoAllowanceWarningEmailProps
  gatewayLimitWarning: GatewayLimitWarningEmailProps
  usageSpike: UsageSpikeEmailProps
  habitNudge: HabitNudgeEmailProps
  featureRecap: FeatureRecapEmailProps
}

export type EmailTemplate = keyof EmailTemplateProps

export const emailSubjects: { [Template in EmailTemplate]: (props: EmailTemplateProps[Template]) => string } = {
  verification: (props) => verificationEmailSubject(props),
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
  onboardingFirstTask: onboardingFirstTaskSubject,
  onboardingConnect: onboardingConnectSubject,
  onboardingUpgrade: onboardingUpgradeSubject,
  autoAllowanceWarning: autoAllowanceWarningSubject,
  gatewayLimitWarning: gatewayLimitWarningSubject,
  usageSpike: usageSpikeSubject,
  habitNudge: habitNudgeSubject,
  featureRecap: featureRecapSubject,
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
  onboardingFirstTask: () => undefined,
  onboardingConnect: () => undefined,
  onboardingUpgrade: () => undefined,
  autoAllowanceWarning: () => undefined,
  gatewayLimitWarning: () => undefined,
  usageSpike: () => undefined,
  habitNudge: () => undefined,
  featureRecap: () => undefined,
}

const emailRenderers: { [Template in EmailTemplate]: (props: EmailTemplateProps[Template]) => ReactElement } = {
  verification: (props) => createElement(VerificationEmail, props),
  passwordReset: (props) => createElement(PasswordResetEmail, props),
  organizationInvite: (props) => createElement(OrganizationInviteEmail, props),
  downloadLink: (props) => createElement(DownloadLinkEmail, props),
  feedback: (props) => createElement(FeedbackEmail, props),
  claimReminder: (props) => createElement(ClaimReminderEmail, props),
  cloudCodingLinkGithub: (props) => createElement(CloudCodingLinkGithub, props),
  cloudCodingAdminRequest: (props) => createElement(CloudCodingAdminRequest, props),
  teamNudge: (props) => createElement(TeamNudgeEmail, props),
  sandboxTrialEnded: (props) => createElement(SandboxTrialEndedEmail, props),
  notification: (props) => createElement(NotificationEmail, props),
  onboardingFirstTask: (props) => createElement(OnboardingFirstTaskEmail, props),
  onboardingConnect: (props) => createElement(OnboardingConnectEmail, props),
  onboardingUpgrade: (props) => createElement(OnboardingUpgradeEmail, props),
  autoAllowanceWarning: (props) => createElement(AutoAllowanceWarningEmail, props),
  gatewayLimitWarning: (props) => createElement(GatewayLimitWarningEmail, props),
  usageSpike: (props) => createElement(UsageSpikeEmail, props),
  habitNudge: (props) => createElement(HabitNudgeEmail, props),
  featureRecap: (props) => createElement(FeatureRecapEmail, props),
}

export function renderEmailTemplate<Template extends EmailTemplate>(
  template: Template,
  props: EmailTemplateProps[Template],
): ReactElement {
  return emailRenderers[template](props)
}
