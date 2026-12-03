import type { CompareCard } from "./compare";
import { capabilityMarkdown } from "./cowork-capabilities";
import { faqMarkdown, type FaqEntry } from "./faq";

export const CLAUDE_COWORK_ALTERNATIVE_PATH = "/alternatives/claude-cowork";
export const CLAUDE_COWORK_ALTERNATIVE_URL = `https://openworklabs.com${CLAUDE_COWORK_ALTERNATIVE_PATH}`;
export const MIGRATION_GUIDE_PATH = "/docs/start-here/migrate-from-claude-cowork";

export const CLAUDE_COWORK_AVAILABILITY_SOURCE = "https://support.claude.com/en/articles/13345190-get-started-with-cowork";

export const claudeCoworkAlternativeHeading = "The free, open-source alternative to Claude Cowork";

export const claudeCoworkAlternativeAnswer =
  "Any model, your own keys. Free for macOS, Windows, and Linux.";

export const alternativeCards: CompareCard[] = [
  {
    icon: "cpu",
    title: "Use Claude, GPT, Gemini, or any of 50+ providers",
    link: { label: "Add a custom model", href: "/docs/start-here/connect-your-stack/add-a-custom-llm" }
  },
  {
    icon: "key",
    title: "Bring your own key or AI gateway",
    link: { label: "Connect a provider", href: "/docs/cloud/share-with-your-team/custom-llm-provider" }
  },
  {
    icon: "monitor",
    title: "One app for macOS, Windows, and Linux",
    link: { label: "Download", href: "/download" }
  },
  {
    icon: "users",
    title: "Share skills and MCP servers with everyone",
    link: { label: "Share with your team", href: "/docs/cloud/share-with-your-team/shared-mcp-connections" }
  }
];

export type OtherAlternative = {
  name: string;
  kind: "Open source" | "Built into a suite" | "Cloud assistant";
  summary: string;
  fit: string;
  source: { label: string; href: string };
};

export const otherAlternativesHeading = "Other Claude Cowork alternatives";

export const otherAlternativesIntro =
  "OpenWork is not the only option. These are the ones that come up most, described from each product's own pages.";

export const otherAlternatives: OtherAlternative[] = [
  {
    name: "Eigent",
    kind: "Open source",
    summary:
      "An Apache-2.0 desktop app built on CAMEL-AI that splits a task across several agents working in parallel. It runs fully locally with your own models, or through Eigent's cloud.",
    fit: "You want several agents working on one task at once.",
    source: { label: "Eigent on GitHub", href: "https://github.com/eigent-ai/eigent" }
  },
  {
    name: "CoWork OS",
    kind: "Open source",
    summary:
      "An MIT-licensed desktop app for macOS and Windows. Bring your own key or run local models through Ollama, and message the agent from WhatsApp, Telegram, or Slack.",
    fit: "You want to reach a local agent from a messaging app.",
    source: { label: "CoWork OS on GitHub", href: "https://github.com/CoWork-OS/CoWork-OS" }
  },
  {
    name: "Copilot Cowork",
    kind: "Built into a suite",
    summary:
      "Microsoft's agent for multi-step work across Outlook, Teams, OneDrive, and SharePoint. An admin turns it on, and it is billed by usage for Microsoft Copilot customers.",
    fit: "Your company already runs on Microsoft 365 Copilot.",
    source: { label: "Microsoft", href: "https://www.microsoft.com/en-us/copilot/features/cowork" }
  },
  {
    name: "ChatGPT Work",
    kind: "Built into a suite",
    summary:
      "OpenAI's agent for longer tasks and finished documents, on OpenAI models. It runs in the cloud on web and mobile, and the desktop app can also use local files where your plan allows it.",
    fit: "Your team is standardized on ChatGPT.",
    source: { label: "OpenAI Help Center", href: "https://help.openai.com/en/articles/20001275-chatgpt-work-and-codex" }
  },
  {
    name: "Gemini Spark",
    kind: "Built into a suite",
    summary:
      "Google's cloud agent inside the Gemini app, tied to Gmail, Docs, and Slides. It keeps working with your laptop closed and is offered to paid Google AI subscribers.",
    fit: "Your work lives in Google Workspace.",
    source: { label: "Google", href: "https://blog.google/innovation-and-ai/products/gemini-app/next-evolution-gemini-app/" }
  },
  {
    name: "Dust",
    kind: "Cloud assistant",
    summary:
      "A hosted workspace where a team builds custom agents on 20+ models, connected to company data in Slack, Notion, GitHub, and Drive, with schedules and triggers.",
    fit: "You want shared agents on top of company knowledge, hosted for you.",
    source: { label: "Dust pricing", href: "https://dust.tt/home/pricing" }
  },
  {
    name: "Lindy",
    kind: "Cloud assistant",
    summary:
      "A hosted assistant that works across your connected tools and is billed in credits, from $29.99 per user a month. You choose the model for each task.",
    fit: "You want a standing assistant across email, calendar, and CRM.",
    source: { label: "Lindy pricing", href: "https://www.lindy.ai/pricing" }
  }
];

export type RecentWork = {
  title: string;
  detail: string;
  preview?: true;
  href?: string;
};

export const recentWorkHeading = "What shipped in OpenWork lately";

export const recentWorkIntro =
  "Preview means it is built and rolling out, and is not on for everyone yet.";

export const recentWork: RecentWork[] = [
  {
    title: "Artifacts that keep their own data",
    detail:
      "An artifact can save what people add to it, so it works as an intake form, a tracker, or an approval queue.",
    preview: true,
    href: "/guides/claude-artifacts-alternative"
  },
  {
    title: "Agents with routines and tool permissions",
    detail:
      "Set up an agent from chat with a brief and a schedule. Every tool is Allow, Ask, or Block, and anything that changes something asks first.",
    preview: true,
    href: "/docs/agents/overview"
  },
  {
    title: "Run a chat on your other computers",
    detail: "Use a chat's file and shell tools on another laptop or on your cloud computer.",
    preview: true
  },
  {
    title: "Passwords the agent never sees",
    detail:
      "The agent names where a password or code comes from, you approve, and OpenWork types it in. The model never reads it.",
    preview: true
  },
  {
    title: "Bring your team's skills with their files",
    detail: "Import custom skills from Claude or GitHub, including the scripts and templates that come with them.",
    href: "/docs/start-here/do-work-with-it/skills-plugins-and-mcp"
  },
  {
    title: "Computer use across desktop apps",
    detail: "On macOS and Windows, the agent works across several apps and hands back the files it made.",
    href: "/docs/start-here/do-work-with-it/use-desktop-apps"
  },
  {
    title: "AI Gateway for every organization",
    detail: "API keys for other tools, custom providers, and model routing, including on self-hosted deployments.",
    href: "/docs/ai-gateway/overview"
  },
  {
    title: "Import Claude chats and Claude Code sessions",
    detail: "Bring your history into a workspace from Settings, where it becomes regular OpenWork chats.",
    href: MIGRATION_GUIDE_PATH
  }
];

export const claudeCoworkAlternativeFaq: FaqEntry[] = [
  {
    question: "What are the best Claude Cowork alternatives?",
    answer: `OpenWork, ${otherAlternatives.map((item) => item.name).join(", ")}. OpenWork, Eigent, and CoWork OS are open-source desktop apps; Copilot Cowork, ChatGPT Work, and Gemini Spark come with a suite you may already pay for; Dust and Lindy are hosted assistants.`
  },
  {
    question: "Is there a free alternative to Claude Cowork?",
    answer: "Yes. OpenWork is a free, open-source desktop app for macOS, Windows, and Linux."
  },
  {
    question: "Is there a Claude Cowork for Windows?",
    answer:
      "Yes. Anthropic's help center says Claude Cowork runs in Claude Desktop for Windows, as well as macOS and Linux (beta), on paid Claude plans: Pro, Max, Ultra, Team, and Enterprise. If you want a free, open-source desktop app instead, OpenWork has a Windows installer for x64 and ARM64.",
    links: [
      { label: "Download OpenWork for Windows", href: "/download" },
      { label: "Source: Get started with Claude Cowork (Anthropic)", href: CLAUDE_COWORK_AVAILABILITY_SOURCE }
    ]
  },
  {
    question: "Can I use my own API key or AI gateway?",
    answer: "Yes. Connect keys from 50+ providers, or add your company's OpenAI-compatible gateway as a custom provider."
  },
  {
    question: "Can I still use Claude models?",
    answer: "Yes. Add an Anthropic key and switch to any other model at any time."
  },
  {
    question: "Do my files stay on my computer?",
    answer: "Yes. In desktop mode files stay on your computer and prompts go straight to the provider you pick."
  },
  {
    question: "How do I migrate from Claude Cowork?",
    answer:
      "Open the same folder in OpenWork and connect a model; SKILL.md skills, plugins, and MCP servers use the same formats. Import your Claude chats and Claude Code sessions from Settings, and ask your agent to follow openworklabs.com/migrate.md to bring over your Cowork plugins and skills. The migration guide covers each step."
  }
];

export const claudeCoworkAlternativeMarkdown = `# ${claudeCoworkAlternativeHeading}

> ${claudeCoworkAlternativeAnswer}

## OpenWork vs Claude Cowork

${capabilityMarkdown()}

## Why people switch

${alternativeCards.map((card) => `- ${card.title}: [${card.link.label}](https://openworklabs.com${card.link.href})`).join("\n")}

## ${recentWorkHeading}

${recentWorkIntro}

${recentWork.map((item) => `- ${item.title}${item.preview ? " (preview)" : ""}: ${item.detail}${item.href ? ` [Read more](https://openworklabs.com${item.href})` : ""}`).join("\n")}

## ${otherAlternativesHeading}

${otherAlternativesIntro}

| Product | Type | What it is | Pick it if | Source |
|---|---|---|---|---|
${otherAlternatives.map((item) => `| ${item.name} | ${item.kind} | ${item.summary} | ${item.fit} | [${item.source.label}](${item.source.href}) |`).join("\n")}

## Cost

The page includes a calculator comparing Claude Team, Claude Enterprise, and OpenWork plans for your team size, usage, and models, using list API prices from models.dev. On Bedrock, Vertex, or Foundry? Compare features in [OpenWork vs Claude Cowork on 3P](https://openworklabs.com/alternatives/claude-cowork-3p).

- [Claude Cowork pricing](https://openworklabs.com/guides/claude-cowork-pricing): what each Claude plan with Cowork costs and includes
- [Reduce LLM costs](https://openworklabs.com/guides/reduce-llm-costs): skills, cheaper subagents, and model routing, with benchmark results

## FAQ

${faqMarkdown(claudeCoworkAlternativeFaq)}

## Next steps

- [Download OpenWork for free](https://openworklabs.com/download)
- [Compare with Claude Desktop](https://openworklabs.com/alternatives/claude-desktop)
- [Migration guide](https://openworklabs.com${MIGRATION_GUIDE_PATH})
- [Run OpenWork on your own infrastructure](https://openworklabs.com/guides/self-hosted-ai-agent)
- [OpenWork artifacts compared with Claude artifacts](https://openworklabs.com/guides/claude-artifacts-alternative)
- [Scheduled work and persistent agents](https://openworklabs.com/guides/persistent-ai-agents)
`;
