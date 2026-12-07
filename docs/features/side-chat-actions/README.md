# Unified side chat actions

- Feature key: `sideChatActions`
- Deployments: cloud and self-hosted; off by default
- Owner: `yomgui`

A split chat gets its own title menu and quick Archive button. Find, the session actions in the command palette, and the archive shortcut target the focused chat. **Show only the main chat** closes the saved panes and empty drafts without losing an unfinished draft. New side chats start as drafts and are created on the first send.

![Side chat title and actions in a narrow pane](side-chat-actions.png)

Enable the flag for a test member in **Admin → Features**. Open a saved side chat, focus it, and try Find, Archive, and the command palette. Start a side chat and close it without sending; no empty session should appear. Repeat with the `parentSideChats` flag on and off: only that flag controls ownership, sidebar placement, and archiving related chats together. Turning off `sideChatActions` restores the previous pane controls and shortcut targeting without changing saved chats or archive state.
