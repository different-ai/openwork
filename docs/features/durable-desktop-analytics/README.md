# Durable desktop analytics

`durableDesktopAnalytics` · cloud deployment only · owner: `benjaminshafii`

This flag covers consented public and cloud Electron builds using the hosted US ingestion endpoint. It applies at the deployment level through **Everyone** in Admin → Features, since a launch can fail before a member signs in or an organization is known. Enterprise builds never persist or send these events. Browser previews and custom analytics hosts keep the existing transport.

When enabled, Electron queues events in its local profile, then retries failed sends. Once the renderer has confirmed analytics consent and the flag has been enabled on an installation, later launches can record startup checkpoints before the renderer loads. The next launch reports a leftover marker; quitting normally clears it. An installation that has never reached the renderer on this version has no prior consent state and cannot report a pre-renderer interruption.

To verify during rollout: open a consented desktop once with the flag on, go offline, trigger an event, quit and reopen, then reconnect. Check that the offline event arrives with its original timestamp and that renderer reloads keep the same `launch_id`. Force-stop the process and reopen: check for one `desktop_launch_unclean` linked to that previous launch. Check `desktop_launch_started`, `desktop_launch_unclean`, and `desktop_renderer_crashed` for expected volumes, and watch for changes in missing or duplicated events and startup time.

The kill switch restores the existing renderer transport and purges the durable queue and launch marker when the client receives it. Clients refresh at launch and every five minutes while running. Offline clients keep their last enabled state until they can refresh; queued events are retained for at most seven days of event age, with pruning on use. Opt-out clears the queue immediately and aborts in-flight delivery where possible. An already accepted request cannot be recalled. PostHog deduplicates retried events eventually, not synchronously; exports and recent queries can still briefly show duplicates.
