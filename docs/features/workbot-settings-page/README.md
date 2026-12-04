# Workbot settings page

Feature key: `workbotSettingsPage` · Deployments: cloud, self-hosted · Author: @benjaminshafii

## What changes

With the feature on, **Workbot** in the Den sidebar (Work section) opens the member's own Workbot settings at
`/dashboard/my-bot` instead of jumping straight to the Workbot chat. The page is titled **Workbot** and has
**Open Workbot** at the top, which opens the chat (or explains why it can't open yet, like the sidebar did).
The on/off switch for proactive checks moves under a **Checks for you** heading so it no longer reads as
turning Workbot itself on or off.

Off, the sidebar item opens the chat as before and the page keeps its old **My bot** title.

![Workbot settings page](./workbot-settings-page.png)

## Turning it off

Nothing is stored by this feature. Turning it off only changes where the sidebar link points and the page header.
