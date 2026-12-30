"use client"

import { useRef, useState } from "react"
import type { DynamicToolUIPart, UIMessage } from "ai"
import { useNavigate } from "react-router"
import { toast } from "sonner"
import { useQuery, useQueryClient } from "@tanstack/react-query"

import {
  AUTOMATION_CLOUD_DEFAULT_MODEL,
  automationProposalSchema,
  isAutomationCloudDefaultModel,
  type AutomationExecutionTarget,
  type AutomationProposal,
} from "@openwork/types/automations"
import { personalAgentProposalSchema, type PersonalAgentProposal } from "@openwork/types/den/personal-agents"

import { createDenClient, readDenSettings } from "@/app/lib/den"
import { featureAnalytics } from "@/app/lib/analytics"
import { useMessageList } from "@/components/chat/message-list-provider"
import { Button } from "@/components/ui/button"
import { Tool } from "@/components/ui/tool"
import { t } from "@/i18n"
import { codeModeToolCalls } from "@/lib/code-mode-tools"
import { useDenAuth } from "@/react-app/domains/cloud/den-auth-provider"
import { isDesktopRuntime } from "@/app/lib/runtime-env"
import {
  automationCreationPlacement,
  useAutomationDeploymentEnabled,
  useDesktopAutomationsEnabled,
} from "@/react-app/domains/automations/automation-availability"
import {
  automationCanUseChoices,
  automationPlacementOf,
  initialCanUse,
  type AutomationCanUse,
} from "@/react-app/domains/automations/automation-editor"
import { automationCloudOptions, automationPlacementChoices, resolveAutomationPlacement } from "@/react-app/domains/automations/automation-placement"
import {
  automationModelOptions,
  automationProviderCatalog,
  describeAutomationModel,
  resolveProposalModel,
} from "@/react-app/domains/automations/automation-model-options"
import { automationsRoute } from "@/react-app/shell/workspace-routes"
import { useWorkspaceMaybe } from "@/react-app/shell/workspace-provider"
import { useDesktopRestriction } from "@/react-app/domains/cloud/desktop-config-provider"
import { getConnectedProviderItems, useProviderListQuery } from "@/react-app/infra/provider-list-query"

function contentText(output: unknown[]): string | null {
  const text = output.flatMap((item) => {
    if (typeof item !== "object" || item === null || !("text" in item)) return []
    return typeof item.text === "string" ? [item.text] : []
  })
  return text.length > 0 ? text.join("\n") : null
}

function parseOutputValue(output: unknown): unknown {
  const text = Array.isArray(output) ? contentText(output) : output
  if (typeof text !== "string") return text
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

export function parseAutomationProposal(output: unknown): AutomationProposal | null {
  const envelope = parseOutputValue(output)
  if (envelope === null || typeof envelope !== "object" || Array.isArray(envelope)) return null
  const record = envelope as Record<string, unknown>
  if (record.ok !== true || record.id !== "automation.propose") return null
  const result = record.result
  if (result === null || typeof result !== "object" || Array.isArray(result)) return null
  const parsed = automationProposalSchema.safeParse((result as Record<string, unknown>).proposal)
  return parsed.success ? parsed.data : null
}

export function parsePersonalAgentProposal(output: unknown): PersonalAgentProposal | null {
  const envelope = parseOutputValue(output)
  if (envelope === null || typeof envelope !== "object" || !("id" in envelope) || !("ok" in envelope) || !("result" in envelope)) return null
  if (envelope.ok !== true || envelope.id !== "agent.propose") return null
  const result = envelope.result
  if (result === null || typeof result !== "object" || !("proposal" in result)) return null
  const parsed = personalAgentProposalSchema.safeParse(result.proposal)
  return parsed.success ? parsed.data : null
}

export function isPersonalAgentProposalToolPart(part: DynamicToolUIPart): boolean {
  return part.toolName === "openwork_execute"
    && part.state === "output-available"
    && parsePersonalAgentProposal(part.output) !== null
}


export function isAutomationProposalToolPart(part: DynamicToolUIPart): boolean {
  return part.toolName === "openwork_execute"
    && part.state === "output-available"
    && parseAutomationProposal(part.output) !== null
}

export function automationProposalCalls(part: DynamicToolUIPart): DynamicToolUIPart[] {
  return (codeModeToolCalls(part) ?? []).filter(isAutomationProposalToolPart)
}

export function personalAgentProposalCalls(part: DynamicToolUIPart): DynamicToolUIPart[] {
  return (codeModeToolCalls(part) ?? []).filter(isPersonalAgentProposalToolPart)
}

export function personalAgentProposalsInParts(parts: UIMessage["parts"]): DynamicToolUIPart[] {
  return parts.flatMap((part) => {
    if (part.type !== "dynamic-tool") return []
    if (isPersonalAgentProposalToolPart(part)) return [part]
    return personalAgentProposalCalls(part)
  })
}

export function automationProposalsInParts(parts: UIMessage["parts"]): DynamicToolUIPart[] {
  return parts.flatMap((part) => {
    if (part.type !== "dynamic-tool") return []
    if (isAutomationProposalToolPart(part)) return [part]
    return automationProposalCalls(part)
  })
}

export function OpenWorkAutomationProposalTool({ part }: { part: DynamicToolUIPart }) {
  const navigate = useNavigate()
  const denAuth = useDenAuth()
  const automationsEnabled = useAutomationDeploymentEnabled()
  const desktopAllowed = useDesktopAutomationsEnabled()
  const workspaceContext = useWorkspaceMaybe()
  const { sessionId, readOnly, automationCards } = useMessageList()
  const queryClient = useQueryClient()
  const [createdHere, setCreatedHere] = useState<{ scope: string; id: string } | null>(null)
  const [reviewScope, setReviewScope] = useState<string | null>(null)
  const creating = useRef(false)
  const [busy, setBusy] = useState(false)
  const [picked, setPicked] = useState<AutomationCanUse | null>(null)

  const proposal = part.state === "output-available" ? parseAutomationProposal(part.output) : null
  const settings = readDenSettings()
  const token = settings.authToken?.trim() ?? ""
  const organizationId = settings.activeOrgId?.trim() ?? ""
  const signedIn = denAuth.isSignedIn && Boolean(token) && Boolean(organizationId)
  const scope = JSON.stringify([organizationId, sessionId, part.toolCallId])
  const createdKey = organizationId && sessionId ? { organizationId, sessionId, toolCallId: part.toolCallId } : null
  const created = createdHere?.scope === scope ? createdHere.id
    : createdKey ? automationCards?.readCreated(createdKey) ?? null : null
  const createdDetailQuery = useQuery({
    queryKey: ["den", "automations", organizationId, "detail", created],
    queryFn: () => createDenClient({ baseUrl: settings.baseUrl, token }).getAutomation(organizationId, created ?? ""),
    enabled: signedIn && Boolean(created),
    staleTime: 30_000,
    retry: false,
  })
  const targetsQuery = useQuery({
    queryKey: ["den", "automations", organizationId, "execution-targets"],
    queryFn: () => createDenClient({ baseUrl: settings.baseUrl, token }).listAutomationRunners(organizationId),
    enabled: automationsEnabled && signedIn && !created,
    retry: false,
  })
  const placementChoices = automationPlacementChoices({ targets: targetsQuery.data, desktopRuntime: isDesktopRuntime(), desktopAllowed })
  const suggested: AutomationExecutionTarget = proposal?.schedule.kind === "calendar"
    ? "cloud"
    : proposal?.executionTarget ?? automationCreationPlacement()
  const canUseChoices = automationCanUseChoices(placementChoices, automationCloudOptions(targetsQuery.data))
  const suggestedCanUse = initialCanUse(resolveAutomationPlacement(suggested, placementChoices), proposal?.model, canUseChoices)
  const canUse = canUseChoices.length === 0
    ? null
    : picked && canUseChoices.includes(picked) ? picked : canUseChoices.includes(suggestedCanUse) ? suggestedCanUse : canUseChoices[0]
  const placement = canUse ? automationPlacementOf(canUse) : automationCreationPlacement()
  const usesCloudDefault = canUse === "accounts"
  const providersQuery = useQuery({
    queryKey: ["den", "automations", organizationId, "models"],
    queryFn: () => createDenClient({ baseUrl: settings.baseUrl, token }).listOrgLlmProviders(organizationId),
    enabled: automationsEnabled && signedIn && !created,
  })
  const runtimeProviders = useProviderListQuery({
    client: workspaceContext?.client ?? null,
    baseUrl: workspaceContext?.opencodeBaseUrl,
    directory: workspaceContext?.selectedWorkspaceRoot,
    enabled: automationsEnabled && signedIn && !created && placement === "desktop",
  })
  const zenModelRestricted = useDesktopRestriction("allowZenModel")
  const providers = providersQuery.data ?? []
  const availability = {
    includeFreeStarter: placement === "desktop" && !zenModelRestricted,
    catalog: placement === "desktop" && runtimeProviders.data !== undefined
      ? automationProviderCatalog(getConnectedProviderItems(runtimeProviders.data))
      : undefined,
  }
  const modelLookupFailed = providersQuery.isError || (placement === "desktop" && runtimeProviders.isError)
  const modelLookupPending = providersQuery.data === undefined
    || (placement === "desktop" && runtimeProviders.data === undefined)
  const resolved = !proposal
    ? null
    : usesCloudDefault
      ? { model: { ...AUTOMATION_CLOUD_DEFAULT_MODEL, variant: null }, resolution: "default" as const }
      : modelLookupFailed || modelLookupPending
        ? null
        : resolveProposalModel(proposal.model, providers, availability)
  const modelLabel = usesCloudDefault
    ? AUTOMATION_CLOUD_DEFAULT_MODEL.modelName
    : resolved
      ? describeAutomationModel(resolved.model, automationModelOptions(providers, availability))
      : null

  if (!proposal || !automationCards) {
    return <Tool toolPart={part} title="Proposed an Automation" />
  }

  const pinnedWorkspaceId = workspaceContext?.workspaceId?.trim() || null

  const blocker = !automationsEnabled
    ? "Automations are disabled for this deployment."
    : !signedIn
      ? "Sign in to OpenWork Cloud to create this Automation."
      : modelLookupFailed && !usesCloudDefault
        ? "Model availability could not be checked. Try again before creating this Automation."
        : proposal.schedule.kind === "calendar" && placement !== "cloud"
          ? "Automations that run around meetings run in OpenWork Cloud, which isn't available for your account yet."
          : null

  const create = async () => {
    if (creating.current || created || !automationsEnabled || targetsQuery.isLoading || blocker || !resolved || resolved.resolution === "unavailable") return
    if (readOnly || (createdKey && automationCards.readCreated(createdKey))) return
    creating.current = true
    setBusy(true)
    try {
      const client = createDenClient({ baseUrl: settings.baseUrl, token })
      const model = resolved.model
      const detail = placement === "cloud"
        ? await client.createCloudAutomation(organizationId, {
            name: proposal.name,
            schedule: proposal.schedule,
            action: { kind: "agent", instructions: proposal.instructions, model },
          })
        : await client.createAutomation(organizationId, {
            name: proposal.name,
            instructions: proposal.instructions,
            schedule: proposal.schedule,
            model,
            ...(pinnedWorkspaceId ? { workspaceId: pinnedWorkspaceId } : {}),
          })
      const id = detail.automation.id
      if (createdKey) automationCards.writeCreated(createdKey, id)
      queryClient.setQueryData(["den", "automations", organizationId, "detail", id], detail)
      setReviewScope((current) => current === scope ? null : current)
      setCreatedHere({ scope, id })
      featureAnalytics.automationCreated(placement)
      toast.success("Automation created and active")
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not create the Automation")
    } finally {
      creating.current = false
      setBusy(false)
    }
  }

  const openCreated = () => navigate(`${automationsRoute()}?${new URLSearchParams({ automation: created ?? "" })}`)
  const createDisabled = busy || targetsQuery.isLoading || blocker !== null || !resolved || resolved.resolution === "unavailable"
  const placementLabel = (choice: AutomationCanUse) => choice === "computer" ? "This computer" : choice === "cloud-computer" ? "Your cloud computer" : "Cloud (connected accounts only)"
  const placementPicker = !created && canUseChoices.length > 1 ? (
    <div className="flex flex-wrap items-center gap-2" role="radiogroup" aria-label="Where it runs" data-automation-placement-choice={placement} data-automation-can-use={canUse ?? undefined}>
      {canUseChoices.map((choice) => (
        <Button key={choice} type="button" size="sm" variant={canUse === choice ? "secondary" : "ghost"}
          role="radio" aria-checked={canUse === choice} disabled={busy || readOnly || (choice === "computer" && proposal.schedule.kind === "calendar")}
          data-automation-placement={choice} onClick={() => setPicked(choice)}>
          {placementLabel(choice)}
        </Button>
      ))}
    </div>
  ) : null
  const reason = blocker ?? (resolved?.resolution === "unavailable" ? "This model can't run Automations. Ask for a different model before turning this on." : null)
  const where = targetsQuery.isLoading ? "Checking where this can run…" : canUse === "accounts"
    ? "In the cloud, using only your connected accounts."
    : placement === "cloud" ? "On your cloud computer, even when this computer is off."
      : "On this computer. OpenWork needs to be open and connected at the scheduled time."

  const revision = createdDetailQuery.data?.revision
  const scheduledChoice = !revision ? null
    : revision.executionTarget !== "cloud" ? "computer"
      : isAutomationCloudDefaultModel(revision.model) ? "accounts" : "cloud-computer"
  const choice = created ? scheduledChoice : targetsQuery.isLoading ? null : canUse
  const mode = choice === "computer" ? t("automation_card.runs_on_computer")
    : choice === "cloud-computer" ? t("automation_card.runs_on_cloud_computer")
      : choice === "accounts" ? t("automation_card.runs_in_cloud") : null
  const blockedReason = readOnly ? t("settings.devices.sharing_read_only") : reason
  const workspaceId = placement === "desktop" ? pinnedWorkspaceId : null

  return (
    <div className="not-prose max-w-full"
      data-openwork-automation-proposal data-automation-created={created ?? undefined} data-automation-model-resolution={resolved?.resolution}
      data-open-automation={created ?? undefined}>
      <automationCards.ScheduleCard
        name={proposal.name}
        schedule={proposal.schedule}
        mode={mode}
        state={created ? "scheduled" : "draft"}
        blocked={!created && blockedReason !== null}
        onOpen={created ? openCreated : () => setReviewScope(scope)}
      />
      {!created ? (
        <automationCards.ReviewDialog
          open={reviewScope === scope}
          onOpenChange={(open) => setReviewScope(open ? scope : null)}
          name={proposal.name}
          schedule={proposal.schedule}
          instructions={proposal.instructions}
          where={where}
          details={placementPicker || modelLabel || workspaceId ? (
            <>
              {placementPicker}
              {modelLabel ? <p>Model: {modelLabel}</p> : null}
              {workspaceId ? <p data-automation-pinned-workspace={workspaceId}>Uses this workspace</p> : null}
            </>
          ) : null}
          blockedReason={blockedReason}
          busy={busy}
          canCreate={!readOnly && !createDisabled}
          onCreate={() => void create()}
        />
      ) : null}
    </div>
  )
}
