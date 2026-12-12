# Compact chat activity

`compactChatActivity` · cloud and self-hosted · owner: benjaminshafii · off by default

Turn this on to fold routine tool calls, including connector calls, into a single live row. It names the current action and keeps the count and elapsed time on the right. Expand it for individual steps and receipts; open an individual step for more detail. Changes to the label and expansion use 200 ms transitions unless reduced motion is enabled. Unfinished private-value uses have a count in the summary. Questions, failed tools, blocked receipts and requests for access stay outside. Turning this off restores inline steps and the separate receipt list without changing stored messages or permissions.

Try a chat with several file reads and a running command. Check that the answer remains visible, the count updates and opening Activity keeps it open as work arrives. Watch for missing controls when a tool needs attention.

Chat component with sample activity, collapsed and expanded:

![Collapsed activity](collapsed.png)

![Expanded activity](expanded.png)
