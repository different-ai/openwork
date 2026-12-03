import { SandboxTrialEndedEmail, type SandboxTrialEndedEmailProps } from "../src/templates/lifecycle-reminders"

export default function SandboxTrialEndedPreview(props: SandboxTrialEndedEmailProps) {
  return <SandboxTrialEndedEmail {...props} />
}

SandboxTrialEndedPreview.PreviewProps = {
  organizationName: "OpenWork Preview",
  bookingLink: "https://openworklabs.com/enterprise#book",
  unsubscribeLink: "https://api.openworklabs.com/v1/email/unsubscribe?email=ada%40example.com&token=preview",
} satisfies SandboxTrialEndedEmailProps
