import type { DenExternalMcpConnection } from "@/app/lib/den";
import { isOrgMcpConnectionReady } from "@/react-app/kernel/connector-ready";
import { t } from "@/i18n";

type ConnectedAppStarter = { title: string; description: string; prompt: string };

const googleOrMicrosoft = (name: string): ConnectedAppStarter => ({
  title: t("session.check_my_calendar_in", { name }),
  description: t("session.see_whats_on_your_calendar_for_the"),
  prompt: t("session.whats_on_my_calendar_in_over_the", { name }),
});

const google = () => googleOrMicrosoft("Google Workspace");
const microsoft = () => googleOrMicrosoft("Microsoft 365");
const other: ConnectedAppStarter = {
  get title() { return t("session.try_a_connected_app"); },
  get description() { return t("session.find_out_what_you_can_look_up"); },
  get prompt() { return t("session.what_information_can_you_look_up_using"); },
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
    prompt: t("session.create_a_private_live_artifact_that_fetch", { task }),
  };
}

export function connectedAppStarter(connection: DenExternalMcpConnection, artifactsEnabled = false): ConnectedAppStarter {
  if (connection.nativeProviderKey === "google-workspace") return google();
  if (connection.nativeProviderKey === "microsoft-365") return microsoft();
  const url = URL.canParse(connection.url) ? new URL(connection.url) : null;
  const service = (url?.protocol === "https:" && !url.port && !url.username && !url.password ? servicesByHost.get(url.hostname) : undefined)
    ?? connection.name.trim().toLowerCase();
  switch (service) {
    case "google workspace": return google();
    case "microsoft 365": return microsoft();
    case "gmail":
      return { title: t("session.catch_up_on_gmail"), description: t("session.find_recent_messages_that_might_need_a"),
        prompt: t("session.in_gmail_which_messages_from_the_last") };
    case "slack":
      if (artifactsEnabled) return liveArtifact(t("session.track_slack_follow_ups"), t("session.see_recent_mentions_and_threads_that_need"),
        t("session.lists_slack_mentions_and_threads_that_need"));
      return { title: t("session.catch_up_on_slack"), description: t("session.find_recent_messages_that_need_your_attention"),
        prompt: t("session.in_slack_summarize_mentions_and_threads") };
    case "linear":
      if (artifactsEnabled) return liveArtifact(t("session.track_my_linear_issues"), t("session.filter_open_issues_by_status"),
        t("session.shows_my_open_linear_issues"));
      return { title: t("session.review_my_linear_issues"), description: t("session.see_your_open_issues_in_a_short"),
        prompt: t("session.which_open_linear_issues_are_assigned_to") };
    case "notion":
      if (artifactsEnabled) return liveArtifact(t("session.build_a_notion_outreach_tracker"), t("session.see_who_needs_a_follow_up_and"),
        t("session.tracks_outreach_in_notion"));
      return { title: t("session.find_recent_notion_work"), description: t("session.get_links_to_recently_updated_pages_you"),
        prompt: t("session.find_recently_updated_notion_pages_i_can") };
    case "github":
      if (artifactsEnabled) return liveArtifact(t("session.build_a_github_review_queue"), t("session.see_pull_requests_waiting_for_your_review"),
        t("session.shows_github_pull_requests_awaiting_my_review"));
      return { title: t("session.check_my_github_reviews"), description: t("session.see_pull_requests_waiting_for_your_review"),
        prompt: t("session.which_github_pull_requests_are_waiting_for") };
    case "granola":
      return { title: t("session.catch_up_on_meetings"), description: t("session.find_open_follow_ups_in_your_recent"),
        prompt: t("session.what_follow_ups_were_assigned_to_me") };
    case "context7":
      return { title: t("session.look_up_library_docs"), description: t("session.get_a_current_example_from_documentation"),
        prompt: t("session.use_context7_to_find_the_latest_react") };
    case "exa":
      return { title: t("session.try_a_web_search"), description: t("session.find_a_few_credible_sources_with_links"),
        prompt: t("session.use_exa_to_find_three_reliable_introductions") };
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
