import { readFile } from "node:fs/promises";
import { BufferSource, FontBook, OpcPackage, PptxPresentation, slidePage, writePdf, ZipArchive, type FontSource } from "@p10node/office-engine/core";
import { encode } from "fast-png";
import { withPdfDocument } from "../pdf-attachments/pdfium.js";

export type ReviewImages = { files: { type: "file"; mime: string; uri: string }[]; remaining: number; deadline: number };

function localFonts() {
  const sources: FontSource[] = [];
  const allowed = new Set<string>();
  for (const [family, file] of Object.entries({ Arial: "arial", Georgia: "georgia", Calibri: "calibri", "Times New Roman": "times", Verdana: "verdana" })) {
    for (const bold of [false, true]) {
      const suffix = file === "times" || file === "arial" ? "bd" : "b";
      const src = process.platform === "darwin" ? `/System/Library/Fonts/Supplemental/${family}${bold ? " Bold" : ""}.ttf`
        : process.platform === "win32" ? `C:/Windows/Fonts/${file}${bold ? suffix : ""}.ttf` : undefined;
      if (!src) continue;
      allowed.add(src);
      sources.push({ family, src, weight: bold ? 700 : 400 });
    }
  }
  return new FontBook(sources, { fetch: async src => {
    if (!allowed.has(src)) throw new Error("Unknown font");
    return readFile(src);
  } });
}

export async function renderSlides(bytes: Uint8Array, images: ReviewImages) {
  const first = images.files.length;
  const fonts = localFonts();
  const warnings = new Set<string>();
  const onWarning = (message: string) => {
    if (warnings.size < 6) warnings.add(message.slice(0, 150));
  };
  const full = () => images.files.length >= 12 || images.remaining <= 0 || performance.now() >= images.deadline;
  let total = 0;
  try {
    if (full()) return "Visual review incomplete: preview limit reached.";
    const zip = await ZipArchive.open(new BufferSource(bytes));
    const pkg = new OpcPackage(zip);
    const deck = await PptxPresentation.open(pkg, "ppt/presentation.xml");
    total = deck.meta.count;
    for (const { index, path } of deck.meta.slides) {
      if (full()) break;
      for (const rel of (await pkg.rels(path)).values()) {
        if (rel.external && rel.type.endsWith("/image")) onWarning(`Slide ${index + 1}: external image not loaded.`);
      }
      const page = await slidePage(await deck.slide(index), {
        fonts, onWarning,
        part: async (name: string) => {
          if (zip.has(name) && /\.(png|jpe?g|gif|svg)$/i.test(name)) return zip.bytes(name);
          onWarning(`Slide ${index + 1}: picture unavailable or unsupported.`);
          return null;
        },
      });
      if (Math.min(page.w, page.h) < 1 || Math.max(page.w, page.h) > 10_000) break;
      const pdf = await writePdf([page], { outline: false, onWarning });
      const { width, height, bgra: rgba } = await withPdfDocument(pdf, doc => doc.renderPage(1, 960));
      const png = encode({ width, height, data: rgba, channels: 4, depth: 8 });
      if (png.length > images.remaining) break;
      images.remaining -= png.length;
      images.files.push({ type: "file", mime: "image/png", uri: `data:image/png;base64,${Buffer.from(png).toString("base64")}` });
    }
  } catch { total = -1; }
  const count = images.files.length - first;
  return [
    count && `Offline slide previews: ${count}, starting at image ${first + 1} in slide order.`,
    (!count || count !== total) && `Visual review incomplete from slide ${count + 1}: renderer unavailable, unsupported slide or preview limit reached.`,
    fonts.missing.size && `Missing fonts: ${JSON.stringify([...fonts.missing].slice(0, 8).map(name => name.slice(0, 60)))}. Substitutions may change wrapping and alignment.`,
    warnings.size && `Visual review incomplete: ${JSON.stringify([...warnings])}`,
  ].filter(Boolean).join(" ");
}
