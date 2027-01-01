export type PluginParity = {
  cloud: "shared" | "shared-logic" | "equivalent" | "desktop-only" | "gap"
  equivalent?: string[]
  planned?: string
  reason: string
}

const managedPolicyReason = "This enforces company desktop policy on the computer, and company desktop policies do not apply to Cloud chats."

export const PLUGIN_PARITY: Record<string, PluginParity> = {
  "agent-instruction-compose": { cloud: "shared-logic", reason: "Desktop uses the shared instruction composer, but Cloud still assembles instructions separately." },
  "approval-loopback-fetch": { cloud: "desktop-only", reason: "This transport waits on approval endpoints served over loopback by the local app." },
  "browser-tool-args": { cloud: "desktop-only", reason: "These compatibility shims normalize arguments for the browser running on this computer." },
  "cloud-coding-turn-release": {
    cloud: "gap", reason: "Cloud chats do not expose Cloud Coding or release its per-turn gateway lease.",
    planned: "Cloud chats need a supported Cloud Coding launch path and a turn-end hook that can release its lease.",
  },
  "computer-listing-files": { cloud: "desktop-only", reason: "This spills accessibility observations from Desktop app control into temporary files on this computer." },
  "computer-result-hints": { cloud: "shared-logic", reason: "The hints explain app and focus receipts from Desktop computer control, which Cloud file and shell results do not produce, so Cloud does not use them." },
  "computer-routing-v2": {
    cloud: "gap", reason: "Cloud routes tools through its own chat bindings rather than the shared host interface.",
    planned: "Cloud needs a host adapter that supplies the selected Computer, permission checks, and dispatch to the common routing rule.",
  },
  "drive-file-tools": { cloud: "desktop-only", reason: "Pull, status, and push manage a local workspace copy and its recorded Drive revision." },
  "engine-base-prompt": { cloud: "shared-logic", reason: "The Cloud context hook uses the shared replacement for the engine's stock identity." },
  "gmail-attachment-fulfillment": { cloud: "desktop-only", reason: "This draft attachment flow reads authorized files from the computer's local workspace." },
  "managed-policy-client": { cloud: "desktop-only", reason: managedPolicyReason },
  "managed-policy-next": { cloud: "desktop-only", reason: managedPolicyReason },
  "managed-policy": { cloud: "desktop-only", reason: managedPolicyReason },
  "opencode-stop-fence-client": { cloud: "desktop-only", reason: "This queries the local server's stop fence before continuing a Desktop session." },
  "openwork-agent-permissions-v2": {
    cloud: "gap", reason: "Cloud consults the shared approval decision table, but the Desktop plugin does not yet use it.",
    planned: "Desktop needs an adapter that supplies its permission hooks and organization rules to the shared approval engine.",
  },
  "openwork-agent-questions": { cloud: "shared-logic", reason: "Cloud uses the shared question wording but has neither the nonblocking question tool nor the form tool." },
  "openwork-anthropic-adaptive-thinking": { cloud: "shared-logic", reason: "Cloud sets thinking from the catalog instead of using the shared legacy rewrite, with different behavior for some Claude 4.x models." },
  "openwork-anthropic-tool-schema": { cloud: "shared-logic", reason: "Cloud applies the shared Anthropic compatibility rule to tool schemas exposed by its agent bridge." },
  "openwork-auto-route-v2": {
    cloud: "shared-logic", reason: "The plugin lives in the shared package but Cloud does not load it because Cloud chats cannot select Auto.",
    planned: "Cloud must offer the Auto model and forward gateway routing headers to the engine.",
  },
  "openwork-capabilities-knowledge": {
    cloud: "gap", reason: "Cloud has its own usage guidance but does not expose the bundled OpenWork documentation search and read tools.",
    planned: "Cloud needs a published OpenWork documentation index and authorized tools to search and read it.",
  },
  "openwork-chrome-devtools": { cloud: "desktop-only", reason: "This plugin drives built-in browser tabs through the Desktop app's local UI bridge." },
  "openwork-cloud-agents-v2": {
    cloud: "gap", reason: "Cloud chats do not register organization plugin agents or their named subagents in the engine.",
    planned: "Den needs a member-scoped plugin agent catalog route and the Cloud engine must validate agents before registering them.",
  },
  "openwork-cloud-skills-v2": { cloud: "shared-logic", reason: "Cloud uses the shared Library list and read logic, while plugin agent sync and skill folder materialization stay on Desktop." },
  "openwork-codemode-discovery-v2": {
    cloud: "gap", reason: "Cloud scripts get exact registered tool names and a connector search tool, but no generic Code Mode discovery fallback.",
    planned: "The Cloud engine bundle needs Acorn before it can use the discovery rewrite with a script-facing tool search and catalog.",
  },
  "openwork-computer-use": { cloud: "desktop-only", reason: "This plugin observes and controls the apps and windows of the Desktop app's local computer." },
  "openwork-context-v2": {
    cloud: "gap", reason: "Cloud assembles its own context rather than using the plugin's instruction assembly through a shared host interface.",
    planned: "Cloud needs to provide its authorized chat context through the shared host interface and register the common instruction assembly hook.",
  },
  "openwork-extensions-preview-steering": {
    cloud: "gap", reason: "Cloud has its own connector, Library, and artifact guidance but does not use shared steering based on extension availability.",
    planned: "Cloud needs a host source for connector and extension readiness and must feed it into the common steering rule.",
  },
  "openwork-extensions-preview": {
    cloud: "gap", reason: "Cloud replaces the connector path but lacks portable agent affordances from this plugin, including session search and proposals.",
    planned: "Cloud needs authorized session and proposal APIs and explicit engine registrations for the affordances that do not require Desktop UI state.",
  },
  "openwork-gateway-quota-v2": {
    cloud: "gap", reason: "The Cloud model proxy drops gateway quota markers, so the engine cannot show the Desktop usage-limit message or suppress the retry in the same way.",
    planned: "The Cloud model proxy must preserve quota markers for an engine hook to recognize and present without retrying.",
  },
  "openwork-gateway-quota": { cloud: "desktop-only", reason: "This wraps gateway responses for the older Desktop engine's provider loader." },
  "openwork-mcp-readiness-v2": { cloud: "desktop-only", reason: "This waits for the Desktop engine to publish tool bindings from its local MCP configuration." },
  "openwork-mcp-results-v2": {
    cloud: "gap", reason: "Cloud preserves artifact launches and connector receipts but does not apply the same bounded shaping to nested tool results.",
    planned: "Cloud needs to capture nested calls and apply the shared result shaping before storing or returning their details.",
  },
  "openwork-mcp-server-events-v2": {
    cloud: "gap", reason: "Cloud chats deliberately exclude chat-bound MCP event watches from the current bridge.",
    planned: "Cloud needs permission-checked subscriptions owned by a chat and durable delivery with expiry and cancellation.",
  },
  "openwork-mcp-server-skills-v2": { cloud: "desktop-only", reason: "This registers skills advertised by the MCP servers configured on this computer." },
  "openwork-office-attachments": {
    cloud: "equivalent", equivalent: ["ee/apps/den-api/src/remote-sessions/cloud-document-text.ts", "ee/apps/headless-runner/cloud-chats/attachments.mjs"],
    reason: "Cloud supplies DOCX, XLSX, and PPTX text previews and retains original uploads without using the Desktop workspace materializer.",
  },
  "openwork-office-attachments-v2": {
    cloud: "equivalent", equivalent: ["ee/apps/den-api/src/remote-sessions/cloud-document-text.ts", "ee/apps/headless-runner/cloud-chats/attachments.mjs"],
    reason: "Cloud supplies DOCX, XLSX, and PPTX text previews and retains original uploads without using the Desktop workspace materializer.",
  },
  "openwork-pdf-attachments": {
    cloud: "gap", reason: "Cloud supports PDF text previews but lacks the model-aware routing and selected-page rendering for tool and user attachments.",
    planned: "Cloud needs a PDF renderer and a shared attachment policy that selects native PDFs, text, or page images based on model support.",
  },
  "openwork-private-values-v2": { cloud: "desktop-only", reason: "This plugin sends private input requests and scrub checks to the Desktop relay on the computer where the person enters values." },
  "openwork-private-values": { cloud: "desktop-only", reason: "The older Desktop plugin uses the local UI bridge for values entered on this computer." },
  "openwork-provider-adapters": { cloud: "desktop-only", reason: "These adapters describe and validate affordances for controlling the Desktop app and its workspaces." },
  "openwork-provider-filters-v2": { cloud: "desktop-only", reason: "This filters provider lists stored on the computer, while Cloud restricts providers through its Den catalog policy." },
  "openwork-provider-keys-v2": { cloud: "desktop-only", reason: "This wires providers to keys configured on the computer, while Cloud uses Den catalog policy and gateway credentials." },
  "openwork-read-transport": { cloud: "desktop-only", reason: "This transport selects local server readers for the two engines that can coexist in a Desktop workspace." },
  "openwork-sandbox-v2": { cloud: "desktop-only", reason: "This installs the Desktop sandbox mode for local workspace tools, not Cloud's Computer registry." },
  "openwork-session-groups": { cloud: "desktop-only", reason: "These tools manage groups in the Desktop sidebar, and Cloud chats deliberately have no groups." },
  "openwork-spreadsheets": {
    cloud: "gap", reason: "Office attachment previews do not replace the structured workbook read, edit, and verification tools.",
    planned: "Cloud needs workbook tooling backed by authorized Computer files, with the same bounded read and verified edit operations.",
  },
  "openwork-spreadsheets-v2": {
    cloud: "gap", reason: "Office attachment previews do not replace the structured workbook read, edit, and verification tools.",
    planned: "Cloud needs workbook tooling backed by authorized Computer files, with the same bounded read and verified edit operations.",
  },
  "openwork-persistent-v2": { cloud: "shared", reason: "Desktop and Cloud register the same HTTP Responses hooks with their own route grants." },
  "openwork-title-recovery": { cloud: "shared-logic", reason: "Cloud titles come from the first prompt and do not use the shared provider title-recovery logic." },
  "openwork-ui-bridge": { cloud: "desktop-only", reason: "The bridge discovers the running Desktop app from a local file and sends commands to its loopback server." },
  "openwork-visible-reasoning-v2": { cloud: "shared", reason: "The Cloud engine registers the whole shared plugin through plugins/shared.mjs." },
  "presentation-render-v2": {
    cloud: "gap", reason: "Cloud does not return rendered slide previews to the model for visual review of generated decks.",
    planned: "Cloud needs a slide renderer with suitable fonts and a bounded path for returning slide images to the model.",
  },
  "presentation-review-v2": {
    cloud: "gap", reason: "Cloud shell and file tool results do not automatically include presentation QA findings or slide previews.",
    planned: "Cloud needs a post-tool hook that reads authorized output decks, checks them, and attaches findings and rendered previews.",
  },
  "private-values-filter": { cloud: "desktop-only", reason: "The filter asks the local Desktop relay to redact private values held on the computer where they were entered." },
  "private-values-tool": { cloud: "desktop-only", reason: "This tool asks the Desktop app to collect or use a private value on the computer where the person entered it." },
  "project-instructions": { cloud: "desktop-only", reason: "These instructions belong to projects in the sidebar, and Cloud chats deliberately have no projects." },
  "provider-safe-tool-schema": { cloud: "shared-logic", reason: "Cloud uses the shared provider schema validation and normalization rules before exposing agent tools." },
  "request-tool-scope": { cloud: "shared-logic", reason: "Cloud uses its allowlisted tool registry and does not yet apply the shared per-request tool grouping rules." },
  "session-activity": { cloud: "shared-logic", reason: "Cloud uses its durable run and session routes rather than the shared activity summary helper." },
  "session-read-detail": { cloud: "shared-logic", reason: "Cloud uses native history routes and does not yet use the shared bounded transcript and usage mapper." },
  "workspace-file-destinations": {
    cloud: "equivalent", equivalent: ["ee/apps/headless-runner/cloud-chats/tools.mjs", "ee/apps/headless-runner/cloud-chats/shared-file.mjs", "ee/apps/headless-runner/cloud-chats/bridge.mjs"],
    reason: "Cloud describes and enforces its selected Computer's shared file root rather than rewriting Desktop workspace paths on Windows.",
  },
}
