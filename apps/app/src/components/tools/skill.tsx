"use client"

import { Tool } from "@/components/ui/tool"
import { skillDisplayName, type SkillToolPart } from "@/lib/build-in-tools"
import { t } from "@/i18n"

interface SkillToolProps {
  part: SkillToolPart
}

function getSkillToolTitle(part: SkillToolPart): string | null {
  const name = skillDisplayName(part.input).replace(/[-_]+/g, " ").replace(/^./, letter => letter.toUpperCase())
  if (part.state === "output-error") return name ? t("common.skill", { name }) : t("composer.skill_source")
  if (part.state === "output-available") return name ? t("chat.used_skill", { name }) : t("chat.used_a_skill")
  return name ? t("chat.loading_skill", { name }) : t("common.loading_a_skill")
}

export function SkillTool({ part }: SkillToolProps) {
  return <Tool toolPart={part} title={getSkillToolTitle(part) ?? undefined} />
}
