import { PLUGIN_AGENT_PREFIX } from "@openwork/types/plugin-agents";
import type { SkillCard } from "@/app/types";

export function agentDisplayName(agent: { name: string; options?: Record<string, unknown> }) {
  const display = agent.options?.displayName;
  if (agent.name.startsWith(PLUGIN_AGENT_PREFIX) && typeof display === "string") return display;
  return agent.name.charAt(0).toUpperCase() + agent.name.slice(1);
}

export function skillSlashCommandName(skill: Pick<SkillCard, "name" | "trigger">) {
  const trigger = skill.trigger?.trim();
  if (trigger && /^[A-Za-z0-9_-]+$/.test(trigger)) return trigger;
  const slug = skill.name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "skill";
}

export type ConnectSkillToken = {
  slug: string;
  name: string;
  marketplace: string;
  capability: string;
};

function encodeField(value: string) {
  return value.replaceAll("%", "%25").replaceAll("|", "%7C").replaceAll("]", "%5D");
}

export function encodeConnectSkillToken(token: ConnectSkillToken) {
  const fields = [token.slug, token.name, token.marketplace, token.capability].map(encodeField);
  return `[connect-skill ${fields.join("|")}]`;
}

export function connectSkillDraft(skill: Pick<SkillCard, "name" | "trigger" | "marketplaceName" | "connectCapabilityName">) {
  return encodeConnectSkillToken({
    slug: skillSlashCommandName(skill),
    name: skill.name,
    marketplace: skill.marketplaceName ?? "assigned",
    capability: skill.connectCapabilityName ?? skill.name,
  });
}

export function encodeConnectorToken(name: string) {
  return `[connector ${name.replace(/[\[\]\n\r]/g, "").trim()}]`;
}
