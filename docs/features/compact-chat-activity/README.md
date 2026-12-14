# Compact chat activity

`compactChatActivity` · cloud and self-hosted · owner: benjaminshafii · off by default

Turn this on to fold routine tool calls, including connector calls, into a single live row. It shows the current action and flags unfinished uses. Expand it for the step count, elapsed time, individual steps and receipts; open an individual step for more detail. Changes to the label and expansion use 200 ms transitions unless reduced motion is enabled. Unfinished private-value uses have a count in the summary. Questions, failed tools, blocked receipts and requests for access stay outside. Turning this off restores inline steps and the separate receipt list without changing stored messages or permissions.

Try a chat with several file reads and a running command. Check that the answer remains visible, the count updates and opening Activity keeps it open as work arrives. Watch for missing controls when a tool needs attention.

Chat component with sample activity, collapsed and expanded:

![Collapsed activity](collapsed.png)

![Expanded activity](expanded.png)

## Review the surrounding controls

With grouping enabled, expanding a long turn groups file and command steps together and folds repeated agent, browser and skill calls by type. The agents and background jobs lists start closed unless someone needs attention. Watch live, replay, artifact Open, approval decisions and remote task controls stay separate. Styling updates to those controls also apply outside the rollout.

These are renderer samples with fictional inputs. No approval, remote action or publication was executed to capture them.

### Artifacts and computer use

![Build stages](artifact-stages.png)

![Open a finished artifact](artifact-ready.png)

![Watch live](computer-live.png)

### Agents, commands and remote work

![Agents and background commands](tracker-open.png)

![Connection interrupted](background-lost.png)

![Remote approval](remote-approval.png)

### Permissions

![Private value choice](private.png)

![Connection approval](connector.png)
