import { Parser } from "htmlparser2";
import { listZipEntries, readZipTextEntry, relationshipEntries, relationshipTargets, zipEntryMap } from "./ooxml-package.js";
import { extractPptxDeck, type PptxBounds, type PptxTextBody } from "./pptx-deck.js";

type Issue = { slide: number; kind: string; message: string };

function relationshipAttribute(attributes: Record<string, string>, name: string) {
  return Object.entries(attributes).find(([key]) => key.endsWith(`:${name}`))?.[1];
}

const MAX_OVERLAP_COMPARISONS_PER_SLIDE = 50_000;

async function reviewParts(bytes: Uint8Array) {
  const entries = zipEntryMap(listZipEntries(bytes, {
    maxEntries: 512,
    maxEntryUncompressedBytes: 5 * 1024 * 1024,
    maxTotalUncompressedBytes: 32 * 1024 * 1024,
  }));
  const read = (path: string) => readZipTextEntry(bytes, entries, path);
  const manifest = await read("ppt/presentation.xml");
  if (!manifest) throw new Error("Missing PowerPoint presentation part.");
  const targets = relationshipTargets(await read("ppt/_rels/presentation.xml.rels"), "ppt");
  const paths = new Set<string>();
  const stack: string[] = [];
  new Parser({
    onopentag(name, attributes) {
      stack.push(name.slice(name.lastIndexOf(":") + 1));
      if (stack.length === 1 && stack[0] !== "presentation") throw new Error("Invalid PowerPoint presentation part.");
      if (stack.length !== 3 || stack[1] !== "sldIdLst" || stack[2] !== "sldId") return;
      const path = targets.get(relationshipAttribute(attributes, "id") ?? "");
      if (!path || !/^ppt\/slides\/[^/]+\.xml$/.test(path) || !entries.has(path) || paths.has(path)) {
        throw new Error("Missing or duplicate PowerPoint slide part.");
      }
      paths.add(path);
    },
    onclosetag() { stack.pop(); },
  }, { xmlMode: true }).end(manifest);
  if (!paths.size) throw new Error("PowerPoint presentation contains no slides.");

  const results: Issue[][] = [];
  const layoutCache = new Map<string, boolean>();
  for (const path of paths) {
    const slide = results.length + 1;
    const issues: Issue[] = [];
    const rels = relationshipEntries(await read(`ppt/slides/_rels/${path.slice("ppt/slides/".length)}.rels`), "ppt/slides");
    const layouts = rels.filter((rel) => rel.type.endsWith("/slideLayout"));
    const layout = layouts.length === 1 ? layouts[0].target : undefined;
    if (layout && !layoutCache.has(layout)) {
      const xml = layout.endsWith(".xml") ? await read(layout) : null;
      let root: string | undefined;
      if (xml) new Parser({ onopentag(name) { root ??= name.split(":").pop(); } }, { xmlMode: true }).end(xml);
      layoutCache.set(layout, root === "sldLayout");
    }
    if (!layout || !layoutCache.get(layout)) {
      issues.push({ slide, kind: "broken-layout", message: "The slide must reference one existing slide layout." });
    }
    const images = new Set(rels.filter((rel) => rel.type.endsWith("/image") && entries.get(rel.target)?.uncompressedSize).map((rel) => rel.id));
    const missing = new Set<string>();
    new Parser({
      onopentag(name, attributes) {
        if (!/^(?:.*:)?(?:blip|svgBlip)$/.test(name)) return;
        const id = relationshipAttribute(attributes, "embed");
        if (id !== undefined && !images.has(id)) missing.add(id);
      },
    }, { xmlMode: true }).end((await read(path)) ?? "");
    if (missing.size) {
      issues.push({ slide, kind: "missing-image", message: `Missing embedded image relationships or files: ${missing.size}.` });
    }
    results.push(issues);
  }
  return results;
}

function glyphWidthEm(char: string) {
  if (/[\sijlI.,'!:;|]/.test(char)) return 0.22;
  if (/[\u3000-\u9fff\uac00-\ud7af]/.test(char)) return 0.95;
  if (/[MW@]/.test(char)) return 0.75;
  return 0.45;
}

function overflows(text: PptxTextBody, bounds: PptxBounds) {
  const scale = text.fontScale ?? 1;
  const width = Math.max(1, bounds.width - text.paddingLeft - text.paddingRight);
  let height = 0;
  for (const [index, paragraph] of text.paragraphs.entries()) {
    const available = Math.max(1, width - (paragraph.marginLeft ?? 0));
    if (index) height += (paragraph.spaceBefore ?? 0) + (text.paragraphs[index - 1].spaceAfter ?? 0);
    let advance = 0;
    let size = 0;
    function finishLine() {
      const lines = text.wrap ? Math.max(1, Math.ceil(advance / (available * 1.12))) : 1;
      height += lines * (paragraph.lineHeightPx ?? size * (paragraph.lineHeightPct ?? 1));
      advance = 0;
      size = 0;
    }
    for (const run of paragraph.runs) {
      const font = (run.fontSize ?? 24) * scale;
      size = Math.max(size, font);
      for (const char of run.text) {
        if (char === "\n") {
          finishLine();
          size = font;
          continue;
        }
        advance += glyphWidthEm(char) * font + (run.letterSpacing ?? 0);
        if (!text.wrap && advance > available * 1.15 + 3) return true;
      }
    }
    finishLine();
  }
  return height > (bounds.height - text.paddingTop - text.paddingBottom) * 1.2 + 4;
}

function offSlide(box: PptxBounds, width: number, height: number) {
  const angle = (box.rotation ?? 0) * Math.PI / 180;
  const cos = Math.abs(Math.cos(angle));
  const sin = Math.abs(Math.sin(angle));
  const halfWidth = (box.width * cos + box.height * sin) / 2;
  const halfHeight = (box.height * cos + box.width * sin) / 2;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  return x - halfWidth < -2 || y - halfHeight < -2 || x + halfWidth > width + 2 || y + halfHeight > height + 2;
}

function overlap(a: PptxBounds, b: PptxBounds) {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 4 && h > 4 && w * h > 0.25 * Math.min(a.width * a.height, b.width * b.height);
}

type TextBox = { bounds: PptxBounds; label: string };

function reviewOverlaps(boxes: TextBox[], slide: number, issues: Issue[]) {
  boxes.sort((a, b) => a.bounds.x - b.bounds.x);
  let comparisons = 0;
  for (const [i, a] of boxes.entries()) {
    for (let j = i + 1; j < boxes.length; j++) {
      const b = boxes[j];
      if (b.bounds.x >= a.bounds.x + a.bounds.width) break;
      if (comparisons >= MAX_OVERLAP_COMPARISONS_PER_SLIDE) {
        issues.push({ slide, kind: "review-limit", message: "Too many text box pairs to check all overlaps. Inspect this slide manually." });
        return;
      }
      comparisons++;
      if (overlap(a.bounds, b.bounds)) {
        issues.push({ slide, kind: "overlap", message: `${a.label} overlaps ${b.label}.` });
        break;
      }
    }
  }
}

export async function reviewPresentation(bytes: Uint8Array): Promise<{ slideCount: number; issues: Issue[] }> {
  const bySlide = await reviewParts(bytes);
  const deck = await extractPptxDeck(bytes);
  if (deck.slides.length !== bySlide.length) throw new Error("Inconsistent PowerPoint slide manifest.");
  for (const { elements, index } of deck.slides) {
    const slide = index + 1;
    const issues = bySlide[index];
    const boxes: TextBox[] = [];
    for (const [i, element] of elements.entries()) {
      const { bounds } = element;
      const text = element.kind === "shape" ? element.text : undefined;
      const label = `${text ? "Text box" : element.kind} #${i + 1}`;
      if (offSlide(bounds, deck.width, deck.height)) {
        issues.push({ slide, kind: "off-slide", message: `${label} extends beyond the slide edges.` });
      }
      if (!text) continue;
      if (overflows(text, bounds)) {
        issues.push({ slide, kind: "overflow", message: `${label} may overflow. Increase its size or reduce the text.` });
      }
      if (!bounds.rotation) boxes.push({ bounds, label });
    }
    reviewOverlaps(boxes, slide, issues);
  }
  return { slideCount: deck.slides.length, issues: bySlide.flat() };
}
