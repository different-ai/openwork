import type { CompareCard } from "./compare";
import { faqMarkdown, type FaqEntry } from "./faq";
import { CLAUDE_COWORK_ALTERNATIVE_PATH, MIGRATION_GUIDE_PATH } from "./claude-cowork-alternative";

export const CLAUDE_DESKTOP_ALTERNATIVE_PATH = "/alternatives/claude-desktop";
export const CLAUDE_DESKTOP_ALTERNATIVE_URL = `https://openworklabs.com${CLAUDE_DESKTOP_ALTERNATIVE_PATH}`;

export const claudeDesktopAlternativeHeading = "The free, open-source alternative to Claude Desktop";

export const claudeDesktopAlternativeAnswer =
  "Use Claude, OpenAI, Gemini, or any of 50+ providers in one desktop app for macOS, Windows, and Linux. Bring your own keys and connect any MCP server.";

export type SourceLink = { label: string; href: string };

export type DesktopComparisonRow = {
  capability: string;
  claudeDesktop: string;
  claudeDesktopSource: SourceLink;
  openwork: string;
};

const anthropicSources = {
  install: { label: "Install Claude Desktop", href: "https://support.claude.com/en/articles/10065433-install-claude-desktop" },
  thirdParty: { label: "Claude Desktop on 3P overview", href: "https://claude.com/docs/third-party/claude-desktop/overview" },
  localMcp: {
    label: "Local MCP servers on Claude Desktop",
    href: "https://support.claude.com/en/articles/10949351-getting-started-with-local-mcp-servers-on-claude-desktop"
  },
  cowork: { label: "Get started with Claude Cowork", href: "https://support.claude.com/en/articles/13345190-get-started-with-cowork" }
} satisfies Record<string, SourceLink>;

export const claudeDesktopRows: DesktopComparisonRow[] = [
  {
    capability: "Operating systems",
    claudeDesktop: "macOS 13+, Windows 10+, and Linux (beta)",
    claudeDesktopSource: anthropicSources.install,
    openwork: "macOS, Windows (x64 and ARM64), and Linux"
  },
  {
    capability: "Models and providers",
    claudeDesktop:
      "Claude, through the Anthropic API, or through Google Cloud, Amazon Bedrock, Microsoft Foundry, or a compatible gateway on Claude Desktop on 3P",
    claudeDesktopSource: anthropicSources.thirdParty,
    openwork: "Claude, OpenAI, Gemini, and 50+ other providers, plus your company's OpenAI-compatible gateway"
  },
  {
    capability: "Agent work on your files",
    claudeDesktop: "Claude Cowork, on paid Claude plans (Pro, Max, Ultra, Team, and Enterprise)",
    claudeDesktopSource: anthropicSources.cowork,
    openwork: "Included in the free desktop app, with no account required"
  },
  {
    capability: "MCP servers",
    claudeDesktop: "Local MCP servers installed as desktop extensions",
    claudeDesktopSource: anthropicSources.localMcp,
    openwork: "Local and remote MCP servers, inline MCP Apps, and portable SKILL.md skills"
  },
  {
    capability: "Account",
    claudeDesktop: "Sign in with your Claude account, or use local device identity on Claude Desktop on 3P",
    claudeDesktopSource: anthropicSources.thirdParty,
    openwork: "No account: bring your own API keys or sign in with ChatGPT"
  }
];

export const desktopSwitchCards: CompareCard[] = [
  {
    icon: "key",
    title: "Use Claude alongside OpenAI, Gemini, and your own gateway",
    link: { label: "Connect a provider", href: "/docs/cloud/share-with-your-team/custom-llm-provider" }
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
    question: "Is OpenWork an open-source alternative to Claude Desktop?",
    answer:
      "Yes. OpenWork is a free, MIT-licensed desktop app for macOS, Windows, and Linux. It works on the folders you pick, connects to MCP servers, renders interactive MCP Apps, and imports your Claude chats, Claude Code sessions, and SKILL.md skills."
  },
  {
    question: "Can I still use Claude models inside OpenWork?",
    answer:
      "Yes. Add an Anthropic API key, or connect through Amazon Bedrock, Google Vertex AI, Azure AI Foundry, or an OpenAI-compatible gateway, and switch between Claude, OpenAI, and Gemini models in any chat."
  },
  {
    question: "Does OpenWork work on Windows and Linux?",
    answer:
      "Yes. OpenWork ships desktop installers for macOS, Windows (x64 and ARM64), and Linux, and the desktop app is free.",
    links: [{ label: "Download OpenWork", href: "/download" }]
  },
  {
    question: "How is OpenWork different from Claude Cowork?",
    answer:
      "Anthropic describes Claude Cowork as Claude Code's agentic architecture for knowledge work, available on paid Claude plans in Claude Desktop, on the web, and on mobile. OpenWork is a free, open-source desktop app that does agent work on your files with the model provider you choose. The Claude Cowork comparison covers mobile access, live artifacts, automation and enterprise controls.",
    links: [
      { label: "OpenWork vs Claude Cowork", href: CLAUDE_COWORK_ALTERNATIVE_PATH },
      { label: `Source: ${anthropicSources.cowork.label} (Anthropic)`, href: anthropicSources.cowork.href }
    ]
  },
  {
    question: "How do I move my setup from Claude Desktop to OpenWork?",
    answer:
      "Install OpenWork, pick your working folder, and connect a model provider. Import your Claude chat history and Claude Code sessions from Settings, and bring over your MCP servers and SKILL.md files.",
    links: [{ label: "Migration guide", href: MIGRATION_GUIDE_PATH }]
  }
];

export const claudeDesktopAlternativeMarkdown = `# ${claudeDesktopAlternativeHeading}

> ${claudeDesktopAlternativeAnswer}

## OpenWork vs Claude Desktop

| Capability | Claude Desktop | OpenWork |
|---|---|---|
${claudeDesktopRows.map((row) => `| ${row.capability} | ${row.claudeDesktop} ([${row.claudeDesktopSource.label}](${row.claudeDesktopSource.href})) | ${row.openwork} |`).join("\n")}

## Why people switch from Claude Desktop

${desktopSwitchCards.map((card) => `- ${card.title}: [${card.link.label}](https://openworklabs.com${card.link.href})`).join("\n")}

## FAQ

${faqMarkdown(claudeDesktopAlternativeFaq)}

## Next steps

- [Download OpenWork for free](https://openworklabs.com/download)
- [Compare with Claude Cowork](https://openworklabs.com${CLAUDE_COWORK_ALTERNATIVE_PATH})
- [Import Claude chats and migrate](https://openworklabs.com${MIGRATION_GUIDE_PATH})
- [Bring OpenWork to your team](https://openworklabs.com/bring-to-your-team)
`;
