import type { FileActionPreview } from "./types";

export function canPreviewInPanel({ preview, path }: { preview: FileActionPreview; path: string }): boolean {
  switch (preview) {
    case "sheet": return /\.(csv|tsv|xlsx)$/i.test(path);
    case "slides": return /\.pptx$/i.test(path);
    case "document": return /\.docx$/i.test(path);
    case "markdown":
    case "code":
    case "html":
    case "image":
    case "pdf":
    case "text": return true;
    default: return false;
  }
}
