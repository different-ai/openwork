import type { FeatureKey } from "@openwork/features";
import {
  MICROSOFT_365_DEFAULT_FEATURES,
  type Microsoft365Feature,
} from "@openwork/types/den/microsoft-365";

export { MICROSOFT_365_DEFAULT_FEATURES };

export type Microsoft365Permission = {
  key: Microsoft365Feature;
  label: string;
  scope: string;
  detail?: string;
  requiresFeature?: FeatureKey;
};

export type Microsoft365PermissionGroup = {
  name: string;
  permissions: readonly Microsoft365Permission[];
};

export const MICROSOFT_365_PERMISSION_GROUPS: readonly Microsoft365PermissionGroup[] = [
  {
    name: "Calendar",
    permissions: [
      { key: "calendarRead", label: "Read Outlook calendar", scope: "Calendars.Read" },
      {
        key: "calendarWrite",
        label: "Create and manage calendar events",
        scope: "Calendars.ReadWrite",
        detail: "Microsoft grants full access to the member's calendars.",
      },
    ],
  },
  {
    name: "Outlook",
    permissions: [
      {
        key: "mailDraft",
        label: "Create and manage email drafts",
        scope: "Mail.ReadWrite",
        detail: "Microsoft grants mailbox read/write access. This option does not send mail.",
      },
      { key: "mailRead", label: "Read Outlook mail", scope: "Mail.Read" },
      { key: "mailSend", label: "Send Outlook email", scope: "Mail.Send", detail: "Sending requires an explicit request and confirmation; a saved draft is not sent automatically." },
      { key: "mailManage", label: "Manage read status, categories, and mailbox folders", scope: "Mail.ReadWrite" },
    ],
  },
  {
    name: "OneDrive",
    permissions: [
      { key: "filesRead", label: "Read OneDrive files", scope: "Files.Read" },
      { key: "filesWrite", label: "Create and update OneDrive files", scope: "Files.ReadWrite" },
      {
        key: "filesReadAll",
        label: "Read all files the member can access",
        scope: "Files.Read.All",
        detail: "Includes SharePoint libraries, files shared with the member, and Teams files. Needs admin consent.",
      },
      {
        key: "filesFull",
        label: "Full access to files the member can access",
        scope: "Files.ReadWrite.All",
        detail: "Lets OpenWork save edits to SharePoint and shared files. Needs admin consent.",
      },
    ],
  },
  {
    name: "SharePoint",
    permissions: [
      {
        key: "sitesRead",
        label: "Find SharePoint sites and libraries",
        scope: "Sites.Read.All",
        detail: "Reads site and library names; file access still follows the file permissions. Needs admin consent.",
      },
    ],
  },
  {
    name: "People",
    permissions: [
      {
        key: "directoryRead",
        label: "Look up people in your organization",
        scope: "User.ReadBasic.All",
        detail: "Finds colleagues by name and returns their name and email address.",
        requiresFeature: "microsoft365ReadResources",
      },
    ],
  },
  {
    name: "Teams",
    permissions: [
      { key: "teamsChatRead", label: "Read Teams chats", scope: "Chat.Read" },
      {
        key: "teamsChatSend",
        label: "Send Teams chat messages",
        scope: "Chat.Read + ChatMessage.Send",
        detail: "Includes chat read access so OpenWork can find an existing chat; it cannot create a new chat.",
      },
      {
        key: "teamsTranscriptRead",
        label: "Read Teams meeting transcripts",
        scope: "OnlineMeetings.Read + OnlineMeetingTranscript.Read.All",
        detail: "Reads the transcript of a Teams meeting on the member's calendar. Also needs calendar read. Needs admin consent.",
        requiresFeature: "teamsMeetingTranscripts",
      },
      {
        key: "teamsChannelList",
        label: "List teams and channels",
        scope: "Team.ReadBasic.All + Channel.ReadBasic.All",
        detail: "Lists the teams the member belongs to and their channel names. It does not read channel messages.",
        requiresFeature: "microsoft365ReadResources",
      },
      {
        key: "teamsChannelRead",
        label: "Read Teams channel messages",
        scope: "Team.ReadBasic.All + Channel.ReadBasic.All + ChannelMessage.Read.All",
        detail: "Reads posts and thread replies in Teams channels the member can open. Needs admin consent.",
        requiresFeature: "microsoft365CollaborationTools",
      },
      {
        key: "teamsChannelSend",
        label: "Send Teams channel messages",
        scope: "Team.ReadBasic.All + Channel.ReadBasic.All + ChannelMessage.Send",
        detail: "Posts messages and thread replies in Teams channels after explicit confirmation.",
        requiresFeature: "microsoft365CollaborationTools",
      },
    ],
  },
];

export const MICROSOFT_365_DISPLAY_SCOPES = new Set(
  MICROSOFT_365_PERMISSION_GROUPS.flatMap((group) =>
    group.permissions.flatMap((permission) => permission.scope.split(" + ")),
  ),
);
