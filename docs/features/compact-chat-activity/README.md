# Compact chat activity

`compactChatActivity` · cloud and self-hosted · owner: benjaminshafii · off by default

Turn this on to fold routine tool calls, including connector calls, into a single row.

While the assistant works, the row shows a small moving indicator, the one thing it is doing now and the time elapsed. During a step that is the step itself ("Running tests"). Between steps it is the model's own short note about what it is thinking ("Checking the new label against the style guide"); when the model gives none, it is the work so far ("Edited 2 files in src, ran tests"), and "Working" only before the first step.

A stretch of work keeps one row however long it runs. When the assistant writes a progress update partway through a turn, the work before it gets its own recap row above that update, so the turn reads top to bottom in the order it happened. Background-task and agent updates that arrive during the work are listed inside its row instead of starting a new one, and a step that failed moves inside once the assistant has carried on; the latest failure stays in view. A turn that was stopped ends with "Stopped before it finished" under the work it got through.

Commands are named by what they do ("Ran tests", "Committed changes", "Fetched from the web", "Ran a script"), never by their text; a command the app does not recognize counts as a step without a name. A background update that arrives after the turn has ended still gets its own line, described in plain words ("Background task finished · Ran tests") with the command in its tooltip.

To get that note, desktop chats ask the model for a short summary of its thinking on every turn while this is on, even when Settings › Show model reasoning is off. Only the one-line heading is shown; the full thinking stays hidden unless that setting is on. Summaries add a small number of billed output tokens per turn on models that charge for them. When the turn ends, the row becomes a short recap of what was done ("Edited 2 files in src, ran tests, and 6 more steps") with no indicator and no timer. While the assistant waits for you or reconnects, the row stays still and the waiting notice speaks instead.

Expand the row for the step count, individual steps and receipts; the step in progress is listed last. Open an individual step for more detail. Expansion uses a 200 ms transition unless reduced motion is enabled, and the indicator stops moving under reduced motion. Unfinished private-value uses have a count in the summary. Questions, failed tools, blocked receipts and requests for access stay outside. Turning this off restores inline steps and the separate receipt list without changing stored messages or permissions.

Try a chat with several file reads and a long command. Check that the row keeps moving and counting between steps, names the command while it runs, and turns into a recap when the answer arrives. Stop a turn midway and check it says so. Watch for missing controls when a tool needs attention.

Chat component with sample activity:

![Working: the current action and elapsed time](live.png)

![Between steps](between-steps.png)

![Finished: a recap](collapsed.png)

![Expanded while working](expanded-live.png)

![Expanded when finished](expanded.png)

![One row for a turn with background updates, expanded](background-updates.png)

![A turn with progress updates between phases](phases.png)

![A stopped turn](stopped.png)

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
