import { t } from "@/i18n";
import type { ConnectSkillToken } from "@/react-app/kernel/capability-draft";
export { encodeConnectSkillToken, type ConnectSkillToken } from "@/react-app/kernel/capability-draft";

const FIELD_SEPARATOR = "|";

function decodeField(value: string) {
  return value.replaceAll("%5D", "]").replaceAll("%7C", "|").replaceAll("%25", "%");
}

export function parseConnectSkillToken(segment: string): ConnectSkillToken | null {
  const match = segment.match(/^\[connect-skill (.+)\]$/);
  if (!match?.[1]) return null;
  const fields = match[1].split(FIELD_SEPARATOR).map(decodeField);
  const [slug, name, marketplace, capability] = fields;
  if (fields.length !== 4 || !slug || !name || !marketplace || !capability) return null;
  return { slug, name, marketplace, capability };
}

export function connectSkillPrompt(token: ConnectSkillToken) {
  return t("composer.connect_skill_prompt", {
    name: token.name,
    marketplace: token.marketplace,
    capability: token.capability,
  });
}
