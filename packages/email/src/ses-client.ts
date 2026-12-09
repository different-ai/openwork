import { SESv2Client } from "@aws-sdk/client-sesv2"

/** The part of SESv2Client that sending and the readiness check use, so tests can stand in for SES. */
export type SesClient = {
  send(command: unknown, options?: { abortSignal?: AbortSignal }): Promise<unknown>
}

const SES_REQUEST_TIMEOUT_MS = 10_000
const clients = new Map<string, SESv2Client>()

/** One client per region, so the SDK resolves and caches the IAM role's credentials once. */
export function sesClientFor(region: string): SESv2Client {
  const existing = clients.get(region)
  if (existing) return existing
  const client = new SESv2Client({
    region,
    requestHandler: { connectionTimeout: SES_REQUEST_TIMEOUT_MS, requestTimeout: SES_REQUEST_TIMEOUT_MS },
  })
  clients.set(region, client)
  return client
}
