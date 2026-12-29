import { useState } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Hand, LoaderCircle, ShieldCheck } from "lucide-react"
import type { CloudChatApproval } from "@openwork/types/den/remote-sessions"
import { toast } from "@/components/ui/sonner"
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { cloudChatBindingKey, type useCloudChatComputerSelection } from "./cloud-chat-computer-picker"
import { t } from "@/i18n"

const modes = [
  { value: "auto", get label() { return t("session.auto"); }, get description() { return t("session.work_in_the_shared_folder_without_asking"); }, icon: ShieldCheck },
  { value: "ask", get label() { return t("session.ask_before_actions"); }, get description() { return t("session.pause_before_every_read_edit_and_command"); }, icon: Hand },
] satisfies { value: CloudChatApproval; label: string; description: string; icon: typeof Hand }[]

type Selection = ReturnType<typeof useCloudChatComputerSelection>

export function CloudChatApprovalMenu({ selection }: { selection: Selection }) {
  const { target, binding } = selection
  if (!target || !binding.data?.computerId) return null
  return <ApprovalPicker key={JSON.stringify([target.org, target.scope, target.sessionId])} target={target} binding={binding.data} />
}

function ApprovalPicker({ target, binding }: { target: NonNullable<Selection["target"]>; binding: NonNullable<Selection["binding"]["data"]> }) {
  const [open, setOpen] = useState(false)
  const cache = useQueryClient()
  const bindingKey = cloudChatBindingKey(target.org, target.scope, target.sessionId)
  const change = useMutation({
    mutationKey: ["den", "cloud-chat-approval", target.org, target.scope, target.sessionId],
    mutationFn: (approval: CloudChatApproval) => target.client.setCloudChatBinding(target.org, target.sessionId,
      { computerId: binding.computerId, revision: binding.revision, approval }),
    retry: false,
    networkMode: "always",
    onSuccess: (saved) => {
      cache.setQueryData(bindingKey, saved)
      setOpen(false)
    },
    onError: () => {
      toast.error(t("session.couldnt_change_how_this_chat_asks_for"))
      void cache.invalidateQueries({ queryKey: bindingKey, exact: true })
    },
  })
  const current = binding.approval ?? "ask"
  const selected = modes.find((mode) => mode.value === current) ?? modes[1]
  const supported = binding.approval !== undefined
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger
        data-testid="cloud-approval-mode-trigger"
        data-cloud-approval-mode={current}
        aria-label={t("session.approvals", { label: selected.label })}
        title={t("session.approvals", { label: selected.label })}
        className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-gray-3"
      >
        {change.isPending ? <LoaderCircle className="size-4 animate-spin" /> : <selected.icon className="size-4" />}
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" sideOffset={10} className="w-[min(390px,calc(100vw-32px))] p-2">
        <DropdownMenuGroup>
          <DropdownMenuLabel className="px-3 text-sm">{t("session.how_should_openwork_handle_approvals")}</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={current}>
            {modes.map((mode) => (
              <DropdownMenuRadioItem key={mode.value} value={mode.value} aria-label={mode.label} data-testid={`cloud-approval-${mode.value}`}
                disabled={!supported || change.isPending} onClick={() => { if (mode.value !== current) change.mutate(mode.value) }}
                className="items-start gap-3 px-3 py-2">
                <mode.icon className="size-5" />
                <span className="min-w-0">
                  <span className="block">{mode.label}</span>
                  <span className="mt-0.5 block text-xs font-normal text-muted-foreground">{mode.description}</span>
                </span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <p className="px-3 py-2 text-xs text-muted-foreground">
          {t("session.applies_to_this_chat_on", { label: binding.label ?? t("session.the_selected_computer") })} {binding.computerId?.startsWith("sandbox_")
            ? t("session.commands_can_access_the_whole_sandbox") : t("session.the_agent_only_reaches_the_folder_you")}
        </p>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
