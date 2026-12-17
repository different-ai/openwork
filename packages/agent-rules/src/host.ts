type LibrarySkill = { name: string; capability: string; description: string }
type SkillText = { name: string; content: string; files?: readonly { path: string; size: number }[] }

export interface AgentHost {
  listSkills(input: { query?: string }, signal: AbortSignal): Promise<readonly LibrarySkill[]>
  readSkill(input: { name: string; file?: string }, signal: AbortSignal): Promise<SkillText | null>
}
