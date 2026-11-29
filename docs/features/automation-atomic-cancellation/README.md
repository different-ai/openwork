# Preserve Automation outcomes on cancellation

- **Feature:** `automationAtomicCancellation` (cloud and self-hosted; off by default)
- **Owner:** `benjaminshafii`

When an owner cancels, Den checks the run's current state as it writes the change. Queued runs cancel immediately; running runs receive a cancellation request; finished runs keep their recorded outcome. Cancellation of running work remains best-effort.

Try in a test organization: enable the feature, cancel a queued run, and check that it ends as Cancelled. Cancel a running desktop Automation and verify that its runner gets the cancellation. If the run finishes first, verify that its completed result and finish time stay the same. Watch Automation run history and cancel endpoint errors during rollout.

Turning the feature off restores the old cancellation write path for new requests. No migration or result backfill is needed.
