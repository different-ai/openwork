import type { DenExternalMcpConnection } from "@/app/lib/den";
import { isOrgMcpConnectionReady } from "@/react-app/kernel/connector-ready";

type ConnectedAppStarter = { title: string; description: string; prompt: string };

const googleOrMicrosoft = (name: string): ConnectedAppStarter => ({
  title: `Check my calendar in ${name}`,
  description: "See what's on your calendar for the next seven days.",
  prompt: `What’s on my calendar in ${name} over the next seven days? Give me a short summary without changing any events.`,
});

const google = googleOrMicrosoft("Google Workspace");
const microsoft = googleOrMicrosoft("Microsoft 365");
const other: ConnectedAppStarter = {
  title: "Try a connected app",
  description: "Find out what you can look up without changing anything.",
  prompt: "What information can you look up using the app I just connected? Give me three read-only examples. Don’t change anything.",
};

export function isReadyStarterConnection(connection: DenExternalMcpConnection): boolean {
  return !connection.setupRequired && !connection.issuerReviewRequired
    && connection.credentialHealth !== "reconnect_required" && connection.readiness?.status !== "could_not_verify"
    && (connection.authType !== "none" || connection.readiness?.status === "ready")
    && isOrgMcpConnectionReady(connection);
}

const servicesByHost = new Map([
  ["mcp.slack.com", "slack"], ["mcp.linear.app", "linear"], ["mcp.notion.com", "notion"],
  ["api.githubcopilot.com", "github"], ["mcp.granola.ai", "granola"],
  ["mcp.context7.com", "context7"], ["mcp.exa.ai", "exa"], ["gmail.googleapis.com", "gmail"],
]);

export function hasOrganizationStarterPrompts(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.every(prompt => typeof prompt === "string" && prompt.trim().length > 0);
}

function liveArtifact(title: string, description: string, task: string): ConnectedAppStarter {
  return {
    title, description,
    prompt: `Create a private live artifact that ${task} Fetch fresh data with my connection when I open or refresh it. Don’t change the source or share anything.`,
  };
}

export function connectedAppStarter(connection: DenExternalMcpConnection, artifactsEnabled = false): ConnectedAppStarter {
  if (connection.nativeProviderKey === "google-workspace") return google;
  if (connection.nativeProviderKey === "microsoft-365") return microsoft;
  const url = URL.canParse(connection.url) ? new URL(connection.url) : null;
  const service = (url?.protocol === "https:" && !url.port && !url.username && !url.password ? servicesByHost.get(url.hostname) : undefined)
    ?? connection.name.trim().toLowerCase();
  switch (service) {
    case "google workspace": return google;
    case "microsoft 365": return microsoft;
    case "gmail":
      return { title: "Catch up on Gmail", description: "Find recent messages that might need a reply.",
        prompt: "In Gmail, which messages from the last two workdays may need a reply? Summarize them with links. Don’t send, archive, or change anything." };
    case "slack":
      if (artifactsEnabled) return liveArtifact("Track Slack follow-ups", "See recent mentions and threads that need a reply.",
        "lists Slack mentions and threads that need my reply from the past two workdays. Group them by channel and link to each message.");
      return { title: "Catch up on Slack", description: "Find recent messages that need your attention.",
        prompt: "In Slack, summarize the mentions and threads from the past two workdays that need my attention. Link to the original messages and don’t post anything." };
    case "linear":
      if (artifactsEnabled) return liveArtifact("Track my Linear issues", "Filter open issues by status and see blockers first.",
        "shows my open Linear issues with links, status, and priority. Put blockers first and let me filter by status.");
      return { title: "Review my Linear issues", description: "See your open issues in a short table.",
        prompt: "Which open Linear issues are assigned to me? Return a short table with Issue, Status, and Owner columns. Link each issue in the Issue column, and don’t change anything in Linear." };
    case "notion":
      if (artifactsEnabled) return liveArtifact("Build a Notion outreach tracker", "See who needs a follow-up and when.",
        "tracks outreach in Notion. Show contacts, last touch, and next follow-up, with overdue items first. If the source is unclear, ask me which Notion database to use.");
      return { title: "Find recent Notion work", description: "Get links to recently updated pages you can access.",
        prompt: "Find recently updated Notion pages I can access. Give me a short list with links and don’t edit anything." };
    case "github":
      if (artifactsEnabled) return liveArtifact("Build a GitHub review queue", "See pull requests waiting for your review.",
        "shows GitHub pull requests awaiting my review, oldest first. Include repository, author, age, and a link to each pull request.");
      return { title: "Check my GitHub reviews", description: "See pull requests waiting for your review.",
        prompt: "Which GitHub pull requests are waiting for my review? Link to them and don’t post or change anything." };
    case "granola":
      return { title: "Catch up on meetings", description: "Find open follow-ups in your recent Granola notes.",
        prompt: "What follow-ups were assigned to me in my Granola meeting notes this week? Link to the notes and don’t edit anything." };
    case "context7":
      return { title: "Look up library docs", description: "Get a current example from documentation.",
        prompt: "Use Context7 to find the latest React documentation on useState. Explain the functional updater with one short example and link to the source." };
    case "exa":
      return { title: "Try a web search", description: "Find a few credible sources, with links.",
        prompt: "Use Exa to find three reliable introductions to the Pomodoro technique. Give me a short summary and a link for each source." };
    default:
      return other;
  }
}

export function readyConnectedAppStarters(connections: readonly DenExternalMcpConnection[] = [], preferredId?: string, artifactsEnabled = false): ConnectedAppStarter[] {
  const timestamp = (item: DenExternalMcpConnection) => item.connectedAt ? Date.parse(item.connectedAt) || 0 : 0;
  const starters = connections.filter(isReadyStarterConnection).sort((left, right) =>
    Number(right.id === preferredId) - Number(left.id === preferredId) || timestamp(right) - timestamp(left)
  ).map(connection => connectedAppStarter(connection, artifactsEnabled));
  const specific = starters.filter(starter => starter !== other);
  return [...new Map((specific.length ? specific : starters).map(starter => [starter.title, starter])).values()].slice(0, 2);
}

export function canSeedConnectedAppDraft(input: {
  liveText?: string;
  savedText?: string;
  attachments?: readonly unknown[];
  pasteParts?: readonly unknown[];
  queued?: readonly unknown[];
}): boolean {
  return !input.liveText && !input.savedText && !input.attachments?.length && !input.pasteParts?.length && !input.queued?.length;
}

export function isConnectedAppReturnCurrent(
  attempt: { sequence: number; navigation: number; workspaceId: string },
  current: { sequence: number; navigation: number; workspaceId: string },
): boolean {
  return attempt.sequence === current.sequence && attempt.navigation === current.navigation
    && attempt.workspaceId === current.workspaceId;
}
