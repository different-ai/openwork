import { useEffect, useState } from "react"
import type { ComputerCrewMember } from "@openwork/types/desktop-ipc"

import { desktopBridge } from "@/app/lib/desktop"
import { Button } from "@/components/ui/button"
import { t } from "@/i18n"

const POLL_MS = 1_500

const STATES: Record<ComputerCrewMember["state"], string> = {
  get working() { return t("session.subagent_tracker_working_prefix"); },
  get waiting() { return t("chat.waiting_for_its_turn"); },
  get paused() { return t("chat.paused_for_you"); },
  get done() { return t("mcp.auth.done"); },
}

export function useComputerCrew(sessionId: string, enabled: boolean): ComputerCrewMember[] {
  const [members, setMembers] = useState<ComputerCrewMember[]>([])
  useEffect(() => {
    if (!enabled) { setMembers([]); return }
    let current = true
    const read = () => {
      if (document.visibilityState !== "visible") return
      void desktopBridge.computerCrew(sessionId, true).then(next => { if (current) setMembers(next) }, () => {})
    }
    read()
    const timer = window.setInterval(read, POLL_MS)
    return () => {
      current = false
      window.clearInterval(timer)
      void desktopBridge.computerCrew(sessionId, false).catch(() => {})
    }
  }, [sessionId, enabled])
  return members
}

export function ComputerCrew({ members, onOpen }: { members: readonly ComputerCrewMember[]; onOpen: (member: ComputerCrewMember) => void }) {
  if (!members.length) return null
  return (
    <ul data-computer-crew="" aria-label={t("chat.agents_using_the_computer")} className="space-y-1 border-t border-border px-1 py-1">
      {members.map(member => <li key={member.sessionId}>
        <Button variant="ghost" data-computer-crew-member={member.state} aria-label={t("chat.watch_live", { name: member.name })}
          className="h-auto w-full min-w-0 justify-start gap-3 px-2 py-1.5 text-left" onClick={() => onOpen(member)}>
          <span aria-hidden="true" className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: member.color }} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium">{member.name}{member.app ? <span className="font-normal text-muted-foreground"> · {member.app}</span> : null}</span>
            <span className="block truncate text-xs font-normal text-muted-foreground">
              <span data-computer-crew-state="">{STATES[member.state]}</span>{member.intent && member.state !== "done" ? <> · {member.intent}</> : null}
            </span>
          </span>
          {member.frame ? <img src={`data:${member.frame.mimeType};base64,${member.frame.data}`} alt="" className="h-10 w-16 shrink-0 rounded object-contain" decoding="async" /> : null}
        </Button>
      </li>)}
    </ul>
  )
}

export function ComputerCrewCard({ members, onOpen }: { members: readonly ComputerCrewMember[]; onOpen: (member: ComputerCrewMember) => void }) {
  if (!members.length) return null
  return (
    <div data-computer-crew-card="" role="group" aria-label={t("chat.agents_using_the_computer")} className="w-full min-w-0 overflow-hidden rounded-xl border border-border bg-background">
      <p className="px-3 pt-3 pb-2 text-sm font-medium">{members.some(member => member.state !== "done") ? t("chat.agents_using_computer") : t("chat.agents_used_computer")}</p>
      <ComputerCrew members={members} onOpen={onOpen} />
    </div>
  )
}
