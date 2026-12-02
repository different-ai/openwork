export type PersonalAgentTokenValue = {
  agentId: string;
  name: string;
};

const AGENT_ID_RE = /^[A-Za-z0-9_-]+$/;
const PERSONAL_AGENT_TOKEN_RE = /^\[personal-agent ([A-Za-z0-9_-]+) ([^\]\n]+)\]$/;

export function sanitizePersonalAgentName(name: string) {
  return name.replace(/[[\]\r\n]+/g, " ").replace(/\s+/g, " ").trim();
}

export function encodePersonalAgentToken(value: PersonalAgentTokenValue): string | null {
  if (!AGENT_ID_RE.test(value.agentId)) return null;
  const name = sanitizePersonalAgentName(value.name);
  if (!name) return null;
  return `[personal-agent ${value.agentId} ${name}]`;
}

export function parsePersonalAgentToken(segment: string): PersonalAgentTokenValue | null {
  const match = segment.match(PERSONAL_AGENT_TOKEN_RE);
  const agentId = match?.[1];
  const name = sanitizePersonalAgentName(match?.[2] ?? "");
  if (!agentId || !name) return null;
  return { agentId, name };
}

export function personalAgentMentionText(value: Pick<PersonalAgentTokenValue, "name">) {
  return `@${sanitizePersonalAgentName(value.name)}`;
}

export function personalAgentMentionPrompt(value: PersonalAgentTokenValue) {
  const name = sanitizePersonalAgentName(value.name);
  return `The user mentioned their OpenWork agent "${name}" (agentId: ${value.agentId}), shown in their message as @${name}. When it helps with the request, inspect it with OpenWork Connect capabilities (getPersonalAgent, getPersonalAgentMemory, listPersonalAgentRoutines, listPersonalAgentRequests, listPersonalAgentTools, getPersonalAgentStandingChat — passing path: { id: "${value.agentId}" }). When the user asks to message or prompt this agent, send it with sendPersonalAgentStandingChatMessage (path: { id: "${value.agentId}" }, body: { clientMessageId, message }) and check getPersonalAgentStandingChat for its reply. Do not message, change, pause, archive, or run the agent unless the user asks.`;
}
