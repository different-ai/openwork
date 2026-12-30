import { useEffect, useState } from "react"
import type { ComputerCrewMember } from "@openwork/types/desktop-ipc"
import { PublicPart } from "@openwork/ui/modules"

import { desktopBridge } from "@/app/lib/desktop"
import { Button } from "@/components/ui/button"

const POLL_MS = 1_500

const STATES: Record<ComputerCrewMember["state"], string> = {
  working: "Working",
  waiting: "Waiting for its turn",
  paused: "Paused for you",
  done: "Done",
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
    <PublicPart path="computers.history.crew" value={{}}>
      <ul data-computer-crew="" aria-label="Agents using the computer" className="space-y-1 border-t border-border px-1 py-1">
        {members.map(member => <li key={member.sessionId}>
          <PublicPart path="computers.history.crew.member" value={{ state: member.state }}>
            <Button variant="ghost" data-computer-crew-member={member.state} aria-label={`Watch ${member.name} live`}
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
          </PublicPart>
        </li>)}
      </ul>
    </PublicPart>
  )
}

export function ComputerCrewCard({ members, onOpen }: { members: readonly ComputerCrewMember[]; onOpen: (member: ComputerCrewMember) => void }) {
  if (!members.length) return null
  const active = members.some(member => member.state !== "done")
  return (
    <div data-computer-crew-card="" role="group" aria-label="Agents using the computer" className="w-full min-w-0 overflow-hidden rounded-xl border border-border bg-background">
      <PublicPart path="computers.history.crew.heading" value={{ label: active ? "Agents using computer" : "Agents used computer", active }}>
        {({ label }) => <p className="px-3 pt-3 pb-2 text-sm font-medium">{label}</p>}
      </PublicPart>
      <ComputerCrew members={members} onOpen={onOpen} />
    </div>
  )
}
