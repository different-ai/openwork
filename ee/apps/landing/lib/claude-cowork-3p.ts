import type { CompareCard } from "./compare";
import { capabilityMarkdown } from "./cowork-capabilities";
import { faqMarkdown, type FaqEntry } from "./faq";

export const CLAUDE_COWORK_3P_PATH = "/alternatives/claude-cowork-3p";
export const CLAUDE_COWORK_3P_URL = `https://openworklabs.com${CLAUDE_COWORK_3P_PATH}`;

export const claudeCowork3pHeading = "OpenWork vs Claude Cowork on 3P";

export const claudeCowork3pAnswer =
  "Keep Bedrock, Vertex, or Foundry. Add any model, and share skills and MCP servers with every teammate.";

export const threePCards: CompareCard[] = [
  {
    icon: "cloud",
    title: "Keep your cloud account and committed spend",
    link: { label: "Connect Vertex", href: "/docs/ai-gateway/google-agent-platform" }
  },
  {
    icon: "route",
    title: "Send routine work to lower-cost models",
    link: { label: "Add a gateway", href: "/docs/cloud/share-with-your-team/custom-llm-provider" }
  },
  {
    icon: "library",
    title: "Share skills and MCP servers without MDM profiles",
    link: { label: "Publish a skill", href: "/docs/start-here/do-work-with-it/publish-and-copy-a-skill" }
  },
  {
    icon: "migrate",
    title: "Run alongside Claude Desktop while teams switch",
    link: { label: "Migration guide", href: "/docs/start-here/migrate-from-claude-cowork" }
  }
];

export const claudeCowork3pFaq: FaqEntry[] = [
  {
    question: "What is Claude Desktop on 3P?",
    answer:
      "Claude Desktop, including Cowork, sending inference to Bedrock, Vertex, Foundry, or your own gateway. There is no seat fee. It is built for Claude models; others need an Anthropic-compatible gateway you run."
  },
  {
    question: "Can OpenWork use my Bedrock, Vertex, or Foundry account?",
    answer: "Yes, plus any OpenAI-compatible gateway. Your existing cloud commitments keep applying."
  },
  {
    question: "How do we share skills and MCP servers?",
    answer: "Admins publish them once in OpenWork Cloud and assign them to teams. Each person signs in to MCP connections as themselves."
  },
  {
    question: "Can we self-host OpenWork?",
    answer: "Yes, with Helm on Kubernetes, Docker Compose for evaluation, or beta Terraform modules for AWS, Google Cloud, and Azure. Enterprise costs the same cloud or self-hosted."
  },
  {
    question: "Does OpenWork have a mobile app?",
    answer: "You can chat with Workbot in a phone browser today. The native iPhone app is in development, starting with sign-in and one Workbot conversation. Use the web for files and interactive artifacts.",
    links: [{ label: "Follow iPhone progress", href: "/roadmap#across-apps" }]
  }
];

export const claudeCowork3pMarkdown = `# ${claudeCowork3pHeading} (Bedrock, Vertex, Foundry)

> ${claudeCowork3pAnswer}

## Claude Enterprise vs Claude Desktop on 3P vs OpenWork

${capabilityMarkdown()}

## Why teams on 3P switch

${threePCards.map((card) => `- ${card.title}: [${card.link.label}](https://openworklabs.com${card.link.href})`).join("\n")}

## FAQ

${faqMarkdown(claudeCowork3pFaq)}

## Next steps

- [Talk to us about Enterprise](https://openworklabs.com/enterprise#book)
- [Download OpenWork](https://openworklabs.com/download)
- [Compare Claude Cowork alternatives](https://openworklabs.com/alternatives/claude-cowork)
`;
