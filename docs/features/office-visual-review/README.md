# Office previews and slide review

`officeVisualReview` · included on Cloud · opt-in on self-hosted · owner: benjaminshafii

On self-hosted deployments, enable only for a test member first. Open a PPTX, POTX, DOCX or XLSX in desktop chat or Workbot. The shared viewer reads file bytes in the browser. Check the picture, thumbnails, next slide, keyboard navigation, zoom and fullscreen. Switch to the alternate preview or spreadsheet editor. The viewer is read-only: it does not convert the original or replace the download. Font substitution, advanced effects and chart layout can differ from Office.

## Document delivery

The same switch changes how desktop V2 and Workbot agents are asked to deliver substantial reports, briefs and plans. The file stays in the workspace. The person sees a document title and Open action instead of a storage path. Explicit format requests still win; short questions stay in chat. Workbot shows the document in its existing artifact reader. In desktop chat, a single eligible Markdown link from a newly completed reply can open beside the conversation after workspace verification. History, an occupied panel, drafts and multiple links should not open a new reader. Turn the switch off to restore the normal instructions and file links.

Test with a report in `reports/` that includes a heading, table and list. Check the excerpt, open the document, copy rendered text, and try Print or save as PDF in a supported web browser. The print view excludes the conversation; images and diagrams may be represented by text. Explicit file downloads still use the original document. This is not a new sharing or revision-storage service.

![Report and document card](report.png)

When a finished reply ends with a list that contains only file links, the list is shown as one group of files without bullets: documents as title cards, pictures as thumbnails, other files and folders as rows. Lists that mix files with text keep their bullets.

![A reply's files shown as one group](file-group.png)

## Same PowerPoint, shared artifact panel

Synthetic three-slide file in Chromium. Off uses the existing shared preview without a rendered page manifest. Desktop chat already has separate visual readers for PPTX and DOCX; these stay available when off.

| Off | On |
| --- | --- |
| ![Existing shared outline](before.png) | ![Slide thumbnail strip and cover](slides.png) |

![Native chart on slide two](chart.png)

| Paginated Word document | Spreadsheet with chart |
| --- | --- |
| ![Word preview](word.png) | ![Workbook preview](sheet.png) |

![Compact thumbnail strip with the third slide selected](narrow.png)

The same three-slide fixture was opened in both desktop readers in Chromium. The shared viewer preserved the chart's green bars and 0–5 scale; the previous renderer used blue and 0–8. Both readers showed the cover image and slide count. Both Word readers showed two pages and both tables in the comparison fixture. This small comparison does not establish general Office parity. Keep the prior readers for flag-off rollback while validating additional documents and chart accessibility.

![Previous desktop chart on the left and shared chart on the right](comparison.png)

## Check a generated presentation

Open **Layout checks** on a deck for the per-slide findings. This read-only check never sends the preview to a model. Generated decks are separately checked as part of the agent's work. Longer local decks can use contact sheets; inspect small details at full resolution before claiming a visual review.

On the local desktop V2 host, write or edit a workspace PPTX, or name the output in the shell command or its result. Quote paths with spaces. Files created silently by a script without a named path, background writes that finish after the tool returns, and sandbox-only tools aren't covered. Local review is limited to three decks per call, 12 images, 2 MiB of PNG output and a five-second budget checked between slides. Unsupported files, missing fonts and partial renders are not proof of visual fidelity.

Try a new deck with a missing image, overlapping text and a text box beyond the slide boundary. Inspect the tool result for slide numbers. Fix the source and regenerate the output; check the revised file again. Do not use sensitive files for the trial. As part of deck review, the configured model may receive slide images, not just text.

The checker reads package relationships and estimates text fit from font and shape geometry. It cannot establish that a slide looks right. False positives are possible, particularly for deliberate layering. On remote computers the export path uses LibreOffice when available. Up to four images are attached at a time; additional pages require inspection with the look tool. Limits and unavailable renders must be reported, not counted as successful visual reviews. The agent is instructed to correct and recheck; the review does not silently rewrite source documents or block access to an unverified file.

## Rollback and monitoring

Turn the one flag off. On refresh, existing readers handle previews again; session settings refresh on the next sync. Desktop review decisions can be cached for up to a minute. In-flight checks can finish. Files and previously recorded messages remain intact. Watch opening time, renderer errors, incomplete reviews, false positives, image input costs and saved-file latency. Usage reporting records preview use, not document contents or a quality verdict.
