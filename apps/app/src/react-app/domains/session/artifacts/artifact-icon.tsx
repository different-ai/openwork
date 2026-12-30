/** @jsxImportSource react */
import { File, FileCode, FileImage, FileSpreadsheet, FileText, FileType, Globe, Presentation } from "lucide-react";

import { cn } from "@/lib/utils";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import type { OpenTargetPreview } from "./open-target";

interface ArtifactIconProps {
  type: OpenTargetPreview;
  className?: string;
}

const icons = {
  browser: [Globe, "text-sky-9"],
  markdown: [FileText, "text-blue-9"],
  code: [FileCode, "text-violet-9"],
  sheet: [FileSpreadsheet, "text-green-9"],
  slides: [Presentation, "text-amber-9"],
  document: [FileText, "text-blue-9"],
  image: [FileImage, "text-violet-9"],
  pdf: [FileText, "text-red-9"],
  html: [FileCode, "text-orange-9"],
  text: [FileType, "text-slate-9"],
  external: [File, "text-slate-9"],
} satisfies Record<OpenTargetPreview, [typeof File, string]>;

export function ArtifactIcon({ type, className }: ArtifactIconProps) {
  const [glyph, color] = icons[type] ?? icons.external;
  return (
    <PublicPart path="artifacts.fileIcon" value={{ Icon: glyph, preview: type }}>
      {({ Icon }) => <Icon className={cn("size-3.5 shrink-0", color, className)} />}
    </PublicPart>
  );
}
