import React from "react"
import { Heading, Link, Text } from "@react-email/components"
import { ReminderLayout, reminderStyles as styles } from "../lifecycle-reminders.js"

// Placeholder copy until the campaign is implemented.
export type AutoAllowanceWarningEmailProps = {
  unsubscribeLink: string
}

export const autoAllowanceWarningSubject = (_props: AutoAllowanceWarningEmailProps) => "OpenWork"

export function AutoAllowanceWarningEmail({ unsubscribeLink }: AutoAllowanceWarningEmailProps) {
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
