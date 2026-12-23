import type { Guide } from "./guides";

export const selfHostedChatGPT: Guide = {
  slug: "self-hosted-chatgpt",
  path: "/alternatives/self-hosted-chatgpt",
  label: "Self-hosted ChatGPT alternatives",
  title: "Self-hosted ChatGPT alternatives for work in 2027",
  description: "Compare LiteLLM Chat and OpenWork for browser chat and file workflows. See where prompts go, what you host and how to test a deployment.",
  heading: "Which self-hosted ChatGPT alternative fits your team in 2027?",
  answer: "For shared browser conversations on an existing LiteLLM gateway, start with LiteLLM Chat. For a desktop agent that can turn files into a finished report, try OpenWork. You host an alternative workspace, not ChatGPT itself. Where your prompts go depends on the model and tools you connect.",
  updated: "2026-12-11",
  keyFacts: ["Chat: LiteLLM Chat", "File workflows: OpenWork Desktop", "Model hosting: a separate decision"],
  sections: [
    {
      id: "chat-or-agent",
      heading: "Do you need a conversation or a finished file?",
      paragraphs: ["Take a weekly pricing review. One team wants to ask follow-up questions about a price list. Another wants a spreadsheet of changes saved next to last week’s report. Test the output your team actually needs."],
      table: {
        caption: "Two starting points for a pricing review",
        columns: ["Decision", "LiteLLM Chat", "OpenWork Desktop"],
        rows: [
          ["First task", "Ask about a price list in a browser conversation.", "Compare two approved files and save a CSV in the workspace."],
          ["Where work lives", "The gateway chat stores conversations in your Postgres database.", "Desktop tasks work in the folder you choose. A cloud worker has a separate environment."],
          ["What to deploy", "Enable Chat on a supported LiteLLM gateway release.", "Start with the desktop app. Add a self-hosted control plane for team administration."],
          ["Already using LiteLLM?", "Reuse gateway model permissions and budgets.", "Connect the same proxy and map employees to their LiteLLM teams."]
        ]
      },
      sources: [
        { label: "LiteLLM Chat architecture and release notes", href: "https://docs.litellm.ai/blog/self-hosting-chatgpt-2026" },
        { label: "OpenWork with LiteLLM", href: "/docs/ai-gateway/litellm" },
        { label: "Self-host OpenWork", href: "/docs/start-here/self-host" }
      ]
    },
    {
      id: "data-flow",
      heading: "What leaves your network?",
      paragraphs: ["Follow a single row of the spreadsheet. A file can stay on a laptop while text from that row travels to a model provider. Check both paths before using sensitive data."],
      bullets: [
        "Desktop → internal model → workspace: inference can stay on your network if the endpoint and processing are internal.",
        "Desktop → company gateway → hosted model: the provider receives the prompt and any rows included as context. A gateway does not make a hosted model private to your network.",
        "Workspace → external tool: posting a report sends its contents to that service. Review tool permissions, conversation retention, logs, diagnostics and updates separately."
      ],
      sources: [{ label: "Enterprise data flows", href: "/enterprise" }, { label: "Run a model with Ollama", href: "/guides/ollama" }]
    },
    {
      id: "pilot",
      heading: "Try the same task twice",
      steps: [
        { title: "Create two sample files", body: "In an empty folder, save before.csv with the header plan,seats,price and the row Team,10,50. In after.csv change only the row to Team,20,50." },
        { title: "Ask for a specific result", body: "Give each setup the same inputs. Record whether a person had to copy the output into a file.", code: "Compare before.csv and after.csv. Save changes.csv with columns plan,field,before,after. Include only changed fields. Do not send the result." },
        { title: "Verify the output and the route", body: "Expect one data row: Team,seats,10,20. The price did not change. Check the model destination and the team charged in your gateway. Repeat with identical inputs and expect no change rows." }
      ],
      sources: [{ label: "Schedule recurring work", href: "/guides/persistent-ai-agents" }, { label: "Weekly competitor monitoring", href: "/alternatives/claude-cowork#competitor-monitoring" }]
    }
  ],
  cards: [
    { icon: "cpu", title: "Host your model", link: { label: "Ollama setup", href: "/guides/ollama" } },
    { icon: "cloud", title: "Plan a team rollout", link: { label: "Self-hosted AI agents", href: "/guides/self-hosted-ai-agent" } },
    { icon: "users", title: "Compare team plans", link: { label: "Pricing and licensing", href: "/docs/start-here/pricing-and-licensing" } }
  ],
  faq: [
    { question: "Can I self-host Claude Cowork or ChatGPT with OpenWork?", answer: "No. OpenWork is a separate application. Connecting to a hosted Claude or OpenAI model does not install the vendor’s product or model on your infrastructure." },
    { question: "Is OpenWork free to self-host?", answer: "The desktop app is MIT-licensed. Den, the team control plane, is source-available. Its free production terms cover organizations of up to five users and exclude Enterprise Features. Budget separately for infrastructure and model usage." },
    { question: "Can employees work in a browser?", answer: "For self-hosted browser chat, deploy Workbot alongside the control plane. OpenWork Web is the hosted cloud offering. Installing Den alone does not deploy a browser chat service." }
  ],
  cta: { heading: "Test a workflow with your own models", sub: "Start with sample files, then review the deployment with your IT team.", primary: { label: "Get OpenWork Desktop", href: "/desktop" }, secondary: { label: "Request a demo", href: "/enterprise" } }
};
