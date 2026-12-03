# Agent chat live browser and computer (`agentChatDesktop`)

- **Feature key:** `agentChatDesktop`
- **Deployments:** `cloud`, off by default
- **Author:** @benjaminshafii

## What people get

When `agentChatDesktop` is enabled for an organization and a personal agent has the Computer connector turned on:

- The agent can browse websites and use desktop apps on its cloud computer (`desktop` tool with `browser` and `computer` views).
- Browser and computer activity appears inline under the reply as a Workbot-style card with a live streaming thumbnail (and last captured frame after completion) plus **Open preview**.
- Clicking **Open preview** (or opening Browser/Computer from the chat) opens the shared `@openwork/remote-desktop` live viewer beside the chat (or full-screen on narrow screens), with browser tabs, address bar, **Take control** / **Hand back**, **Stop task**, Pause/Resume, and Rebuild.

## Shared architecture

The WebSocket screencast viewer, noVNC fallback, frame cache, browser chrome, live/last glimpse thumbnails, and interactive controls live in `packages/remote-desktop` (`@openwork/remote-desktop`) and are shared by both `@openwork-ee/workbot-ui` and `@openwork/app`.

## Turning it off

Safe at any moment:

- Standing-chat desktop viewer, action, and stop routes return `404 feature_disabled`.
- New standing-chat turns do not enable `desktop` on the runner and omit `desktop` activity summaries.
- Existing `bash`/`look` computer tools, artifacts, and text history remain unaffected.
