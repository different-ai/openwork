# Opus 5.5 review

Two historical read-only Claude Opus 5.5 reviews were performed before opening
the PR. They reviewed the earlier toast-based recovery design, not the native
Undo revision below. Fresh read-only Opus approval on the signed revision is a
required pre-push gate; its exact commit-bound verdict is recorded on PR #8135.

## First review and fixes

| Finding | Resolution | Regression coverage |
| --- | --- | --- |
| Nested SVG anchors can overlap and duplicate plain text | Ignore anchor spans starting before the already-consumed plain-text cursor | Nested HTML/SVG links preserve text order and restore only the outer link |
| Folded plain-text revert interprets dollar replacement patterns | Originally fixed with a replacement callback; native Undo now inserts the original text as nodes | Both composers preserve `$$`, `$&`, dollar-backtick and dollar-apostrophe literally |
| Image syntax, escaped openers and blank-line labels produce ambiguous Markdown | Share a conservative boundary check between restoration and sent-message parsing | These cases remain plain text with no reported restored links |

The reviewer reproduced all three original failures and verified their fixes.

## Second review

Verdict: **approved for a PR, with no must-fix items left**. The reviewer reran
both non-native focused test files: **39 passed**, no failures. The native probe,
app typecheck and browser smoke are validated separately; the review did not count
the then-unfinished browser harness as passed evidence.

## Approved design revision: quiet, native two-step Undo

Guillaume approved removing the Sonner restoration toast and its action/callback
plumbing (DESIGN.md P1, P7, P8, C2, V2, V6 and S6). Folded pastes keep only their
in-place line/link metadata; no new visual control or animation is introduced.

For a flag-on paste that restored links, the first native Undo command changes the
pasted segment to its original plain text (or plain chip); the next native Undo
restores the exact pre-paste draft and selection. Native Redo walks back through
those same plain and linked states. An intervening content edit cancels the
special first step. Shift-paste and Paste and Match Style still insert plain text
directly. The flag-off paste path and assertions are unchanged.

The implementation uses the editor's existing Undo command and Lexical history,
not a parallel shortcut handler. The pre-paste state keeps the actual replaced
selection; plain restoration uses node insertion rather than replacement-string
substitution, so dollar patterns remain literal. Chip payloads are kept available
for native Redo. Fresh Opus review caught a must-fix in first-Undo plain-chip
sending: legacy string replacement could reinterpret dollar patterns. Chips
registered through the editor-owned linked path are now marked for literal
replacement, including their plain Undo state; new send/resolved-text tests cover
both owners. Unmarked legacy chips retain their existing behavior.
Component coverage exercises inline and folded pastes in both
owners, selection replacement, dollar patterns, editing, Undo and Redo. The browser
smoke also checks zero restoration toast and real keyboard Undo.

## Non-blocking follow-ups before broad rollout

- The sent-link parser and legacy bubble renderer have different code-token rules
  for stray backticks and indented code. Unescaped nested label brackets can also
  produce a cosmetic citation-label mismatch.
- Validate mixed text/images and image-only Office copies natively. The enabled
  text-plus-RTF companion-image path intentionally prioritizes text.
- Consider clearer treatment of URL-shaped labels that name a different host from
  their destination. The current bubble exposes the actual destination in its
  favicon and URL title.
- Inline visibility checks cannot resolve arbitrary external CSS, off-screen or
  clipped styles. Labels and surrounding content still come only from plain text.
- Avoid repeated code-prefix scans and memoize sent-link parsing for unusually
  large messages with many links.
- Editing a sent pasted-text part rebuilds its chip without the restored-link count.
- Check actual keyboard shortcuts and clipboard payloads on Windows/Linux and
  Cmd+Shift+V on macOS; the macOS native probe verifies Paste and Match Style's
  command, not its keystroke.
- Unmarked legacy send/expand placeholder paths still use string replacements
  that can interpret dollar patterns. Editor-owned linked chips and their plain
  Undo chips now resolve literally. A separate fix should address the older paths
  without silently changing the flag-off compatibility contract of this feature.
- Search highlights visible labels and prose, not destinations hidden behind labels.

The feature remains off by default. Existing test assertions were not weakened.
