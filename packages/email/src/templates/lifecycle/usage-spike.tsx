import React from "react"
import { Heading, Link, Text } from "@react-email/components"
import { ReminderLayout, reminderStyles as styles } from "../lifecycle-reminders.js"

// Placeholder copy until the campaign is implemented.
export type UsageSpikeEmailProps = {
  unsubscribeLink: string
}

export const usageSpikeSubject = (_props: UsageSpikeEmailProps) => "OpenWork"

export function UsageSpikeEmail({ unsubscribeLink }: UsageSpikeEmailProps) {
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
