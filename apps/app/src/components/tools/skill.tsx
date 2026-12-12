"use client"

import { Tool } from "@/components/ui/tool"
import { skillDisplayName, type SkillToolPart } from "@/lib/build-in-tools"

interface SkillToolProps {
  part: SkillToolPart
}

function getSkillToolTitle(part: SkillToolPart): string | null {
  const name = skillDisplayName(part.input).replace(/[-_]+/g, " ").replace(/^./, letter => letter.toUpperCase())
  const label = name ? `Skill · ${name}` : "Skill"
  if (part.state === "output-error" || part.state === "output-available") return label
  return name ? `Loading skill · ${name}` : "Loading a skill"
}

export function SkillTool({ part }: SkillToolProps) {
  return <Tool toolPart={part} title={getSkillToolTitle(part) ?? undefined} />
}
