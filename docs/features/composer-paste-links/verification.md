# Paste links: verification

Feature: `composerPasteLinks`, **off by default**. The PR starts from `origin/dev`
at `eb335a99047c75740657e359b1109b4bb8ddc149` and was rebased onto
`2f6dbb8cba41655ab9f6fdc7d3b523931bba7657` for the original proof. The final design
revision removes the restoration toast and uses native two-step Undo. Its current
rebased base, exact final-head test runs, Opus approval and screenshots are
published on PR #8135, rather than binding this source document to a commit that
it would itself change.

## Focused checks

Run from the dedicated worktree with Node 24.22.1 and Bun 1.4.5 available. No Git
directory/worktree environment overrides are needed or used.

```sh
mise exec node@24.22.1 -- pnpm --dir evals exec vitest run --config ../apps/app/tests/composer-paste-links/vitest.config.ts
mise exec node@24.22.1 -- pnpm --filter @openwork/app typecheck
mise exec node@24.22.1 bun@1.4.5 -- pnpm --dir apps/app exec bun test --isolate tests/composer-focus-on-open.test.tsx tests/composer-session-reference-picker.test.tsx tests/sent-message-chips-render.test.tsx tests/sent-message-tokens.test.ts
PATH="$PWD/apps/server/node_modules/.bin:$PATH" mise exec node@24.22.1 bun@1.4.5 -- pnpm check
mise exec node@24.22.1 -- pnpm features:sync
```

The focused suite has **51 tests**: 50 unit/component tests and one isolated native
Electron probe. The existing composer/sent-message regression files have 26 tests.
If a fresh dependency install has not prepared Electron's executable, run
`mise exec node@24.22.1 -- node apps/desktop/node_modules/electron/install.js`
before the native probe. A missing executable is a setup failure, not a skip or a
passing native test. The extra PATH entry for the repository-wide check exposes
its existing workspace-installed `tsx` without adding a dependency. The ordinary
pre-push hook runs `scripts/check.mjs`; do not bypass it.

Tests import `test` from `@openwork/testkit` and record commit-bound evidence under
`evals/results/test-runs/`. These focused files live under `apps/app/tests/` and
reuse the evals runner. Existing flag-OFF component test blocks remain
byte-for-byte unchanged; enabled recovery tests now invoke the editor's native
Undo command instead of an obsolete toast callback. No existing composer or
sent-message regression assertion is weakened.

## Coverage

- Plain-text alignment, repeated/nested labels, whitespace, multiple links and entities.
- Full-page navigation/footer filtering and navigation-only selections.
- Code/pre anchors, fenced/inline code cursors, unsafe schemes and Markdown boundaries.
- Hidden ancestors/descendants, hidden-label collisions, parser fallback and size cap.
- Google Sheets TSV, bare-URL deduplication and Edge-style rich-link clipboard data.
- Both real React/Lexical composer owners, flag on/off, and **zero restoration toast**.
- Inline and folded two-step native Undo in both owners: linked paste → original
  plain text/plain chip → exact pre-paste draft and replaced selection.
- Surrounding draft, literal `$$`, `$&`, dollar-backtick and dollar-apostrophe;
  native Redo restores plain then linked states with their original chip payloads.
- An intervening content edit cancels special recovery and resumes normal Lexical
  history. Pastes that restore no links keep ordinary one-step Undo.
- Shift+Cmd/Ctrl+V, plain-only payloads, Office companion images and image-only copies.
- Quiet link-count chips and original-text overflow measurement before URL expansion.
- Sent labels, favicons, URL titles, search highlights, faithful Copy/Edit payloads
  and expanded sent-paste previews.
- Hidden isolated Electron 45.5.0 on macOS: Paste retains HTML while Paste and
  Match Style exposes only `text/plain`. Its clipboard snapshot stays in memory
  and is restored unless the person copied something else meanwhile.

## Isolated browser setup

The source app uses the pinned **OpenCode v1.18.33**, not this machine's default
v2 CLI. Prepare its integrity-verified binary at `tmp/composer-paste-tools/opencode`
using the hashes in `apps/desktop/scripts/opencode-v1-artifacts.json`.

Keep test configuration, data, credentials and provider traffic isolated. A local
verification provider can acknowledge the received text; its response is not a
production model-quality claim. Disable automatic v2 upgrade for this v1 lane.
With the pinned tool versions already installed, this recipe resolves executable
paths before changing XDG directories, avoiding user-provider imports and mise
shim lookups in an empty test data directory:

```sh
NODE_BIN="$(mise where node@24.22.1)/bin"
BUN_BIN="$(mise where bun@1.4.5)/bin"
PNPM_BIN="$(dirname "$(mise which pnpm)")"
PATH="$NODE_BIN:$BUN_BIN:$PNPM_BIN:$PATH" \
OPENWORK_ENGINE_AUTO_UPGRADE=0 OPENWORK_ENGINE_V2_PREVIEW=0 \
OPENCODE_CONFIG_DIR="$PWD/tmp/composer-paste-tools/proof-config" \
XDG_CONFIG_HOME="$PWD/tmp/composer-paste-tools/xdg-config" \
XDG_DATA_HOME="$PWD/tmp/composer-paste-tools/xdg-data" \
OPENWORK_OPENCODE_BIN="$PWD/tmp/composer-paste-tools/opencode" \
OPENWORK_VITE_CACHE_DIR="$PWD/tmp/composer-paste-tools/vite-cache" \
"$NODE_BIN/node" evals/bin/world.mjs up dev-app-web --detach -- --browser --replace

OPENWORK_PASTE_CDP_URL=http://127.0.0.1:<printed-cdp-port> mise exec node@24.22.1 -- pnpm --dir evals exec vitest run --config ../apps/app/tests/composer-paste-links/browser.config.ts
mise exec node@24.22.1 bun@1.4.5 -- pnpm world down dev-app-web
```

The separate browser smoke attaches only to the explicitly supplied isolated CDP
URL. It controls public deployment-feature responses and supplies deterministic
paste payloads, then asserts clean composers, no Sonner restoration toast,
keyboard Cmd/Ctrl+Z twice, native Redo twice, folded plain-chip recovery and
unchanged flag-off behavior. It records assertions, not ungraded screenshots.
This controlled integration test is not by itself external-webpage clipboard proof.

## Mandatory final-head real-webpage proof

After the signed revision passes fresh read-only Opus 5.5 review and is pushed,
repeat this against the final pushed SHA in the isolated source app:

1. Open the live Python tutorial (or another real public page). Select its actual
   rendered prose with three meaningful link labels. Use real browser Copy, not
   a synthetic ClipboardEvent or constructed DataTransfer. Read and record the
   browser-created `text/plain`, `text/html` and exact hrefs without rewriting them.
2. Flag OFF, clean composer: paste, capture plain text, send, capture a user
   bubble with no clickable links and verify no destinations in its submitted text.
3. Flag ON, clean composer, identical clipboard: paste and capture Markdown with
   **zero toast**. First native Cmd/Ctrl+Z gives exact plain text; second gives the
   exact pre-paste draft/selection. Capture both. Native Redo twice restores the
   linked paste. Send it and capture clickable labels with loaded favicons; check
   every DOM href and the full Markdown in the actual submitted/provider payload.
4. From another empty composer, copy a real long multi-link selection. Capture
   exactly one clean line/link chip, first Undo's plain line-only chip, second
   Undo's pre-paste draft, and clean Redo. Repeat machine assertions in the session
   composer as well as new-task composer; no concatenated leftovers in captures.
5. Read every delivered PNG at native resolution; reject clipped text, overlaps,
   stray panels and any restoration toast. Preserve originals and record matched
   viewport/zoom/theme/actor, SHA, assertions, image hashes and any crops.
6. Host reviewed PNGs with upload-photo/Vercel Blob or GitHub assets. Embed them
   directly in the PR body with state captions and a Before/After table, and
   replace the stale verification comment with final-SHA evidence for every test.

The earlier real-webpage proof for `a03965e197` demonstrates the superseded toast
design only. It must not be presented as evidence for the new Undo revision.
Public hosted assets may remain historical; current PR evidence must point to the
new head. Do not merge as part of this verification task.

## Review and rollout

See [historical findings, the approved design revision and remaining follow-ups](review.md).
The fresh Opus verdict and its exact reviewed signed commit are recorded on the PR.
Read-only remote/automation transcripts and compact non-session text composers
retain their existing behavior. Keep the feature off until the broader native
clipboard matrix and non-blocking follow-ups have been evaluated. Windows/Linux
native clipboards and external Office/Safari compatibility are not established by
this macOS Chromium lane.
