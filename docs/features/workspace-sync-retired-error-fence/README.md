# Keep healthy replacement workspace connections

- Feature key: `workspaceSyncRetiredErrorFence`
- Deployments: cloud and self-hosted. Off by default.
- Owner: `benjaminshafii`

When the workspace sync watchdog replaces a stale connection, a late failure from the retired connection no longer triggers another reconnect. Errors from the current connection keep their existing retry behavior.

Enable the feature for a test organization in Den Admin. Run `pnpm --filter @openwork/app exec bun test tests/sync-stream-lifecycle.test.ts` to exercise the timing deterministically against the renderer's lifecycle, and monitor workspace stream phase changes and reconnect counts in the connection diagnostics. Turning off the flag restores the previous handling on subsequent errors without restarting an active stream or altering session data.

[Formal model and negative control](../../../specs/formal/desktop/README.md)
