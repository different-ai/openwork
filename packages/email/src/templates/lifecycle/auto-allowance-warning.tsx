import React from "react"
import { Button, Heading, Link, Text } from "@react-email/components"
import { ReminderLayout, reminderStyles as styles } from "../lifecycle-reminders.js"

export type AutoAllowanceWarningEmailProps = {
  percent: number
  resetsAtLabel: string
  usageLink: string
  unsubscribeLink: string
}

export const autoAllowanceWarningSubject = ({ percent }: AutoAllowanceWarningEmailProps) =>
  `You've used ${percent}% of your weekly Auto allowance`

export function AutoAllowanceWarningEmail(props: AutoAllowanceWarningEmailProps) {
  const { percent, resetsAtLabel, usageLink, unsubscribeLink } = props
  return (
    <ReminderLayout
      preview={autoAllowanceWarningSubject(props)}
      footer={<>You received this because your Auto allowance is nearly used up. <Link href={unsubscribeLink} style={styles.footerLink}>Unsubscribe from usage alerts</Link></>}
    >
      <Heading style={styles.heading}>Your Auto allowance is nearly used up</Heading>
      <Text style={styles.text}>You&apos;ve used {percent}% of your weekly allowance for Auto, a free model. It resets on {resetsAtLabel}.</Text>
      <Text style={styles.text}>If you run out, you can wait for the reset. To keep working now, switch to another model or connect your own provider in Settings → AI Providers if your workspace allows it.</Text>
      <Button href={usageLink} style={styles.button}>See my usage</Button>
    </ReminderLayout>
  )
}
