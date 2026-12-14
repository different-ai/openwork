import React from "react"
import { Body, Button, Container, Head, Heading, Html, Preview, Text } from "@react-email/components"

export type NotificationEmailProps = { title: string; message: string; link: string | null }

export function NotificationEmail({ title, message, link }: NotificationEmailProps) {
  return <Html><Head /><Preview>{title}</Preview><Body><Container>
    <Heading>{title}</Heading>
    {message.split("\n").filter((line) => line.trim()).map((line, index) => <Text key={index}>{line}</Text>)}
    {link ? <Button href={link}>Open</Button> : null}
    <Text>Sent to you by OpenWork from one of your chats, Automations or agents.</Text>
  </Container></Body></Html>
}
