"use client"

import { useId, useRef, useState, useSyncExternalStore } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import type { DynamicToolUIPart } from "ai"
import { Check, KeyRound, Loader2, Lock } from "lucide-react"
import type { CredentialPrompt } from "@openwork/types/den/credential-prompt"
import { DenApiError, createDenClient, readDenSettings } from "@/app/lib/den"
import { DEN_DASHBOARD_LINKS } from "@/app/lib/den-dashboard-links"
import { SecretField, type SecretFieldHandle } from "@/components/secret-field"
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { gatewayCredentialBody, promptFields, promptFieldsProblem } from "./credential-prompt-fields"
import { Button, buttonVariants } from "@/components/ui/button"
import { DenReauthNotice } from "@/react-app/domains/cloud/den-reauth-notice"
import { useDenAuth } from "@/react-app/domains/cloud/den-auth-provider"
import { useOptionalMessageList } from "./message-list-provider"
import { credentialPromptFromToolPart } from "./credential-prompt"
import { currentLocale, t } from "@/i18n"

export const CREDENTIAL_SAVED_CONTINUE_PROMPT = () => t("chat.credential_saved_continue_prompt")

const savedHere = new Set<string>()
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }
function markSaved(key: string) { savedHere.add(key); for (const listener of listeners) listener() }

type Phase = "entry" | "saving" | "reauth" | "denied" | "gone"

function targetKey(prompt: CredentialPrompt) {
  return JSON.stringify(prompt.target)
}

function denDashboardUrl(baseUrl: string, prompt: CredentialPrompt): string | null {
  try {
    const target = prompt.target
    const path = target.type === "gateway_provider_key" || target.type === "gateway_provider_credential"
      ? DEN_DASHBOARD_LINKS.gatewayProviders
      : target.type === "mcp_connection_member_key"
        ? `/dashboard/your-connections?connectionId=${encodeURIComponent(target.connectionId)}`
        : `/dashboard/mcp-connections/${encodeURIComponent(target.connectionId)}`
    const url = new URL(path, baseUrl)
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null
  } catch {
    return null
  }
}

function audienceLine(prompt: CredentialPrompt): string {
  const target = prompt.target
  if (target.type === "mcp_connection_member_key") return t("chat.only_for_you")
  if (target.type !== "mcp_connection_shared_switch") return t("chat.shared_with_people_who_can_use", { name: prompt.name })
  const { orgWide, memberCount, teamCount } = target.audience
  const who = orgWide ? t("chat.everyone_in_your_organization") : new Intl.ListFormat(currentLocale()).format([
    ...(memberCount ? [t("chat.people", { count: memberCount })] : []),
    ...(teamCount ? [t("chat.teams", { count: teamCount })] : []),
  ]) || t("chat.no_one_yet")
  return t("chat.replaces_each_persons_own_key_shared_with", { who })
}

function failureState(error: unknown, name: string): { phase: Phase; message: string | null } {
  if (error instanceof DenApiError) {
    if (error.status === 403 && error.code === "reauth") return { phase: "reauth", message: t("chat.confirm_its_you_then_enter_the_key") }
    if (error.status === 403) return { phase: "denied", message: null }
    if (error.status === 404) return { phase: "gone", message: null }
    if (error.code === "credential_rejected") return { phase: "entry", message: t("chat.didnt_accept_this_key_check_it_and", { name }) }
    if (error.status === 400) return { phase: "entry", message: t("chat.enter_only_the_key_without_spaces_or") }
    if (error.status === 409) return { phase: "entry", message: t("chat.changed_ask_the_agent_to_check_it", { name }) }
    if (error.status === 502) return { phase: "entry", message: t("chat.couldnt_reach_to_check_the_key_try", { name }) }
  }
  return { phase: "entry", message: t("chat.openwork_couldnt_confirm_the_key_was_saved") }
}

export function CredentialPromptCard({ part, continueToolCallId = part.toolCallId }: {
  part: DynamicToolUIPart
  continueToolCallId?: string
}) {
  const prompt = credentialPromptFromToolPart(part)
  const messageList = useOptionalMessageList()
  const auth = useDenAuth()
  const queryClient = useQueryClient()
  const fieldId = useId()
  const fields = useRef(new Map<string, SecretFieldHandle>())
  const identifiers = useRef(new Map<string, HTMLInputElement>())
  const filled = useRef(new Set<string>())
  const verifiedClient = useRef<ReturnType<typeof createDenClient> | null>(null)
  const [phase, setPhase] = useState<Phase>("entry")
  const [error, setError] = useState<string | null>(null)
  const [hasValue, setHasValue] = useState(false)
  const [replacing, setReplacing] = useState(false)
  const settings = readDenSettings()
  const organizationId = settings.activeOrgId?.trim() ?? ""
  const token = settings.authToken?.trim() ?? ""
  const signedIn = auth.isSignedIn && Boolean(token && organizationId)
  const key = prompt ? targetKey(prompt) : ""
  const local = useSyncExternalStore(subscribe, () => savedHere.has(key), () => false)
  const stored = useQuery({
    queryKey: ["den", "credential-prompt", organizationId, key],
    queryFn: async () => {
      if (!prompt) return false
      const client = createDenClient({ baseUrl: settings.baseUrl, token })
      if (prompt.target.type === "gateway_provider_key" || prompt.target.type === "gateway_provider_credential") {
        return client.gatewayCredentialSetReady(organizationId, prompt.target.inferenceProviderId, prompt.target.credentialSetId)
      }
      const target = prompt.target
      return (await client.listMcpConnections(organizationId, "usable")).some((connection) => connection.id === target.connectionId && (
        target.type === "mcp_connection_member_key" ? connection.connectedForMe
          : target.type === "mcp_connection_shared_switch" ? connection.credentialMode === "shared" && connection.connected
            : connection.connected))
    },
    enabled: signedIn && Boolean(prompt),
    staleTime: 30_000,
    retry: false,
  })
  if (!prompt) return null

  const name = prompt.name
  const readOnly = messageList?.readOnly === true
  const saved = local || stored.data === true
  const dashboardUrl = denDashboardUrl(settings.baseUrl, prompt)
  const blocked = !signedIn ? "signed_out" : readOnly ? "read_only" : phase === "denied" ? "denied" : phase === "gone" ? "gone" : null
  const showField = !blocked && phase !== "reauth" && (!saved || replacing)

  const specs = promptFields(prompt.target)
  const clearAll = () => {
    for (const handle of fields.current.values()) handle.clear()
    for (const input of identifiers.current.values()) input.value = ""
    filled.current.clear()
    setHasValue(false)
  }
  const save = async () => {
    if (phase === "saving") return
    const run = readDenSettings()
    let values: Record<string, string> = {}
    for (const spec of specs) {
      values[spec.id] = spec.kind === "identifier" ? identifiers.current.get(spec.id)?.value.trim() ?? "" : fields.current.get(spec.id)?.take() ?? ""
    }
    clearAll()
    for (const input of identifiers.current.values()) input.value = ""
    const problem = promptFieldsProblem(prompt.target, values)
    if (problem) {
      values = {}
      setError(problem)
      return
    }
    const value = values.apiKey ?? ""
    setPhase("saving")
    setError(null)
    try {
      const client = verifiedClient.current ?? createDenClient({ baseUrl: run.baseUrl, token: run.authToken?.trim() ?? "" })
      if (prompt.target.type === "gateway_provider_credential") {
        await client.saveGatewayProviderCredential(organizationId, prompt.target.inferenceProviderId, prompt.target.credentialSetId, gatewayCredentialBody(prompt.target, values))
      } else if (prompt.target.type === "mcp_connection_key") {
        await client.saveMcpConnectionSharedKey(organizationId, prompt.target.connectionId, value)
      } else if (prompt.target.type === "mcp_connection_shared_switch") {
        await client.saveMcpConnectionSharedKey(organizationId, prompt.target.connectionId, value, { expectedUpdatedAt: prompt.target.expectedUpdatedAt })
      } else if (prompt.target.type === "mcp_connection_member_key") {
        await client.setMyMcpCredential(organizationId, prompt.target.connectionId, value)
      } else if (prompt.target.type === "plugin_connection_key") {
        const { pluginId, configObjectId, serverName } = prompt.target
        await client.savePluginConnectionKey(organizationId, { pluginId, configObjectId, serverName, apiKey: value })
      } else {
        await client.saveGatewayProviderKey(organizationId, prompt.target.inferenceProviderId, prompt.target.credentialSetId, value)
      }
      values = {}
      const current = readDenSettings()
      if (current.authToken !== run.authToken || current.activeOrgId !== run.activeOrgId) throw new Error("account_changed")
      setReplacing(false)
      setPhase("entry")
      markSaved(key)
      void queryClient.invalidateQueries({ queryKey: ["den", "credential-prompt", organizationId, key] })
      messageList?.continueAfterConnection?.(continueToolCallId, CREDENTIAL_SAVED_CONTINUE_PROMPT())
    } catch (cause) {
      values = {}
      const next = failureState(cause, name)
      setPhase(next.phase)
      setError(next.message)
    }
  }

  const track = (id: string, has: boolean) => {
    if (has) filled.current.add(id)
    else filled.current.delete(id)
    setHasValue(filled.current.size > 0)
  }
  const plural = specs.length > 1 || prompt.target.type === "gateway_provider_credential"
  const settled = saved && !replacing
  const what = plural ? "credentials" : t("extensions.add_mcp_api_key_label")
  const title = settled ? (plural ? t("chat.credentials_saved", { name }) : t("chat.key_saved", { name }))
    : blocked === "denied" ? t("chat.an_admin_must_add_the_for", { what, name })
    : blocked === "gone" ? t("chat.is_no_longer_available", { name })
    : blocked ? (plural ? t("chat.credentials_for", { name }) : t("chat.api_key_for", { name }))
    : replacing ? t("chat.replace_the_for", { what, name })
    : prompt.target.type === "mcp_connection_shared_switch" ? t("chat.use_one_shared_key_for", { name })
    : prompt.target.type === "mcp_connection_member_key" ? t("chat.add_your_for", { what, name })
    : t("chat.add_the_for", { what, name })
  const blockedLine = blocked === "read_only" ? t("chat.this_conversation_is_read_only")
    : blocked === "signed_out" ? t("chat.sign_in_to_openwork_cloud_to_add")
    : blocked === "denied" ? t("chat.you_cant_change_this_key_ask_an")
    : blocked === "gone" ? t("chat.ask_the_agent_to_set_it_up")
    : null
  const consent = (prompt.destination ? t("chat.sent_only_to_never_shown_to_the", { audience_line: audienceLine(prompt), destination: prompt.destination }) : t("chat.never_shown_to_the_agent", { audience_line: audienceLine(prompt) }))
  const Icon = settled ? Check : blocked ? Lock : KeyRound

  return (
    <section data-testid="credential-prompt-card" data-credential-prompt={prompt.target.type} aria-label={t("common.api_key", { name })}
      className="w-full max-w-full self-start text-sm text-foreground">
      <div className="flex min-h-10 min-w-0 flex-wrap items-center gap-3 px-3 py-1">
        <span aria-hidden="true" className="flex size-6 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
          <Icon className="size-4" strokeWidth={1.5} />
        </span>
        <p role="status" className="min-w-0 flex-1 font-medium">{title}</p>
        {settled ? <span aria-label={t("chat.saved_key_hidden")} className="shrink-0 font-mono text-muted-foreground">••••••••</span> : null}
        {settled && !blocked ? <Button variant="ghost" size="sm" onClick={() => { setReplacing(true); setError(null) }}>{plural ? t("chat.replace") : t("common.replace_key")}</Button> : null}
        {blocked && blocked !== "read_only" && blocked !== "gone" && dashboardUrl ? (
          <a className={buttonVariants({ variant: "ghost", size: "sm" })} href={dashboardUrl} target="_blank" rel="noopener noreferrer">{t("chat.open_in_openwork_cloud")}</a>
        ) : null}
      </div>
      {blockedLine && !settled ? <p className="px-3 pb-2 text-muted-foreground">{blockedLine}</p> : null}
      {phase === "reauth" && !blocked ? (
        <div className="flex flex-col gap-2 px-3 pb-2">
          <p className="text-muted-foreground">{error}</p>
          <DenReauthNotice
            onVerified={async (client, commit) => {
              verifiedClient.current = client
              commit()
              setPhase("entry")
              setError(null)
            }}
            onCancel={() => { setPhase("entry"); setError(null) }}
          />
        </div>
      ) : null}
      {showField ? (
        <form className="flex flex-col gap-2 px-3 pb-2" autoComplete="off" onSubmit={(event) => { event.preventDefault(); void save() }}>
          <p className="text-muted-foreground">{consent}</p>
          {specs.length > 1 || specs[0]?.kind !== "secret" ? (
            <div className="flex flex-col gap-3">
              {specs.map((spec, index) => spec.kind === "identifier" ? (
                <Field key={spec.id}>
                  <FieldLabel htmlFor={`${fieldId}-${spec.id}`}>{spec.label}</FieldLabel>
                  <Input id={`${fieldId}-${spec.id}`} autoComplete="off" spellCheck={false} disabled={phase === "saving"} autoFocus={index === 0}
                    ref={(input) => { if (input) identifiers.current.set(spec.id, input); else identifiers.current.delete(spec.id) }}
                    onChange={(event) => track(spec.id, event.currentTarget.value.length > 0)} />
                </Field>
              ) : (
                <SecretField key={spec.id} id={`${fieldId}-${spec.id}`} label={spec.label} multiline={spec.kind === "json"}
                  disabled={phase === "saving"} onSubmit={() => void save()}
                  handleRef={(handle) => { if (handle) fields.current.set(spec.id, handle); else fields.current.delete(spec.id) }}
                  onValueChange={(has) => track(spec.id, has)} />
              ))}
              {error ? <p role="alert" className="text-destructive">{error}</p> : null}
            </div>
          ) : null}
          <div className="flex items-start gap-2">
            {specs.length === 1 && specs[0]?.kind === "secret" ? (
              <div className="min-w-0 flex-1">
                <SecretField id={fieldId} label={t("extensions.add_mcp_api_key_label")} labelHidden error={error} disabled={phase === "saving"}
                  handleRef={(handle) => { if (handle) fields.current.set("apiKey", handle); else fields.current.delete("apiKey") }}
                  onSubmit={() => void save()} onValueChange={(has) => track("apiKey", has)} />
              </div>
            ) : <div className="flex-1" />}
            <Button type="submit" size="sm" disabled={phase === "saving" || !hasValue}>
              {phase === "saving" ? <Loader2 data-icon="inline-start" aria-hidden="true" className="animate-spin" strokeWidth={1.5} /> : null}
              {phase === "saving" ? (plural ? t("settings.environment.saving") : t("chat.checking_key")) : plural ? t("chat.save_credentials") : t("common.save_key")}
            </Button>
            {replacing ? <Button type="button" variant="ghost" size="sm" disabled={phase === "saving"}
              onClick={() => { clearAll(); setReplacing(false); setError(null) }}>{t("common.cancel")}</Button> : null}
          </div>
        </form>
      ) : null}
    </section>
  )
}
