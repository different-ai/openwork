import { assertPublicUrl, PrivateUrlError } from "../capability-sources/url-guard.js"

function loopbackHost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "localhost." || hostname === "[::1]" || /^127(?:\.\d+){3}$/.test(hostname)
}

export function parseSandboxLinkAddress(raw: string, allowLoopbackHttp: boolean): string | null {
  const url = URL.parse(raw)
  if (!url || (url.protocol !== "https:" && !(url.protocol === "http:" && allowLoopbackHttp && loopbackHost(url.hostname)))) return null
  if (url.username || url.password || url.href.includes("?") || url.href.includes("#")) return null
  const normalized = url.href.replace(/\/+$/, "")
  return normalized.length > 512 ? null : normalized
}

export async function normalizeSandboxLinkAddress(raw: string, allowPrivateAddresses: boolean): Promise<string | null> {
  const normalized = parseSandboxLinkAddress(raw, allowPrivateAddresses)
  if (normalized === null || allowPrivateAddresses) return normalized
  try {
    await assertPublicUrl(normalized)
  } catch (error) {
    if (error instanceof PrivateUrlError) return null
    throw error
  }
  return normalized
}
