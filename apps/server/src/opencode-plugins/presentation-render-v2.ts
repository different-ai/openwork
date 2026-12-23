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

const MAX_IMAGES = 12;
const SHEET_SIZE = 4;
const GUTTER = 8;
type Bitmap = { width: number; height: number; bgra: Uint8Array };

function contactSheet(tiles: Bitmap[]): Bitmap {
  if (tiles.length === 1) return tiles[0];
  const cellWidth = Math.max(...tiles.map(tile => tile.width));
  const cellHeight = Math.max(...tiles.map(tile => tile.height));
  const width = 2 * cellWidth + GUTTER;
  const height = (tiles.length > 2 ? 2 * cellHeight + GUTTER : cellHeight);
  const bgra = new Uint8Array(width * height * 4).fill(224);
  for (let i = 3; i < bgra.length; i += 4) bgra[i] = 255;
  for (const [index, tile] of tiles.entries()) {
    const x = (index % 2) * (cellWidth + GUTTER);
    const y = Math.floor(index / 2) * (cellHeight + GUTTER);
    for (let row = 0; row < tile.height; row++) {
      bgra.set(tile.bgra.subarray(row * tile.width * 4, (row + 1) * tile.width * 4), ((y + row) * width + x) * 4);
    }
  }
  return { width, height, bgra };
}

export async function renderSlides(bytes: Uint8Array, images: ReviewImages) {
  const first = images.files.length;
  const fonts = localFonts();
  const warnings = new Set<string>();
  const tiles: Bitmap[] = [];
  const budget = () => images.files.length >= MAX_IMAGES ? "image limit reached"
    : images.remaining <= 0 ? "image byte budget exhausted"
    : performance.now() >= images.deadline ? "rendering time budget reached" : undefined;
  let total = 0;
  let attached = 0;
  let sheetMode = false;
  let stopped: string | undefined;
  const flush = () => {
    try {
      const { width, height, bgra: data } = contactSheet(tiles);
      const png = encode({ width, height, data, channels: 4, depth: 8 });
      if (png.length > images.remaining) return "image byte budget insufficient for the next preview";
      images.remaining -= png.length;
      images.files.push({ type: "file", mime: "image/png", uri: `data:image/png;base64,${Buffer.from(png).toString("base64")}` });
      attached += tiles.length;
      tiles.length = 0;
    } catch {
      return "could not encode previews";
    }
  };
  try {
    stopped = budget();
    if (!stopped) {
      const zip = await ZipArchive.open(new BufferSource(bytes));
      const pkg = new OpcPackage(zip);
      const deck = await PptxPresentation.open(pkg, "ppt/presentation.xml");
      total = deck.meta.count;
      sheetMode = total > MAX_IMAGES - first;
      for (const { index, path } of deck.meta.slides) {
        stopped = budget();
        if (stopped) break;
        const onWarning = (message: string) => {
          if (warnings.size < 6) warnings.add(`Slide ${index + 1}: ${message.slice(0, 150)}`);
        };
        for (const rel of (await pkg.rels(path)).values()) {
          if (rel.external && rel.type.endsWith("/image")) onWarning("external image not loaded.");
        }
        const page = await slidePage(await deck.slide(index), {
          fonts, onWarning,
          part: async (name: string) => {
            if (zip.has(name) && /\.(png|jpe?g|gif|svg)$/i.test(name)) return zip.bytes(name);
            onWarning("picture unavailable or unsupported.");
            return null;
          },
        });
        if (Math.min(page.w, page.h) < 1 || Math.max(page.w, page.h) > 10_000) {
          stopped = "unsupported slide dimensions";
          break;
        }
        const pdf = await writePdf([page], { outline: false, onWarning });
        tiles.push(await withPdfDocument(pdf, doc => doc.renderPage(1, sheetMode ? 480 : 960)));
        if (tiles.length === (sheetMode ? SHEET_SIZE : 1)) {
          stopped = flush();
          if (stopped) break;
        }
      }
    }
  } catch {
    stopped = total ? `rendering failed on slide ${attached + tiles.length + 1}` : "the offline renderer could not open the deck";
  }
  if (sheetMode && tiles.length > 0 && tiles.length < SHEET_SIZE) stopped = flush() ?? stopped;
  const imageCount = images.files.length - first;
  const uncovered = attached >= total ? "" : attached + 1 === total ? ` for slide ${total}` : ` for slides ${attached + 1}–${total}`;
  return [
    attached && `Offline slide previews: ${attached}, starting at image ${first + 1} in slide order.${sheetMode ? ` ${imageCount} contact ${imageCount === 1 ? "sheet" : "sheets"}, up to four slides per image; read left to right, then top to bottom.` : ""}`,
    (!total || attached < total || stopped) && `Visual review incomplete${uncovered}: ${stopped ?? (total ? "slides unavailable to the offline renderer" : "no slides available to the offline renderer")}.`,
    fonts.missing.size && `Visual review incomplete: Missing fonts: ${JSON.stringify([...fonts.missing].slice(0, 8).map(name => name.slice(0, 60)))}. Substitutions may change wrapping and alignment.`,
    warnings.size && `Visual review incomplete: ${JSON.stringify([...warnings])}`,
  ].filter(Boolean).join(" ");
}
