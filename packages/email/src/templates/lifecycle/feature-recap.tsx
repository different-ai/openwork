import React from "react"
import { Button, Heading, Link, Text } from "@react-email/components"
import { ReminderLayout, reminderStyles as styles } from "../lifecycle-reminders.js"

export type FeatureRecapEmailProps = {
  featureName: string
  organizationName: string
  whatChanges: string
  docsUrl: string
  stats: readonly { label: string; value: string }[]
  unsubscribeLink: string
}

export const featureRecapSubject = ({ featureName }: FeatureRecapEmailProps) => `Your ${featureName} usage recap`

export function FeatureRecapEmail(props: FeatureRecapEmailProps) {
  return (
    <ReminderLayout
      preview={props.whatChanges}
      footer={
        <>
          You got this because you manage an organization that used {props.featureName}.{" "}
          <Link href={props.unsubscribeLink} style={styles.footerLink}>Unsubscribe from product updates</Link>
        </>
      }
    >
      <Heading style={styles.heading}>{featureRecapSubject(props)}</Heading>
      <Text style={styles.text}>
        <strong style={styles.strong}>{props.organizationName}, last 30 UTC calendar days</strong>
        {props.stats.map(({ label, value }) => <React.Fragment key={label}><br />{`${label}: ${value}`}</React.Fragment>)}
      </Text>
      <Text style={styles.text}>{props.whatChanges}</Text>
      <Button href={props.docsUrl} style={styles.button}>Read the docs</Button>
    </ReminderLayout>
  )
}
