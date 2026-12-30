/** @jsxImportSource react */
import type { OfficeOutline } from "@openwork/workbook";
import { PublicPart } from "@/react-app/kernel/modules/public-part";

import { ArtifactDocxPreview } from "./artifact-docx-preview";
import { ArtifactPptxPreview } from "./artifact-pptx-preview";

type OfficeFormat = OfficeOutline["kind"];

export function ArtifactOfficePreview({ format, bytes }: { format: OfficeFormat; bytes: ArrayBuffer }) {
  return (
    <PublicPart path="artifacts.editor.office" value={{ format }}>
      {format === "pptx" ? <ArtifactPptxPreview bytes={bytes} /> : <ArtifactDocxPreview bytes={bytes} />}
    </PublicPart>
  );
}
