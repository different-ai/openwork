import type { BrowserSecretKind } from "@openwork/types/desktop-ipc"

const labels: Record<BrowserSecretKind, string> = {
  password: "Password",
  code: "One-time code",
  token: "API key or token",
}

export function browserSecretKindLabel(kind: BrowserSecretKind): string {
  return labels[kind] ?? "Secret"
}
