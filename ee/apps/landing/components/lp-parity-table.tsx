import { Check, CheckCircle2, Minus } from "lucide-react";

import { claudeWorkSources } from "../lib/claude-work-sources";
import { OpenWorkMark } from "./openwork-mark";

type Detail = { label: string; href: string };
type CoworkSupport = "check" | "none" | "limited" | Detail;
type OpenWorkSupport = "check" | Detail;

function DetailLink({ support }: { support: Detail }) {
  return <a className="text-[13px] leading-5 text-[var(--lp-ink)] underline underline-offset-4" href={support.href}>{support.label}</a>;
}

type ParityRow = {
  capability: string;
  cowork: CoworkSupport;
  openwork?: OpenWorkSupport;
  highlighted?: boolean;
};

const rows: ParityRow[] = [
  { capability: "Chat on your files and tools", cowork: "check" },
  { capability: "Work with Claude", cowork: "check" },
  {
    capability: "Switch model providers without changing workspaces",
    cowork: "none",
    openwork: { label: "50+ providers", href: "/ai-gateway" }
  },
  {
    capability: "Give an agent a task in Slack",
    cowork: { label: "Claude Tag", href: claudeWorkSources.tag },
    openwork: { label: "@openwork", href: "/docs/slack/overview" }
  },
  { capability: "Scheduled tasks", cowork: "check" },
  {
    capability: "Artifacts: build interactive tools in chat",
    cowork: { label: "Claude Artifacts", href: claudeWorkSources.artifacts },
    openwork: { label: "Available", href: "/guides/claude-artifacts-alternative" }
  },
  {
    capability: "Live artifacts: dashboards with connected data",
    cowork: { label: "Varies by setup", href: claudeWorkSources.live },
    openwork: { label: "Available", href: "/roadmap#dashboards" }
  },
  {
    capability: "Proactive meeting prep and reminders",
    cowork: { label: "Duet · select plans", href: claudeWorkSources.duet },
    openwork: { label: "My bot · rolling out", href: "/docs/workbot/my-bot" }
  },
  {
    capability: "Native phone app",
    cowork: "check",
    openwork: { label: "iPhone · building", href: "/roadmap#across-apps" }
  },
  {
    capability: "Remote sessions: start work on your computer from your phone",
    cowork: { label: "Claude Mobile", href: claudeWorkSources.dispatch },
    openwork: { label: "Workbot on web", href: "/roadmap#across-apps" }
  },
  { capability: "Browser automation", cowork: "limited" },
  { capability: "Anthropic-compatible plugins and skills", cowork: "check" },
  {
    capability: "Enterprise controls",
    openwork: { label: "Compare plans", href: "/docs/start-here/pricing-and-licensing" },
    cowork: { label: "Compare plans", href: "https://claude.com/pricing" },
    highlighted: true
  },
  {
    capability: "Sign in with SSO",
    openwork: { label: "Team and Enterprise", href: "/pricing" },
    cowork: { label: "Team and Enterprise", href: "https://claude.com/pricing" }
  },
  {
    capability: "Provision users with SCIM, assign roles and review audit logs",
    openwork: { label: "Enterprise", href: "/docs/cloud/audit-logs" },
    cowork: { label: "Enterprise", href: "https://claude.com/pricing/enterprise" }
  },
  {
    capability: "Set spending limits",
    openwork: { label: "Team or person", href: "/docs/ai-gateway/overview" },
    cowork: { label: "Org or user", href: "https://claude.com/pricing" }
  },
  {
    capability: "Host the admin console",
    openwork: { label: "Cloud or self-hosted", href: "/docs/start-here/self-host" },
    cowork: { label: "Anthropic-hosted", href: "https://claude.com/docs/third-party/claude-desktop/admin-console" }
  }
];

function OpenWorkCheck() {
  return (
    <span
      className="inline-flex items-center justify-center text-[var(--lp-ink)]"
    >
      <CheckCircle2 className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
      <span className="sr-only">Included</span>
    </span>
  );
}

function CoworkCell({ support }: { support: CoworkSupport }) {
  if (typeof support === "object") return <DetailLink support={support} />;
  if (support === "limited") {
    return <span className="text-[13px] text-[var(--lp-faint)]">Limited</span>;
  }

  if (support === "none") {
    return (
      <span className="text-[13px] text-[var(--lp-faint)]">
        <Minus className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
        <span className="sr-only">Not available</span>
      </span>
    );
  }

  return (
    <span className="inline-flex text-[var(--lp-faint)]">
      <Check className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
      <span className="sr-only">Included</span>
    </span>
  );
}

function OpenWorkCell({ support }: { support?: OpenWorkSupport }) {
  return typeof support === "object" ? <DetailLink support={support} /> : <OpenWorkCheck />;
}

function Capability({ row }: { row: ParityRow }) {
  return (
    <div
      className={`flex flex-wrap items-center gap-2 text-[15px] text-[var(--lp-ink)] ${
        row.highlighted ? "font-semibold" : "font-normal"
      }`}
    >
      <span>{row.capability}</span>
    </div>
  );
}

export function LpParityTable({ showMigrationLink = true }: { showMigrationLink?: boolean } = {}) {
  return (
    <div>
      <div className="md:hidden">
        {rows.map((row) => (
          <div
            key={row.capability}
            className={`border-b border-[#E8EDF3] px-1 py-5 ${
              row.highlighted ? "rounded-[12px] bg-[#f0f7ff] px-4" : ""
            }`}
          >
            <Capability row={row} />
            <div className="mt-4 grid grid-cols-2 gap-3 rounded-[12px] bg-[var(--lp-tonal)] p-3">
              <div>
                <div className="mb-2 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--lp-muted)]">
                  <OpenWorkMark className="h-3.5 w-3.5 object-contain" />
                  OpenWork
                </div>
                <OpenWorkCell support={row.openwork} />
              </div>
              <div>
                <div className="mb-2 text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--lp-muted)]">
                  Claude suite
                </div>
                <CoworkCell support={row.cowork} />
              </div>
            </div>
          </div>
        ))}
      </div>

      <div className="hidden md:block">
        <div className="flex items-center border-b border-[var(--lp-border)] px-5 py-3.5">
          <div className="flex-1 text-[12px] font-semibold tracking-[0.1em] text-[var(--lp-faint)]">
            CAPABILITY
          </div>
          <div className="flex w-40 items-center justify-center gap-2 text-[13px] font-semibold text-[var(--lp-ink)]">
            <OpenWorkMark className="h-5 w-5 object-contain" />
            OpenWork
          </div>
          <div className="w-40 text-center text-[13px] font-medium text-[var(--lp-muted)]">
            Claude suite
          </div>
        </div>

        {rows.map((row) => (
          <div
            key={row.capability}
            className={`group flex items-center border-b border-[#F1F5F9] px-5 py-[15px] transition-colors duration-150 hover:bg-[var(--lp-tonal)] ${
              row.highlighted ? "rounded-[10px] bg-[#f0f7ff]" : ""
            }`}
          >
            <div className="flex-1">
              <Capability row={row} />
            </div>
            <div className="flex w-40 justify-center">
              <OpenWorkCell support={row.openwork} />
            </div>
            <div className="flex w-40 justify-center">
              <CoworkCell support={row.cowork} />
            </div>
          </div>
        ))}

      </div>

      <p className="px-1 pt-5 text-[13px] leading-5 text-[var(--lp-muted)] md:px-5">
        Used Dispatch? In Claude Mobile, choose your computer under Devices. In OpenWork, start a remote session from Workbot in your phone’s browser.
      </p>

      <a className="mt-5 inline-block px-1 text-sm underline underline-offset-4 md:px-5" href="/enterprise#comparison">
        Compare model access, connector policies, audit exports and hosting →
      </a>
      {showMigrationLink ? (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-1 pt-5 text-[13px] text-[var(--lp-faint)] md:px-5">
          <span>
            Migrating from Cowork? One prompt moves your plugins and skills.
          </span>
          <a
            href="/docs/start-here/migrate-from-claude-cowork"
            className="text-[var(--lp-ink)] underline decoration-1 underline-offset-4"
          >
            See the migration guide
          </a>
        </div>
      ) : null}
    </div>
  );
}
