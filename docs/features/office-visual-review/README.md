# Office previews and slide review

`officeVisualReview` · cloud and self-hosted · default off · owner: benjaminshafii

Enable only for a test member first. Open a PPTX, POTX, DOCX or XLSX in desktop chat or Workbot. The shared viewer reads file bytes in the browser. Check the picture, thumbnails, next slide, keyboard navigation, zoom and fullscreen. Switch to the alternate preview or spreadsheet editor. The viewer is read-only: it does not convert the original or replace the download. Font substitution, advanced effects and chart layout can differ from Office.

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

## Check a generated presentation

On the local desktop V2 host, write or edit a workspace PPTX, or name the output in the shell command or its result. Quote paths with spaces. Files created silently by a script without a named path, background writes that finish after the tool returns, and sandbox-only tools aren't covered. Local review is limited to three decks per call, 12 images, 2 MiB of PNG output and a five-second budget checked between slides. Unsupported files, missing fonts and partial renders are not proof of visual fidelity.

Try a new deck with a missing image, overlapping text and a text box beyond the slide boundary. Inspect the tool result for slide numbers. Fix the source and regenerate the output; check the revised file again. Do not use sensitive files for the trial. As part of deck review, the configured model may receive slide images, not just text.

The checker reads package relationships and estimates text fit from font and shape geometry. It cannot establish that a slide looks right. False positives are possible, particularly for deliberate layering. On remote computers the export path uses LibreOffice when available. Up to four images are attached at a time; additional pages require inspection with the look tool. Limits and unavailable renders must be reported, not counted as successful visual reviews. The agent is instructed to correct and recheck; the review does not silently rewrite source documents or block access to an unverified file.

## Rollback and monitoring

Turn the one flag off. On refresh, existing readers handle previews again; session settings refresh on the next sync. Desktop review decisions can be cached for up to a minute. In-flight checks can finish. Files and previously recorded messages remain intact. Watch opening time, renderer errors, incomplete reviews, false positives, image input costs and saved-file latency. Usage reporting records preview use, not document contents or a quality verdict.
