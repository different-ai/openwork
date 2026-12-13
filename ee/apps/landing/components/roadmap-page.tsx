import { ArrowRight, Check, ChevronDown, Clock3, LoaderCircle, Mail } from "lucide-react";
import type { ReactNode } from "react";

import { AutomationsView } from "./lp-demo-automations";
import { LpDemoDesktop } from "./lp-demo-desktop";
import { LpDemoAiGateway, LpDemoCloud, LpDemoMcp } from "./lp-demo-panels";
import { RoadmapExplorer, type RoadmapAudience } from "./roadmap-explorer";
import {
  RoadmapActivityPreview,
  RoadmapDashboardPreview,
  RoadmapInsightsPreview,
  RoadmapPhonePreview,
  RoadmapSlackPreview,
  RoadmapWorkbotPreview,
  RoadmapWorkflowPreview
} from "./roadmap-previews";

export type RoadmapStatus = "ready" | "building" | "soon";

export type RoadmapProduct = {
  id: string;
  label: string;
  heading: [string, string];
  intro: string;
  items: Record<RoadmapStatus, string[]>;
  top?: string[];
  preview?: string[];
};

export const ROADMAP_PRODUCTS: RoadmapProduct[] = [
  {
    id: "desktop",
    label: "Desktop",
    heading: ["The desktop app", "is home."],
    intro: "Work on your own files with any model. Skills, connections, a built-in browser, and computer use, on macOS, Windows, and Linux.",
    top: [
      "macOS, Windows, and Linux",
      "Files, artifacts, and any model",
      "Skills, plugins, and connections",
      "Built-in browser",
      "Computer use on Mac and Windows",
      "Import Claude chats and Claude Code sessions"
    ],
    items: {
      ready: [
        "macOS, Windows, and Linux",
        "Skills, plugins, and connections",
        "Built-in browser",
        "Files, artifacts, and any model",
        "MCP Apps",
        "Live artifacts",
        "Computer use on Mac and Windows",
        "Import Claude chats and Claude Code sessions",
        "Add your own MCP from the Library",
        "Agents use a website’s own tools",
        "Several agents in their own Mac apps at once",
        "Agents ask a question and keep working",
        "A feed of your sessions across workspaces",
        "Send a follow-up now or queue it",
        "Outlook attachments and drafts",
        "Recurring Google Calendar meetings",
        "Run tasks on your other computers as sub-agents",
        "Background tasks you can follow in the chat",
        "Floating and full-screen browser",
        "History of each computer use session",
        "Focused reading and edits in Google Docs",
        "Zoom into diagrams",
        "Dictate messages on macOS and Windows"
      ],
      building: [
        "Pick up work on any device",
        "Teach a browser task by showing it once",
        "Suggested next message",
        "Use Claude through your Claude Code login"
      ],
      soon: ["Sandboxed workspaces"]
    },
  },
  {
    id: "admin",
    label: "Admin",
    heading: ["Choose who gets access.", "Set limits for each team."],
    intro: "OpenWork Cloud is where admins manage models, spend, policies, and access for every team.",
    top: [
      "Model access by team or person",
      "Gateway budgets: warn or pause by team or person",
      "SSO on Team and Enterprise",
      "Connector access by team or person",
      "Enterprise audit exports in CSV or NDJSON",
      "Managed install in your own AWS or Google Cloud"
    ],
    items: {
      ready: [
        "Model access by team or person",
        "Gateway budgets: warn or pause by team or person",
        "Desktop policies by team or member",
        "SSO on Team and Enterprise",
        "Enterprise audit exports in CSV or NDJSON",
        "AI Gateway in Cursor, Claude Code, and Codex",
        "Smart Model Router",
        "Custom OpenAI-compatible providers",
        "Several SSO connections per organization",
        "Export and import organization config",
        "Admin roles for security and IT",
        "Custom roles for a person or a team",
        "Connector access by team or person",
        "OpenTelemetry-compatible server logs",
        "Deterministic configs",
        "SCIM provisioning on Enterprise",
        "Session length and admin re-sign-in rules",
        "Usage limits for each provider",
        "Test a provider before adding it",
        "AWS and Microsoft sign-in for model providers",
        "LiteLLM as a provider",
        "A default model for the organization",
        "Organization API keys",
        "Install links and a setup checklist for new members",
        "Managed install in your own AWS or Google Cloud"
      ],
      building: ["Agent permissions: allow, ask first or block (Enterprise rollout on OpenCode v2)", "Fully managed desktop", "Share a provider key from your device", "Turn Ollama and LM Studio on or off"],
      soon: []
    },
    preview: ["Managed install in your own AWS or Google Cloud"],
  },
  {
    id: "visibility",
    label: "Visibility",
    heading: ["See what works,", "and what doesn’t."],
    intro: "Know which skills, connections, and teams are getting real work done, and which aren’t, so you can show the return on your AI spend.",
    items: {
      ready: [
        "Usage and adoption by person",
        "Spend by team and model",
        "Daily usage trends",
        "Organization activity: who shared and changed what",
        "What’s used, and what isn’t",
        "Workflow runs across the organization"
      ],
      building: ["What cloud agents spend on models"],
      soon: ["Failures by skill and connection", "Results and spend by team"]
    },
  },
  {
    id: "mcp-gateway",
    label: "MCP Gateway",
    heading: ["Set up your MCPs once.", "Your whole team has them."],
    intro: "One MCP URL brings your team’s skills, plugins, and connections into Claude Code, Codex, Cursor, and any MCP client.",
    top: [
      "One MCP URL for your whole team",
      "Claude Code, Codex, Cursor, and ChatGPT",
      "Skills, plugins, and connections by team",
      "Shared or per-person sign-in",
      "OneDrive and SharePoint files"
    ],
    items: {
      ready: [
        "One MCP URL for your whole team",
        "Claude Code, Codex, Cursor, and ChatGPT",
        "Skills, plugins, and connections by team",
        "Shared or per-person sign-in",
        "OneDrive and SharePoint files",
        "Guided Slack setup",
        "More ready-made MCP servers",
        "Sign-in detected for custom MCPs",
        "Slack messages from the OpenWork bot"
      ],
      building: [
        "Sync plugins from Git",
        "One app identity enterprises allowlist once",
        "An MCP server for each connection",
        "Each connected action as its own tool"
      ],
      soon: []
    },
  },
  {
    id: "activity",
    label: "Sharing and activity",
    heading: ["Your team’s best work,", "in everyone’s hands."],
    intro:
      "Make sure your organization uses its latest advances to push further. When someone shares a skill, publishes a new version, or connects an app, the people who can use it hear about it and can try it right away.",
    items: {
      ready: [
        "Share skills and plugins with a team",
        "Company marketplaces",
        "See who can use each plugin",
        "Organization prompts for every agent",
        "Activity: what’s new for you"
      ],
      building: [],
      soon: []
    },
  },
  {
    id: "web",
    label: "Web",
    heading: ["The same workspace,", "in your browser."],
    intro: "OpenWork Web is a paid add-on for OpenWork Cloud. For browser chat on your own infrastructure, deploy Workbot with the self-hosted control plane.",
    items: {
      ready: ["The full workspace in your browser on OpenWork Cloud", "Your team’s skills and connections", "Self-hosted browser chat with Workbot"],
      building: [],
      soon: []
    },
  },
  {
    id: "workbot",
    label: "Workbot",
    heading: ["An assistant", "for every member."],
    intro: "Chat with Workbot in your browser. Looking for a Claude Duet alternative? Where enabled, My bot checks your connected calendar, email and team chat and sends meeting prep or reminders in Slack.",
    top: [
      "Workbot, an assistant for every member",
      "Always-on cloud workspace",
      "Live browser work in the chat",
      "My bot: proactive Slack briefings where enabled",
      "Workbot reads PDFs and Office files from Drive"
    ],
    items: {
      ready: [
        "Workbot, an assistant for every member",
        "Always-on cloud workspace",
        "Live browser work in the chat",
        "Watch and take over Workbot’s browser",
        "Workbot reads PDFs and Office files from Drive",
        "Workbot starts tasks on your computers",
        "Working status and a list of what it’s doing",
        "Calendar of Workbot’s scheduled work",
        "Side chats",
        "My bot: proactive Slack briefings where enabled",
        "Open artifacts from replies in your browser",
        "Manage Workbot settings from the sidebar"
      ],
      building: ["Your Microsoft 365 and Google Drive documents, right in Workbot", "Native Workbot chat for iPhone"],
      soon: ["Full virtual computers"]
    },
    preview: ["My bot: proactive Slack briefings where enabled"],
  },
  {
    id: "automations",
    label: "Automations",
    heading: ["Set it once.", "It runs on its own."],
    intro: "Schedule any task on the web or the desktop, with the same skills and connections as a normal chat.",
    top: [
      "Schedules on web and desktop",
      "Daily and weekly runs",
      "Every-few-hours schedules",
      "Runs before or after a meeting",
      "Cloud runs while your computer is off"
    ],
    items: {
      ready: [
        "Schedules on web and desktop",
        "Daily and weekly runs",
        "Missed and interrupted runs are shown",
        "Every-few-hours schedules",
        "Runs before or after a meeting",
        "Cloud runs while your computer is off",
        "Cloud tasks survive restarts and updates",
        "Organization settings for automations"
      ],
      building: [],
      soon: ["Share an automation with your team", "Run in the cloud from GitHub events", "Team plan, no OpenWork Web needed", "Fine-grained automation control", "Approvals in the middle of a run"]
    },
  },
  {
    id: "workflows",
    label: "Workflows",
    heading: ["Every step,", "out in the open."],
    intro: "Save a task that worked as a workflow. Each step, decision, and result is laid out like a flow, without building it by hand.",
    items: {
      ready: [
        "Live workflows across your connected apps",
        "A step-by-step flow for every workflow",
        "Run history with each step’s result",
        "Save a workflow with a name, find it in My Library",
        "Workflows written as standard JavaScript"
      ],
      building: ["Share workflows with your team"],
      soon: ["Live edit"]
    },
  },
  {
    id: "dashboards",
    label: "Artifacts",
    heading: ["Build it in chat.", "Open it again tomorrow."],
    intro: "Ask for a tracker, a calculator or a dashboard. A live artifact can pull current data from the viewer’s connected apps, so the same dashboard can show each teammate their own open issues.",
    items: {
      ready: [
        "Build and edit interactive artifacts in chat",
        "Live artifacts that refresh from connected tools",
        "Save rows in forms and trackers on OpenWork Cloud",
        "Open artifacts from Workbot chat in the browser",
        "Share with your team or publish eligible artifacts by link",
        "Open interactive views in compatible MCP Apps clients"
      ],
      building: [
        "A home screen with your live artifacts at a glance",
        "Your last activity, easy to see"
      ],
      soon: []
    },
  },
  {
    id: "across-apps",
    label: "Across apps",
    heading: ["One OpenWork,", "wherever you work."],
    intro: "Start a remote session from Workbot in your phone’s browser. Ask it to turn notes on your connected laptop into a weekly update. For a Claude Tag-style workflow in Slack, mention @openwork in a thread where it’s enabled.",
    items: {
      ready: [
        "Remote sessions: start a task on a connected computer from Workbot",
        "Mention @openwork in Slack channels or send a direct message where enabled",
        "Follow replies in the Slack thread",
        "Workbot chat and artifacts in your phone’s browser"
      ],
      building: ["OpenWork for iPhone: sign in, read history and chat with Workbot", "OpenWork in Microsoft Teams"],
      soon: ["Share sessions with colleagues", "Assign desktop tasks from the native phone app"]
    }
  }
];

const ROADMAP_AUDIENCES: RoadmapAudience[] = [
  {
    id: "work",
    label: "For you",
    productIds: ["desktop", "workbot", "web", "automations", "workflows", "dashboards", "across-apps"]
  },
  {
    id: "team",
    label: "For your team",
    productIds: ["activity", "mcp-gateway"]
  },
  {
    id: "company",
    label: "For your company",
    productIds: ["admin", "visibility"]
  }
];

const STATUS: Record<RoadmapStatus, { label: string; className: string; icon: ReactNode }> = {
  ready: {
    label: "Ready",
    className: "bg-[#E7F6EE] text-[#047857]",
    icon: <Check size={12} strokeWidth={2.6} aria-hidden="true" />
  },
  building: {
    label: "Building",
    className: "bg-[#E8EFFD] text-[#1D4ED8]",
    icon: <LoaderCircle size={12} strokeWidth={2.4} aria-hidden="true" className="motion-safe:animate-[spin_1.8s_linear_infinite]" />
  },
  soon: {
    label: "Coming soon",
    className: "text-[#5E6877] shadow-[inset_0_0_0_1px_#D3DAE4]",
    icon: <Clock3 size={12} strokeWidth={2.2} aria-hidden="true" />
  }
};

const STATUS_ORDER: RoadmapStatus[] = ["ready", "building", "soon"];

export function RoadmapStatusPill({ status, label }: { status: RoadmapStatus; label?: string }) {
  const details = STATUS[status];
  return (
    <span
      data-status={status}
      className={`inline-flex h-[22px] shrink-0 items-center gap-[5px] whitespace-nowrap rounded-full pl-[7px] pr-[9px] text-xs font-semibold ${details.className}`}
    >
      {details.icon}
      {label ?? details.label}
    </span>
  );
}

function Frame({ children, tall }: { children: ReactNode; tall?: boolean }) {
  return (
    <div
      className={`mt-10 flex overflow-hidden rounded-[14px] bg-white shadow-[0_0_0_1px_rgba(1,22,39,0.08),0_2px_4px_rgba(1,22,39,0.04),0_32px_64px_-24px_rgba(1,22,39,0.22)] md:mt-12 ${
        tall ? "h-[620px] md:h-[680px]" : ""
      }`}
    >
      {children}
    </div>
  );
}

function ComingSoonTile({ title, text, status = "soon", children }: { title: string; text: string; status?: RoadmapStatus; children: ReactNode }) {
  return (
    <div className="flex flex-1 flex-col gap-6 rounded-[24px] bg-[var(--lp-tonal)] p-5 md:p-6">
      <div className="flex min-h-[340px] flex-1">{children}</div>
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-[17px] font-semibold tracking-[-0.01em] text-[var(--lp-ink)]">{title}</h3>
          <RoadmapStatusPill status={status} />
        </div>
        <p className="text-[15px] leading-[23px] text-[var(--lp-body)]">{text}</p>
      </div>
    </div>
  );
}

function Preview({ id }: { id: string }) {
  if (id === "desktop") return <Frame tall><LpDemoDesktop /></Frame>;
  if (id === "admin") return <Frame><LpDemoAiGateway /></Frame>;
  if (id === "visibility") return <Frame><RoadmapInsightsPreview /></Frame>;
  if (id === "mcp-gateway") return <Frame><LpDemoMcp /></Frame>;
  if (id === "activity") return <Frame><RoadmapActivityPreview /></Frame>;
  if (id === "web") return <Frame tall><LpDemoCloud /></Frame>;
  if (id === "workbot") return <Frame><RoadmapWorkbotPreview /></Frame>;
  if (id === "automations") return <Frame tall><AutomationsView /></Frame>;
  if (id === "workflows") return <Frame><RoadmapWorkflowPreview /></Frame>;
  if (id === "dashboards") return <Frame><RoadmapDashboardPreview /></Frame>;
  if (id === "across-apps") {
    return (
      <div className="mt-10 flex flex-col gap-6 md:mt-12 lg:flex-row">
        <ComingSoonTile title="OpenWork in Slack" status="ready" text="Ask from any channel or DM and get the result back in the thread, with the same skills and connections.">
          <RoadmapSlackPreview />
        </ComingSoonTile>
        <ComingSoonTile
          title="OpenWork for iPhone"
          status="building"
          text="The first version focuses on one Workbot conversation. Sign in with an existing account, read earlier messages and follow replies as they arrive. For files and artifacts, use Workbot in the browser."
        >
          <div className="flex flex-1 items-center justify-center">
            <RoadmapPhonePreview />
          </div>
        </ComingSoonTile>
      </div>
    );
  }
  return null;
}

function previewMailto(item: string) {
  return `mailto:team@openworklabs.com?subject=${encodeURIComponent(`Preview access: ${item}`)}`;
}

function StatusItem({ product, status, item }: { product: RoadmapProduct; status: RoadmapStatus; item: string }) {
  return (
    <li
      className={`flex min-h-[46px] items-center justify-between gap-3 border-b border-[var(--lp-border)] py-2 text-[14.5px] ${
        status === "soon" ? "text-[var(--lp-body)]" : "text-[var(--lp-ink)]"
      }`}
    >
      {item}
      {product.preview?.includes(item) ? (
        <a
          data-preview
          href={previewMailto(item)}
          title="Email us for access"
          className="inline-flex h-[22px] shrink-0 items-center gap-[5px] rounded-full bg-[#FEF3C7] pl-[7px] pr-[9px] text-xs font-semibold text-[#92400E] transition-colors hover:bg-[#FDE68A]"
        >
          <Mail size={12} strokeWidth={2.2} aria-hidden="true" />
          Preview
        </a>
      ) : null}
    </li>
  );
}

function StatusColumns({ product }: { product: RoadmapProduct }) {
  return (
    <div className="mt-10 grid gap-8 md:grid-cols-3 md:gap-10">
      {STATUS_ORDER.filter((status) => product.items[status].length > 0).map((status) => {
        const items = product.items[status];
        const top = status === "ready" ? product.top : undefined;
        const shown = top ?? items;
        const more = top ? items.filter((item) => !top.includes(item)) : [];
        return (
          <div key={status} data-column={status} className="flex flex-col">
            <div className="flex h-10 items-center border-b border-[var(--lp-ink)]">
              <RoadmapStatusPill status={status} />
            </div>
            <ul>
              {shown.map((item) => (
                <StatusItem key={item} product={product} status={status} item={item} />
              ))}
            </ul>
            {more.length > 0 ? (
              <details className="group">
                <summary className="flex min-h-[46px] cursor-pointer list-none items-center gap-1.5 text-[14px] font-medium text-[var(--lp-ink)] underline-offset-4 hover:underline [&::-webkit-details-marker]:hidden">
                  <span className="group-open:hidden">Show {more.length} more</span>
                  <span className="hidden group-open:inline">Show fewer</span>
                  <ChevronDown size={14} strokeWidth={2.2} aria-hidden="true" className="transition-transform group-open:rotate-180" />
                </summary>
                <ul className="border-t border-[var(--lp-border)]">
                  {more.map((item) => (
                    <StatusItem key={item} product={product} status={status} item={item} />
                  ))}
                </ul>
              </details>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

type ShippedEntry = { date: string; name: string };

export const ROADMAP_SHIPPED: ShippedEntry[] = [
  { date: "Dec 10", name: "Manage automations from the CLI" },
  { date: "Dec 9", name: "Read written results in automation run receipts" },
  { date: "Dec 9", name: "Run history in the schedule’s time zone" },
  { date: "Dec 4", name: "Open Workbot settings from the sidebar" },
  { date: "Nov 23", name: "Import team skills with scripts and templates" },
  { date: "Nov 19", name: "Release channel updates for alpha builds" },
  { date: "Nov 12", name: "AI Gateway in Cursor, Claude Code, and Codex" },
  { date: "Nov 12", name: "Smart Model Router" },
  { date: "Nov 12", name: "Organization config export and import" },
  { date: "Nov 10", name: "Roles for any person or team" },
  { date: "Nov 10", name: "Apps as sites" },
  { date: "Nov 5", name: "Mac computer use across apps" },
  { date: "Nov 5", name: "Saved Workflows" },
  { date: "Nov 3", name: "Website tools in the browser" },
  { date: "Nov 3", name: "Rules for what agents can do" },
  { date: "Nov 3", name: "Your own MCP in the Library" },
  { date: "Oct 30", name: "Every-few-hours and meeting schedules" },
  { date: "Oct 26", name: "Import from Claude" },
  { date: "Oct 26", name: "Computer use on Windows" },
  { date: "Oct 26", name: "Organization prompts" },
  { date: "Oct 23", name: "OneDrive and SharePoint files" },
  { date: "Oct 22", name: "OpenCode v2 for everyone" }
];

const SHIPPED_SHOWN = 6;

function ShippedList({ entries }: { entries: ShippedEntry[] }) {
  return (
    <ol className="grid gap-x-10 md:grid-cols-2">
      {entries.map((entry) => (
        <li
          key={entry.name}
          data-shipped={entry.date}
          className="flex min-h-[46px] items-center gap-4 border-b border-[var(--lp-border)] py-2 text-[14.5px] text-[var(--lp-ink)]"
        >
          <span className="w-[50px] shrink-0 text-[13px] tabular-nums text-[var(--lp-muted)]">{entry.date}</span>
          {entry.name}
        </li>
      ))}
    </ol>
  );
}

export function RoadmapPage() {
  return (
    <div data-testid="openwork-roadmap" className="text-[var(--lp-ink)]">
      <section className="pb-4 pt-12 md:pt-20">
        <p className="text-[15px] text-[var(--lp-muted)]">Roadmap, updated December 12, 2026</p>
        <h1 className="mt-5 text-[clamp(2.5rem,4vw,3.25rem)] font-medium leading-[1.08] tracking-[-0.045em]">
          <span className="block">A workspace for everyone.</span>
          <span className="block">On any platform.</span>
        </h1>
        <p className="mt-6 max-w-[640px] text-[17px] leading-[1.6] text-[var(--lp-body)] lg:text-lg">
          Build live artifacts today, get proactive briefings through Workbot where enabled, or follow progress on the native iPhone app.
        </p>
        <nav aria-label="Roadmap highlights" className="mt-5 flex flex-wrap gap-x-6 gap-y-3 text-sm underline underline-offset-4">
          <a href="#dashboards">Artifacts and live data</a>
          <a href="#workbot">Workbot and proactive assistance</a>
          <a href="#across-apps">iPhone progress</a>
        </nav>
      </section>

      <section aria-labelledby="shipped-heading" data-testid="roadmap-shipped" className="mt-10 md:mt-12">
        <div className="flex flex-col gap-2 border-b border-[var(--lp-ink)] pb-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h2 id="shipped-heading" className="text-[22px] font-medium leading-[28px] tracking-[-0.02em]">
              Release highlights
            </h2>
            <p className="mt-1 text-sm text-[var(--lp-muted)]">
              Selected changes across OpenWork, October–December 2026.
            </p>
          </div>
          <a href="/docs/changelog" className="inline-flex items-center gap-1 text-sm font-medium text-[var(--lp-ink)] underline-offset-4 hover:underline">
            Full changelog
            <ArrowRight size={14} strokeWidth={2.2} aria-hidden="true" />
          </a>
        </div>
        <ShippedList entries={ROADMAP_SHIPPED.slice(0, SHIPPED_SHOWN)} />
        <details className="group">
          <summary className="flex min-h-[46px] cursor-pointer list-none items-center gap-1.5 text-[14px] font-medium text-[var(--lp-ink)] underline-offset-4 hover:underline [&::-webkit-details-marker]:hidden">
            <span className="group-open:hidden">Show {ROADMAP_SHIPPED.length - SHIPPED_SHOWN} more</span>
            <span className="hidden group-open:inline">Show fewer</span>
            <ChevronDown size={14} strokeWidth={2.2} aria-hidden="true" className="transition-transform group-open:rotate-180" />
          </summary>
          <div className="border-t border-[var(--lp-border)]">
            <ShippedList entries={ROADMAP_SHIPPED.slice(SHIPPED_SHOWN)} />
          </div>
        </details>
      </section>

      <section aria-label="Products" className="mt-14 md:mt-20">
        <RoadmapExplorer
          audiences={ROADMAP_AUDIENCES}
          labels={Object.fromEntries(ROADMAP_PRODUCTS.map((product) => [product.id, product.label]))}
          panels={Object.fromEntries(
            ROADMAP_PRODUCTS.map((product) => [
              product.id,
              <section key={product.id} aria-labelledby={`${product.id}-heading`}>
                <h2
                  id={`${product.id}-heading`}
                  className="text-[28px] font-light leading-[34px] tracking-[-0.015em] md:text-[44px] md:leading-[50px]"
                >
                  <span className="block">{product.heading[0]}</span>
                  <span className="block">{product.heading[1]}</span>
                </h2>
                <p className="mt-5 max-w-[640px] text-[16px] leading-[25px] text-[var(--lp-body)]">{product.intro}</p>
                <Preview id={product.id} />
                <StatusColumns product={product} />
              </section>
            ])
          )}
        />
      </section>

      <section className="mt-32 flex flex-col gap-5 border-t border-[var(--lp-border)] pb-8 pt-12 sm:flex-row sm:items-center sm:justify-between md:mt-40">
        <h2 className="text-[28px] font-light leading-[34px] tracking-[-0.015em]">What should we build next?</h2>
        <a href="/feedback?source=roadmap" className="lp-pill-primary lp-pill-sm self-start sm:self-auto">
          Share feedback
        </a>
      </section>
    </div>
  );
}
