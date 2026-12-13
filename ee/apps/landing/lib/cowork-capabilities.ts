import type { CompareSource } from "./compare";
import { claudeWorkSources } from "./claude-work-sources";

export const capabilitiesCheckedAt = "October 27, 2026; mobile, Duet, Dispatch, artifacts and admin controls reviewed December 12, 2026";

export type Support = "yes" | "partial" | "no" | "unknown";

export type ProductKey = "enterprise" | "thirdParty" | "openwork";

export type CapabilityCell = {
  value: Support;
  note?: string;
  planned?: true;
  source: string;
};

export type CapabilityRow = {
  label: string;
  cells: Record<ProductKey, CapabilityCell>;
};

export type CapabilityGroup = {
  label: string;
  rows: CapabilityRow[];
};

export type CapabilityColumn = { key: ProductKey; label: string };

export const capabilityColumns: CapabilityColumn[] = [
  { key: "enterprise", label: "Claude Enterprise" },
  { key: "thirdParty", label: "Claude on 3P" },
  { key: "openwork", label: "OpenWork" }
];

const license = "/docs/start-here/pricing-and-licensing";

const A = {
  plans: "https://claude.com/pricing",
  matrix: "https://claude.com/docs/third-party/claude-desktop/feature-matrix",
  overview: "https://claude.com/docs/third-party/claude-desktop/overview",
  install: "https://claude.com/docs/third-party/claude-desktop/installation",
  config: "https://claude.com/docs/third-party/claude-desktop/configuration",
  extensions: "https://claude.com/docs/third-party/claude-desktop/extensions",
  gateway: "https://claude.com/docs/third-party/claude-desktop/gateway",
  telemetry: "https://claude.com/docs/third-party/claude-desktop/telemetry",
  adminConsole: "https://claude.com/docs/third-party/claude-desktop/admin-console",
  linux: "https://code.claude.com/docs/en/desktop-linux",
  changelog: "https://claude.com/docs/cowork/changelog",
  slack: claudeWorkSources.tag,
  computerUse: "https://support.claude.com/en/articles/14128542-let-claude-use-your-computer-in-cowork",
  pricing: "https://claude.com/pricing/enterprise"
} as const;

const yes = (source: string, note?: string): CapabilityCell => (note ? { value: "yes", note, source } : { value: "yes", source });
const partial = (source: string, note: string): CapabilityCell => ({ value: "partial", note, source });
const no = (source: string, note?: string): CapabilityCell => (note ? { value: "no", note, source } : { value: "no", source });
const planned = (cell: CapabilityCell): CapabilityCell => ({ ...cell, planned: true });

export const capabilityGroups: CapabilityGroup[] = [
  {
    label: "Where you use it",
    rows: [
      {
        label: "Desktop app for macOS and Windows",
        cells: { enterprise: yes(A.matrix), thirdParty: yes(A.install), openwork: yes("/docs/start-here/downloads") }
      },
      {
        label: "Desktop app for Linux",
        cells: {
          enterprise: partial(A.linux, "Claude Desktop on Linux is in beta."),
          thirdParty: partial(A.config, "Linux settings are documented, but the 3P install guide lists only macOS and Windows."),
          openwork: yes("/docs/start-here/enterprise-desktop-deployment")
        }
      },
      {
        label: "Full workspace in a web browser",
        cells: {
          enterprise: yes(A.matrix),
          thirdParty: no(A.matrix),
          openwork: yes("/docs/cloud/run-in-the-cloud/open-cloud-in-browser", "OpenWork Web is cloud-only. Self-hosted deployments can use Workbot for browser chat.")
        }
      },
      {
        label: "Start work in a Slack thread or direct message",
        cells: {
          enterprise: yes(A.slack, "Claude Tag lets Team and Enterprise users mention @Claude in Slack or send a direct message."),
          thirdParty: no(A.matrix),
          openwork: yes("/docs/slack/overview", "Where enabled, mention @openwork in Slack or send a direct message. Each person links their own account.")
        }
      },
      {
        label: "Native phone app",
        cells: {
          enterprise: yes(A.matrix),
          thirdParty: no(A.matrix),
          openwork: planned(no("/roadmap#across-apps", "The iPhone app is in development, starting with Workbot chat. Workbot already works in a mobile browser."))
        }
      },
      {
        label: "Remote sessions: start work on your computer from your phone",
        cells: {
          enterprise: yes(claudeWorkSources.dispatch, "After Dispatch, use Devices in Claude Mobile to start a Cowork task. Computer access must be enabled, with Claude Desktop open and the computer awake. HIPAA-configured organizations cannot use cloud Cowork."),
          thirdParty: no(A.matrix, "The third-party desktop deployment does not include mobile access."),
          openwork: yes("/roadmap#across-apps", "Ask Workbot in a phone browser to start a remote session on a connected computer. The computer must be online and allow access. No native iPhone app is required.")
        }
      },
      {
        label: "Proactive assistant for meeting prep and reminders",
        cells: {
          enterprise: partial(claudeWorkSources.duet, "Claude Duet is a separate app. Enterprise customers can request private beta access. Availability varies by plan and country."),
          thirdParty: { value: "unknown", source: A.matrix, note: "Duet is not listed as part of Claude Desktop on third-party infrastructure." },
          openwork: partial("/docs/workbot/my-bot", "My bot checks connected sources and sends relevant updates in Slack. It requires Workbot and Slack and is rolling out by organization.")
        }
      },
      {
        label: "Your skills and connections inside Claude Code, Codex, and Cursor",
        cells: {
          enterprise: no(A.matrix),
          thirdParty: no(A.matrix),
          openwork: yes("/docs/start-here/connect-openwork-mcp", "One MCP URL carries your organization's skills and connections.")
        }
      }
    ]
  },
  {
    label: "What the agent can do",
    rows: [
      {
        label: "SKILL.md skills and Claude-format plugins",
        cells: { enterprise: yes(A.matrix), thirdParty: yes(A.matrix), openwork: yes("/docs/start-here/do-work-with-it/skills-plugins-and-mcp") }
      },
      {
        label: "MCP connectors with OAuth, set up once for everyone",
        cells: {
          enterprise: yes(A.matrix),
          thirdParty: yes(A.extensions, "Admins push managed MCP servers, including OAuth, by console or MDM."),
          openwork: yes("/docs/cloud/share-with-your-team/shared-mcp-connections")
        }
      },
      {
        label: "Built-in browser the agent drives",
        cells: { enterprise: yes(A.matrix), thirdParty: yes(A.matrix), openwork: yes("/docs/start-here/do-work-with-it/control-the-browser") }
      },
      {
        label: "Computer use with desktop apps",
        cells: {
          enterprise: partial(A.computerUse, "In beta, on macOS and Windows."),
          thirdParty: no(A.matrix),
          openwork: yes("/docs/changelog", "On macOS and Windows.")
        }
      },
      {
        label: "Artifacts and interactive app views",
        cells: {
          enterprise: yes(claudeWorkSources.artifacts),
          thirdParty: yes(A.matrix),
          openwork: yes("/guides/claude-artifacts-alternative", "Build a tracker, form or calculator in chat and reopen it from Artifacts. On OpenWork Cloud, artifacts can also store their own rows.")
        }
      },
      {
        label: "Live artifacts and connected dashboards",
        cells: {
          enterprise: yes(claudeWorkSources.live, "New Claude artifacts can use connected data. The older Live Artifacts format is retained for earlier work and certain enterprise configurations."),
          thirdParty: { value: "unknown", source: A.matrix, note: "The 3P matrix lists artifacts and connectors, but does not specify live dashboard refresh behavior." },
          openwork: yes("/docs/dashboards/build-an-mcp-app", "Connected artifacts can fetch current data with the viewer’s access. Eligible read-only dashboards can refresh in place.")
        }
      },
      {
        label: "Projects to group related chats and files",
        cells: {
          enterprise: yes(A.matrix),
          thirdParty: yes(A.matrix),
          openwork: partial(
            "/docs/start-here/migrate-from-claude-cowork",
            "Work is organized in workspaces and folders. Claude projects are not migrated automatically yet."
          )
        }
      },
      {
        label: "Memory across chats",
        cells: {
          enterprise: yes(A.matrix),
          thirdParty: yes(A.matrix, "Stored on the device. Chat-history search is not available on 3P."),
          openwork: partial("/docs/start-here/do-work-with-it/cross-chat-memory", "The agent can search and read past chats when asked; nothing is remembered automatically.")
        }
      },
      {
        label: "Isolated sandbox for agent commands",
        cells: {
          enterprise: yes(A.overview),
          thirdParty: yes(A.overview),
          openwork: partial("/roadmap", "Agent work can run in isolated cloud computers; there is no sandbox on the desktop yet.")
        }
      }
    ]
  },
  {
    label: "Automations",
    rows: [
      {
        label: "Scheduled and triggered tasks",
        cells: {
          enterprise: yes(A.matrix),
          thirdParty: yes(A.matrix),
          openwork: planned(partial("/docs/changelog", "Automations run on a schedule on desktop or in the cloud; event triggers are next."))
        }
      },
      {
        label: "Keeps running with your laptop closed",
        cells: {
          enterprise: yes(A.changelog, "Scheduled tasks can move to the cloud."),
          thirdParty: no(A.overview, "Sessions run on the device."),
          openwork: yes("/docs/changelog", "Cloud Automations run in OpenWork Cloud or on your own runners.")
        }
      },
      {
        label: "Run history, retries, and approvals",
        cells: {
          enterprise: yes(A.changelog),
          thirdParty: yes(A.changelog),
          openwork: planned(partial("/docs/changelog", "Run history, receipts, and missed-run recovery ship; approvals in the middle of a run are next."))
        }
      }
    ]
  },
  {
    label: "Control and deployment",
    rows: [
      {
        label: "Use open-weight or self-hosted models",
        cells: {
          enterprise: no(A.pricing),
          thirdParty: partial(A.gateway, "Claude models; others only through an Anthropic-compatible gateway you run."),
          openwork: yes("/docs/start-here/connect-your-stack/use-local-models")
        }
      },
      {
        label: "Run inference in your own environment",
        cells: {
          enterprise: no(A.overview, "Inference runs on Anthropic's API."),
          thirdParty: yes(A.telemetry, "On Bedrock or Vertex. On Foundry, Anthropic processes conversations."),
          openwork: yes("/docs/start-here/connect-your-stack/use-local-models", "Choose a local or private model endpoint. Self-hosting the workspace does not change where a hosted model processes prompts.")
        }
      },
      {
        label: "Share skills, plugins, and MCP servers with your team",
        cells: {
          enterprise: yes(A.matrix),
          thirdParty: partial(A.extensions, "Through a plugin marketplace you host in git or over HTTPS, plus MDM."),
          openwork: yes("/docs/cloud/share-with-your-team/collections")
        }
      },
      {
        label: "Sign in with SSO",
        cells: {
          enterprise: yes(A.plans, "Available on Team and Enterprise."),
          thirdParty: yes(A.adminConsole, "SSO and SCIM require the Enterprise Admin Console."),
          openwork: yes(license, "SSO starts on Team. SCIM, role-based access, desktop policies and audit logging require Enterprise.")
        }
      },
      {
        label: "Add and remove members through SCIM",
        cells: { enterprise: yes(A.plans), thirdParty: yes(A.adminConsole), openwork: yes(license) }
      },
      {
        label: "Delegate admin access by role",
        cells: {
          enterprise: yes(A.pricing),
          thirdParty: yes(A.matrix, "Assign admin roles and set group policies in the Enterprise Admin Console."),
          openwork: yes("/docs/cloud/members-and-rbac", "Assign a custom role to a person or a team.")
        }
      },
      {
        label: "Choose which models a team can use",
        cells: {
          enterprise: { value: "unknown", source: A.pricing },
          thirdParty: yes(A.adminConsole, "Group policies can narrow the model list and managed MCP servers by name."),
          openwork: yes("/docs/ai-gateway/overview", "Grant selected models to the organization, a team or a person through the AI Gateway.")
        }
      },
      {
        label: "Manage access to connectors",
        cells: {
          enterprise: yes(A.plans, "Admins can manage remote and local connectors on Team and Enterprise."),
          thirdParty: yes(A.extensions, "Distribute managed MCP servers through the console or device management."),
          openwork: yes("/docs/cloud/share-with-your-team/connectors", "Grant a connector to everyone, selected teams or individuals.")
        }
      },
      {
        label: "Require approval for commands and file edits",
        cells: {
          enterprise: { value: "unknown", source: A.pricing },
          thirdParty: { value: "unknown", source: A.config },
          openwork: partial("/docs/cloud/share-with-your-team/agent-permissions", "Rolling out on Enterprise with OpenCode v2. Set commands and file edits separately to Allow, Ask first or Block. File rules alone do not cover writes made by commands.")
        }
      },
      {
        label: "Manage desktop settings",
        cells: {
          enterprise: yes(A.plans), thirdParty: yes(A.config),
          openwork: yes(license, "Enterprise admins can restrict providers, extensions and desktop versions.")
        }
      },
      {
        label: "Set spending limits",
        cells: {
          enterprise: yes(A.plans, "Set organization and user spending limits."),
          thirdParty: partial(A.adminConsole, "Per-user token limits are not dollar budgets. Check your cloud or gateway for spending controls."),
          openwork: yes("/docs/ai-gateway/overview", "Warn or pause model access at a daily, weekly or monthly dollar limit per team or person. Only traffic routed through the gateway counts.")
        }
      },
      {
        label: "Export an audit trail of admin changes",
        cells: {
          enterprise: yes(A.pricing, "Audit logs and programmatic access through the Compliance API."),
          thirdParty: yes(A.adminConsole, "Export admin events from the Enterprise Admin Console. The Compliance API Activity Feed requires separate activation."),
          openwork: yes("/docs/cloud/export-audit-logs", "Export organization changes through the API as CSV or NDJSON. Self-hosted deployments must enable audit recording.")
        }
      },
      {
        label: "Monitor usage and activity",
        cells: {
          enterprise: yes(A.pricing, "Usage reporting and Analytics API."),
          thirdParty: yes(A.matrix, "Send OpenTelemetry data to your collector."),
          openwork: yes("/docs/roadmap", "Enterprise usage analytics and OpenTelemetry server logs are available. Broader trace and metric coverage is in development.")
        }
      },
      {
        label: "Self-host the admin console",
        cells: {
          enterprise: no(A.pricing, "Anthropic hosts Claude Enterprise."),
          thirdParty: no(A.adminConsole, "Anthropic hosts the optional Enterprise Admin Console even when inference runs in your cloud."),
          openwork: yes(license, "The desktop is MIT-licensed. Den, the admin console, is source-available. Free production use covers up to five users, excluding Enterprise features. Configure inference separately.")
        }
      }
    ]
  }
];

export const seatPrice: Record<ProductKey, string> = {
  enterprise: "$20 + usage",
  thirdParty: "No seat fee",
  openwork: "Free, or from $10"
};

export const capabilitySources: CompareSource[] = [
  { label: "Claude plans", href: A.plans },
  { label: "3P admin console", href: A.adminConsole },
  { label: "3P feature matrix", href: A.matrix },
  { label: "3P overview", href: A.overview },
  { label: "3P plugins and MCP", href: A.extensions },
  { label: "Claude Desktop on Linux", href: A.linux },
  { label: "Claude Tag in Slack", href: A.slack },
  { label: "Claude computer use", href: A.computerUse },
  { label: "Claude Enterprise pricing", href: A.pricing },
  { label: "OpenWork roadmap", href: "/roadmap" },
  { label: "OpenWork pricing", href: "/docs/start-here/pricing-and-licensing" }
];

export const capabilityRows: CapabilityRow[] = capabilityGroups.flatMap((group) => group.rows);

export type SupportTotals = Record<Support, number> & { total: number };

export function supportTotals(key: ProductKey, rows: CapabilityRow[] = capabilityRows): SupportTotals {
  const count = (value: Support) => rows.filter((row) => row.cells[key].value === value).length;
  return { yes: count("yes"), partial: count("partial"), no: count("no"), unknown: count("unknown"), total: rows.length };
}

export function plannedCount(key: ProductKey, rows: CapabilityRow[] = capabilityRows): number {
  return rows.filter((row) => row.cells[key].planned).length;
}

export function supportLabel(value: Support): string {
  if (value === "yes") return "Yes";
  if (value === "partial") return "Partial";
  if (value === "unknown") return "Unverified";
  return "No";
}

export function totalsText(totals: SupportTotals): string {
  return totals.partial > 0 ? `${totals.yes} (+${totals.partial} partial)` : `${totals.yes}`;
}

export function capabilitySubtitle(rows: CapabilityRow[] = capabilityRows): string {
  return `${rows.length} capabilities, checked against each vendor's own docs. Unverified means the documentation does not establish support.`;
}

export function capabilityFootnotes(rows: CapabilityRow[] = capabilityRows): { id: string; number: number; note: string; source: string }[] {
  const notes: { id: string; number: number; note: string; source: string }[] = [];
  for (const row of rows) {
    for (const column of capabilityColumns) {
      const cell = row.cells[column.key];
      if (cell.note) notes.push({ id: footnoteId(row, column.key), number: notes.length + 1, note: cell.note, source: cell.source });
    }
  }
  return notes;
}

export function footnoteId(row: CapabilityRow, key: ProductKey): string {
  return `${row.label}:${key}`;
}

function absolute(href: string): string {
  return href.startsWith("/") ? `https://openworklabs.com${href}` : href;
}

export function capabilityMarkdown(): string {
  const footnotes = new Map(capabilityFootnotes().map((note) => [note.id, note.number]));
  const cellText = (row: CapabilityRow, key: ProductKey) => {
    const cell = row.cells[key];
    const number = footnotes.get(footnoteId(row, key));
    return `${supportLabel(cell.value)}${cell.planned ? " (planned)" : ""}${number ? ` [${number}]` : ""}`;
  };
  const header = `| Capability | ${capabilityColumns.map((column) => column.label).join(" | ")} |`;
  const divider = `|---|${capabilityColumns.map(() => "---").join("|")}|`;
  const body = capabilityGroups.flatMap((group) => [
    `| **${group.label}** |${capabilityColumns.map(() => " ").join("|")}|`,
    ...group.rows.map((row) => `| ${row.label} | ${capabilityColumns.map((column) => cellText(row, column.key)).join(" | ")} |`)
  ]);
  const totals = `| **Yes, of ${capabilityRows.length}** | ${capabilityColumns.map((column) => totalsText(supportTotals(column.key))).join(" | ")} |`;
  const price = `| Price per person, per month | ${capabilityColumns.map((column) => seatPrice[column.key]).join(" | ")} |`;
  const notes = capabilityFootnotes().map((note) => `${note.number}. ${note.note} ([source](${absolute(note.source)}))`);
  return [
    capabilitySubtitle(),
    "",
    header,
    divider,
    ...body,
    totals,
    price,
    "",
    "Planned means the OpenWork gap is on the [public roadmap](https://openworklabs.com/roadmap) and is not counted as Yes.",
    "",
    ...notes,
    "",
    `Checked ${capabilitiesCheckedAt}: ${capabilitySources.map((source) => `[${source.label}](${absolute(source.href)})`).join(", ")}.`
  ].join("\n");
}
