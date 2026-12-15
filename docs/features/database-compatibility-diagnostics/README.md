# Database compatibility diagnostics

`databaseCompatibilityDiagnostics` (self-hosted only, off by default) · owner: `yomgui`.

Enable the feature for a test installation with Helm `config.features.databaseCompatibilityDiagnostics: true` and open **Settings → Diagnostics → Installation → Database compatibility** as an installation admin. The same facts are included when the operator manually copies a support report. A workspace owner without installation access cannot see them.

The check uses the existing MySQL application pool. It reports known engine, time zone and encoding values and one aggregate count. Unsupported values or a failed check are shown as unknown; warnings do not change readiness or strict Diagnostics status. No query errors, server banners, database identifiers or data rows leave the check. It does not send telemetry.

Turning off the flag removes the row and its warnings and stops new probes. During rollout, check that opening Diagnostics shows results on a known-good installation without affecting the existing Database readiness row.
