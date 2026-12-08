import React from "react"
import { Button, Heading, Link, Text } from "@react-email/components"
import { ReminderLayout, reminderStyles as styles } from "../lifecycle-reminders.js"

export type HabitNudgeEmailProps = {
  trigger: "duplicate_personal_connector"
  organizationName: string
  connectorName: string
  memberCount: number
  lookbackDays: number
  docsLink: string
  unsubscribeLink: string
}

export const habitNudgeSubject = (_props: HabitNudgeEmailProps) => "Set up one connector for your team"

export function HabitNudgeEmail(props: HabitNudgeEmailProps) {
  const { organizationName, connectorName, memberCount, lookbackDays, docsLink, unsubscribeLink } = props
  const firstLine = `In the last ${lookbackDays} days, ${memberCount} people in ${organizationName} each added and signed in to ${connectorName} separately.`
  return (
    <ReminderLayout
      preview={firstLine}
      footer={<>You received this because you own an OpenWork organization where people added the same connector separately. <Link href={unsubscribeLink} style={styles.footerLink}>Unsubscribe from these tips</Link></>}
    >
      <Heading style={styles.heading}>{firstLine}</Heading>
      <Text style={styles.text}>
        In Manage › Connectors, click Add connector and set it up once. Choose Each person signs in, then use Who can use it to give access to the people or teams that need it.
      </Text>
      <Button href={docsLink} style={styles.button}>See how to share a connector</Button>
    </ReminderLayout>
  )
}
