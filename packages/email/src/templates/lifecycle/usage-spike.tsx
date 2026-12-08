import React from "react"
import { Button, Heading, Link, Text } from "@react-email/components"
import { ReminderLayout, reminderStyles as styles } from "../lifecycle-reminders.js"

export type UsageSpikeEmailProps = {
  organizationName: string
  spend: string
  dailyAverage: string
  percentIncrease: string
  contributors: readonly { model: string; spend: string; increase: string }[]
  usageLink: string
  unsubscribeLink: string
}

export const usageSpikeSubject = (_props: UsageSpikeEmailProps) => "Your AI Gateway spend jumped"

export function UsageSpikeEmail(props: UsageSpikeEmailProps) {
  const { organizationName, spend, dailyAverage, percentIncrease, contributors, usageLink, unsubscribeLink } = props
  return (
    <ReminderLayout
      preview={`${organizationName} spent ${spend} through AI Gateway in 24 hours`}
      footer={<>You received this because you administer {organizationName} on OpenWork. <Link href={unsubscribeLink} style={styles.footerLink}>Unsubscribe from usage alerts</Link></>}
    >
      <Heading style={styles.heading}>{usageSpikeSubject(props)}</Heading>
      <Text style={styles.text}>
        {organizationName} spent {spend} through AI Gateway in 24 hours, up {percentIncrease}% from the previous seven-day average of {dailyAverage} a day.
      </Text>
      {contributors.length > 0 && (
        <Text style={styles.text}>
          <strong style={styles.strong}>Models with the biggest increases</strong>
          {contributors.map(({ model, spend, increase }) => (
            <React.Fragment key={model}><br />{model}: {spend}, up {increase} from its daily average</React.Fragment>
          ))}
        </Text>
      )}
      <Text style={styles.text}>Open AI Gateway and select {organizationName} to review the spend. You can set a spending limit on the Limits tab.</Text>
      <Button href={usageLink} style={styles.button}>Review Gateway spend</Button>
    </ReminderLayout>
  )
}
