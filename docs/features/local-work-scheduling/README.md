# Local builds and tests

`localWorkScheduling` is off by default for cloud and self-hosted deployments. Owner @benjaminshafii.

## Desktop rollout

Enable the feature for a test organization. Start three local builds or test runs in separate chats, including one using Persistent effort. At most two recognized heavy shell calls run in the same desktop engine. Fewer than six cores, under 6 GiB available memory or a one-minute load of at least 75% of the core count reduces the budget to one. A lightweight command in another chat can still run. Stop a waiting chat and confirm its command never starts.

Watch queue delay, active jobs, memory pressure and commands left running after Stop. Cleanup verifies the session, tool call, start time and current shell before stopping an abandoned foreground check. Explicit background work is eligible only after an interruption in its own turn. Persistent terminals, remote computers, sandbox commands and unrelated services are outside this queue.

Turning the feature off releases waiting calls when the policy cache refreshes. It leaves running commands and stored history intact.

## Repository checks

The repository scripts work independently of the Desktop flag. Full `pnpm check` runs share a lock across worktrees using the same OS account. Standalone shipped typechecks also serialize. The runners use CPU load and available memory to select one to four checks and one to three TypeScript workers. Individual tools can start their own subprocesses.

An explicit check always runs. The pre-push hook can reuse a successful full check for 15 minutes when the worktree was clean at the start and finish, remains clean, and every pushed object matches its current commit. Node version, dependency installation timestamps and the available checks must still match. The packaged smoke check still receives the original refs.

## Inspect local history

Run `pnpm history:storage` to see database sizes, space SQLite can reuse and the count of eligible archived chats. Add `--list --days 90` to print IDs and archive dates. The preview opens the databases read-only. It excludes active, linked, shared, suspended and queued chats, plus chats tied to jobs.

For a permanent deletion, set `OPENWORK_SERVER_URL` and `OPENWORK_SERVER_TOKEN` for the local server in your environment. Use `pnpm history:storage --days 90 --workspace ws_… --delete-archived ses_…` with one exact ID from the preview. The tool rechecks the live conversation and running shells, then requests deletion through the local server. SQLite can reuse the released pages. The file size may stay the same.
