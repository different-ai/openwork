import type { CompareCard } from "./compare";
import type { FaqEntry } from "./faq";
import { CLAUDE_COWORK_ALTERNATIVE_PATH, MIGRATION_GUIDE_PATH } from "./claude-cowork-alternative";

export const CLAUDE_DESKTOP_ALTERNATIVE_PATH = "/alternatives/claude-desktop";
export const CLAUDE_DESKTOP_ALTERNATIVE_URL = `https://openworklabs.com${CLAUDE_DESKTOP_ALTERNATIVE_PATH}`;

export const claudeDesktopAlternativeHeading = "The free, open-source alternative to Claude Desktop";

export const claudeDesktopAlternativeAnswer =
  "Use Claude, OpenAI, Gemini, or local Ollama models in one desktop app for macOS, Windows, and Linux. Bring your own keys, keep files on your machine, and connect any MCP server.";

export type DesktopComparisonRow = {
  capability: string;
  claudeDesktop: string;
  openwork: string;
  source?: string;
};

export const claudeDesktopRows: DesktopComparisonRow[] = [
  {
    capability: "License",
    claudeDesktop: "Proprietary",
    openwork: "Open source (MIT desktop app)",
    source: "https://github.com/different-ai/openwork/blob/dev/LICENSE"
  },
  {
    capability: "Operating systems",
    claudeDesktop: "macOS 13+, Windows 10+, Linux (beta)",
    openwork: "macOS, Windows, and Linux",
    source: "https://support.claude.com/en/articles/10065433-install-claude-desktop"
  },
  {
    capability: "Models and providers",
    claudeDesktop: "Claude models only",
    openwork: "50+ providers (Anthropic, OpenAI, Gemini, Bedrock, Vertex, Foundry, OpenRouter) and custom gateways",
    source: "https://support.claude.com/en/articles/10065433-install-claude-desktop"
  },
  {
    capability: "Local and offline models",
    claudeDesktop: "No",
    openwork: "Yes — Ollama, LM Studio, or any OpenAI-compatible local server"
  },
  {
    capability: "Local file and agent workflows",
    claudeDesktop: "Claude Cowork requires a paid Claude plan (Pro, Max, Ultra, Team, or Enterprise)",
    openwork: "Included free in the desktop app, no account required",
    source: "https://support.claude.com/en/articles/10065433-install-claude-desktop"
  },
  {
    capability: "MCP servers and interactive apps",
    claudeDesktop: "Local and remote MCP connectors and desktop extensions",
    openwork: "Local and remote MCP servers, inline MCP Apps, and portable SKILL.md skills",
    source: "https://support.claude.com/en/articles/10065433-install-claude-desktop"
  },
  {
    capability: "Account and API keys",
    claudeDesktop: "Claude account required",
    openwork: "Bring your own API keys, sign in with ChatGPT, or run local models without an account"
  },
  {
    capability: "Team sharing and self-hosting",
    claudeDesktop: "Cloud-hosted on Claude Team and Enterprise",
    openwork: "Share skills, models, and MCP connections via OpenWork Cloud or self-host (free up to 5 users)"
  }
];

export const desktopSwitchCards: CompareCard[] = [
  {
    icon: "key",
    title: "Use Claude alongside OpenAI, Gemini, and your own gateway",
    link: { label: "Connect a provider", href: "/docs/cloud/share-with-your-team/custom-llm-provider" }
  },
  {
    icon: "cpu",
    title: "Run local models with Ollama or LM Studio",
    link: { label: "Set up Ollama", href: "/guides/ollama" }
  },
  {
    icon: "monitor",
    title: "Native builds for macOS, Windows, and Linux",
    link: { label: "Download", href: "/download" }
  },
  {
    icon: "users",
    title: "Share MCP servers, skills, and spend limits with a team",
    link: { label: "See enterprise", href: "/enterprise" }
  }
];

export const claudeDesktopAlternativeFaq: FaqEntry[] = [
  {
    question: "Is OpenWork a drop-in open-source alternative to Claude Desktop?",
    answer:
      "Yes. OpenWork is a free, MIT-licensed desktop app for macOS, Windows, and Linux. It works directly with local folders, connects to local and remote MCP servers, renders interactive MCP Apps, and imports your Claude chats, Claude Code sessions, and SKILL.md skills."
  },
  {
    question: "Can I still use Claude models inside OpenWork?",
    answer:
      "Yes. Add an Anthropic API key — or connect through AWS Bedrock, Google Vertex, Azure AI Foundry, or an OpenAI-compatible gateway — and switch between Claude, OpenAI, Gemini, or local models in any chat."
  },
  {
    question: "Does OpenWork work on Windows and Linux?",
    answer:
      "Yes. OpenWork ships desktop installers for macOS, Windows, and Linux. Local folder workflows run directly on your machine without requiring a paid Claude plan or a separate Linux KVM virtual machine."
  },
  {
    question: "How does OpenWork compare with Claude Cowork?",
    answer:
      "Claude Cowork adds multi-step local file workflows inside Claude Desktop for paid Claude subscribers. OpenWork includes local file workflows, MCP tools, and interactive artifacts free in the desktop app on any model provider. See the full Claude Cowork comparison for a 25-capability matrix and team cost calculator."
  },
  {
    question: "Can I run OpenWork completely offline with local models?",
    answer:
      "Yes. Connect Ollama, LM Studio, or any local OpenAI-compatible endpoint in Settings so prompts and files never leave your computer."
  },
  {
    question: "How do I move my setup from Claude Desktop to OpenWork?",
    answer:
      "Install OpenWork, pick your working folder, and connect a model provider. Import your Claude chat history and Claude Code sessions from Settings, and bring over your existing MCP server config and SKILL.md files."
  }
];

export const claudeDesktopAlternativeMarkdown = `# ${claudeDesktopAlternativeHeading}

> ${claudeDesktopAlternativeAnswer}

## OpenWork vs Claude Desktop

| Capability | Claude Desktop | OpenWork |
|---|---|---|
${claudeDesktopRows.map((row) => `| ${row.capability} | ${row.claudeDesktop} | ${row.openwork} |`).join("\n")}

## Why people switch from Claude Desktop

${desktopSwitchCards.map((card) => `- ${card.title}: [${card.link.label}](https://openworklabs.com${card.link.href})`).join("\n")}

## FAQ

${claudeDesktopAlternativeFaq.map((entry) => `### ${entry.question}\n${entry.answer}`).join("\n\n")}

## Next steps

- [Download OpenWork for free](https://openworklabs.com/download)
- [Compare with Claude Cowork](https://openworklabs.com${CLAUDE_COWORK_ALTERNATIVE_PATH})
- [Import Claude chats and migrate](https://openworklabs.com${MIGRATION_GUIDE_PATH})
- [Use OpenWork with Ollama](https://openworklabs.com/guides/ollama)
- [Bring OpenWork to your team](https://openworklabs.com/bring-to-your-team)
`;
