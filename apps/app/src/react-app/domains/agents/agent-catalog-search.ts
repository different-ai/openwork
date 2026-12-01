import type { PersonalAgentConnectionTools, PersonalAgentSkill, PersonalAgentTool } from "@openwork/types/den/personal-agents";

import { nameWords, normalizeSearchText, wordScore } from "@/react-app/kernel/fuzzy-words";

export type ConnectionSearchMatch = {
  connection: PersonalAgentConnectionTools;
  score: number;
  matchedTools: PersonalAgentTool[] | null;
  autoExpand: boolean;
};

export type SkillSearchMatch = {
  skill: PersonalAgentSkill;
  score: number;
  matchedInDescription: boolean;
};

export type AgentCatalogSearchResult = {
  searching: boolean;
  connections: ConnectionSearchMatch[];
  skills: SkillSearchMatch[];
};

const ALIASES: Record<string, readonly string[]> = {
  ow: ["openwork"],
  gws: ["google", "workspace"],
  gsuite: ["google", "workspace"],
  m365: ["microsoft", "365"],
  o365: ["microsoft", "365"],
  ms: ["microsoft"],
  gh: ["github"],
  cal: ["calendar"],
  msg: ["message"],
  msgs: ["messages", "message"],
  doc: ["document", "docs"],
  docs: ["document", "docs"],
  pr: ["pull", "request"],
  dm: ["message", "direct"],
};

function splitCamelCase(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2");
}

function initialsOf(value: string): string | null {
  const parts = normalizeSearchText(splitCamelCase(value))
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  if (parts.length < 2) return null;
  const acronym = parts.map((part) => part[0]).join("");
  return acronym.length >= 2 ? acronym : null;
}

export function catalogWords(value: string): string[] {
  const expanded = splitCamelCase(value);
  const words = nameWords(expanded);
  const acronym = initialsOf(value);
  return acronym ? [...words, acronym] : words;
}

function queryTokens(query: string): string[] {
  return normalizeSearchText(query)
    .split(/[\s,]+/)
    .map((word) => word.replace(/^[^a-z0-9]+|[^a-z0-9.]+$/g, ""))
    .filter(Boolean);
}

function bestTokenScore(token: string, words: Iterable<string>): number {
  let best = 0;
  for (const word of words) {
    const score = wordScore(token, word);
    if (score > best) best = score;
  }
  const aliasWords = ALIASES[token];
  if (aliasWords) {
    for (const alias of aliasWords) {
      for (const word of words) {
        const score = wordScore(alias, word) * 0.95;
        if (score > best) best = score;
      }
    }
  }
  return best;
}

function isConnectionActive(connection: PersonalAgentConnectionTools): boolean {
  return !connection.lockedByOrganization && (!connection.blocked || Boolean(connection.onlyChosenTools));
}

function searchConnections(connections: readonly PersonalAgentConnectionTools[], tokens: readonly string[], normalizedQuery: string): ConnectionSearchMatch[] {
  const matches: ConnectionSearchMatch[] = [];

  for (const connection of connections) {
    const nameTokens = new Set([...catalogWords(connection.name), ...catalogWords(connection.connectionId)]);
    const connTokenScores = tokens.map((token) => bestTokenScore(token, nameTokens));
    const connMatchedCount = connTokenScores.filter((score) => score > 0).length;
    const allOnConnection = connMatchedCount === tokens.length;
    const connScore = connTokenScores.reduce((sum, score) => sum + score, 0);
    const prefixBoost = normalizeSearchText(connection.name).startsWith(normalizedQuery) ? 150 : 0;
    const activeBoost = isConnectionActive(connection) ? 20 : 0;

    if (allOnConnection) {
      matches.push({
        connection,
        score: 1_200 + connScore + prefixBoost + activeBoost - connection.name.length / 100,
        matchedTools: null,
        autoExpand: false,
      });
      continue;
    }

    if (connection.lockedByOrganization || connection.tools.length === 0) continue;

    const unmatchedIndices = connTokenScores
      .map((score, index) => (score === 0 ? index : -1))
      .filter((index) => index >= 0);

    const scoredTools: Array<{ tool: PersonalAgentTool; score: number }> = [];
    for (const tool of connection.tools) {
      const titleWords = new Set(catalogWords(tool.title));
      const idWords = new Set(catalogWords(tool.name));
      let toolScore = 0;
      let ok = true;

      for (const index of unmatchedIndices) {
        const token = tokens[index];
        const score = Math.max(bestTokenScore(token, titleWords), bestTokenScore(token, idWords) * 0.9);
        if (score === 0) {
          ok = false;
          break;
        }
        toolScore += score;
      }
      if (!ok) continue;

      for (let index = 0; index < tokens.length; index++) {
        if (connTokenScores[index] === 0) continue;
        const token = tokens[index];
        const bonus = Math.max(bestTokenScore(token, titleWords), bestTokenScore(token, idWords) * 0.9);
        toolScore += bonus * 0.25;
      }

      const toolPrefixBoost = normalizeSearchText(tool.title).startsWith(normalizedQuery) ? 80 : 0;
      scoredTools.push({ tool, score: toolScore + toolPrefixBoost - tool.title.length / 100 });
    }

    if (scoredTools.length === 0) continue;
    scoredTools.sort((a, b) => b.score - a.score);
    const bestToolScore = scoredTools[0].score;
    const base = connMatchedCount > 0 ? 900 : 500;
    matches.push({
      connection,
      score: base + connScore + bestToolScore + Math.min(scoredTools.length, 5) * 8 + activeBoost - connection.name.length / 100,
      matchedTools: scoredTools.map((entry) => entry.tool),
      autoExpand: true,
    });
  }

  matches.sort((a, b) => b.score - a.score);
  return matches;
}

function searchSkills(skills: readonly PersonalAgentSkill[], tokens: readonly string[], normalizedQuery: string): SkillSearchMatch[] {
  const matches: SkillSearchMatch[] = [];

  for (const skill of skills) {
    const titleWords = new Set(catalogWords(skill.title));
    const slugWords = new Set(catalogWords(skill.name));
    const descWords = new Set(catalogWords(skill.description));

    let totalScore = 0;
    let allInTitleOrSlug = true;
    let ok = true;

    for (const token of tokens) {
      const titleScore = bestTokenScore(token, titleWords);
      const slugScore = bestTokenScore(token, slugWords) * 0.95;
      const primary = Math.max(titleScore, slugScore);
      const descScore = bestTokenScore(token, descWords) * 0.65;
      const best = Math.max(primary, descScore);
      if (best === 0) {
        ok = false;
        break;
      }
      if (primary === 0) allInTitleOrSlug = false;
      totalScore += best;
    }

    if (!ok) continue;

    const prefixBoost = normalizeSearchText(skill.title).startsWith(normalizedQuery) || normalizeSearchText(skill.name).startsWith(normalizedQuery) ? 150 : 0;
    const grantedBoost = skill.granted ? 20 : 0;
    matches.push({
      skill,
      score: (allInTitleOrSlug ? 1_000 : 400) + totalScore + prefixBoost + grantedBoost - skill.title.length / 100,
      matchedInDescription: !allInTitleOrSlug,
    });
  }

  matches.sort((a, b) => b.score - a.score);
  return matches;
}

export function searchAgentCatalog(
  catalog: { connections: readonly PersonalAgentConnectionTools[]; skills?: readonly PersonalAgentSkill[] },
  query: string,
): AgentCatalogSearchResult {
  const tokens = queryTokens(query);
  const skills = catalog.skills ?? [];
  if (tokens.length === 0) {
    return {
      searching: false,
      connections: catalog.connections.map((connection) => ({
        connection,
        score: 0,
        matchedTools: null,
        autoExpand: false,
      })),
      skills: skills.map((skill) => ({
        skill,
        score: 0,
        matchedInDescription: false,
      })),
    };
  }

  const normalizedQuery = normalizeSearchText(query.trim());
  return {
    searching: true,
    connections: searchConnections(catalog.connections, tokens, normalizedQuery),
    skills: searchSkills(skills, tokens, normalizedQuery),
  };
}
