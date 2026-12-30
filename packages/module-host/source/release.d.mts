export function readRelease(folder: string, approval?: string): {
  review: { organizationId: string }
  digest: string
  client: string
  server: string
}
