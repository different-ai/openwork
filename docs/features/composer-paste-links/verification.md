# Paste links: local verification

Base: `origin/dev` at `eb335a99047c75740657e359b1109b4bb8ddc149`.
Feature: `composerPasteLinks`, off by default.

## Commands

Run from the dedicated worktree with Node 24.22.1 and Bun 1.4.5 available.
No Git environment overrides are needed or used.

```sh
mise exec node@24.22.1 -- pnpm --dir evals exec vitest run --config ../apps/app/tests/composer-paste-links/vitest.config.ts
mise exec node@24.22.1 -- pnpm --filter @openwork/app typecheck
mise exec node@24.22.1 bun@1.4.5 -- pnpm --dir apps/app exec bun test --isolate tests/composer-focus-on-open.test.tsx tests/composer-session-reference-picker.test.tsx tests/sent-message-chips-render.test.tsx tests/sent-message-tokens.test.ts
PATH="$PWD/apps/server/node_modules/.bin:$PATH" mise exec node@24.22.1 bun@1.4.5 -- pnpm check
```

The extra PATH entry makes the existing workspace-installed `tsx` available to
the repository-wide product analytics check without adding a dependency.

## Coverage

The focused suite uses `test` from `@openwork/testkit` and records local evidence
under `evals/results/test-runs/`. Tests live under `apps/app/tests/` because current
`origin/dev` has retired `evals/specs/`; the focused config reuses the evals runner.

- HTML/plain-text alignment, repeated labels, whitespace, multiple links and entities.
- Navigation/footer filtering and selection limited to a navigation region.
- Code/pre anchors, fenced and inline code at the cursor, and unsafe destinations.
- Hidden ancestors/descendants, hidden-label collisions, parser fallback and size cap.
- Google Sheets TSV, bare-URL deduplication and Edge-style rich-link clipboard data.
- Real React/Lexical session and new-task composer paste paths, with the flag on/off.
- Shift+Cmd/Ctrl+V, plain-only payloads, Office companion images and ordinary image copies.
- Link-count chips, pre-expansion overflow measurement, inline/folded reversion,
  stale-action protection and replacement of the actual selected text.
- User-message labels, favicons, hover titles, search highlights, safe destinations,
  original Copy/Edit payloads and expanded sent-paste previews.
- A hidden, isolated Electron 45.5.0 process verifies native macOS Paste retains
  HTML while Paste and Match Style exposes only `text/plain`. Its clipboard snapshot
  stays in memory and is restored unless the person copied something else meanwhile.

Changes to existing test assertions: **none**. All focused tests and fixtures are new.

Four flag-off cases were also run against the original `origin/dev` composer,
editor and message-list sources as a control. That control confirmed the existing
Office synthetic-event behavior can attach the companion PNG and insert plain text;
the enabled path deliberately uses text without attaching the companion image.

## Results and remaining checks

The focused suite passes **36 tests across 3 files**, with no failures or skips.
The existing composer-focus, session-reference and sent-message regression files
pass **26 tests**, with no failures. The app typecheck passes. The repository-wide
check passes all 23 available checks; API-contract is skipped because local MySQL
is unavailable.

The existing regression suite caught an introduced authentication-provider
requirement in the shared composer. Feature resolution now stays in the session
and new-task owners and is passed into the shared composer, preserving standalone
and flag-off callers without changing any existing tests.

Full-app visual smoke is not claimed: the isolated development world failed engine
readiness. The managed engine emitted a startup line the current launcher did not
recognize; a separate v2-only attempt also did not reach engine readiness. Real
React/Lexical component assertions and the native Electron clipboard probe passed,
but they do not substitute for a full-app screenshot or end-to-end user journey.

Native Windows/Linux clipboard behavior and external Word/Excel/browser application
matrices remain untested. Read-only remote/automation transcripts and compact
non-session text composers retain their existing behavior; the parser is enabled
on the main session transcript, and paste restoration on session/new-task composers.
Keep the flag off until review and broader clipboard/visual validation are complete.

The shared Git-config incident during the earlier verification attempt was reported
to the requester. The requester repaired the shared configuration and confirmed
normal Git commands are safe; subsequent checks use no Git environment overrides.
No push or pull request is part of this change.
