import React from "react"
import { Button, Heading, Hr, Link, Text } from "@react-email/components"
import { ReminderLayout, reminderStyles as styles } from "../lifecycle-reminders.js"

export type OnboardingConnectEmailProps = {
  connectLink: string
  mcpUrl: string
  mcpDocsLink: string
  unsubscribeLink: string
}

export const onboardingConnectSubject = () => "Connect an app to OpenWork"

export function OnboardingConnectEmail({ connectLink, mcpUrl, mcpDocsLink, unsubscribeLink }: OnboardingConnectEmailProps) {
  return (
    <ReminderLayout
      preview="Let your agent work in Slack, Gmail, or Linear."
      footer={
        <>
          You received this because you ran a task in OpenWork. <Link href={unsubscribeLink} style={styles.footerLink}>Unsubscribe from onboarding emails</Link>
        </>
      }
    >
      <Heading style={styles.heading}>Connect an app to OpenWork</Heading>
      <Text style={styles.text}>
        Connect Slack, Gmail, or Linear so your agent can work in the apps you already use, not just with local files.
      </Text>
      <Button href={connectLink} style={styles.button}>Browse connectors</Button>
      <Hr style={styles.hr} />
      <Text style={styles.fallback}>
        Use Claude Code? Run <code style={styles.code}>{`claude mcp add --transport http openwork ${mcpUrl}`}</code> to use OpenWork there. <Link href={mcpDocsLink} style={styles.inlineLink}>Read the setup guide</Link>
      </Text>
    </ReminderLayout>
  )
}
