# Opus 5.5 review

Two read-only Claude Opus 5.5 reviews were performed before opening the PR.

## First review and fixes

| Finding | Resolution | Regression coverage |
| --- | --- | --- |
| Nested SVG anchors can overlap and duplicate plain text | Ignore anchor spans starting before the already-consumed plain-text cursor | Nested HTML/SVG links preserve text order and restore only the outer link |
| Folded plain-text revert interprets dollar replacement patterns | Use a replacement callback in the flag-on revert path | Both composers preserve `$$`, `$&`, dollar-backtick and dollar-apostrophe literally |
| Image syntax, escaped openers and blank-line labels produce ambiguous Markdown | Share a conservative boundary check between restoration and sent-message parsing | These cases remain plain text with no reported restored links |

The reviewer reproduced all three original failures and verified their fixes.

## Second review

Verdict: **approved for a PR, with no must-fix items left**. The reviewer reran
both non-native focused test files: **39 passed**, no failures. The native probe,
app typecheck and browser smoke are validated separately; the review did not count
the then-unfinished browser harness as passed evidence.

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
- Existing send/expand placeholder paths still use string replacements that can
  interpret dollar patterns. This PR fixes the newly introduced plain-text revert
  path only. A separate fix should address the older paths without silently
  changing the flag-off compatibility contract of this feature.
- Search highlights visible labels and prose, not destinations hidden behind labels.

The feature remains off by default. Existing test assertions were not weakened.
