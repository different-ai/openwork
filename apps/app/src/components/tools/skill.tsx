"use client"

import { PublicPart } from "@openwork/ui/modules"
import { Tool } from "@/components/ui/tool"
import { skillDisplayName, type SkillToolPart } from "@/lib/build-in-tools"
import { isToolPartInFlight } from "@/lib/tool-activity"

interface SkillToolProps {
  part: SkillToolPart
}

function getSkillToolTitle(part: SkillToolPart): string | null {
  const name = skillDisplayName(part.input).replace(/[-_]+/g, " ").replace(/^./, letter => letter.toUpperCase())
  if (part.state === "output-error") return name ? `Skill: ${name}` : "Skill"
  if (part.state === "output-available") return name ? `Used skill: ${name}` : "Used a skill"
  return name ? `Loading skill: ${name}` : "Loading a skill"
}

export function SkillTool({ part }: SkillToolProps) {
  return (
    <PublicPart path="tools.skill.result" value={{ failed: part.state === "output-error", running: isToolPartInFlight(part) }}>
      <Tool toolPart={part} title={getSkillToolTitle(part) ?? undefined} />
    </PublicPart>
  )
}
