# Reuse a single side pane

- Feature key: `singleSlotSidePane`
- Deployments: cloud and self-hosted; off by default
- Owner: `yomgui`

Opening another chat beside the main chat reuses the current side pane without changing the split width. An unfinished draft stays open. Hold Option (macOS) or Alt (Windows and Linux) when opening from a side-chat button or row, or choose **Open in additional pane** from the chat's menu, to keep another chat open alongside it.

![A side chat opened in the existing split](single-slot-side-pane.png)

Enable the flag for a test member in **Admin → Features**. Open a chat beside the main chat, resize the split, then open a different chat beside it and verify the width stays the same. Repeat with a dirty side draft and with **Open in additional pane**. Try both standalone and parent-owned chats. Turning the flag off restores the previous multi-pane append behavior without deleting any chat or draft.
