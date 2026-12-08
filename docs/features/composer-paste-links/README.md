# Keep pasted links

- **Feature:** `composerPasteLinks`
- **Deployments:** cloud and self-hosted, **off by default**
- **Owner:** `yomgui`

Normal paste in the session and new-task composers preserves meaningful HTTP,
HTTPS and email links as Markdown. Plain text remains the source of every label
and all surrounding content. HTML is parsed in an inert document, never mounted;
unsafe destinations, code anchors, supported inline-hidden content and full-page
navigation links are not restored. Captures larger than 1,000,000 characters or whose visible
text does not align fall back to the original plain text. No page styles or
structural Markdown are imported. Visibility checks cover supported inline hiding
declarations, not arbitrary class-based or off-screen styles; text alignment still
prevents HTML-only text from entering the prompt. Ambiguous Markdown boundaries
(image syntax, escaped link openers and blank-line labels) remain plain text.

Cmd/Ctrl+Shift+V bypasses conversion. Electron's native Paste and Match Style
supplies a plain-text-only clipboard event, which also bypasses conversion. Code
fences and inline backticks remain literal. Office text with an RTF representation
and companion images takes the text path; ordinary image-only copy still attaches.

Long pastes fold using the original text's measured size, with quiet line/link
counts in their chip. There is no toast, extra button or added visual chrome.
Immediately after a paste that actually restores links, native Cmd/Ctrl+Z first
reverts that pasted segment to its original plain text; a long paste remains a
plain-text chip with only its line count. The second Undo returns to the exact
pre-paste draft and selection. Surrounding text and dollar patterns stay literal.
Native Redo restores the plain and linked states in order. Typing or editing after
the paste cancels the special first step and leaves normal Lexical history in
control. Pastes that restore no links, and all flag-off pastes, retain their
existing Undo behavior. Undo never changes an already sent message.

Sent user bubbles display Markdown link labels with safe destinations, favicons
and URL titles, while copy and edit keep the original Markdown. Search highlights
remain visible in labels; destinations hidden behind labels are not independently
highlighted by search. With the flag off, paste and user-message rendering keep
the existing plain-text behavior. Missing or unreachable feature state is off.

This is link restoration only, not general HTML-to-Markdown conversion. External
application and native clipboard compatibility must be validated before rollout.
