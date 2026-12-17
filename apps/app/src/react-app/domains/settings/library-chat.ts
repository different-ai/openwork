import type { CloudImportedPluginFile } from "@/app/cloud/import-state";
import type { SkillCard } from "@/app/types";
import { connectSkillDraft, encodeConnectorToken } from "@/react-app/kernel/capability-draft";
import { libraryPluginFileDisplayName, libraryPluginFileKind, type LibraryAgentItem } from "./library";

type ChatSkill = Pick<SkillCard, "name" | "origin" | "trigger" | "marketplaceName" | "connectCapabilityName">;
export type LibraryChat = { skills?: ChatSkill[]; connectors?: string[]; agent?: string };

export function libraryChatDraft({ skills = [], connectors = [] }: LibraryChat) {
  const tokens = [
    ...skills.map(skill => skill.origin === "openwork-connect" ? connectSkillDraft(skill) : `[skill ${skill.name}]`),
    ...connectors.map(encodeConnectorToken),
  ];
  return tokens.length ? `${tokens.join(" ")} ` : "";
}

export function pluginChat(files: CloudImportedPluginFile[], agents: LibraryAgentItem[]): LibraryChat {
  const skills: ChatSkill[] = [];
  const connectors: string[] = [];
  const leads: string[] = [];
  for (const file of files) {
    const name = libraryPluginFileDisplayName(file);
    switch (libraryPluginFileKind(file.objectType)) {
      case "skill":
        skills.push({ name, origin: file.skillOrigin, trigger: file.skillTrigger,
          marketplaceName: file.marketplaceName, connectCapabilityName: file.connectCapabilityName });
        break;
      case "mcp": connectors.push(name); break;
      case "agent": {
        const id = file.agentId ?? name;
        if (agents.some(agent => agent.name === id && agent.mode !== "subagent")) leads.push(id);
        break;
      }
    }
  }
  return { skills, connectors, agent: leads.length === 1 ? leads[0] : undefined };
}
