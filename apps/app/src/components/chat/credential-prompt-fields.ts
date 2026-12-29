import { isJsonSecret, isPlainSecret } from "@openwork/ui/secret-input"
import type { CredentialPromptTarget } from "@openwork/types/den/credential-prompt"
import { t } from "@/i18n"

export type PromptField = {
  id: string
  label: string
  kind: "identifier" | "secret" | "json"
  optional?: boolean
}

export function promptFields(target: CredentialPromptTarget): PromptField[] {
  if (target.type !== "gateway_provider_credential") return [{ id: "apiKey", label: t("extensions.add_mcp_api_key_label"), kind: "secret" }]
  if (target.credentialKind === "aws_keys") {
    return [
      { id: "accessKeyId", label: t("chat.access_key_id"), kind: "identifier" },
      { id: "secretAccessKey", label: t("chat.secret_access_key"), kind: "secret" },
      { id: "sessionToken", label: t("chat.session_token_optional"), kind: "secret", optional: true },
    ]
  }
  if (target.credentialKind === "gcp_service_account") return [{ id: "serviceAccount", label: t("chat.service_account_key_json"), kind: "json" }]
  return (target.envNames ?? []).map((name) => ({ id: name, label: name, kind: "secret", optional: true }))
}

export function promptFieldsProblem(target: CredentialPromptTarget, values: Record<string, string>): string | null {
  const fields = promptFields(target)
  if (target.type === "gateway_provider_credential" && target.credentialKind === "api_key_map") {
    const entered = fields.filter((field) => values[field.id])
    if (!entered.length) return t("chat.enter_at_least_one_key")
    return entered.every((field) => isPlainSecret(values[field.id] ?? "")) ? null : t("chat.enter_only_the_keys_without_spaces_or")
  }
  for (const field of fields) {
    const value = values[field.id] ?? ""
    if (!value) {
      if (field.optional) continue
      return t("chat.enter_the", { label: field.label.toLowerCase() })
    }
    if (field.kind === "json" && !isJsonSecret(value)) return t("chat.paste_the_whole_key_file_it_starts")
    if (field.kind !== "json" && !isPlainSecret(value)) return field.kind === "identifier" ? t("chat.check_the", { label: field.label.toLowerCase() }) : t("chat.enter_only_the_key_without_spaces_or")
  }
  return null
}

export type GatewayCredentialBody =
  | { credential: { kind: "aws_keys" | "gcp_service_account"; secret: string } }
  | { apiKeys: Record<string, string> }

export function gatewayCredentialBody(target: Extract<CredentialPromptTarget, { type: "gateway_provider_credential" }>, values: Record<string, string>): GatewayCredentialBody {
  if (target.credentialKind === "aws_keys") {
    return { credential: { kind: "aws_keys", secret: JSON.stringify({
      accessKeyId: values.accessKeyId ?? "",
      secretAccessKey: values.secretAccessKey ?? "",
      ...(values.sessionToken ? { sessionToken: values.sessionToken } : {}),
    }) } }
  }
  if (target.credentialKind === "gcp_service_account") return { credential: { kind: "gcp_service_account", secret: values.serviceAccount ?? "" } }
  return { apiKeys: Object.fromEntries((target.envNames ?? []).flatMap((name) => values[name] ? [[name, values[name]]] : [])) }
}
