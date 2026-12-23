import type { ConfigActor } from "./area.js"

type ActorMembership = { id: string; userId: string | null; removedAt: Date | null }

export function configActorForMembership(member: ActorMembership | undefined, purpose: "identity" | "execution"): ConfigActor | null {
  if (!member?.userId || (purpose === "execution" && member.removedAt !== null)) return null
  return { memberId: member.id, userId: member.userId }
}
