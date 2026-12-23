import type { CompareCard } from "./compare";
import { coworkWorkflows } from "./cowork-workflows";
import { capabilityMarkdown } from "./cowork-capabilities";
import { claudeWorkSources } from "./claude-work-sources";
import { faqMarkdown, type FaqEntry } from "./faq";

export const CLAUDE_COWORK_ALTERNATIVE_PATH = "/alternatives/claude-cowork";
export const CLAUDE_COWORK_ALTERNATIVE_URL = `https://openworklabs.com${CLAUDE_COWORK_ALTERNATIVE_PATH}`;
export const MIGRATION_GUIDE_PATH = "/docs/start-here/migrate-from-claude-cowork";

export const CLAUDE_COWORK_AVAILABILITY_SOURCE = "https://support.claude.com/en/articles/13345190-get-started-with-cowork";

export const claudeCoworkAlternativeTitle = "Best Claude Cowork alternatives (free and open source)";

export const claudeCoworkAlternativeDescription =
  "Compare 8 Claude Cowork alternatives: free, open-source apps like OpenWork, Eigent, and CoWork OS, plus Copilot Cowork, ChatGPT Work, and more.";

export const claudeCoworkAlternativeHeading = "The best Claude Cowork alternatives, free and open source";

export const claudeCoworkAlternativeAnswer =
  "Eight alternatives compared: three free, open-source desktop apps, three agents built into suites you may already pay for, and two hosted assistants. Each one links to its source.";

export const HOME_LINK_LABEL = "OpenWork, the open-source Claude Cowork alternative";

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

export type AlternativeGroup = "Free and open source" | "Built into a suite" | "Hosted assistant";

export type OtherAlternative = {
  name: string;
  kind: AlternativeGroup;
  license?: string;
  cost: string;
  summary: string;
  fit: string;
  source: { label: string; href: string };
};

export const alternativeGroups: { kind: AlternativeGroup; heading: string }[] = [
  { kind: "Free and open source", heading: "Free and open source" },
  { kind: "Built into a suite", heading: "Built into a suite you may already pay for" },
  { kind: "Hosted assistant", heading: "Hosted assistants with paid plans" }
];

export const comparisonHeading = "8 Claude Cowork alternatives compared";

export const otherAlternativesHeading = "The other seven in detail";

export const otherAlternativesIntro =
  "OpenWork is not the only option. These are the ones that come up most, described from each product's own pages.";

export const openworkAlternative: OtherAlternative = {
  name: "OpenWork",
  kind: "Free and open source",
  license: "MIT",
  cost: "Free; you pay your model provider for usage",
  summary:
    "A desktop app for macOS, Windows, and Linux that works with Claude, GPT, Gemini, or any of 50+ providers using your own keys, and shares skills and MCP servers with a team.",
  fit: "You want one open-source app that works with any model.",
  source: { label: "OpenWork on GitHub", href: "https://github.com/different-ai/openwork" }
};

export const otherAlternatives: OtherAlternative[] = [
  {
    name: "Eigent",
    kind: "Free and open source",
    license: "Apache-2.0",
    cost: "Free; Eigent's cloud is optional",
    summary:
      "An Apache-2.0 desktop app built on CAMEL-AI that splits a task across several agents working in parallel. It runs fully locally with your own models, or through Eigent's cloud.",
    fit: "You want several agents working on one task at once.",
    source: { label: "Eigent on GitHub", href: "https://github.com/eigent-ai/eigent" }
  },
  {
    name: "CoWork OS",
    kind: "Free and open source",
    license: "MIT",
    cost: "Free; model providers may charge for usage",
    summary:
      "An MIT-licensed desktop app for macOS and Windows. Bring your own key or run local models through Ollama, and message the agent from WhatsApp, Telegram, or Slack.",
    fit: "You want to reach a local agent from a messaging app.",
    source: { label: "CoWork OS on GitHub", href: "https://github.com/CoWork-OS/CoWork-OS" }
  },
  {
    name: "Copilot Cowork",
    kind: "Built into a suite",
    cost: "Billed by usage for Microsoft Copilot customers",
    summary:
      "Microsoft's agent for multi-step work across Outlook, Teams, OneDrive, and SharePoint. An admin turns it on, and it is billed by usage for Microsoft Copilot customers.",
    fit: "Your company already runs on Microsoft 365 Copilot.",
    source: { label: "Microsoft", href: "https://www.microsoft.com/en-us/copilot/features/cowork" }
  },
  {
    name: "ChatGPT Work",
    kind: "Built into a suite",
    cost: "Included usage depends on your ChatGPT plan",
    summary:
      "OpenAI's agent for longer tasks and finished documents, on OpenAI models. It runs in the cloud on web and mobile, and the desktop app can also use local files where your plan allows it.",
    fit: "Your team is standardized on ChatGPT.",
    source: { label: "OpenAI Help Center", href: "https://help.openai.com/en/articles/20001275-chatgpt-work-and-codex" }
  },
  {
    name: "Gemini Spark",
    kind: "Built into a suite",
    cost: "Paid Google AI subscription",
    summary:
      "Google's cloud agent inside the Gemini app, tied to Gmail, Docs, and Slides. It keeps working with your laptop closed and is offered to paid Google AI subscribers.",
    fit: "Your work lives in Google Workspace.",
    source: { label: "Google", href: "https://blog.google/innovation-and-ai/products/gemini-app/next-evolution-gemini-app/" }
  },
  {
    name: "Dust",
    kind: "Hosted assistant",
    cost: "Per-seat Business and Enterprise plans",
    summary:
      "A hosted workspace where a team builds custom agents on 20+ models, connected to company data in Slack, Notion, GitHub, and Drive, with schedules and triggers.",
    fit: "You want shared agents on top of company knowledge, hosted for you.",
    source: { label: "Dust pricing", href: "https://dust.tt/home/pricing" }
  },
  {
    name: "Lindy",
    kind: "Hosted assistant",
    cost: "Credits, from $29.99 per user a month",
    summary:
      "A hosted assistant that works across your connected tools and is billed in credits, from $29.99 per user a month. You choose the model for each task.",
    fit: "You want a standing assistant across email, calendar, and CRM.",
    source: { label: "Lindy pricing", href: "https://www.lindy.ai/pricing" }
  }
];

export const allAlternatives: OtherAlternative[] = [openworkAlternative, ...otherAlternatives];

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
    title: "Artifacts and live dashboards",
    detail:
      "Build a dashboard that reads current data from connected tools. On OpenWork Cloud, forms and trackers can also save their own rows between visits.",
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
    detail: "Use a chat's file and shell tools on another connected laptop or on your cloud computer.",
    href: "/roadmap#across-apps"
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

export const monitoring = {
  heading: "Which Claude Cowork alternative can monitor competitors every week?",
  answer: "Use OpenWork if you want a scheduled report you can check against saved evidence. Keep dated snapshots of public pricing pages and release notes in an approved folder. Start with this two-week example before giving the agent web access.",
  steps: [
    "Create week-1.csv with the header source,seats,price and the row example.org/team,10,50. Copy it to week-2.csv and change 10 to 20. These are sample values, not a live offer.",
    "Run the prompt below in that folder. Expect one change: example.org/team, seats, 10 → 20. The price stayed at 50. Repeat with identical rows to check that the agent reports no change.",
    "For a live report, replace the samples with approved URLs and dated captures. Schedule a weekly Automation with access to the sources and previous snapshots. Keep the desktop app running for a desktop schedule, or give a cloud worker its own accessible storage. Review the draft before sharing."
  ],
  prompt: "Compare the two latest snapshots by source. Draft a report with source, dates, field, previous value, new value and supporting quotes. Ignore formatting changes. Mark missing sources as “not checked” and retain the last good snapshot. If nothing changed, say so. Save the draft without sending it."
};

export const claudeCoworkAlternativeFaq: FaqEntry[] = [
  {
    question: "What is the OpenWork alternative to Claude Duet?",
    answer: "Use Workbot for an ongoing conversation. Where My bot is enabled, it can check your calendar, email and team chat and send meeting prep or reminders in Slack. Custom agents with their own routines are a separate private alpha.",
    links: [{ label: "My bot", href: "/docs/workbot/my-bot" }, { label: "Claude Duet availability", href: claudeWorkSources.duet }]
  },
  {
    question: "Can I start a remote session from my phone like I could with Claude Dispatch?",
    answer: "Yes. Open Workbot in your phone’s browser and ask it to run a task on a connected computer you can access. For example, ask it to draft a weekly update from notes on your laptop. The laptop must be online. The native iPhone app is a separate project in development. Anthropic retired Dispatch, but Claude Mobile can still start a Cowork task on a computer selected under Devices when computer access is enabled.",
    links: [{ label: "Remote sessions and iPhone progress", href: "/roadmap#across-apps" }, { label: "Claude Mobile after Dispatch", href: claudeWorkSources.dispatch }]
  },
  {
    question: "What is the OpenWork alternative to Claude Tag in Slack?",
    answer: "Once your organization enables OpenWork in Slack and you link your account, mention @openwork in a channel or send it a direct message. It uses your connected tools and permissions. For example, ask it to summarize the decisions in a thread and draft next steps. Claude Tag is available on Claude Team and Enterprise plans.",
    links: [{ label: "OpenWork in Slack", href: "/docs/slack/overview" }, { label: "Claude Tag", href: claudeWorkSources.tag }]
  },
  {
    question: "What should I budget for when switching from Cowork?",
    answer: "OpenWork Desktop is free and MIT-licensed. Model usage may cost extra. The team control plane is source-available with a five-user free limit and separate Enterprise features. Plan time to reconnect accounts and recreate schedules: saved credentials, Cowork tasks and schedules do not transfer automatically."
  },
  {
    question: "What are the best Claude Cowork alternatives?",
    answer: `OpenWork, ${otherAlternatives.map((item) => item.name).join(", ")}. OpenWork, Eigent, and CoWork OS are open-source desktop apps; Copilot Cowork, ChatGPT Work, and Gemini Spark come with a suite you may already pay for; Dust and Lindy are hosted assistants.`
  },
  {
    question: "Is Claude Cowork free?",
    answer:
      "No. Anthropic lists Claude Cowork on paid Claude plans: Pro, Max, Ultra, Team, and Enterprise. OpenWork, Eigent, and CoWork OS are free, open-source alternatives.",
    links: [{ label: "Source: Get started with Claude Cowork (Anthropic)", href: CLAUDE_COWORK_AVAILABILITY_SOURCE }]
  },
  {
    question: "Is there a free alternative to Claude Cowork?",
    answer:
      "Yes. OpenWork is a free, open-source desktop app for macOS, Windows, and Linux. Eigent and CoWork OS are also free and open source; with all three you pay your model provider for usage."
  },
  {
    question: "Is there an open-source Claude Cowork alternative?",
    answer: "Yes. OpenWork (MIT), Eigent (Apache-2.0), and CoWork OS (MIT) are open-source desktop apps with their code on GitHub."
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

## Coming from Claude?

${coworkWorkflows.map(({ from, task, to, href }) => `- ${from}: ${task} [${to}](https://openworklabs.com${href})`).join("\n")}

## ${comparisonHeading}

${alternativeGroups
  .map(
    (group) => `### ${group.heading}

| Alternative | License | Cost | Pick it if | Source |
|---|---|---|---|---|
${allAlternatives
  .filter((item) => item.kind === group.kind)
  .map((item) => `| ${item.name} | ${item.license ?? "—"} | ${item.cost} | ${item.fit} | [${item.source.label}](${item.source.href}) |`)
  .join("\n")}`
  )
  .join("\n\n")}

## ${monitoring.heading}

${monitoring.answer}

${monitoring.steps.map((step, index) => `${index + 1}. ${step}`).join("\n")}

Prompt: ${monitoring.prompt}

[Schedule recurring work](https://openworklabs.com/guides/persistent-ai-agents)

## OpenWork vs Claude Cowork

${capabilityMarkdown()}

## Why people switch

${alternativeCards.map((card) => `- ${card.title}: [${card.link.label}](https://openworklabs.com${card.link.href})`).join("\n")}

## ${recentWorkHeading}

${recentWorkIntro}

${recentWork.map((item) => `- ${item.title}${item.preview ? " (preview)" : ""}: ${item.detail}${item.href ? ` [Read more](https://openworklabs.com${item.href})` : ""}`).join("\n")}

## ${otherAlternativesHeading}

${otherAlternativesIntro}

| Product | Type | What it is | Source |
|---|---|---|---|
${otherAlternatives.map((item) => `| ${item.name} | ${item.kind} | ${item.summary} | [${item.source.label}](${item.source.href}) |`).join("\n")}

## Cost

The page includes a calculator comparing Claude Team, Claude Enterprise, and OpenWork plans for your team size, usage, and models, using list API prices from models.dev. On Bedrock, Vertex, or Foundry? Compare features in [OpenWork vs Claude Cowork on 3P](https://openworklabs.com/alternatives/claude-cowork-3p).

- [Claude Cowork pricing](https://openworklabs.com/guides/claude-cowork-pricing): what each Claude plan with Cowork costs and includes
- [Reduce LLM costs](https://openworklabs.com/guides/reduce-llm-costs): skills, cheaper subagents, and model routing, with benchmark results

## FAQ

${faqMarkdown(claudeCoworkAlternativeFaq)}

## Next steps

- [${HOME_LINK_LABEL}](https://openworklabs.com/)
- [Download OpenWork for free](https://openworklabs.com/download)
- [Compare with Claude Desktop](https://openworklabs.com/alternatives/claude-desktop)
- [Migration guide](https://openworklabs.com${MIGRATION_GUIDE_PATH})
- [Run OpenWork on your own infrastructure](https://openworklabs.com/guides/self-hosted-ai-agent)
- [OpenWork artifacts compared with Claude artifacts](https://openworklabs.com/guides/claude-artifacts-alternative)
- [Scheduled work and persistent agents](https://openworklabs.com/guides/persistent-ai-agents)
`;
