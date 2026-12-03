# Portable clipboard compatibility checklist

## Acceptance target

Content and document structure, not identical pixels. Paragraphs must not become list items or run together, list order and nesting must remain understandable, loose lists must not gain oversized gaps between items in email clients, trailing blockquotes must render cleanly, and supported emphasis, links, code, and tables must survive without source-app styling or accidental HTML/Markdown punctuation. Unsupported destination features may degrade to readable content; record those differences explicitly. Do not inject empty paragraphs to tune one importer.

The destination's native paragraph and heading typography is the visual reference. Butterick's [space-between-paragraphs guidance](https://practicaltypography.com/space-between-paragraphs.html) is a sanity check for an owned layout, not a clipboard encoding rule. HTML [paragraphs](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/p) and [line breaks](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/br) have different semantics.

## Common fixture

Use the same synthetic source for every destination:

- Normal paragraph followed by a tight two-item unordered list, a loose unordered list (blank lines between items), a bold **Expected:** paragraph, and a sign-off paragraph with `<br>` line breaks.
- An ordered list with non-default start and a nested item, plus a multi-paragraph list item.
- A real heading, a horizontal rule, and a trailing blockquote at the end of the reply.
- Bold, italic, strikethrough, and a labelled HTTPS link.
- Literal inline and fenced code (including a runnable shell block), an inline video link, and a simple whole table (with its Expand control stripped) in a separate case if the destination lacks tables.
- A file link with a distinct label and relative path, plus a filename-matching label. Keep authored paths; never expand a relative path to a machine-specific absolute path.

The visual fixture uses one file-path example per line. Inline-code semantics remain covered by a separate code example and focused tests.

## Source routes

1. Select the whole rendered reply and use Cmd/Ctrl+C.
2. Click the real reply Copy button.
3. Click the real reply-menu Copy item.
4. Compare both HTML and plain payloads. Button and menu must match selected copy for the supported whole reply.
5. Try flag off, missing, unrendered, or stale prose, unsupported content, and rejected or unavailable rich-write APIs; require the exact existing Markdown fallback for message actions.
6. Verify no artificial empty paragraphs, styles, classes, private attributes, decorative images, or toolbar buttons (code Run/Wrap/Copy, quote Copy, table Expand). Confirm real `h1` through `h6`, `blockquote`, and `hr` tags rather than application-specific substitutes, unwrapped lone `<p>` inside loose `<li>`, and portable video link degradation.

## Destination matrix (current semantic candidate)

| Destination | Mode / theme | Loose lists & trailing blockquote | Rich paste | Plain-text paste | Client | Message ID | Date | Status / evidence |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Slack rich composer | Default | Not run | Not run | Not run | TBD | N/A | TBD | **Untested** for the semantic candidate. Prior one/two-separator experiments are superseded. |
| Microsoft Teams composer | Default | Not run | Not run | Not run | TBD | N/A | TBD | **Untested**; no provider or account access assumed. |
| Gmail | Compose | Passed | Passed | Not run | Chrome / macOS | Self-addressed test | 2026-12-03 | **Passed:** clean native Gmail font/color, tight and loose lists identical (no oversized `<p>` gaps), `<br>` sign-off preserved, trailing blockquote indented with no `Copy quote` button or inherited italics. |
| Gmail | Post-send rendered view (light mode) | Passed | Passed | Not run | Chrome / macOS | Self-addressed test | 2026-12-03 | **Passed:** post-send MIME `text/html` contains bare semantic tags (`<p>`, `<ul><li>`, `<br>`, `<blockquote>`) with zero `style=`/`class=` attributes; paragraphs, tight/loose lists, and trailing blockquote render cleanly and are not trimmed. |
| Gmail | Post-send rendered view (dark mode) | Passed | Passed | Not run | Chrome / macOS | Self-addressed test | 2026-12-03 | **Passed:** copied from dark-mode source (`#111` background, light text); post-send MIME `text/html` is byte-for-byte identical to light mode and renders as legible native black text on Gmail's background. |
| Outlook | Compose | Not run | Not run | Not run | TBD | TBD | TBD | **Untested**; no draft created or message sent. |
| Outlook | Post-send rendered view (light mode) | Not run | Not run | Not run | TBD | TBD | TBD | **Untested**; verify sent message rendering in light mode, including loose lists and trailing blockquote. |
| Outlook | Post-send rendered view (dark mode) | Not run | Not run | Not run | TBD | TBD | TBD | **Untested**; verify sent message rendering in dark mode, including color legibility, loose lists, and trailing blockquote. |
| Google Docs | Default | Not run | Not run | Not run | TBD | N/A | TBD | **Untested**; no document created or edited. |
| Microsoft Word | Default | Not run | Not run | Not run | TBD | N/A | TBD | **Untested**; no document created or edited. |
| Notion | Default | Not run | Not run | Not run | TBD | N/A | TBD | **Untested**; no page created or edited. |
| Apple Notes | Default | Not run | Not run | Not run | TBD | N/A | TBD | **Untested**; no note created or edited. |

Passing serializer tests, a browser contenteditable round-trip, or a Quill simulation is **not** a pass for any row above. A successful write to the native clipboard is source evidence only, not a destination verdict.

## Record each run

Record source commit, local flag scope, client (application, version, and platform), message ID (for email send/receive verification), date, exact copy route, rich or plain paste mode, light or dark theme, a destination screenshot or retained unsent/local document, loose-list and trailing-blockquote checks, supported-feature differences, and any fallback. Keep the same content and viewport/zoom when comparing.

- **Passed:** observed content, structure, and formatting meet the target.
- **Failed:** observed content loss, wrong structure, or unacceptable formatting.
- **Untested:** not exercised or unavailable. State the missing access or application instead of inferring success.
- **Blocked:** attempted, but a specific permission or technical barrier prevented a verdict.

Use local, unsent, or internal self-addressed test fixtures where possible. No external recipients, channels, or people; no sign-in, setup, sending, or sharing is implied by this checklist.

The feature remains default off; this checklist must not be described as a completed compatibility matrix.
