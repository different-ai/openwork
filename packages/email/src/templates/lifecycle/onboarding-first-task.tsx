import React from "react"
import { Button, Heading, Link, Text } from "@react-email/components"
import { ReminderLayout, reminderStyles as styles } from "../lifecycle-reminders.js"

export type OnboardingFirstTaskEmailProps = {
  unsubscribeLink: string
  /** Present when the person already signed in from OpenWork Desktop. */
  openLink?: string
}

export const onboardingFirstTaskSubject = (_props: OnboardingFirstTaskEmailProps) => "Turn your notes into an action plan"

export function OnboardingFirstTaskEmail({ openLink, unsubscribeLink }: OnboardingFirstTaskEmailProps) {
  return (
    <ReminderLayout
      preview="Try one prompt in OpenWork and get a file you can use."
      footer={
        <>
          You got this email because you recently signed up for OpenWork. <Link href={unsubscribeLink} style={styles.footerLink}>Unsubscribe from onboarding emails</Link>
        </>
      }
    >
      <Heading style={styles.heading}>Turn your notes into an action plan</Heading>
      <Text style={styles.text}>
        {openLink ? "Open OpenWork Desktop" : "Download and open OpenWork"}, then pick a folder with meeting notes.
        Choose Auto, a free model with a weekly allowance, and paste this into a new chat:
      </Text>
      <Text style={styles.text}>
        Read the notes in this folder, pull out the decisions and who owns each next step, and save them in action-plan.md.
      </Text>
      <Button href={openLink ?? "https://openworklabs.com/download"} style={styles.button}>
        {openLink ? "Go to your workspace" : "Download OpenWork"}
      </Button>
    </ReminderLayout>
  )
}
