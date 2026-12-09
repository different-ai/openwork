export type SandboxCatalogTool = {
  name: string
  title?: string
  description?: string
  readOnly: boolean
}

const outlook: readonly SandboxCatalogTool[] = [
  {
    name: "mail_search",
    description: "Open Outlook mail and Inbox messages. Search mail by text, optionally within a folder ID from mail_list_folders",
    readOnly: true,
  },
  {
    name: "mail_list_folders",
    description: "Open Outlook mail and Inbox messages. List mail folders with IDs, names and item counts",
    readOnly: true,
  },
  {
    name: "mail_create_folder",
    description: "Open Outlook mail and Inbox messages. Create a mail folder (for example To do, In progress, Done)",
    readOnly: false,
  },
  {
    name: "mail_move",
    description: "Open Outlook mail and Inbox messages. Move a received message into another mail folder by folder ID",
    readOnly: false,
  },
  {
    name: "mail_read",
    description: "Open Outlook mail and Inbox messages. Read a mail message",
    readOnly: true,
  },
  {
    name: "mail_create_draft",
    description: "Open Outlook mail and Inbox messages. Create a draft; does not send",
    readOnly: false,
  },
  {
    name: "mail_create_reply_draft",
    description: "Open Outlook mail and Inbox messages. Create an unsent reply draft in an existing message conversation",
    readOnly: false,
  },
  {
    name: "mail_send",
    description: "Open Outlook mail and Inbox messages. Send a draft; it moves to Sent Items",
    readOnly: false,
  },
]

const calendar: readonly SandboxCatalogTool[] = [
  {
    name: "calendar_list",
    description: "Open Calendar events. List calendar events",
    readOnly: true,
  },
  {
    name: "calendar_read",
    description: "Open Calendar events. Read an event by ID including agenda, attendees and timezone",
    readOnly: true,
  },
  {
    name: "calendar_create",
    description: "Open Calendar events. Create a calendar event. Graph dateTimeTimeZone/itemBody/attendee objects supported; string shorthand also accepted",
    readOnly: false,
  },
  {
    name: "calendar_update",
    description: "Open Calendar events. Update or reschedule an existing event by ID. Omitted fields are preserved",
    readOnly: false,
  },
]

const drive: readonly SandboxCatalogTool[] = [
  {
    name: "file_find",
    description: "Open Drive files and documents. Find shared files by filename",
    readOnly: true,
  },
  {
    name: "file_read",
    description: "Open Drive files and documents. Read file metadata, safe text extraction and original base64 bytes",
    readOnly: true,
  },
  {
    name: "file_create_folder",
    description: "Open Drive files and documents. Create a folder under root or an existing parent folder ID",
    readOnly: false,
  },
  {
    name: "file_create_upload_session",
    description: "Open Drive files and documents. Create a pre-authorised upload URL for a binary file such as .pptx, .docx or .xlsx. Then upload the bytes outside the chat with an HTTP PUT to uploadUrl and no auth header, for example: curl -sS -X PUT --data-binary @deck.pptx '<uploadUrl>'. The response is the saved file",
    readOnly: false,
  },
  {
    name: "file_write",
    description: "Open Drive files and documents. Create, upload or update a document or file; pass content for text or content_base64 for binary, not both. Existing filenames are replaced; eTag guards revisions",
    readOnly: false,
  },
]

const jira: readonly SandboxCatalogTool[] = [
  {
    name: "jira_get_user_profile",
    title: "Get User Profile",
    description: "Retrieve profile information for a specific Jira user.",
    readOnly: true,
  },
  {
    name: "jira_search_assignable_users",
    title: "Search Assignable Users",
    description: "Search Jira users assignable in a given project or issue.\n\nUse this when you have a display name / partial name / email fragment\nand need a concrete identifier (``name`` / ``key`` for Server/DC,\n``accountId`` for Cloud) to feed into assignee, reporter, watcher, etc.\n\nReturns the full result set so the caller can disambiguate when several\nusers match — ``get_user_profile`` only resolves one identifier and is\nnot designed for human-name search.\n\nExactly one of ``project_key`` or ``issue_key`` must be provided — the\nunderlying API (``/user/assignable/search``) requires a project or issue\ncontext and works without the global \"Browse Users\" permission that bot\naccounts in locked-down DC instances often lack.",
    readOnly: true,
  },
  {
    name: "jira_get_all_projects",
    title: "Get All Projects",
    description: "Get all Jira projects accessible to the current user.",
    readOnly: true,
  },
  {
    name: "jira_get_project_issue_types",
    title: "Get Project Issue Types",
    description: "Get available issue types for a Jira project.\n\nReturns the list of issue types (Bug, Task, Story, Epic, etc.) that can\nbe created in the specified project. Use the returned issue type IDs with\nget_create_fields to discover what fields each type requires.",
    readOnly: true,
  },
  {
    name: "jira_get_issue",
    title: "Get Issue",
    description: "Get details of a specific Jira issue.\n\nIncludes Epic links and relationship information. Use the\n``include`` parameter to inline enrichments (remote_links,\ntransitions, watchers, changelog, comments, worklogs) so that\nseparate tool calls are not needed.",
    readOnly: true,
  },
  {
    name: "jira_search",
    title: "Search Issues",
    description: "Search Jira issues using JQL (Jira Query Language).",
    readOnly: true,
  },
  {
    name: "jira_get_project_issues",
    title: "Get Project Issues",
    description: "Get all issues for a specific Jira project.",
    readOnly: true,
  },
  {
    name: "jira_get_transitions",
    title: "Get Transitions",
    description: "Get available status transitions for a Jira issue.",
    readOnly: true,
  },
  {
    name: "jira_create_issue",
    title: "Create Issue",
    description: "Create a new Jira issue with optional Epic link or parent for subtasks.",
    readOnly: false,
  },
  {
    name: "jira_update_issue",
    title: "Update Issue",
    description: "Update an existing Jira issue including changing status, adding Epic links, updating fields, etc.",
    readOnly: false,
  },
  {
    name: "jira_assign_issue",
    title: "Assign Issue",
    description: "Assign a Jira issue to a user using the dedicated assignment endpoint.\n\nThis is more reliable than setting assignee via update_issue, which is\nsilently ignored by some Jira configurations. Uses PUT /issue/{key}/assignee.",
    readOnly: false,
  },
  {
    name: "jira_add_comment",
    title: "Add Comment",
    description: "Add a comment to a Jira issue.",
    readOnly: false,
  },
  {
    name: "jira_transition_issue",
    title: "Transition Issue",
    description: "Transition a Jira issue to a new status.",
    readOnly: false,
  },
  {
    name: "jira_get_service_desk_for_project",
    title: "Get Service Desk For Project",
    description: "Get the Jira Service Desk associated with a project key.\n\nServer/Data Center only. Not available on Jira Cloud.",
    readOnly: true,
  },
  {
    name: "jira_get_request_types",
    title: "Get Request Types",
    description: "Get request types for a Jira Service Management service desk.",
    readOnly: true,
  },
  {
    name: "jira_get_request_type_fields",
    title: "Get Request Type Fields",
    description: "Get field definitions for a Jira Service Management request type.",
    readOnly: true,
  },
  {
    name: "jira_create_customer_request",
    title: "Create Customer Request",
    description: "Create a Jira Service Management customer request.",
    readOnly: false,
  },
]

const confluence: readonly SandboxCatalogTool[] = [
  {
    name: "confluence_search",
    title: "Search Content",
    description: "Search Confluence content using simple terms or CQL.",
    readOnly: true,
  },
  {
    name: "confluence_get_page",
    title: "Get Page",
    description: "Get content of a specific Confluence page by its ID, or by its title and space key.",
    readOnly: true,
  },
  {
    name: "confluence_get_page_children",
    title: "Get Page Children",
    description: "Get child pages and folders of a specific Confluence page.",
    readOnly: true,
  },
  {
    name: "confluence_get_space_page_tree",
    title: "Get Space Page Tree",
    description: "Get page hierarchy for a Confluence space as a flat list.\n\nReturns pages with parent_id and depth attributes for token-efficient\nprocessing. Filter by depth to focus on relevant sections, or find\npages by title. Much more efficient than rendering full ASCII trees.\n\nUse this to understand space organization before creating/moving pages.",
    readOnly: true,
  },
  {
    name: "confluence_get_comments",
    title: "Get Comments",
    description: "Get comments for a specific Confluence page.",
    readOnly: true,
  },
  {
    name: "confluence_get_labels",
    title: "Get Labels",
    description: "Get labels for Confluence content (pages, blog posts, or attachments).",
    readOnly: true,
  },
  {
    name: "confluence_add_label",
    title: "Add Label",
    description: "Add label to Confluence content (pages, blog posts, or attachments).\n\nUseful for:\n- Categorizing attachments (e.g., 'screenshot', 'diagram', 'legal-doc')\n- Tracking status (e.g., 'approved', 'needs-review', 'archived')\n- Filtering content by topic or version",
    readOnly: false,
  },
  {
    name: "confluence_create_page",
    title: "Create Page",
    description: "Create a new Confluence page.",
    readOnly: false,
  },
  {
    name: "confluence_update_page",
    title: "Update Page",
    description: "Update an existing Confluence page.",
    readOnly: false,
  },
  {
    name: "confluence_add_comment",
    title: "Add Comment",
    description: "Add a comment to a Confluence page.",
    readOnly: false,
  },
  {
    name: "confluence_search_user",
    title: "Search User",
    description: "Search Confluence users using CQL (Cloud) or group member API (Server/DC).",
    readOnly: true,
  },
]

const slack: readonly SandboxCatalogTool[] = [
  {
    name: "slack_search_channels",
    description: "List the Slack conversations you are in (your direct messages with apps), optionally filtered by name.",
    readOnly: true,
  },
  {
    name: "slack_read_channel",
    description: "Read the newest messages in one of your Slack conversations, newest first.",
    readOnly: true,
  },
  {
    name: "slack_read_thread",
    description: "Read a message and its replies in one of your Slack conversations, oldest first.",
    readOnly: true,
  },
  {
    name: "slack_send_message",
    description: "Send a message as yourself in one of your Slack conversations, optionally as a reply in a thread.",
    readOnly: false,
  },
]

const toolsByApp = new Map<string, readonly SandboxCatalogTool[]>([
  ["outlook", outlook],
  ["calendar", calendar],
  ["drive", drive],
  ["jira", jira],
  ["confluence", confluence],
  ["slack", slack],
])

export function sandboxToolCatalog(appKey: string): readonly SandboxCatalogTool[] | null {
  return toolsByApp.get(appKey) ?? null
}
