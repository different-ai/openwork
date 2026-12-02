# Keep open cloud workspaces running

- **Feature key:** `keepConnectedCloudWorkspacesAwake`
- **Deployments:** cloud and self-hosted
- **Default:** off
- **Author:** @edahlseng

## What changes

Den stops an OpenWork Web cloud workspace (a Daytona sandbox) once its worker's
`last_active_at` is older than `CLOUD_IDLE_STOP_MINUTES` (default 30). Before
stopping, the idle-stop loop asks the instance whether it may be interrupted
(`GET /runtime/activity`). Today only running sessions and pending approvals
count as busy, so a workspace a member has open in the browser, but is not
chatting in, is stopped. The member's next request wakes it again.

With this feature on, the idle-stop loop also treats an instance that reports
`connectedClients > 0` as busy (`reason: "connected_clients"`), and leaves it
running. Updates (`trigger: "update"`) are unaffected.

The flag is checked per organization in the background idle-stop loop
(`stopIdleCloudWorkers` in `ee/apps/den-api/src/workers/cloud-lifecycle.ts`).
No member override applies, because the loop acts for the organization.

## Who it affects

Organizations using OpenWork Web cloud workspaces. Members keep their
workspace while the tab is open, and lose the "Connecting to your workspace…"
wait and disconnects caused by idle stops.

## Cost

A tab left open keeps its sandbox running, so Daytona usage can rise. Daytona's
own auto-stop (`DAYTONA_SANDBOX_AUTO_STOP_INTERVAL`) still applies.

## How to try it

1. Turn it on for one organization in `/admin` › organization › Features.
2. Open a cloud workspace and leave it idle for longer than
   `CLOUD_IDLE_STOP_MINUTES`.
3. den-api logs `cloud interrupt decision` with `trigger=idle_stop`,
   `verdict=busy` and `reason=connected_clients`, and the workspace stays up.

## Turning it off

The next idle-stop cycle (60s by default) uses the old rule. Workspaces with no
recent chat activity may then be stopped. No data changes.

## What to watch

- den-api `cloud interrupt decision` logs: count of `reason=connected_clients`.
- Daytona sandbox hours for the organization.
