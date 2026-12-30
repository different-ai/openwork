# MCP Apps inline host

OpenWork Desktop can render the standard MCP Apps UI attached to a completed
MCP tool call. The normal text result remains visible and usable if the view is
absent, unsupported, or fails to initialize.

## Runtime flow

1. OpenCode calls the configured MCP tool once.
2. OpenWork's bundled engine plugin preserves that call's standard `content`,
   `structuredContent`, and result `_meta` fields in the completed tool part.
3. The desktop asks its local OpenWork server to find the original projected
   tool on the configured MCP server.
4. The server advertises the `io.modelcontextprotocol/ui` extension, reads the
   tool's `_meta.ui.resourceUri`, and resolves the `ui://` resource through
   `resources/read`.
5. The conversation mounts the returned `text/html;profile=mcp-app` resource in
   a sandboxed iframe and delivers the original tool input and result
   over the official MCP Apps bridge.

The host never replays the originating tool call to reconstruct structured
data. MCP tools that return only standard text content can still attach a view.

## Security boundary

- By default, resource markup runs in an opaque `sandbox="allow-scripts"` iframe with no
  referrer, forms, popups, same-origin access, top navigation, downloads, or
  device permissions.
- The host injects a deny-by-default CSP before resource markup. It accepts at
  most 16 fixed HTTPS origins per declared source list, with loopback HTTP
  allowed for local development.
- Remote MCP connections must use HTTPS, except for loopback HTTP. Configured
  MCP headers and credentials remain in the local server and are never exposed
  to the iframe.
- Resource HTML is limited to 512 KiB, proxied tool results to 1 MiB, and tool
  discovery to 2,048 tools across at most 32 pages.
- A view may call only tools from its originating configured MCP server. The
  target must be visible to apps, explicitly `readOnlyHint: true`, not
  destructive, and allowed by the workspace's MCP tool policy.
- Unknown permission declarations confer no access. A view can still show
  its result without a device. Retry view only repeats presentation.

## Interactive app permissions

Live MCP Apps can request an isolated origin and device access by default
on cloud and self-hosted deployments. OpenWork asks before sharing a
microphone or camera unless you saved a choice for that device and connection.
Closing the view stops capture.

- A remote resource can request a stable origin with a DNS name in
  `_meta.ui.domain`. Desktop derives a separate `mcp-<id>.localhost` host
  from the workspace, endpoint, connection and authorization context.
  A provider cannot select the hostname. The port follows the local server,
  so storage can change across restarts or credential changes. Non-loopback
  hosts and previews use the opaque sandbox. An external service that only
  accepts another client's origin may still require configuration.
- In a live view, declare `_meta.ui.permissions.microphone` or
  `_meta.ui.permissions.camera` as an object. Call `getUserMedia` in a
  click handler. Views with embedded sites receive neither device. Only the
  host opens the default devices. Chromium streams audio and video frames
  through a private channel. Device selection, exact constraints, location
  and clipboard grants are unsupported.
- Choose Allow once or remember a decision on this device. Stop sharing
  ends capture. Reset permissions on the view or under Library for a
  connected account. Disconnecting that account clears its decisions.
- To verify consent, try each device separately, deny one request, then stop
  an allowed stream. Check browser and OS privacy settings when capture
  fails. Watch for view startup errors and delayed capture teardown.

## Verification

Focused server tests cover extension negotiation, projected tool naming,
resource resolution, tool visibility, read-only same-server mediation, and
write rejection. App tests cover result preservation, session mapping, CSP
construction, and safe HTML injection. The Testkit scenario
`mcp-app-inline-host.e2e.test.ts` drives a deterministic OpenCode tool call,
resolves the declared `ui://` resource, mounts the sandboxed view, and captures
the visible inline card and fallback transcript.
