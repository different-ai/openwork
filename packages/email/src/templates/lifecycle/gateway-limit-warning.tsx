import React from "react"
import { Button, Heading, Link, Text } from "@react-email/components"
import { ReminderLayout, reminderStyles as styles } from "../lifecycle-reminders.js"

export type GatewayLimitWarningEmailProps = {
  organizationName: string
  limitName: string
  providerName?: string
  periodLabel: string
  percentUsed: number
  hardLimit: boolean
  used: string
  allowance: string
  resetsAtLabel: string
  usageLink: string
  unsubscribeLink: string
}

export const gatewayLimitWarningSubject = ({ percentUsed }: GatewayLimitWarningEmailProps) =>
  `You’ve used ${percentUsed}% of your AI Gateway limit`

export function GatewayLimitWarningEmail(props: GatewayLimitWarningEmailProps) {
  const { organizationName, limitName, providerName, periodLabel, used, allowance, resetsAtLabel, usageLink, unsubscribeLink } = props
  const subject = gatewayLimitWarningSubject(props)
  return (
    <ReminderLayout
      preview={subject}
      footer={<>You received this because you’re close to an AI Gateway limit set by {organizationName}. <Link href={unsubscribeLink} style={styles.footerLink}>Unsubscribe from usage alerts</Link></>}
    >
      <Heading style={styles.heading}>{subject}</Heading>
      <Text style={styles.text}>
        You’ve used {used} of your {allowance} {periodLabel} limit ({limitName}{providerName ? ` for ${providerName}` : ""}) in {organizationName}. It resets {resetsAtLabel}.
      </Text>
      <Text style={styles.text}>
        {props.hardLimit ? "Requests covered by this limit will stop if you reach it." : "This limit doesn’t stop requests."}{" "}
        If you need more before it resets, ask an admin in {organizationName} to raise it.
      </Text>
      <Button href={usageLink} style={styles.button}>View my usage</Button>
    </ReminderLayout>
  )
}
