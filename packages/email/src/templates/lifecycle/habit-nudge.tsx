import React from "react"
import { Heading, Link, Text } from "@react-email/components"
import { ReminderLayout, reminderStyles as styles } from "../lifecycle-reminders.js"

// Placeholder copy until the campaign is implemented.
export type HabitNudgeEmailProps = {
  unsubscribeLink: string
}

export const habitNudgeSubject = (_props: HabitNudgeEmailProps) => "OpenWork"

export function HabitNudgeEmail({ unsubscribeLink }: HabitNudgeEmailProps) {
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
