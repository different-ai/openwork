import React from "react"
import { Button, Link, Text } from "@react-email/components"
import { ReminderLayout, reminderStyles as styles } from "../lifecycle-reminders.js"

export type OnboardingUpgradeEmailProps = {
  organizationName: string
  taskUsers: number
  billingLink: string
  unsubscribeLink: string
}

export const onboardingUpgradeSubject = ({ organizationName }: OnboardingUpgradeEmailProps) => `The Team plan for ${organizationName}`

export function OnboardingUpgradeEmail({ organizationName, taskUsers, billingLink, unsubscribeLink }: OnboardingUpgradeEmailProps) {
  const activity = `${taskUsers} people in ${organizationName} ran tasks in OpenWork in the last two weeks.`
  return (
    <ReminderLayout
      preview={activity}
      footer={
        <>
          You received this because you own {organizationName} in OpenWork. <Link href={unsubscribeLink} style={styles.footerLink}>Unsubscribe from onboarding emails</Link>
        </>
      }
    >
      <Text style={styles.text}>{activity}</Text>
      <Text style={styles.text}>
        If you need to invite more people or schedule tasks to run in the cloud, the Team plan adds both for $10 per person per month.
      </Text>
      <Button href={billingLink} style={styles.button}>View Team in Billing</Button>
    </ReminderLayout>
  )
}
