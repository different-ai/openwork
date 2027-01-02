# Database compatibility diagnostics

`databaseCompatibilityDiagnostics` (self-hosted only, off by default) · owner: `yomgui`.

Enable the feature for a test installation with Helm `config.features.databaseCompatibilityDiagnostics: true` and open **Settings → Diagnostics → Installation → Database compatibility** as an installation admin. The same facts are included when the operator manually copies a support report. A workspace owner without installation access cannot see them.

The check uses the existing MySQL application pool. It reports known engine, time zone and encoding values and one count for text columns in the current database. Aurora reports its own release version. A session using `SYSTEM` is shown as UTC only when the database reports a recognized UTC system setting. Other `SYSTEM` settings stay unverified; the check does not infer UTC from a current offset or an ambiguous abbreviation. The PlanetScale HTTP driver does not expose the app's MySQL session, so the row says it is not available rather than trying another connection.

A failed probe is shown as unknown. Results, including failures, are shared for up to 30 seconds per Den process. Warnings do not change readiness or strict Diagnostics status. No query errors, server banners, database identifiers or data rows leave the check. It does not send telemetry.

Turning off the flag removes the row and its warnings and stops new probes. During rollout, check that opening Diagnostics shows results on a known-good installation without affecting the existing Database readiness row.
