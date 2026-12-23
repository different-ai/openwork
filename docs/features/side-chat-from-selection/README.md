# Start a side chat from selected text

- **Deployments:** cloud and self-hosted, generally available
- **Author:** @reachjalil

## What people get

Selecting text inside one reply shows a small **Start a side chat** bar just
above the selection. Choosing it opens a side chat beside the conversation
with the selected text quoted in its message box. Nothing is sent until the
person sends it.

![The Start a side chat bar above text selected in a reply](selection-bar.png)

- The bar uses the same look as the app's tooltips: a small dark label in
  light mode and a light one in dark mode. It does not take focus, move the
  page or clear the selection.
- It only appears for text inside a single reply. Text in your own messages,
  across two replies or outside the chat does not show it.

## Which side chat opens

The selection opens a draft in split view. With [parent-owned side chats](../parent-side-chats/README.md),
the draft opens in a new pane beside the original main chat, even if the selection
was made in a full-screen side chat.

## How it works

- `apps/app/src/react-app/domains/session/links/selection-side-chat.tsx`
  draws the bar as a Popover anchored to the selection.
- `selection-quote.ts` next to it decides which selections count and turns
  the text into a quote.
- `session-route.tsx` uses the same draft creation handler as the header and command palette.

## How to try it

1. In a session, select a few words of a reply. The bar appears above them.
2. Choose **Start a side chat**: a side chat opens with the words quoted.
