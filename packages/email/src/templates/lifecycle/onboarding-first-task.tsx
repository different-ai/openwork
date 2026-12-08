import React from "react"
import { Heading, Link, Text } from "@react-email/components"
import { ReminderLayout, reminderStyles as styles } from "../lifecycle-reminders.js"

// Placeholder copy until the campaign is implemented.
export type OnboardingFirstTaskEmailProps = {
  unsubscribeLink: string
}

export const onboardingFirstTaskSubject = (_props: OnboardingFirstTaskEmailProps) => "OpenWork"

export function OnboardingFirstTaskEmail({ unsubscribeLink }: OnboardingFirstTaskEmailProps) {
  return (
    <ReminderLayout
      preview="OpenWork"
      footer={<><Link href={unsubscribeLink} style={styles.footerLink}>Unsubscribe</Link></>}
    >
      <Heading style={styles.heading}>OpenWork</Heading>
      <Text style={styles.text}>OpenWork</Text>
    </ReminderLayout>
  )
}
