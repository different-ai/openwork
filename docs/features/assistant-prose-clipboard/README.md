# Portable reply copying

- **Feature:** `assistantProseClipboard`
- **Deployments:** cloud and self-hosted, **off by default**
- **Owner:** `yomgui`

## Goal

Preserve document structure and readable content when reply text moves between applications. The destination owns its normal typography. This is not a promise of pixel-identical spacing or a blank line of a particular height in every editor.

The clipboard contains clean semantic HTML plus readable plain text. There are **no generated empty paragraphs, margin resets, source-app fonts or colors, layout classes, or destination-specific spacing rules**. Real headings remain headings; real quotes remain blockquotes. A destination may map unsupported structures to its own supported formatting.

## Selected-copy scope

Only assistant prose contributes. Tool and reasoning UI, inputs, user messages, and the composer retain native selection-copy behavior. Trusted React-owned prose boundaries prevent nested or raw HTML from declaring activity to be prose. Missing or unreachable feature state is off. The flag can be turned off using existing feature controls; conversations and already-copied data are not migrated or rewritten.

## Message actions

The Copy button and Copy menu item reuse the same serializer and semantic fragment assembly as selected copy. React-owned refs register the committed rendered source, so missing, virtualized, collapsed, or selection-stale DOM cannot silently become a partial reply copy. Reply-level Cmd/Ctrl+C spans physical messages and expanded steps/answer halves without including activity UI.

With the flag on, one `ClipboardItem` writes HTML and plain text together. Missing, unsupported, or stale DOM, unavailable APIs, constructor errors, or rejected rich writes fall back to the exact previous Markdown `writeText` behavior. Flag off never reads prose or uses rich-write APIs. User-message Copy remains Markdown; code Copy and quote Copy buttons are unchanged. There is no extra source-only menu action.

The enabled menu action waits one animation frame for dismissal before reading the background reply, because modal menus temporarily mark the reply `aria-hidden`. This scheduling does not weaken hidden-content rejection or delay the flag-off path. Native clipboard and source-route checks do not count as destination-matrix passes.

## HTML and plain text

Supported HTML includes paragraphs, `h1` through `h6`, ordered and unordered lists, emphasis and strikethrough, links, blockquotes, horizontal rules, literal code and preformatted blocks, and simple tables. The serializer reconstructs supported selected DOM; it does not export computed page markup.

- **Renderer controls stripped:** decorative favicons, GitHub reference glyphs, file-chip icons and Open-with chevrons, code-block Run/Wrap/Copy buttons, quote Copy buttons, and table Expand buttons (`button[data-openwork-table-expand]` directly inside `div[data-openwork-table]`) are omitted. Search highlights keep their text without `<mark>`.
- **Loose lists unwrapped:** when an `<li>` contains a single `<p>` child (or a single `<p>` followed only by nested `<ul>` or `<ol>` lists), that lone `<p>` is unwrapped into inline children in the emitted HTML so email clients do not insert oversized gaps between bullets. Multi-paragraph list items (`<li><p>First</p><p>Second</p></li>`) keep their `<p>` wrappers untouched.
- **Inline videos degraded:** `span[data-openwork-video]` degrades to its portable destination (a remote `http`/`https` `<a>` link or a local `<code>path</code>`), omitting the `<video>` element and hidden fallback node. Malformed video wrappers without a valid destination fall back conservatively.
- **Links and local paths:** HTTP, HTTPS, `mailto`, and `tel` destinations remain links. Invalid or unsupported schemes degrade locally to their selected label. A local file link becomes `label (<code>path</code>)`; a matching filename or path label reduces to `<code>path</code>`. The destination is the exact Markdown-written path, never a contextual absolute-path expansion. Inline code keeps its written text, not resolved metadata.

Plain text uses blank lines between blocks, list markers and source numbering, useful link destinations, quoted text, literal code whitespace, and tab-separated table cells. This is readable text, not a second Markdown-source converter.

## Conservative fallback

Flag off, missing clipboard data, empty, multiple, or outside selections, unsupported content, or errors retain native copy without cancellation. Both complete clipboard formats must be built and written before cancellation.

Math, content images and diagrams, task checkboxes, mentions and session references, and partial or spanning tables remain native rather than silently losing meaning. An image-only prose group is not treated as empty. Hidden roots or ancestors, invalid nesting, reversed or non-decimal lists, and descendant-only nested-list selections that would invent empty parent items remain native. Simple tables require enclosing DOM boundaries, and copying a table Expand, quote Copy, or code toolbar button on its own stays native.

## Verification and compatibility

Focused serializer and React integration tests check structure, selection boundaries, supported content, written paths, presentation stripping, and safe fallback. Source, browser, and native-clipboard evidence is distinct from destination-paste evidence.

See [the compatibility checklist](compatibility.md). Slack, Teams, Gmail (compose and post-send light/dark rendered view), Outlook (compose and post-send light/dark rendered view), Google Docs, Word, Notion, and Apple Notes must be tested explicitly before broad compatibility is claimed. Unavailable destinations are **untested**, not passed. Keep this feature off while that matrix is incomplete.

## Superseded experiments

Earlier Slack experiments used artificial one-paragraph or two-empty-paragraph spacing and heading/quote downgrades. Those are not the portable default. Their live outcomes do not validate this semantic candidate.

Do not log real clipboard contents or add a global copy listener for diagnostics.
