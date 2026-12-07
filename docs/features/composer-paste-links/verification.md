# Paste links: verification

Feature: `composerPasteLinks`, off by default. The feature started from
`origin/dev` at `eb335a99047c75740657e359b1109b4bb8ddc149`; the PR is rebased onto
`2f6dbb8cba41655ab9f6fdc7d3b523931bba7657` before the final verification run.

## Focused checks

Run from the dedicated worktree with Node 24.22.1 and Bun 1.4.5 available.
No Git environment overrides are needed or used.

```sh
mise exec node@24.22.1 -- pnpm --dir evals exec vitest run --config ../apps/app/tests/composer-paste-links/vitest.config.ts
mise exec node@24.22.1 -- pnpm --filter @openwork/app typecheck
mise exec node@24.22.1 bun@1.4.5 -- pnpm --dir apps/app exec bun test --isolate tests/composer-focus-on-open.test.tsx tests/composer-session-reference-picker.test.tsx tests/sent-message-chips-render.test.tsx tests/sent-message-tokens.test.ts
PATH="$PWD/apps/server/node_modules/.bin:$PATH" mise exec node@24.22.1 bun@1.4.5 -- pnpm check
```

The extra PATH entry exposes the existing workspace-installed `tsx` to the
repository-wide product analytics check without adding a dependency.

The focused suite has **40 tests**, including the native probe. The two non-native
files have **39 tests**. The existing composer/sent-message regression files pass
**26 tests**. App typecheck passes. The repository-wide check passes all 23
available checks; API-contract is skipped because local MySQL is unavailable.

Tests use `test` from `@openwork/testkit` and record local evidence under
`evals/results/test-runs/`. They live under `apps/app/tests/` because current
`origin/dev` has retired `evals/specs/`; the focused config reuses the evals runner.
Existing test assertions changed: **none**.

## Coverage

- Plain-text alignment, repeated/nested labels, whitespace, multiple links and entities.
- Full-page navigation/footer filtering and navigation-only selections.
- Code/pre anchors, fenced/inline code cursors, unsafe schemes and Markdown boundaries.
- Hidden ancestors/descendants, hidden-label collisions, parser fallback and size cap.
- Google Sheets TSV, bare-URL deduplication and Edge-style rich-link clipboard data.
- React/Lexical session and new-task composers, with the flag on/off.
- Shift+Cmd/Ctrl+V, plain-only payloads, Office companion images and image-only copies.
- Link-count chips, pre-expansion overflow measurement, inline/folded reversion,
  literal dollar patterns, stale-action protection and replacement of selected text.
- Sent labels, favicons, URL titles, search highlights, faithful Copy/Edit payloads
  and expanded sent-paste previews.
- Hidden, isolated Electron 45.5.0 on macOS: Paste retains HTML while Paste and
  Match Style exposes only `text/plain`. The clipboard snapshot stays in memory
  and is restored unless the person copied something else meanwhile.

Four flag-off cases also passed against the original composer, editor and
message-list sources. The control confirmed that the existing Office synthetic
path can attach a PNG and insert plain text; the enabled path uses text only.

The existing regressions caught an introduced auth-provider requirement in the
shared composer. Feature resolution now stays in the session/new-task owners and
is passed down, preserving standalone and flag-off callers without test changes.

## Real-browser smoke

The isolated source app now starts with its pinned OpenCode v1.18.33 binary.
The earlier startup failure used this machine's incompatible default v2 CLI.
After preparing the integrity-verified v1 binary at the path below:

```sh
OPENWORK_OPENCODE_BIN="$PWD/tmp/composer-paste-tools/opencode" OPENWORK_VITE_CACHE_DIR="$PWD/tmp/composer-paste-tools/vite-cache" mise exec node@24.22.1 bun@1.4.5 -- pnpm world up dev-app-web --detach -- --browser --replace
OPENWORK_PASTE_CDP_URL=http://127.0.0.1:<printed-cdp-port> mise exec node@24.22.1 -- pnpm --dir evals exec vitest run --config ../apps/app/tests/composer-paste-links/browser.config.ts
mise exec node@24.22.1 bun@1.4.5 -- pnpm world down dev-app-web
```

The separate browser test attaches only to the explicitly supplied isolated CDP
URL. It supplies controlled public deployment-feature responses, dispatches paste
payloads at the real composer, and asserts visible paragraph text, the toast action,
the 40-link chip and plain-text recovery without discarding the preceding draft.
Screenshots are recorded through the ambient testkit evidence path. The ordinary
focused config excludes this separately invoked browser test rather than hiding a
missing browser behind a skipped test.

This is real app integration evidence with simulated paste payloads, not proof of
native external-application clipboard compatibility or a model round trip. The
native macOS command probe is separate. Windows/Linux native clipboards, macOS's
actual Shift-paste keystroke and external Office/browser matrices remain untested.

## Review and rollout

See [the two Opus 5.5 reviews and tracked follow-ups](review.md). The reviewer
reproduced the three required corrections and approved the revised code for a PR.
The existing send/expand dollar-replacement behavior remains a separate follow-up
to preserve this feature's exact flag-off contract.

Read-only remote/automation transcripts and compact non-session text composers
retain their existing behavior. Keep the feature off until the broader clipboard
matrix and the documented non-blocking follow-ups are evaluated for rollout.
