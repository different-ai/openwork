# Agent chat artifacts (`agentChatArtifacts`)

- **Feature key:** `agentChatArtifacts`
- **Deployments:** `cloud`, off by default
- **Author:** @benjaminshafii

## What people get

When `agentChatArtifacts` is enabled for an organization, personal agent standing chats (such as Sales Coach) gain the same artifact experience as Workbot:

- Agents can write and save files (`write_file`, `save_file`, or `/workspace/out` on their computer) and build or open interactive OpenWork artifacts (`prepare_app`, `create_app`, `update_app`, `read_app`, or `execute_capability`).
- Files and OpenWork artifacts created during a turn appear directly under that reply as thumbnail cards (images, rendered PDF/Office first pages, static sandboxed HTML previews, or typed placeholders).
- Clicking a card opens the shared `@openwork/artifacts` viewer beside the chat (or full-screen on narrow screens), supporting OpenWork Apps, images, PDFs, Office documents and slides, multi-sheet Excel workbooks, CSV/TSV tables, Markdown, sandboxed HTML pages, media, and plain text.

## Shared architecture

The artifact classification, thumbnail cards, preview viewer, and MCP App iframe host live in `packages/artifacts` (`@openwork/artifacts`) and are shared by both `@openwork-ee/workbot-ui` and `@openwork/app`.

## Turning it off

Safe at any moment:

- Standing-chat file, preview, and app routes return `404 feature_disabled`.
- Standing-chat turns omit `outputs` and do not enable runner saved-file tools.
- Text messages, routines, memory, and tool requests remain readable and unaffected.
