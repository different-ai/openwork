# Parent-owned side chats

- Feature key: `parentSideChats`
- Deployments: cloud and self-hosted; off by default
- Owner: `yomgui`

Use the split icon beside the right panel toggle to start a new side chat. The pane starts as a draft; OpenWork creates the conversation when you send the first message. The disclosure beside the parent shows a count once you have a side chat. Expand it in Workspaces or Feed, then choose a child to reopen it beside the parent. Feed sub-rows also have a quick Archive button. A tucked side chat can show activity or an input request on its parent. Session search still finds the side chat directly.

![Parent-owned side chats listed below their parent](parent-side-chats.png)

Turning the flag on leaves existing linked side chats in the sidebar: their links record where they started, not ownership. Only new side chats started with the feature on, without a group, get the ownership marker. Pins and group assignments remain standalone, even if a session has an ownership marker. Opening an existing chat in split view does not change its ownership.

Start another side chat from a full-screen side chat to open a sibling beside the original main chat. The header, command palette and text selection all use that same main chat. Each unfinished draft keeps its own contents. Starting another side chat can reuse a blank pane, but never replaces a populated draft. There is no per-parent count limit. Older linked chats that would sit below a sidebar sub-row stay visible at the top level.

**Open full screen** changes only the view. The chat stays under its parent, remains selected there, and is still covered by the parent's archive and delete safeguards. **Make top-level chat**, **Pin**, and **Move to group** detach an owned side chat. OpenWork saves the promotion locally immediately, then clears the ownership marker through the OpenCode v2 session metadata API without removing the original parent link. If the server cannot save it, the local promotion still applies, but other devices may not see it. A verified workspace refresh removes redundant entries and entries for deleted sessions from the local promotion store.

After **Make top-level chat**, the notice offers **Undo**. You can also choose **Return to {parent}** later from a linked chat's menu. Returning removes its pin and group assignment so it can appear under the parent, and opens it beside the parent if you were viewing it as your main chat. **Undo** on the return restores its prior pin and group. The return is unavailable when the parent is archived or the chat already has side chats of its own.

Archiving a parent also archives its active owned side chats, with one Undo for confirmed changes. If any is working or waiting, OpenWork asks before stopping it. Standalone conversations merely open beside the parent aren't archived. When active owned side chats prevent deletion, the Delete dialog offers **Archive instead**.

## Try it

Enable the feature for a test member or organization in **Admin → Features**. Use a workspace running OpenCode v2. Start a side chat from the header icon, send a message, close the pane, then reopen it from the parent's sidebar disclosure. Try the same with a standalone conversation via **Open as side chat**: it should remain in the sidebar. Archive a parent with a side chat and verify Undo restores both.

`sideChatActions` and `singleSlotSidePane` are independent. With `sideChatActions` off, an owned chat can still be made top-level. With `singleSlotSidePane` on, opening a child reuses the side pane by default; Option/Alt or **Open in additional pane** keeps the current pane open. With it off, opening a child appends a pane.

`sideQuestions` remains independent. Its `/btw` command still opens the side-question panel. With both flags on, **Start a side chat** and the text-selection action start a side-chat draft instead of opening the side-question panel.

The kill switch restores legacy split behavior. Closed linked chats appear as ordinary rows, with their **Back to parent chat** link. Turning the flag off does not delete chats or change archive state.
