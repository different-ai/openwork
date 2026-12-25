import type { BrowserSecretKind } from "@openwork/types/desktop-ipc"
import { t } from "@/i18n"

const labels: Record<BrowserSecretKind, string> = {
  get password() { return t("session.password"); },
  get code() { return t("session.one_time_code"); },
  get token() { return t("session.api_key_or_token"); },
}

export function browserSecretKindLabel(kind: BrowserSecretKind): string {
  return labels[kind] ?? t("session.secret")
}
