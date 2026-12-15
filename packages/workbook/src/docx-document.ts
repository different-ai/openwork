import { DomUtils, parseDocument } from "htmlparser2";
import {
  assertSafeOfficeXml,
  externalRelationshipTargets,
  listZipEntries,
  MAX_COMPRESSED_BYTES,
  readZipEntryData,
  readZipTextEntry,
  relationshipEntries,
  zipEntryMap,
  type RelationshipEntry,
  type ZipEntry,
} from "./ooxml-package.js";

type Node = ReturnType<typeof parseDocument>["children"][number];
type Element = Extract<Node, { attribs: Record<string, string> }>;

const EMU_PER_PX = 9525;
const TWIPS_PER_PX = 15;
const DEFAULT_PAGE_WIDTH_PX = 816;
const DEFAULT_PAGE_HEIGHT_PX = 1056;
const DEFAULT_MARGIN_PX = 96;
const DEFAULT_HEADER_FOOTER_MARGIN_PX = 48;
const DEFAULT_FONT_SIZE_PX = 14.67;
const MAX_DOCX_ENTRIES = 512;
const MAX_DOCX_ENTRY_BYTES = 5 * 1024 * 1024;
const MAX_DOCX_TOTAL_UNCOMPRESSED = 32 * 1024 * 1024;
const MAX_DOCX_MEDIA_BYTES = 16 * 1024 * 1024;
const MAX_STYLE_DEPTH = 24;
const MAX_TABLE_DEPTH = 8;

export type DocxBorderStyle = "solid" | "dashed" | "dotted" | "double";

export type DocxBorder = {
  color: string;
  width: number;
  style: DocxBorderStyle;
};

export type DocxBorders = {
  top?: DocxBorder;
  right?: DocxBorder;
  bottom?: DocxBorder;
  left?: DocxBorder;
};

export type DocxMediaAsset = {
  mimeType: string;
  bytes: Uint8Array;
};

export type DocxImage = {
  mediaPath: string;
  width?: number;
  height?: number;
  alt?: string;
  title?: string;
  display: "inline" | "block" | "float-left" | "float-right";
  align?: "left" | "center" | "right";
};

export type DocxTextRun = {
  kind: "text";
  text: string;
  fontFamily?: string;
  fontSize?: number;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  color?: string;
  highlight?: string;
  background?: string;
  vertAlign?: "superscript" | "subscript";
  allCaps?: boolean;
  smallCaps?: boolean;
  letterSpacing?: number;
  href?: string;
  anchor?: string;
  dynamicField?: "page" | "numpages";
};

export type DocxRun =
  | DocxTextRun
  | { kind: "break" }
  | { kind: "tab" }
  | { kind: "image"; image: DocxImage; href?: string }
  | { kind: "footnoteRef"; id: string; label: string };

export type DocxListMarker = {
  text: string;
  ordered: boolean;
  level: number;
  color?: string;
  fontSize?: number;
  bold?: boolean;
};

export type DocxHeadingLevel = 1 | 2 | 3 | 4 | 5 | 6;

export type DocxParagraph = {
  kind: "paragraph";
  runs: DocxRun[];
  headingLevel?: DocxHeadingLevel;
  isTitle?: boolean;
  isSubtitle?: boolean;
  align?: "left" | "center" | "right" | "justify";
  spaceBefore?: number;
  spaceAfter?: number;
  lineHeightRatio?: number;
  lineHeightPx?: number;
  indentLeft?: number;
  indentRight?: number;
  firstLineIndent?: number;
  hangingIndent?: number;
  background?: string;
  borders?: DocxBorders;
  listMarker?: DocxListMarker;
  bookmarks?: string[];
};

export type DocxTableCell = {
  blocks: DocxBlock[];
  colSpan: number;
  rowSpan: number;
  widthPx?: number;
  widthPct?: number;
  background?: string;
  borders?: DocxBorders;
  verticalAlign?: "top" | "middle" | "bottom";
  paddingTop?: number;
  paddingRight?: number;
  paddingBottom?: number;
  paddingLeft?: number;
};

export type DocxTableRow = {
  cells: DocxTableCell[];
  isHeader?: boolean;
  minHeightPx?: number;
};

export type DocxTable = {
  kind: "table";
  rows: DocxTableRow[];
  columnWidthsPx: number[];
  widthPx?: number;
  widthPct?: number;
  align?: "left" | "center" | "right";
  indentLeft?: number;
  background?: string;
};

export type DocxBlock = DocxParagraph | DocxTable;

export type DocxFootnote = {
  id: string;
  label: string;
  blocks: DocxBlock[];
};

export type DocxPage = {
  index: number;
  width: number;
  height: number;
  marginTop: number;
  marginRight: number;
  marginBottom: number;
  marginLeft: number;
  headerMargin: number;
  footerMargin: number;
  header?: DocxBlock[];
  footer?: DocxBlock[];
  blocks: DocxBlock[];
  footnotes: DocxFootnote[];
};

export type DocxDocument = {
  pages: DocxPage[];
  media: Record<string, DocxMediaAsset>;
  title?: string;
};

const DEFAULT_THEME_COLORS: Record<string, string> = {
  dk1: "000000",
  lt1: "FFFFFF",
  dk2: "1F2937",
  lt2: "F3F4F6",
  accent1: "2563EB",
  accent2: "EA580C",
  accent3: "6B7280",
  accent4: "D97706",
  accent5: "0284C7",
  accent6: "16A34A",
  hlink: "2563EB",
  folHlink: "7C3AED",
};

const WORD_THEME_COLOR_MAP: Record<string, string> = {
  dark1: "dk1",
  light1: "lt1",
  dark2: "dk2",
  light2: "lt2",
  text1: "dk1",
  background1: "lt1",
  text2: "dk2",
  background2: "lt2",
  accent1: "accent1",
  accent2: "accent2",
  accent3: "accent3",
  accent4: "accent4",
  accent5: "accent5",
  accent6: "accent6",
  hyperlink: "hlink",
  followedHyperlink: "folHlink",
};

const HIGHLIGHT_COLORS: Record<string, string> = {
  yellow: "#fef08a",
  green: "#bbf7d0",
  cyan: "#a5f3fc",
  magenta: "#f5d0fe",
  blue: "#bfdbfe",
  red: "#fecaca",
  darkBlue: "#1e3a8a",
  darkCyan: "#155e75",
  darkGreen: "#166534",
  darkMagenta: "#701a75",
  darkRed: "#991b1b",
  darkYellow: "#a16207",
  darkGray: "#4b5563",
  lightGray: "#e5e7eb",
  black: "#111827",
  white: "#ffffff",
};

const IMAGE_MIME_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  svg: "image/svg+xml",
};

type ThemeData = {
  colors: Record<string, string>;
  majorFont?: string;
  minorFont?: string;
};

type RunProps = {
  fontFamily?: string;
  fontSize?: number;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  color?: string;
  highlight?: string;
  background?: string;
  vertAlign?: "superscript" | "subscript";
  allCaps?: boolean;
  smallCaps?: boolean;
  letterSpacing?: number;
};

type ParagraphProps = {
  align?: "left" | "center" | "right" | "justify";
  spaceBefore?: number;
  spaceAfter?: number;
  lineHeightRatio?: number;
  lineHeightPx?: number;
  indentLeft?: number;
  indentRight?: number;
  firstLineIndent?: number;
  hangingIndent?: number;
  background?: string;
  borders?: DocxBorders;
  outlineLevel?: number;
  numId?: string;
  ilvl?: number;
  pageBreakBefore?: boolean;
};

type TableBordersSpec = {
  top?: DocxBorder | null;
  right?: DocxBorder | null;
  bottom?: DocxBorder | null;
  left?: DocxBorder | null;
  insideH?: DocxBorder | null;
  insideV?: DocxBorder | null;
};

type CellMargins = {
  top?: number;
  right?: number;
  bottom?: number;
  left?: number;
};

type TableConditionalStyle = {
  rPr?: RunProps;
  pPr?: ParagraphProps;
  background?: string;
  borders?: TableBordersSpec;
  cellMargins?: CellMargins;
};

type ParsedStyle = {
  id: string;
  type: string;
  name?: string;
  basedOn?: string;
  isDefault?: boolean;
  pPr: ParagraphProps;
  rPr: RunProps;
  tblBorders?: TableBordersSpec;
  tblBackground?: string;
  tblCellMargins?: CellMargins;
  tblConditionals: Map<string, TableConditionalStyle>;
};

type StyleSheet = {
  docDefaultRPr: RunProps;
  docDefaultPPr: ParagraphProps;
  defaultParagraphStyleId?: string;
  defaultTableStyleId?: string;
  styles: Map<string, ParsedStyle>;
};

type NumberingLevel = {
  ilvl: number;
  start: number;
  numFmt: string;
  lvlText: string;
  lvlRestart?: number;
  indentLeft?: number;
  hangingIndent?: number;
  rPr: RunProps;
};

type NumberingAbstract = {
  id: string;
  levels: Map<number, NumberingLevel>;
};

type NumberingOverride = {
  startOverride?: number;
  level?: NumberingLevel;
};

type NumberingInstance = {
  numId: string;
  abstractNumId: string;
  overrides: Map<number, NumberingOverride>;
};

type NumberingData = {
  abstracts: Map<string, NumberingAbstract>;
  instances: Map<string, NumberingInstance>;
};

type SectionLayout = {
  width: number;
  height: number;
  marginTop: number;
  marginRight: number;
  marginBottom: number;
  marginLeft: number;
  headerMargin: number;
  footerMargin: number;
  titlePg: boolean;
  breakType?: string;
  headerRefs: Map<string, string>;
  footerRefs: Map<string, string>;
};

type PartRels = {
  internal: Map<string, string>;
  external: Map<string, string>;
};

type FootnoteTracker = {
  definitions: Map<string, { element: Element; rels: PartRels }>;
  nextNumber: number;
  assignedNumbers: Map<string, string>;
  pageOrder: string[];
};

type ParseContext = {
  theme: ThemeData;
  styles: StyleSheet;
  numbering: NumberingData;
  listCounters: Map<string, Array<number | undefined>>;
  bytes: Uint8Array;
  entries: Map<string, ZipEntry>;
  media: Record<string, DocxMediaAsset>;
  mediaBytesTotal: number;
  footnotes: FootnoteTracker;
};

function localName(name: string): string {
  const index = name.lastIndexOf(":");
  return index === -1 ? name : name.slice(index + 1);
}

function attr(node: Element | undefined, name: string): string | undefined {
  if (!node) return undefined;
  if (name in node.attribs) return node.attribs[name];
  for (const [key, value] of Object.entries(node.attribs)) {
    if (localName(key) === name) return value;
  }
  return undefined;
}

function numAttr(node: Element | undefined, name: string): number | undefined {
  const raw = attr(node, name);
  if (raw === undefined) return undefined;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function toggleAttr(node: Element | undefined): boolean | undefined {
  if (!node) return undefined;
  const raw = attr(node, "val");
  if (raw === undefined) return true;
  if (raw === "1" || raw === "true" || raw === "on") return true;
  if (raw === "0" || raw === "false" || raw === "off") return false;
  return true;
}

function childTags(node: Element | undefined, name?: string): Element[] {
  if (!node) return [];
  const results: Element[] = [];
  for (const child of node.children) {
    if (!DomUtils.isTag(child)) continue;
    if (!name || localName(child.name) === name) results.push(child);
  }
  return results;
}

function firstChild(node: Element | undefined, name: string): Element | undefined {
  if (!node) return undefined;
  for (const child of node.children) {
    if (DomUtils.isTag(child) && localName(child.name) === name) return child;
  }
  return undefined;
}

function* descendants(nodes: Node[], name: string): Generator<Element> {
  const pending = nodes.slice().reverse();
  while (pending.length > 0) {
    const node = pending.pop();
    if (!node || !DomUtils.isTag(node)) continue;
    if (localName(node.name) === name) {
      yield node;
      continue;
    }
    for (let index = node.children.length - 1; index >= 0; index -= 1) {
      pending.push(node.children[index]);
    }
  }
}

function textContentOf(node: Element | undefined): string {
  if (!node) return "";
  let out = "";
  for (const child of node.children) {
    if (DomUtils.isText(child)) out += child.data;
    else if (DomUtils.isTag(child)) out += textContentOf(child);
  }
  return out;
}

function parseXml(xml: string): Element | undefined {
  assertSafeOfficeXml(xml);
  const doc = parseDocument(xml, { xmlMode: true });
  return doc.children.find((child): child is Element => DomUtils.isTag(child));
}

function twipsToPx(twips: number): number {
  return twips / TWIPS_PER_PX;
}

function halfPtToPx(halfPt: number): number {
  return (halfPt / 2) * (96 / 72);
}

function emuToPx(emu: number): number {
  return emu / EMU_PER_PX;
}

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)));
}

function parseHexRgb(hex: string): [number, number, number] | null {
  const clean = hex.trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return null;
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function formatHex(r: number, g: number, b: number): string {
  return `#${clampByte(r).toString(16).padStart(2, "0")}${clampByte(g).toString(16).padStart(2, "0")}${clampByte(b).toString(16).padStart(2, "0")}`;
}

function applyThemeTintShade(baseHex: string, tintHex?: string, shadeHex?: string): string {
  const rgb = parseHexRgb(baseHex);
  if (!rgb) return `#${baseHex.replace(/^#/, "")}`;
  let [r, g, b] = rgb;
  if (tintHex && /^[0-9a-fA-F]{1,2}$/.test(tintHex)) {
    const f = parseInt(tintHex, 16) / 255;
    r = r * f + 255 * (1 - f);
    g = g * f + 255 * (1 - f);
    b = b * f + 255 * (1 - f);
  }
  if (shadeHex && /^[0-9a-fA-F]{1,2}$/.test(shadeHex)) {
    const f = parseInt(shadeHex, 16) / 255;
    r = r * f;
    g = g * f;
    b = b * f;
  }
  return formatHex(r, g, b);
}

function resolveWordColor(
  val: string | undefined,
  themeColor: string | undefined,
  themeTint: string | undefined,
  themeShade: string | undefined,
  theme: ThemeData,
): string | undefined {
  if (themeColor) {
    const mapped = WORD_THEME_COLOR_MAP[themeColor] ?? themeColor;
    const base = theme.colors[mapped] ?? DEFAULT_THEME_COLORS[mapped];
    if (base) return applyThemeTintShade(base, themeTint, themeShade);
  }
  if (!val || val === "auto" || val === "none" || val === "nil") return undefined;
  const rgb = parseHexRgb(val);
  if (!rgb) return undefined;
  return formatHex(rgb[0], rgb[1], rgb[2]);
}

function resolveShading(shd: Element | undefined, theme: ThemeData): string | undefined {
  if (!shd) return undefined;
  const pattern = attr(shd, "val");
  if (pattern === "nil") return undefined;
  const fill = resolveWordColor(
    attr(shd, "fill"),
    attr(shd, "themeFill"),
    attr(shd, "themeFillTint"),
    attr(shd, "themeFillShade"),
    theme,
  );
  if (fill) return fill;
  if (pattern && pattern !== "clear" && pattern !== "auto") {
    return resolveWordColor(
      attr(shd, "color"),
      attr(shd, "themeColor"),
      attr(shd, "themeTint"),
      attr(shd, "themeShade"),
      theme,
    );
  }
  return undefined;
}

function parseBorderElement(node: Element | undefined, theme: ThemeData): DocxBorder | null | undefined {
  if (!node) return undefined;
  const val = attr(node, "val");
  if (val === "none" || val === "nil") return null;
  const sz = numAttr(node, "sz");
  const width = sz !== undefined ? Math.max(0.75, (sz / 8) * (96 / 72)) : 1;
  const color = resolveWordColor(
    attr(node, "color"),
    attr(node, "themeColor"),
    attr(node, "themeTint"),
    attr(node, "themeShade"),
    theme,
  ) ?? "#1f2937";
  let style: DocxBorderStyle = "solid";
  if (val === "double" || val === "triple") style = "double";
  else if (val === "dotted") style = "dotted";
  else if (val && (val.includes("dash") || val.includes("Dash"))) style = "dashed";
  return { color, width, style };
}

function parseBordersSpec(container: Element | undefined, theme: ThemeData): TableBordersSpec | undefined {
  if (!container) return undefined;
  const spec: TableBordersSpec = {};
  let hasAny = false;
  const top = parseBorderElement(firstChild(container, "top"), theme);
  if (top !== undefined) { spec.top = top; hasAny = true; }
  const right = parseBorderElement(firstChild(container, "right") ?? firstChild(container, "end"), theme);
  if (right !== undefined) { spec.right = right; hasAny = true; }
  const bottom = parseBorderElement(firstChild(container, "bottom"), theme);
  if (bottom !== undefined) { spec.bottom = bottom; hasAny = true; }
  const left = parseBorderElement(firstChild(container, "left") ?? firstChild(container, "start"), theme);
  if (left !== undefined) { spec.left = left; hasAny = true; }
  const insideH = parseBorderElement(firstChild(container, "insideH"), theme);
  if (insideH !== undefined) { spec.insideH = insideH; hasAny = true; }
  const insideV = parseBorderElement(firstChild(container, "insideV"), theme);
  if (insideV !== undefined) { spec.insideV = insideV; hasAny = true; }
  return hasAny ? spec : undefined;
}

function toDocxBorders(spec: TableBordersSpec | undefined): DocxBorders | undefined {
  if (!spec) return undefined;
  const out: DocxBorders = {};
  let hasAny = false;
  if (spec.top) { out.top = spec.top; hasAny = true; }
  if (spec.right) { out.right = spec.right; hasAny = true; }
  if (spec.bottom) { out.bottom = spec.bottom; hasAny = true; }
  if (spec.left) { out.left = spec.left; hasAny = true; }
  return hasAny ? out : undefined;
}

function mergeBordersSpec(base: TableBordersSpec | undefined, over: TableBordersSpec | undefined): TableBordersSpec | undefined {
  if (!base) return over;
  if (!over) return base;
  return {
    top: over.top !== undefined ? over.top : base.top,
    right: over.right !== undefined ? over.right : base.right,
    bottom: over.bottom !== undefined ? over.bottom : base.bottom,
    left: over.left !== undefined ? over.left : base.left,
    insideH: over.insideH !== undefined ? over.insideH : base.insideH,
    insideV: over.insideV !== undefined ? over.insideV : base.insideV,
  };
}

function parseCellMargins(container: Element | undefined): CellMargins | undefined {
  if (!container) return undefined;
  const margins: CellMargins = {};
  let hasAny = false;
  const readSide = (name: string, fallback?: string): number | undefined => {
    const node = firstChild(container, name) ?? (fallback ? firstChild(container, fallback) : undefined);
    if (!node) return undefined;
    const type = attr(node, "type");
    if (type === "nil") return 0;
    const w = numAttr(node, "w");
    return w !== undefined ? twipsToPx(w) : undefined;
  };
  const top = readSide("top");
  if (top !== undefined) { margins.top = top; hasAny = true; }
  const right = readSide("right", "end");
  if (right !== undefined) { margins.right = right; hasAny = true; }
  const bottom = readSide("bottom");
  if (bottom !== undefined) { margins.bottom = bottom; hasAny = true; }
  const left = readSide("left", "start");
  if (left !== undefined) { margins.left = left; hasAny = true; }
  return hasAny ? margins : undefined;
}

function parseTheme(xml: string | null): ThemeData {
  const colors: Record<string, string> = { ...DEFAULT_THEME_COLORS };
  let majorFont: string | undefined;
  let minorFont: string | undefined;
  if (!xml) return { colors, majorFont, minorFont };
  const root = parseXml(xml);
  const themeElements = root && descendants([root], "themeElements").next().value;
  if (!themeElements) return { colors, majorFont, minorFont };

  const clrScheme = firstChild(themeElements, "clrScheme");
  if (clrScheme) {
    for (const entry of childTags(clrScheme)) {
      const key = localName(entry.name);
      const srgb = firstChild(entry, "srgbClr");
      const sys = firstChild(entry, "sysClr");
      const val = attr(srgb, "val") ?? attr(sys, "lastClr");
      if (val && /^[0-9a-fA-F]{6}$/.test(val)) colors[key] = val.toUpperCase();
    }
  }

  const fontScheme = firstChild(themeElements, "fontScheme");
  if (fontScheme) {
    const major = firstChild(fontScheme, "majorFont");
    const minor = firstChild(fontScheme, "minorFont");
    majorFont = attr(firstChild(major, "latin"), "typeface") || undefined;
    minorFont = attr(firstChild(minor, "latin"), "typeface") || undefined;
  }

  return { colors, majorFont, minorFont };
}

function resolveThemeFont(themeRef: string | undefined, theme: ThemeData): string | undefined {
  if (!themeRef) return undefined;
  if (themeRef.startsWith("major")) return theme.majorFont;
  if (themeRef.startsWith("minor")) return theme.minorFont;
  return undefined;
}

function parseRunProps(rPr: Element | undefined, theme: ThemeData): RunProps {
  const props: RunProps = {};
  if (!rPr) return props;

  const rFonts = firstChild(rPr, "rFonts");
  if (rFonts) {
    const direct = attr(rFonts, "ascii") ?? attr(rFonts, "hAnsi") ?? attr(rFonts, "cs") ?? attr(rFonts, "eastAsia");
    const themeFont = resolveThemeFont(attr(rFonts, "asciiTheme") ?? attr(rFonts, "hAnsiTheme"), theme);
    if (direct) props.fontFamily = direct;
    else if (themeFont) props.fontFamily = themeFont;
  }

  const sz = numAttr(firstChild(rPr, "sz"), "val");
  if (sz !== undefined && sz > 0) props.fontSize = halfPtToPx(sz);

  const b = toggleAttr(firstChild(rPr, "b"));
  if (b !== undefined) props.bold = b;

  const i = toggleAttr(firstChild(rPr, "i"));
  if (i !== undefined) props.italic = i;

  const uNode = firstChild(rPr, "u");
  if (uNode) {
    const uVal = attr(uNode, "val");
    props.underline = uVal !== "none" && uVal !== "false" && uVal !== "0";
  }

  const strike = toggleAttr(firstChild(rPr, "strike")) ?? toggleAttr(firstChild(rPr, "dstrike"));
  if (strike !== undefined) props.strike = strike;

  const colorNode = firstChild(rPr, "color");
  if (colorNode) {
    const resolved = resolveWordColor(
      attr(colorNode, "val"),
      attr(colorNode, "themeColor"),
      attr(colorNode, "themeTint"),
      attr(colorNode, "themeShade"),
      theme,
    );
    if (resolved) props.color = resolved;
  }

  const highlightVal = attr(firstChild(rPr, "highlight"), "val");
  if (highlightVal && highlightVal !== "none") {
    props.highlight = HIGHLIGHT_COLORS[highlightVal] ?? undefined;
  }

  const shd = resolveShading(firstChild(rPr, "shd"), theme);
  if (shd) props.background = shd;

  const vertAlign = attr(firstChild(rPr, "vertAlign"), "val");
  if (vertAlign === "superscript" || vertAlign === "subscript") props.vertAlign = vertAlign;

  const caps = toggleAttr(firstChild(rPr, "caps"));
  if (caps !== undefined) props.allCaps = caps;

  const smallCaps = toggleAttr(firstChild(rPr, "smallCaps"));
  if (smallCaps !== undefined) props.smallCaps = smallCaps;

  const spacing = numAttr(firstChild(rPr, "spacing"), "val");
  if (spacing !== undefined) props.letterSpacing = twipsToPx(spacing);

  return props;
}

function mergeRunProps(base: RunProps, over: RunProps): RunProps {
  return {
    fontFamily: over.fontFamily !== undefined ? over.fontFamily : base.fontFamily,
    fontSize: over.fontSize !== undefined ? over.fontSize : base.fontSize,
    bold: over.bold !== undefined ? over.bold : base.bold,
    italic: over.italic !== undefined ? over.italic : base.italic,
    underline: over.underline !== undefined ? over.underline : base.underline,
    strike: over.strike !== undefined ? over.strike : base.strike,
    color: over.color !== undefined ? over.color : base.color,
    highlight: over.highlight !== undefined ? over.highlight : base.highlight,
    background: over.background !== undefined ? over.background : base.background,
    vertAlign: over.vertAlign !== undefined ? over.vertAlign : base.vertAlign,
    allCaps: over.allCaps !== undefined ? over.allCaps : base.allCaps,
    smallCaps: over.smallCaps !== undefined ? over.smallCaps : base.smallCaps,
    letterSpacing: over.letterSpacing !== undefined ? over.letterSpacing : base.letterSpacing,
  };
}

function parseParagraphProps(pPr: Element | undefined, theme: ThemeData): ParagraphProps {
  const props: ParagraphProps = {};
  if (!pPr) return props;

  const jc = attr(firstChild(pPr, "jc"), "val");
  if (jc === "left" || jc === "start") props.align = "left";
  else if (jc === "center") props.align = "center";
  else if (jc === "right" || jc === "end") props.align = "right";
  else if (jc === "both" || jc === "distribute") props.align = "justify";

  const spacing = firstChild(pPr, "spacing");
  if (spacing) {
    const before = numAttr(spacing, "before");
    if (before !== undefined) props.spaceBefore = Math.max(0, twipsToPx(before));
    const after = numAttr(spacing, "after");
    if (after !== undefined) props.spaceAfter = Math.max(0, twipsToPx(after));
    const line = numAttr(spacing, "line");
    const lineRule = attr(spacing, "lineRule");
    if (line !== undefined && line > 0) {
      if (lineRule === "exact" || lineRule === "atLeast") {
        props.lineHeightPx = twipsToPx(line);
      } else {
        props.lineHeightRatio = Math.max(0.9, Math.min(3.5, line / 240));
      }
    }
  }

  const ind = firstChild(pPr, "ind");
  if (ind) {
    const left = numAttr(ind, "left") ?? numAttr(ind, "start");
    if (left !== undefined) props.indentLeft = twipsToPx(left);
    const right = numAttr(ind, "right") ?? numAttr(ind, "end");
    if (right !== undefined) props.indentRight = twipsToPx(right);
    const firstLine = numAttr(ind, "firstLine");
    if (firstLine !== undefined) props.firstLineIndent = twipsToPx(firstLine);
    const hanging = numAttr(ind, "hanging");
    if (hanging !== undefined) props.hangingIndent = twipsToPx(hanging);
  }

  const shd = resolveShading(firstChild(pPr, "shd"), theme);
  if (shd) props.background = shd;

  const pBdr = parseBordersSpec(firstChild(pPr, "pBdr"), theme);
  const resolvedBorders = toDocxBorders(pBdr);
  if (resolvedBorders) props.borders = resolvedBorders;

  const outlineLvl = numAttr(firstChild(pPr, "outlineLvl"), "val");
  if (outlineLvl !== undefined && outlineLvl >= 0 && outlineLvl <= 8) {
    props.outlineLevel = outlineLvl;
  }

  const numPr = firstChild(pPr, "numPr");
  if (numPr) {
    const numId = attr(firstChild(numPr, "numId"), "val");
    if (numId !== undefined) props.numId = numId;
    const ilvl = numAttr(firstChild(numPr, "ilvl"), "val");
    if (ilvl !== undefined && ilvl >= 0 && ilvl <= 8) props.ilvl = ilvl;
  }

  const pageBreakBefore = toggleAttr(firstChild(pPr, "pageBreakBefore"));
  if (pageBreakBefore !== undefined) props.pageBreakBefore = pageBreakBefore;

  return props;
}

function mergeParagraphProps(base: ParagraphProps, over: ParagraphProps): ParagraphProps {
  return {
    align: over.align !== undefined ? over.align : base.align,
    spaceBefore: over.spaceBefore !== undefined ? over.spaceBefore : base.spaceBefore,
    spaceAfter: over.spaceAfter !== undefined ? over.spaceAfter : base.spaceAfter,
    lineHeightRatio: over.lineHeightPx !== undefined ? undefined : (over.lineHeightRatio !== undefined ? over.lineHeightRatio : base.lineHeightRatio),
    lineHeightPx: over.lineHeightRatio !== undefined ? undefined : (over.lineHeightPx !== undefined ? over.lineHeightPx : base.lineHeightPx),
    indentLeft: over.indentLeft !== undefined ? over.indentLeft : base.indentLeft,
    indentRight: over.indentRight !== undefined ? over.indentRight : base.indentRight,
    firstLineIndent: over.hangingIndent !== undefined ? undefined : (over.firstLineIndent !== undefined ? over.firstLineIndent : base.firstLineIndent),
    hangingIndent: over.firstLineIndent !== undefined ? undefined : (over.hangingIndent !== undefined ? over.hangingIndent : base.hangingIndent),
    background: over.background !== undefined ? over.background : base.background,
    borders: over.borders !== undefined ? over.borders : base.borders,
    outlineLevel: over.outlineLevel !== undefined ? over.outlineLevel : base.outlineLevel,
    numId: over.numId !== undefined ? over.numId : base.numId,
    ilvl: over.ilvl !== undefined ? over.ilvl : base.ilvl,
    pageBreakBefore: over.pageBreakBefore !== undefined ? over.pageBreakBefore : base.pageBreakBefore,
  };
}

function parseStyles(xml: string | null, theme: ThemeData): StyleSheet {
  const sheet: StyleSheet = {
    docDefaultRPr: { fontFamily: theme.minorFont, fontSize: DEFAULT_FONT_SIZE_PX },
    docDefaultPPr: { spaceAfter: 8, lineHeightRatio: 1.15 },
    styles: new Map(),
  };
  if (!xml) return sheet;
  const root = parseXml(xml);
  if (!root) return sheet;

  const docDefaults = firstChild(root, "docDefaults");
  if (docDefaults) {
    const rPrDefault = firstChild(firstChild(docDefaults, "rPrDefault"), "rPr");
    if (rPrDefault) sheet.docDefaultRPr = mergeRunProps(sheet.docDefaultRPr, parseRunProps(rPrDefault, theme));
    const pPrDefault = firstChild(firstChild(docDefaults, "pPrDefault"), "pPr");
    if (pPrDefault) sheet.docDefaultPPr = mergeParagraphProps(sheet.docDefaultPPr, parseParagraphProps(pPrDefault, theme));
  }

  for (const styleEl of childTags(root, "style")) {
    const id = attr(styleEl, "styleId");
    const type = attr(styleEl, "type") ?? "paragraph";
    if (!id) continue;
    const isDefault = attr(styleEl, "default") === "1" || attr(styleEl, "default") === "true";
    const name = attr(firstChild(styleEl, "name"), "val");
    const basedOn = attr(firstChild(styleEl, "basedOn"), "val");
    const pPr = parseParagraphProps(firstChild(styleEl, "pPr"), theme);
    const rPr = parseRunProps(firstChild(styleEl, "rPr"), theme);

    const tblPr = firstChild(styleEl, "tblPr");
    const tblBorders = parseBordersSpec(firstChild(tblPr, "tblBorders"), theme);
    const tblBackground = resolveShading(firstChild(tblPr, "shd"), theme);
    const tblCellMargins = parseCellMargins(firstChild(tblPr, "tblCellMar"));

    const tblConditionals = new Map<string, TableConditionalStyle>();
    for (const condEl of childTags(styleEl, "tblStylePr")) {
      const condType = attr(condEl, "type");
      if (!condType) continue;
      const condTcPr = firstChild(condEl, "tcPr");
      const condTblPr = firstChild(condEl, "tblPr");
      tblConditionals.set(condType, {
        rPr: parseRunProps(firstChild(condEl, "rPr"), theme),
        pPr: parseParagraphProps(firstChild(condEl, "pPr"), theme),
        background: resolveShading(firstChild(condTcPr, "shd"), theme) ?? resolveShading(firstChild(condTblPr, "shd"), theme),
        borders: mergeBordersSpec(
          parseBordersSpec(firstChild(condTblPr, "tblBorders"), theme),
          parseBordersSpec(firstChild(condTcPr, "tcBorders"), theme),
        ),
        cellMargins: parseCellMargins(firstChild(condTcPr, "tcMar")),
      });
    }

    sheet.styles.set(id, {
      id,
      type,
      name,
      basedOn,
      isDefault,
      pPr,
      rPr,
      tblBorders,
      tblBackground,
      tblCellMargins,
      tblConditionals,
    });
    if (isDefault && type === "paragraph" && !sheet.defaultParagraphStyleId) {
      sheet.defaultParagraphStyleId = id;
    }
    if (isDefault && type === "table" && !sheet.defaultTableStyleId) {
      sheet.defaultTableStyleId = id;
    }
  }

  return sheet;
}

function styleChain(sheet: StyleSheet, styleId: string | undefined): ParsedStyle[] {
  if (!styleId) return [];
  const chain: ParsedStyle[] = [];
  const seen = new Set<string>();
  let currentId: string | undefined = styleId;
  while (currentId && !seen.has(currentId) && chain.length < MAX_STYLE_DEPTH) {
    seen.add(currentId);
    const found = sheet.styles.get(currentId);
    if (!found) break;
    chain.push(found);
    currentId = found.basedOn;
  }
  chain.reverse();
  return chain;
}

function toHeadingLevel(value: number): DocxHeadingLevel | undefined {
  if (value === 1) return 1;
  if (value === 2) return 2;
  if (value === 3) return 3;
  if (value === 4) return 4;
  if (value === 5) return 5;
  if (value === 6) return 6;
  return undefined;
}

function detectHeadingMetadata(
  styleId: string | undefined,
  chain: ParsedStyle[],
  outlineLevel: number | undefined,
): { headingLevel?: DocxHeadingLevel; isTitle?: boolean; isSubtitle?: boolean } {
  const names = [styleId, ...chain.map((s) => s.name), ...chain.map((s) => s.id)].filter((v): v is string => Boolean(v));
  for (const label of names) {
    const clean = label.trim().toLowerCase();
    if (clean === "title") return { isTitle: true };
    if (clean === "subtitle") return { isSubtitle: true };
    const match = clean.match(/^heading\s*([1-6])$/);
    if (match) return { headingLevel: toHeadingLevel(Number(match[1])) };
  }
  if (outlineLevel !== undefined && outlineLevel >= 0 && outlineLevel <= 5) {
    return { headingLevel: toHeadingLevel(outlineLevel + 1) };
  }
  return {};
}

function builtInHeadingDefaults(meta: { headingLevel?: DocxHeadingLevel; isTitle?: boolean; isSubtitle?: boolean }): { rPr: RunProps; pPr: ParagraphProps } | null {
  if (meta.isTitle) {
    return {
      rPr: { fontSize: 32, bold: true, color: "#0f172a" },
      pPr: { spaceBefore: 0, spaceAfter: 12 },
    };
  }
  if (meta.isSubtitle) {
    return {
      rPr: { fontSize: 18, color: "#475569" },
      pPr: { spaceBefore: 0, spaceAfter: 14 },
    };
  }
  if (meta.headingLevel === 1) return { rPr: { fontSize: 24, bold: true, color: "#0f172a" }, pPr: { spaceBefore: 18, spaceAfter: 6 } };
  if (meta.headingLevel === 2) return { rPr: { fontSize: 20, bold: true, color: "#1e293b" }, pPr: { spaceBefore: 16, spaceAfter: 5 } };
  if (meta.headingLevel === 3) return { rPr: { fontSize: 17, bold: true, color: "#1e293b" }, pPr: { spaceBefore: 14, spaceAfter: 4 } };
  if (meta.headingLevel === 4) return { rPr: { fontSize: 15.5, bold: true, color: "#334155" }, pPr: { spaceBefore: 12, spaceAfter: 4 } };
  if (meta.headingLevel === 5) return { rPr: { fontSize: 14.5, bold: true, color: "#334155" }, pPr: { spaceBefore: 10, spaceAfter: 3 } };
  if (meta.headingLevel === 6) return { rPr: { fontSize: 13.5, bold: true, color: "#475569" }, pPr: { spaceBefore: 10, spaceAfter: 3 } };
  return null;
}

function resolveParagraphStyles(
  sheet: StyleSheet,
  styleId: string | undefined,
  directPPr: ParagraphProps,
  tableBaseRPr: RunProps,
  tableBasePPr: ParagraphProps,
): {
  pPr: ParagraphProps;
  rPr: RunProps;
  headingLevel?: DocxHeadingLevel;
  isTitle?: boolean;
  isSubtitle?: boolean;
} {
  let pPr = mergeParagraphProps(sheet.docDefaultPPr, tableBasePPr);
  let rPr = mergeRunProps(sheet.docDefaultRPr, tableBaseRPr);

  const effectiveStyleId = styleId ?? sheet.defaultParagraphStyleId;
  const chain = styleChain(sheet, effectiveStyleId);
  const styleDefined = chain.length > 0;
  for (const style of chain) {
    pPr = mergeParagraphProps(pPr, style.pPr);
    rPr = mergeRunProps(rPr, style.rPr);
  }

  pPr = mergeParagraphProps(pPr, directPPr);
  const meta = detectHeadingMetadata(styleId, chain, pPr.outlineLevel);
  if (!styleDefined && (meta.headingLevel || meta.isTitle || meta.isSubtitle)) {
    const fallback = builtInHeadingDefaults(meta);
    if (fallback) {
      rPr = mergeRunProps(rPr, fallback.rPr);
      pPr = mergeParagraphProps(fallback.pPr, directPPr);
    }
  }

  return {
    pPr,
    rPr,
    headingLevel: meta.headingLevel,
    isTitle: meta.isTitle,
    isSubtitle: meta.isSubtitle,
  };
}

function resolveCharacterStyle(sheet: StyleSheet, styleId: string | undefined): RunProps {
  let rPr: RunProps = {};
  for (const style of styleChain(sheet, styleId)) {
    rPr = mergeRunProps(rPr, style.rPr);
  }
  return rPr;
}

function parseNumberingLevel(lvlEl: Element, theme: ThemeData): NumberingLevel | null {
  const ilvl = numAttr(lvlEl, "ilvl");
  if (ilvl === undefined) return null;
  const start = numAttr(firstChild(lvlEl, "start"), "val") ?? 1;
  const numFmt = attr(firstChild(lvlEl, "numFmt"), "val") ?? "decimal";
  const lvlText = attr(firstChild(lvlEl, "lvlText"), "val") ?? (numFmt === "bullet" ? "•" : `%${ilvl + 1}.`);
  const lvlRestart = numAttr(firstChild(lvlEl, "lvlRestart"), "val");
  const pPr = parseParagraphProps(firstChild(lvlEl, "pPr"), theme);
  const rPr = parseRunProps(firstChild(lvlEl, "rPr"), theme);
  return {
    ilvl,
    start,
    numFmt,
    lvlText,
    lvlRestart,
    indentLeft: pPr.indentLeft,
    hangingIndent: pPr.hangingIndent,
    rPr,
  };
}

function parseNumbering(xml: string | null, theme: ThemeData): NumberingData {
  const data: NumberingData = {
    abstracts: new Map(),
    instances: new Map(),
  };
  if (!xml) return data;
  const root = parseXml(xml);
  if (!root) return data;

  for (const absEl of childTags(root, "abstractNum")) {
    const id = attr(absEl, "abstractNumId");
    if (!id) continue;
    const levels = new Map<number, NumberingLevel>();
    for (const lvlEl of childTags(absEl, "lvl")) {
      const parsed = parseNumberingLevel(lvlEl, theme);
      if (parsed) levels.set(parsed.ilvl, parsed);
    }
    data.abstracts.set(id, { id, levels });
  }

  for (const numEl of childTags(root, "num")) {
    const numId = attr(numEl, "numId");
    const abstractNumId = attr(firstChild(numEl, "abstractNumId"), "val");
    if (!numId || !abstractNumId) continue;
    const overrides = new Map<number, NumberingOverride>();
    for (const ovEl of childTags(numEl, "lvlOverride")) {
      const ilvl = numAttr(ovEl, "ilvl");
      if (ilvl === undefined) continue;
      const startOverride = numAttr(firstChild(ovEl, "startOverride"), "val");
      const lvlEl = firstChild(ovEl, "lvl");
      const level = lvlEl ? (parseNumberingLevel(lvlEl, theme) ?? undefined) : undefined;
      overrides.set(ilvl, { startOverride, level });
    }
    data.instances.set(numId, { numId, abstractNumId, overrides });
  }

  return data;
}

function toAlpha(n: number, upper: boolean): string {
  let rem = Math.max(1, n);
  let out = "";
  while (rem > 0) {
    rem -= 1;
    out = String.fromCharCode((upper ? 65 : 97) + (rem % 26)) + out;
    rem = Math.floor(rem / 26);
  }
  return out;
}

function toRoman(n: number, upper: boolean): string {
  const table: Array<[number, string]> = [
    [1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"], [90, "XC"],
    [50, "L"], [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"],
  ];
  let rem = Math.max(1, Math.min(3999, n));
  let out = "";
  for (const [val, sym] of table) {
    while (rem >= val) {
      out += sym;
      rem -= val;
    }
  }
  return upper ? out : out.toLowerCase();
}

function formatListNumber(value: number, numFmt: string): string {
  const safe = Math.max(1, value);
  switch (numFmt) {
    case "lowerLetter": return toAlpha(safe, false);
    case "upperLetter": return toAlpha(safe, true);
    case "lowerRoman": return toRoman(safe, false);
    case "upperRoman": return toRoman(safe, true);
    case "decimalZero": return safe < 10 ? `0${safe}` : String(safe);
    case "ordinal": {
      const mod100 = safe % 100;
      const suffix = mod100 >= 11 && mod100 <= 13 ? "th"
        : safe % 10 === 1 ? "st"
        : safe % 10 === 2 ? "nd"
        : safe % 10 === 3 ? "rd" : "th";
      return `${safe}${suffix}`;
    }
    case "none": return "";
    default: return String(safe);
  }
}

function normalizeBulletGlyph(raw: string, fontFamily: string | undefined, ilvl: number): string {
  const trimmed = raw.trim();
  const defaults = ["•", "◦", "▪"];
  if (!trimmed) return defaults[ilvl % defaults.length] ?? "•";
  const code = trimmed.charCodeAt(0);
  if (code === 0xf0b7 || code === 0xf06c || code === 0xf0a8) return "•";
  if (code === 0xf0a7 || code === 0xf071) return "▪";
  if (code === 0xf0d8 || code === 0xf0e0) return "➢";
  if (code === 0xf0fc) return "✓";
  if (code === 0xf076 || code === 0xf075) return "❖";
  if (code === 0xf02d) return "–";
  if (code >= 0xf000 && code <= 0xf0ff) return defaults[ilvl % defaults.length] ?? "•";
  const fontLower = (fontFamily ?? "").toLowerCase();
  if (fontLower.includes("symbol") || fontLower.includes("wingding") || fontLower.includes("webding")) {
    if (trimmed === "o") return "◦";
    if (trimmed === "§" || trimmed === "n") return "▪";
    if (trimmed === "ü") return "✓";
    if (trimmed === "Ø") return "➢";
    return defaults[ilvl % defaults.length] ?? "•";
  }
  if (trimmed === "o" && fontLower.includes("courier")) return "◦";
  return trimmed;
}

function resolveNumberingForParagraph(
  ctx: ParseContext,
  numId: string | undefined,
  ilvl: number,
): { marker?: DocxListMarker; indentLeft?: number; hangingIndent?: number } {
  if (!numId || numId === "0") return {};
  const instance = ctx.numbering.instances.get(numId);
  if (!instance) {
    return {
      marker: { text: "•", ordered: false, level: ilvl },
      indentLeft: (ilvl + 1) * 36,
      hangingIndent: 18,
    };
  }
  const abstract = ctx.numbering.abstracts.get(instance.abstractNumId);
  const override = instance.overrides.get(ilvl);
  const levelDef = override?.level ?? abstract?.levels.get(ilvl);
  if (!levelDef) {
    return {
      marker: { text: "•", ordered: false, level: ilvl },
      indentLeft: (ilvl + 1) * 36,
      hangingIndent: 18,
    };
  }

  const indentLeft = levelDef.indentLeft ?? (ilvl + 1) * 36;
  const hangingIndent = levelDef.hangingIndent ?? 18;

  if (levelDef.numFmt === "none") {
    return { indentLeft, hangingIndent };
  }

  if (levelDef.numFmt === "bullet") {
    const glyph = normalizeBulletGlyph(levelDef.lvlText, levelDef.rPr.fontFamily, ilvl);
    return {
      marker: {
        text: glyph,
        ordered: false,
        level: ilvl,
        color: levelDef.rPr.color,
        fontSize: levelDef.rPr.fontSize,
        bold: levelDef.rPr.bold,
      },
      indentLeft,
      hangingIndent,
    };
  }

  let counters = ctx.listCounters.get(numId);
  if (!counters) {
    counters = [];
    ctx.listCounters.set(numId, counters);
  }
  const startAt = override?.startOverride ?? levelDef.start;
  const currentCount = counters[ilvl];
  counters[ilvl] = currentCount === undefined ? startAt : currentCount + 1;
  for (let deeper = ilvl + 1; deeper < 9; deeper += 1) {
    const deeperDef = instance.overrides.get(deeper)?.level ?? abstract?.levels.get(deeper);
    if (deeperDef?.lvlRestart === 0) continue;
    counters[deeper] = undefined;
  }

  const formatted = levelDef.lvlText.replace(/%([1-9])/g, (_, digit: string) => {
    const targetLvl = Number(digit) - 1;
    const targetOverride = instance.overrides.get(targetLvl);
    const targetDef = targetOverride?.level ?? abstract?.levels.get(targetLvl);
    const count = counters[targetLvl] ?? targetOverride?.startOverride ?? targetDef?.start ?? 1;
    return formatListNumber(count, targetDef?.numFmt ?? "decimal");
  });

  return {
    marker: {
      text: formatted,
      ordered: true,
      level: ilvl,
      color: levelDef.rPr.color,
      fontSize: levelDef.rPr.fontSize,
      bold: levelDef.rPr.bold,
    },
    indentLeft,
    hangingIndent,
  };
}

function partRelsPath(partPath: string): string {
  const slash = partPath.lastIndexOf("/");
  if (slash === -1) return `_rels/${partPath}.rels`;
  return `${partPath.slice(0, slash)}/_rels/${partPath.slice(slash + 1)}.rels`;
}

function partBaseDir(partPath: string): string {
  const slash = partPath.lastIndexOf("/");
  return slash === -1 ? "" : partPath.slice(0, slash);
}

async function readPartRels(bytes: Uint8Array, entries: Map<string, ZipEntry>, partPath: string): Promise<{ rels: PartRels; raw: RelationshipEntry[] }> {
  const relsXml = await readZipTextEntry(bytes, entries, partRelsPath(partPath));
  const raw = relationshipEntries(relsXml, partBaseDir(partPath));
  const internal = new Map<string, string>();
  for (const entry of raw) internal.set(entry.id, entry.target);
  const external = externalRelationshipTargets(relsXml);
  return { rels: { internal, external }, raw };
}

function imageMimeFromPath(path: string): string | null {
  const dot = path.lastIndexOf(".");
  if (dot === -1) return null;
  const ext = path.slice(dot + 1).toLowerCase();
  return IMAGE_MIME_TYPES[ext] ?? null;
}

async function ensureMedia(ctx: ParseContext, mediaPath: string): Promise<boolean> {
  if (ctx.media[mediaPath]) return true;
  const mimeType = imageMimeFromPath(mediaPath);
  if (!mimeType) return false;
  const entry = ctx.entries.get(mediaPath);
  if (!entry) return false;
  if (ctx.mediaBytesTotal + entry.uncompressedSize > MAX_DOCX_MEDIA_BYTES) return false;
  const data = await readZipEntryData(ctx.bytes, entry);
  ctx.mediaBytesTotal += data.byteLength;
  ctx.media[mediaPath] = { mimeType, bytes: data };
  return true;
}

function parseCssLengthToPx(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const match = value.trim().match(/^([0-9.]+)\s*(pt|px|in|cm|mm)$/i);
  if (!match) return undefined;
  const num = Number(match[1]);
  if (!Number.isFinite(num) || num <= 0) return undefined;
  const unit = match[2].toLowerCase();
  if (unit === "px") return num;
  if (unit === "pt") return num * (96 / 72);
  if (unit === "in") return num * 96;
  if (unit === "cm") return (num / 2.54) * 96;
  if (unit === "mm") return (num / 25.4) * 96;
  return undefined;
}

async function parseDrawingImage(drawingEl: Element, rels: PartRels, ctx: ParseContext): Promise<DocxImage | null> {
  const inlineEl = firstChild(drawingEl, "inline");
  const anchorEl = firstChild(drawingEl, "anchor");
  const container = inlineEl ?? anchorEl;
  if (!container) return null;

  const blip = descendants([container], "blip").next().value;
  if (!blip) return null;
  const rId = attr(blip, "embed") ?? attr(blip, "link");
  if (!rId) return null;
  const mediaPath = rels.internal.get(rId);
  if (!mediaPath) return null;
  const loaded = await ensureMedia(ctx, mediaPath);
  if (!loaded) return null;

  const extent = firstChild(container, "extent");
  const cx = numAttr(extent, "cx");
  const cy = numAttr(extent, "cy");
  const width = cx !== undefined && cx > 0 ? emuToPx(cx) : undefined;
  const height = cy !== undefined && cy > 0 ? emuToPx(cy) : undefined;

  const docPr = firstChild(container, "docPr");
  const alt = attr(docPr, "descr") || attr(docPr, "title") || attr(docPr, "name") || undefined;
  const title = attr(docPr, "title") || undefined;

  if (inlineEl) {
    return { mediaPath, width, height, alt, title, display: "inline" };
  }

  const posH = firstChild(container, "positionH");
  const alignText = textContentOf(firstChild(posH, "align")).trim();
  const align = alignText === "center" ? "center" : alignText === "right" ? "right" : alignText === "left" ? "left" : undefined;

  const hasSideWrap = Boolean(
    firstChild(container, "wrapSquare")
    || firstChild(container, "wrapTight")
    || firstChild(container, "wrapThrough"),
  );
  let display: DocxImage["display"] = "block";
  if (hasSideWrap && align === "right") display = "float-right";
  else if (hasSideWrap && align === "left") display = "float-left";

  return { mediaPath, width, height, alt, title, display, align };
}

async function parsePictImage(pictEl: Element, rels: PartRels, ctx: ParseContext): Promise<DocxImage | null> {
  const imageData = descendants([pictEl], "imagedata").next().value;
  if (!imageData) return null;
  const rId = attr(imageData, "id") ?? attr(imageData, "relid");
  if (!rId) return null;
  const mediaPath = rels.internal.get(rId);
  if (!mediaPath) return null;
  const loaded = await ensureMedia(ctx, mediaPath);
  if (!loaded) return null;

  const shape = descendants([pictEl], "shape").next().value;
  const styleText = attr(shape, "style") ?? "";
  const widthMatch = styleText.match(/(?:^|;)\s*width\s*:\s*([^;]+)/i);
  const heightMatch = styleText.match(/(?:^|;)\s*height\s*:\s*([^;]+)/i);
  const width = parseCssLengthToPx(widthMatch?.[1]);
  const height = parseCssLengthToPx(heightMatch?.[1]);
  const alt = attr(shape, "alt") ?? attr(imageData, "title") ?? undefined;
  return { mediaPath, width, height, alt, display: "inline" };
}

function parseFieldInstruction(instr: string): { kind: "hyperlink"; href: string } | { kind: "page" } | { kind: "numpages" } | null {
  const trimmed = instr.trim();
  const linkMatch = trimmed.match(/^HYPERLINK\s+(?:"([^"]+)"|(\S+))/i);
  if (linkMatch) {
    const candidate = (linkMatch[1] ?? linkMatch[2] ?? "").trim();
    if (/^(?:https?|mailto):/i.test(candidate)) {
      return { kind: "hyperlink", href: candidate };
    }
  }
  if (/^PAGE\b/i.test(trimmed)) return { kind: "page" };
  if (/^NUMPAGES\b/i.test(trimmed)) return { kind: "numpages" };
  return null;
}

function selectAlternateContentChild(acEl: Element): Element | undefined {
  const choice = firstChild(acEl, "Choice");
  const fallback = firstChild(acEl, "Fallback");
  if (choice && descendants([choice], "drawing").next().value) return choice;
  if (fallback) return fallback;
  return choice;
}

type ParagraphParseResult = {
  fragments: DocxParagraph[];
  pageBreakBefore: boolean;
  sectPr?: Element;
};

type FieldState = {
  phase: "instr" | "result";
  instr: string;
  parsed: ReturnType<typeof parseFieldInstruction>;
};

async function parseParagraph(
  pEl: Element,
  rels: PartRels,
  ctx: ParseContext,
  tableBaseRPr: RunProps,
  tableBasePPr: ParagraphProps,
  inFootnote: boolean,
): Promise<ParagraphParseResult> {
  const pPrEl = firstChild(pEl, "pPr");
  const styleId = attr(firstChild(pPrEl, "pStyle"), "val");
  const directPPr = parseParagraphProps(pPrEl, ctx.theme);
  const sectPr = firstChild(pPrEl, "sectPr");
  const resolved = resolveParagraphStyles(ctx.styles, styleId, directPPr, tableBaseRPr, tableBasePPr);

  const numbering = resolveNumberingForParagraph(ctx, resolved.pPr.numId, resolved.pPr.ilvl ?? 0);
  const indentLeft = directPPr.indentLeft !== undefined
    ? directPPr.indentLeft
    : resolved.pPr.indentLeft !== undefined
      ? resolved.pPr.indentLeft
      : numbering.indentLeft;
  const hangingIndent = directPPr.hangingIndent !== undefined
    ? directPPr.hangingIndent
    : resolved.pPr.hangingIndent !== undefined
      ? resolved.pPr.hangingIndent
      : numbering.hangingIndent;

  const pMarkRPr = parseRunProps(firstChild(pPrEl, "rPr"), ctx.theme);
  const listMarker = numbering.marker
    ? {
        ...numbering.marker,
        color: numbering.marker.color ?? pMarkRPr.color ?? resolved.rPr.color,
        fontSize: numbering.marker.fontSize ?? pMarkRPr.fontSize ?? resolved.rPr.fontSize,
        bold: numbering.marker.bold ?? pMarkRPr.bold,
      }
    : undefined;

  const bookmarks: string[] = [];
  const fragments: DocxRun[][] = [[]];
  let hadPageBreak = false;
  const fieldStack: FieldState[] = [];

  const activeField = (): FieldState | undefined => fieldStack[fieldStack.length - 1];

  const currentFragment = (): DocxRun[] => fragments[fragments.length - 1];

  const activeLinkFromFields = (): string | undefined => {
    for (let idx = fieldStack.length - 1; idx >= 0; idx -= 1) {
      const f = fieldStack[idx];
      if (f.phase === "result" && f.parsed?.kind === "hyperlink") return f.parsed.href;
    }
    return undefined;
  };

  const activeDynamicField = (): "page" | "numpages" | undefined => {
    for (let idx = fieldStack.length - 1; idx >= 0; idx -= 1) {
      const f = fieldStack[idx];
      if (f.phase === "result" && (f.parsed?.kind === "page" || f.parsed?.kind === "numpages")) {
        return f.parsed.kind;
      }
    }
    return undefined;
  };

  const isSkippingFieldInstr = (): boolean => fieldStack.some((f) => f.phase === "instr");

  const makeTextRun = (
    text: string,
    runProps: RunProps,
    href: string | undefined,
    anchor: string | undefined,
    hasExplicitRunColor: boolean,
    hasExplicitRunUnderline: boolean,
    dynamicField?: "page" | "numpages",
  ): DocxTextRun => {
    const linkColor = (href || anchor) && !hasExplicitRunColor
      ? `#${(ctx.theme.colors.hlink ?? DEFAULT_THEME_COLORS.hlink).toLowerCase()}`
      : runProps.color;
    const linkUnderline = (href || anchor) && !hasExplicitRunUnderline ? true : runProps.underline;
    return {
      kind: "text",
      text,
      fontFamily: runProps.fontFamily,
      fontSize: runProps.fontSize,
      bold: runProps.bold,
      italic: runProps.italic,
      underline: linkUnderline,
      strike: runProps.strike,
      color: linkColor,
      highlight: runProps.highlight,
      background: runProps.background,
      vertAlign: runProps.vertAlign,
      allCaps: runProps.allCaps,
      smallCaps: runProps.smallCaps,
      letterSpacing: runProps.letterSpacing,
      href,
      anchor,
      dynamicField,
    };
  };

  const processRun = async (runEl: Element, linkHref: string | undefined, linkAnchor: string | undefined) => {
    const rPrEl = firstChild(runEl, "rPr");
    const rStyleId = attr(firstChild(rPrEl, "rStyle"), "val");
    const charStyleRPr = resolveCharacterStyle(ctx.styles, rStyleId);
    const directRPr = parseRunProps(rPrEl, ctx.theme);
    const mergedRPr = mergeRunProps(mergeRunProps(resolved.rPr, charStyleRPr), directRPr);
    const hasExplicitColor = charStyleRPr.color !== undefined || directRPr.color !== undefined;
    const hasExplicitUnderline = charStyleRPr.underline !== undefined || directRPr.underline !== undefined;

    for (const child of childTags(runEl)) {
      const name = localName(child.name);
      if (name === "rPr") continue;
      if (name === "fldChar") {
        const type = attr(child, "fldCharType");
        if (type === "begin") {
          fieldStack.push({ phase: "instr", instr: "", parsed: null });
        } else if (type === "separate") {
          const top = activeField();
          if (top) {
            top.phase = "result";
            top.parsed = parseFieldInstruction(top.instr);
          }
        } else if (type === "end") {
          const finished = fieldStack.pop();
          if (finished && finished.phase === "instr") {
            const parsed = parseFieldInstruction(finished.instr);
            if (parsed?.kind === "page" || parsed?.kind === "numpages") {
              currentFragment().push(makeTextRun("1", mergedRPr, undefined, undefined, hasExplicitColor, hasExplicitUnderline, parsed.kind));
            }
          }
        }
        continue;
      }
      if (name === "instrText") {
        const top = activeField();
        if (top && top.phase === "instr") top.instr += textContentOf(child);
        continue;
      }
      if (isSkippingFieldInstr()) continue;

      const effectiveHref = linkHref ?? activeLinkFromFields();
      const dynamicField = activeDynamicField();

      if (name === "t" || name === "delText") {
        if (name === "delText") continue;
        const text = textContentOf(child);
        if (text.length > 0) {
          currentFragment().push(makeTextRun(text, mergedRPr, effectiveHref, linkAnchor, hasExplicitColor, hasExplicitUnderline, dynamicField));
        }
      } else if (name === "tab") {
        currentFragment().push({ kind: "tab" });
      } else if (name === "noBreakHyphen") {
        currentFragment().push(makeTextRun("\u2011", mergedRPr, effectiveHref, linkAnchor, hasExplicitColor, hasExplicitUnderline));
      } else if (name === "softHyphen") {
        currentFragment().push(makeTextRun("\u00ad", mergedRPr, effectiveHref, linkAnchor, hasExplicitColor, hasExplicitUnderline));
      } else if (name === "cr") {
        currentFragment().push({ kind: "break" });
      } else if (name === "br") {
        const brType = attr(child, "type");
        if (brType === "page") {
          hadPageBreak = true;
          fragments.push([]);
        } else {
          currentFragment().push({ kind: "break" });
        }
      } else if (name === "drawing") {
        const img = await parseDrawingImage(child, rels, ctx);
        if (img) currentFragment().push({ kind: "image", image: img, href: effectiveHref });
      } else if (name === "pict") {
        const img = await parsePictImage(child, rels, ctx);
        if (img) currentFragment().push({ kind: "image", image: img, href: effectiveHref });
      } else if (name === "AlternateContent") {
        const chosen = selectAlternateContentChild(child);
        if (chosen) {
          for (const sub of childTags(chosen)) {
            const subName = localName(sub.name);
            if (subName === "drawing") {
              const img = await parseDrawingImage(sub, rels, ctx);
              if (img) currentFragment().push({ kind: "image", image: img, href: effectiveHref });
            } else if (subName === "pict") {
              const img = await parsePictImage(sub, rels, ctx);
              if (img) currentFragment().push({ kind: "image", image: img, href: effectiveHref });
            }
          }
        }
      } else if (name === "footnoteReference" && !inFootnote) {
        const id = attr(child, "id");
        if (id && ctx.footnotes.definitions.has(id)) {
          let label = ctx.footnotes.assignedNumbers.get(id);
          if (!label) {
            label = String(ctx.footnotes.nextNumber);
            ctx.footnotes.nextNumber += 1;
            ctx.footnotes.assignedNumbers.set(id, label);
          }
          if (!ctx.footnotes.pageOrder.includes(id)) {
            ctx.footnotes.pageOrder.push(id);
          }
          currentFragment().push({ kind: "footnoteRef", id, label });
        }
      } else if (name === "footnoteRef" && inFootnote) {
        continue;
      }
    }
  };

  const walkChildren = async (container: Element, linkHref: string | undefined, linkAnchor: string | undefined) => {
    for (const child of childTags(container)) {
      const name = localName(child.name);
      if (name === "pPr" || name === "del" || name === "proofErr" || name === "bookmarkEnd" || name === "commentRangeStart" || name === "commentRangeEnd") {
        continue;
      }
      if (name === "bookmarkStart") {
        const bmName = attr(child, "name");
        if (bmName && !bmName.startsWith("_")) bookmarks.push(bmName);
      } else if (name === "r") {
        await processRun(child, linkHref, linkAnchor);
      } else if (name === "hyperlink") {
        const rId = attr(child, "id");
        const externalHref = rId ? rels.external.get(rId) : undefined;
        const anchor = attr(child, "anchor") || undefined;
        await walkChildren(child, externalHref ?? linkHref, anchor ?? linkAnchor);
      } else if (name === "fldSimple") {
        const instr = attr(child, "instr") ?? "";
        const parsed = parseFieldInstruction(instr);
        if (parsed?.kind === "hyperlink") {
          await walkChildren(child, parsed.href, linkAnchor);
        } else if (parsed?.kind === "page" || parsed?.kind === "numpages") {
          const innerRun = firstChild(child, "r");
          const innerRPrEl = firstChild(innerRun, "rPr");
          const innerCharStyle = resolveCharacterStyle(ctx.styles, attr(firstChild(innerRPrEl, "rStyle"), "val"));
          const innerDirect = parseRunProps(innerRPrEl, ctx.theme);
          const merged = mergeRunProps(mergeRunProps(resolved.rPr, innerCharStyle), innerDirect);
          const text = textContentOf(child).trim() || "1";
          currentFragment().push(makeTextRun(text, merged, linkHref, linkAnchor, innerDirect.color !== undefined || innerCharStyle.color !== undefined, innerDirect.underline !== undefined || innerCharStyle.underline !== undefined, parsed.kind));
        } else {
          await walkChildren(child, linkHref, linkAnchor);
        }
      } else if (name === "ins" || name === "smartTag" || name === "customXml") {
        await walkChildren(child, linkHref, linkAnchor);
      } else if (name === "sdt") {
        const content = firstChild(child, "sdtContent");
        if (content) await walkChildren(content, linkHref, linkAnchor);
      } else if (name === "AlternateContent") {
        const chosen = selectAlternateContentChild(child);
        if (chosen) await walkChildren(chosen, linkHref, linkAnchor);
      }
    }
  };

  await walkChildren(pEl, undefined, undefined);

  const built: DocxParagraph[] = fragments.map((runs, idx) => ({
    kind: "paragraph",
    runs,
    headingLevel: idx === 0 ? resolved.headingLevel : undefined,
    isTitle: idx === 0 ? resolved.isTitle : undefined,
    isSubtitle: idx === 0 ? resolved.isSubtitle : undefined,
    align: resolved.pPr.align,
    spaceBefore: idx === 0 ? resolved.pPr.spaceBefore : 0,
    spaceAfter: idx === fragments.length - 1 ? resolved.pPr.spaceAfter : 0,
    lineHeightRatio: resolved.pPr.lineHeightRatio,
    lineHeightPx: resolved.pPr.lineHeightPx,
    indentLeft,
    indentRight: resolved.pPr.indentRight,
    firstLineIndent: idx === 0 ? resolved.pPr.firstLineIndent : undefined,
    hangingIndent: idx === 0 ? hangingIndent : undefined,
    background: resolved.pPr.background,
    borders: resolved.pPr.borders,
    listMarker: idx === 0 ? listMarker : undefined,
    bookmarks: idx === 0 && bookmarks.length > 0 ? bookmarks : undefined,
  }));

  if (hadPageBreak && built.every((p) => p.runs.length === 0)) {
    return {
      fragments: built,
      pageBreakBefore: Boolean(resolved.pPr.pageBreakBefore),
      sectPr,
    };
  }

  return {
    fragments: built,
    pageBreakBefore: Boolean(resolved.pPr.pageBreakBefore),
    sectPr,
  };
}

type TableLookFlags = {
  firstRow: boolean;
  lastRow: boolean;
  firstColumn: boolean;
  lastColumn: boolean;
  noHBand: boolean;
  noVBand: boolean;
};

function parseTableLook(tblLook: Element | undefined): TableLookFlags {
  if (!tblLook) {
    return { firstRow: true, lastRow: false, firstColumn: true, lastColumn: false, noHBand: false, noVBand: true };
  }
  const hexVal = attr(tblLook, "val");
  const bits = hexVal && /^[0-9a-fA-F]+$/.test(hexVal) ? parseInt(hexVal, 16) : 0;
  const flag = (name: string, mask: number, fallback: boolean): boolean => {
    const raw = attr(tblLook, name);
    if (raw === "1" || raw === "true") return true;
    if (raw === "0" || raw === "false") return false;
    return hexVal !== undefined ? (bits & mask) !== 0 : fallback;
  };
  return {
    firstRow: flag("firstRow", 0x0020, true),
    lastRow: flag("lastRow", 0x0040, false),
    firstColumn: flag("firstColumn", 0x0080, false),
    lastColumn: flag("lastColumn", 0x0100, false),
    noHBand: flag("noHBand", 0x0200, false),
    noVBand: flag("noVBand", 0x0400, true),
  };
}

function parseWidthSpec(node: Element | undefined): { widthPx?: number; widthPct?: number } {
  if (!node) return {};
  const type = attr(node, "type");
  const w = numAttr(node, "w");
  if (w === undefined || w <= 0) return {};
  if (type === "pct") return { widthPct: Math.min(100, w / 50) };
  if (type === "dxa" || !type) return { widthPx: twipsToPx(w) };
  return {};
}

type RawCell = {
  colStart: number;
  colSpan: number;
  rowSpan: number;
  vMerge?: "restart" | "continue";
  widthPx?: number;
  widthPct?: number;
  background?: string;
  tcBorders?: TableBordersSpec;
  cellMargins?: CellMargins;
  verticalAlign?: "top" | "middle" | "bottom";
  tcEl: Element;
};

async function parseTable(
  tblEl: Element,
  rels: PartRels,
  ctx: ParseContext,
  depth: number,
  inFootnote: boolean,
): Promise<DocxTable> {
  const tblPr = firstChild(tblEl, "tblPr");
  const tblStyleId = attr(firstChild(tblPr, "tblStyle"), "val") ?? ctx.styles.defaultTableStyleId;
  const tblStyleChain = styleChain(ctx.styles, tblStyleId);

  let styleBorders: TableBordersSpec | undefined;
  let styleBackground: string | undefined;
  let styleCellMargins: CellMargins | undefined;
  let styleRPr: RunProps = {};
  let stylePPr: ParagraphProps = { spaceAfter: 2 };
  const conditionals = new Map<string, TableConditionalStyle>();

  for (const st of tblStyleChain) {
    styleBorders = mergeBordersSpec(styleBorders, st.tblBorders);
    if (st.tblBackground) styleBackground = st.tblBackground;
    if (st.tblCellMargins) styleCellMargins = { ...styleCellMargins, ...st.tblCellMargins };
    styleRPr = mergeRunProps(styleRPr, st.rPr);
    stylePPr = mergeParagraphProps(stylePPr, st.pPr);
    for (const [key, val] of st.tblConditionals.entries()) {
      const existing = conditionals.get(key);
      conditionals.set(key, {
        rPr: mergeRunProps(existing?.rPr ?? {}, val.rPr ?? {}),
        pPr: mergeParagraphProps(existing?.pPr ?? {}, val.pPr ?? {}),
        background: val.background ?? existing?.background,
        borders: mergeBordersSpec(existing?.borders, val.borders),
        cellMargins: { ...existing?.cellMargins, ...val.cellMargins },
      });
    }
  }

  const directTblBorders = parseBordersSpec(firstChild(tblPr, "tblBorders"), ctx.theme);
  const tableBorders = mergeBordersSpec(styleBorders, directTblBorders);
  const tableBackground = resolveShading(firstChild(tblPr, "shd"), ctx.theme) ?? styleBackground;
  const directTblMargins = parseCellMargins(firstChild(tblPr, "tblCellMar"));
  const defaultCellMargins: CellMargins = {
    top: directTblMargins?.top ?? styleCellMargins?.top ?? 4,
    right: directTblMargins?.right ?? styleCellMargins?.right ?? 8,
    bottom: directTblMargins?.bottom ?? styleCellMargins?.bottom ?? 4,
    left: directTblMargins?.left ?? styleCellMargins?.left ?? 8,
  };
  const look = parseTableLook(firstChild(tblPr, "tblLook"));

  const tblWidth = parseWidthSpec(firstChild(tblPr, "tblW"));
  const tblJc = attr(firstChild(tblPr, "jc"), "val");
  const align = tblJc === "center" ? "center" : tblJc === "right" || tblJc === "end" ? "right" : tblJc === "left" || tblJc === "start" ? "left" : undefined;
  const tblIndEl = firstChild(tblPr, "tblInd");
  const tblIndW = numAttr(tblIndEl, "w");
  const indentLeft = tblIndW !== undefined && attr(tblIndEl, "type") !== "nil" ? twipsToPx(tblIndW) : undefined;

  const columnWidthsPx: number[] = [];
  const tblGrid = firstChild(tblEl, "tblGrid");
  for (const gridCol of childTags(tblGrid, "gridCol")) {
    const w = numAttr(gridCol, "w");
    if (w !== undefined && w > 0) columnWidthsPx.push(twipsToPx(w));
  }

  const trElements: Element[] = [];
  const collectRows = (container: Element) => {
    for (const child of childTags(container)) {
      const name = localName(child.name);
      if (name === "tr") trElements.push(child);
      else if (name === "sdt") {
        const content = firstChild(child, "sdtContent");
        if (content) collectRows(content);
      }
    }
  };
  collectRows(tblEl);

  const rawRows: Array<{ isHeader: boolean; minHeightPx?: number; cells: RawCell[] }> = [];
  let maxCols = columnWidthsPx.length;

  for (const trEl of trElements) {
    const trPr = firstChild(trEl, "trPr");
    const isHeader = Boolean(toggleAttr(firstChild(trPr, "tblHeader")));
    const trHeightVal = numAttr(firstChild(trPr, "trHeight"), "val");
    const minHeightPx = trHeightVal !== undefined && trHeightVal > 0 ? twipsToPx(trHeightVal) : undefined;

    const cells: RawCell[] = [];
    let colCursor = 0;
    const tcElements: Element[] = [];
    const collectCells = (container: Element) => {
      for (const child of childTags(container)) {
        const name = localName(child.name);
        if (name === "tc") tcElements.push(child);
        else if (name === "sdt") {
          const content = firstChild(child, "sdtContent");
          if (content) collectCells(content);
        }
      }
    };
    collectCells(trEl);

    for (const tcEl of tcElements) {
      const tcPr = firstChild(tcEl, "tcPr");
      const gridSpan = Math.max(1, numAttr(firstChild(tcPr, "gridSpan"), "val") ?? 1);
      const vMergeEl = firstChild(tcPr, "vMerge");
      let vMerge: "restart" | "continue" | undefined;
      if (vMergeEl) {
        const vVal = attr(vMergeEl, "val");
        vMerge = vVal === "restart" ? "restart" : "continue";
      }
      const tcWidth = parseWidthSpec(firstChild(tcPr, "tcW"));
      const tcBackground = resolveShading(firstChild(tcPr, "shd"), ctx.theme);
      const tcBorders = parseBordersSpec(firstChild(tcPr, "tcBorders"), ctx.theme);
      const tcMargins = parseCellMargins(firstChild(tcPr, "tcMar"));
      const vAlignRaw = attr(firstChild(tcPr, "vAlign"), "val");
      const verticalAlign = vAlignRaw === "center" ? "middle" : vAlignRaw === "bottom" ? "bottom" : vAlignRaw === "top" ? "top" : undefined;

      cells.push({
        colStart: colCursor,
        colSpan: gridSpan,
        rowSpan: 1,
        vMerge,
        widthPx: tcWidth.widthPx,
        widthPct: tcWidth.widthPct,
        background: tcBackground,
        tcBorders,
        cellMargins: tcMargins,
        verticalAlign,
        tcEl,
      });
      colCursor += gridSpan;
    }
    if (colCursor > maxCols) maxCols = colCursor;
    rawRows.push({ isHeader, minHeightPx, cells });
  }

  const activeVerticalAnchor = new Map<number, RawCell>();
  for (const row of rawRows) {
    const nextCells: RawCell[] = [];
    for (const cell of row.cells) {
      if (cell.vMerge === "continue") {
        const anchor = activeVerticalAnchor.get(cell.colStart);
        if (anchor) {
          anchor.rowSpan += 1;
          continue;
        }
      } else if (cell.vMerge === "restart") {
        activeVerticalAnchor.set(cell.colStart, cell);
      } else {
        for (let c = cell.colStart; c < cell.colStart + cell.colSpan; c += 1) {
          activeVerticalAnchor.delete(c);
        }
      }
      nextCells.push(cell);
    }
    row.cells = nextCells;
  }

  const totalRows = rawRows.length;
  const rows: DocxTableRow[] = [];
  for (let rowIndex = 0; rowIndex < totalRows; rowIndex += 1) {
    const rawRow = rawRows[rowIndex];
    const resolvedCells: DocxTableCell[] = [];
    for (const cell of rawRow.cells) {
      const isFirstRow = rowIndex === 0 && look.firstRow;
      const isLastRow = rowIndex === totalRows - 1 && totalRows > 1 && look.lastRow;
      const isFirstCol = cell.colStart === 0 && look.firstColumn;
      const isLastCol = cell.colStart + cell.colSpan >= maxCols && maxCols > 1 && look.lastColumn;
      const bodyRowIndex = look.firstRow ? rowIndex - 1 : rowIndex;
      const isBand1Horz = !look.noHBand && !isFirstRow && !isLastRow && bodyRowIndex >= 0 && bodyRowIndex % 2 === 0;
      const isBand2Horz = !look.noHBand && !isFirstRow && !isLastRow && bodyRowIndex >= 0 && bodyRowIndex % 2 === 1;

      const appliedConds: TableConditionalStyle[] = [];
      if (isBand1Horz) { const c = conditionals.get("band1Horz"); if (c) appliedConds.push(c); }
      if (isBand2Horz) { const c = conditionals.get("band2Horz"); if (c) appliedConds.push(c); }
      if (isFirstCol) { const c = conditionals.get("firstCol"); if (c) appliedConds.push(c); }
      if (isLastCol) { const c = conditionals.get("lastCol"); if (c) appliedConds.push(c); }
      if (isFirstRow) { const c = conditionals.get("firstRow"); if (c) appliedConds.push(c); }
      if (isLastRow) { const c = conditionals.get("lastRow"); if (c) appliedConds.push(c); }

      let cellRPr = styleRPr;
      let cellPPr = stylePPr;
      let condBg: string | undefined;
      let condBorders: TableBordersSpec | undefined;
      let condMargins: CellMargins | undefined;
      for (const cond of appliedConds) {
        if (cond.rPr) cellRPr = mergeRunProps(cellRPr, cond.rPr);
        if (cond.pPr) cellPPr = mergeParagraphProps(cellPPr, cond.pPr);
        if (cond.background) condBg = cond.background;
        if (cond.borders) condBorders = mergeBordersSpec(condBorders, cond.borders);
        if (cond.cellMargins) condMargins = { ...condMargins, ...cond.cellMargins };
      }

      const effectiveSpec = mergeBordersSpec(tableBorders, condBorders);
      const pickBorder = (
        directSide: DocxBorder | null | undefined,
        edgeSide: DocxBorder | null | undefined,
        insideSide: DocxBorder | null | undefined,
        isOuterEdge: boolean,
      ): DocxBorder | undefined => {
        if (directSide === null) return undefined;
        if (directSide !== undefined) return directSide;
        const chosen = isOuterEdge ? edgeSide : insideSide;
        return chosen ?? undefined;
      };

      const cellBorders: DocxBorders = {
        top: pickBorder(cell.tcBorders?.top, effectiveSpec?.top, effectiveSpec?.insideH, rowIndex === 0),
        bottom: pickBorder(cell.tcBorders?.bottom, effectiveSpec?.bottom, effectiveSpec?.insideH, rowIndex + cell.rowSpan >= totalRows),
        left: pickBorder(cell.tcBorders?.left, effectiveSpec?.left, effectiveSpec?.insideV, cell.colStart === 0),
        right: pickBorder(cell.tcBorders?.right, effectiveSpec?.right, effectiveSpec?.insideV, cell.colStart + cell.colSpan >= maxCols),
      };
      const hasBorder = Boolean(cellBorders.top || cellBorders.bottom || cellBorders.left || cellBorders.right);

      const cellBlocks = await parseBlocksInContainer(cell.tcEl, rels, ctx, cellRPr, cellPPr, depth + 1, inFootnote);

      resolvedCells.push({
        blocks: cellBlocks,
        colSpan: cell.colSpan,
        rowSpan: cell.rowSpan,
        widthPx: cell.widthPx,
        widthPct: cell.widthPct,
        background: cell.background ?? condBg,
        borders: hasBorder ? cellBorders : undefined,
        verticalAlign: cell.verticalAlign,
        paddingTop: cell.cellMargins?.top ?? condMargins?.top ?? defaultCellMargins.top,
        paddingRight: cell.cellMargins?.right ?? condMargins?.right ?? defaultCellMargins.right,
        paddingBottom: cell.cellMargins?.bottom ?? condMargins?.bottom ?? defaultCellMargins.bottom,
        paddingLeft: cell.cellMargins?.left ?? condMargins?.left ?? defaultCellMargins.left,
      });
    }
    rows.push({
      cells: resolvedCells,
      isHeader: rawRow.isHeader || (rowIndex === 0 && look.firstRow && conditionals.has("firstRow")),
      minHeightPx: rawRow.minHeightPx,
    });
  }

  return {
    kind: "table",
    rows,
    columnWidthsPx,
    widthPx: tblWidth.widthPx,
    widthPct: tblWidth.widthPct,
    align,
    indentLeft,
    background: tableBackground,
  };
}

async function parseBlocksInContainer(
  container: Element,
  rels: PartRels,
  ctx: ParseContext,
  tableBaseRPr: RunProps,
  tableBasePPr: ParagraphProps,
  depth: number,
  inFootnote: boolean,
): Promise<DocxBlock[]> {
  const blocks: DocxBlock[] = [];
  for (const child of childTags(container)) {
    const name = localName(child.name);
    if (name === "p") {
      const parsed = await parseParagraph(child, rels, ctx, tableBaseRPr, tableBasePPr, inFootnote);
      for (const fragment of parsed.fragments) blocks.push(fragment);
    } else if (name === "tbl" && depth < MAX_TABLE_DEPTH) {
      blocks.push(await parseTable(child, rels, ctx, depth, inFootnote));
    } else if (name === "sdt") {
      const content = firstChild(child, "sdtContent");
      if (content) {
        blocks.push(...await parseBlocksInContainer(content, rels, ctx, tableBaseRPr, tableBasePPr, depth, inFootnote));
      }
    }
  }
  return blocks;
}

function parseSectionLayout(sectPr: Element | undefined): SectionLayout {
  const pgSz = firstChild(sectPr, "pgSz");
  const rawW = numAttr(pgSz, "w");
  const rawH = numAttr(pgSz, "h");
  const orient = attr(pgSz, "orient");
  let width = rawW !== undefined && rawW > 0 ? twipsToPx(rawW) : DEFAULT_PAGE_WIDTH_PX;
  let height = rawH !== undefined && rawH > 0 ? twipsToPx(rawH) : DEFAULT_PAGE_HEIGHT_PX;
  if (orient === "landscape" && width < height) {
    const temp = width;
    width = height;
    height = temp;
  }

  const pgMar = firstChild(sectPr, "pgMar");
  const marginTop = numAttr(pgMar, "top") !== undefined ? Math.max(16, twipsToPx(numAttr(pgMar, "top") ?? 1440)) : DEFAULT_MARGIN_PX;
  const marginRight = numAttr(pgMar, "right") !== undefined ? Math.max(16, twipsToPx(numAttr(pgMar, "right") ?? 1440)) : DEFAULT_MARGIN_PX;
  const marginBottom = numAttr(pgMar, "bottom") !== undefined ? Math.max(16, twipsToPx(numAttr(pgMar, "bottom") ?? 1440)) : DEFAULT_MARGIN_PX;
  const marginLeft = numAttr(pgMar, "left") !== undefined ? Math.max(16, twipsToPx(numAttr(pgMar, "left") ?? 1440)) : DEFAULT_MARGIN_PX;
  const headerMargin = numAttr(pgMar, "header") !== undefined ? Math.max(12, twipsToPx(numAttr(pgMar, "header") ?? 720)) : DEFAULT_HEADER_FOOTER_MARGIN_PX;
  const footerMargin = numAttr(pgMar, "footer") !== undefined ? Math.max(12, twipsToPx(numAttr(pgMar, "footer") ?? 720)) : DEFAULT_HEADER_FOOTER_MARGIN_PX;

  const headerRefs = new Map<string, string>();
  for (const ref of childTags(sectPr, "headerReference")) {
    const type = attr(ref, "type") ?? "default";
    const rId = attr(ref, "id");
    if (rId) headerRefs.set(type, rId);
  }
  const footerRefs = new Map<string, string>();
  for (const ref of childTags(sectPr, "footerReference")) {
    const type = attr(ref, "type") ?? "default";
    const rId = attr(ref, "id");
    if (rId) footerRefs.set(type, rId);
  }

  const titlePg = Boolean(toggleAttr(firstChild(sectPr, "titlePg")));
  const breakType = attr(firstChild(sectPr, "type"), "val");

  return {
    width: Math.max(320, Math.min(2000, width)),
    height: Math.max(320, Math.min(2800, height)),
    marginTop,
    marginRight,
    marginBottom,
    marginLeft,
    headerMargin,
    footerMargin,
    titlePg,
    breakType,
    headerRefs,
    footerRefs,
  };
}

function hasVisibleBlocks(blocks: DocxBlock[]): boolean {
  for (const block of blocks) {
    if (block.kind === "table") return true;
    for (const run of block.runs) {
      if (run.kind === "image" || run.kind === "footnoteRef") return true;
      if (run.kind === "text" && run.text.trim().length > 0) return true;
    }
    if (block.borders || block.background) return true;
  }
  return false;
}

function resolveDynamicFieldsInBlocks(blocks: DocxBlock[], pageNumber: number, totalPages: number): DocxBlock[] {
  return blocks.map((block): DocxBlock => {
    if (block.kind === "table") {
      return {
        ...block,
        rows: block.rows.map((row) => ({
          ...row,
          cells: row.cells.map((cell) => ({
            ...cell,
            blocks: resolveDynamicFieldsInBlocks(cell.blocks, pageNumber, totalPages),
          })),
        })),
      };
    }
    return {
      ...block,
      runs: block.runs.map((run): DocxRun => {
        if (run.kind !== "text" || !run.dynamicField) return run;
        return {
          ...run,
          text: run.dynamicField === "page" ? String(pageNumber) : String(totalPages),
        };
      }),
    };
  });
}

async function loadHeaderOrFooter(
  rId: string | undefined,
  docRels: PartRels,
  ctx: ParseContext,
  cache: Map<string, DocxBlock[] | null>,
): Promise<DocxBlock[] | undefined> {
  if (!rId) return undefined;
  const partPath = docRels.internal.get(rId);
  if (!partPath) return undefined;
  const cached = cache.get(partPath);
  if (cached !== undefined) return cached ?? undefined;
  const xml = await readZipTextEntry(ctx.bytes, ctx.entries, partPath);
  if (!xml) {
    cache.set(partPath, null);
    return undefined;
  }
  const root = parseXml(xml);
  if (!root) {
    cache.set(partPath, null);
    return undefined;
  }
  const { rels } = await readPartRels(ctx.bytes, ctx.entries, partPath);
  const blocks = await parseBlocksInContainer(root, rels, ctx, {}, {}, 0, false);
  const result = hasVisibleBlocks(blocks) ? blocks : null;
  cache.set(partPath, result);
  return result ?? undefined;
}

async function resolvePageFootnotes(pageFootnoteIds: string[], ctx: ParseContext): Promise<DocxFootnote[]> {
  const footnotes: DocxFootnote[] = [];
  for (const id of pageFootnoteIds) {
    const def = ctx.footnotes.definitions.get(id);
    const label = ctx.footnotes.assignedNumbers.get(id);
    if (!def || !label) continue;
    const blocks = await parseBlocksInContainer(def.element, def.rels, ctx, { fontSize: 12 }, { spaceAfter: 3 }, 0, true);
    if (hasVisibleBlocks(blocks)) {
      footnotes.push({ id, label, blocks });
    }
  }
  return footnotes;
}

function extractDocumentTitle(pages: DocxPage[]): string | undefined {
  for (const page of pages) {
    for (const block of page.blocks) {
      if (block.kind !== "paragraph") continue;
      if (block.isTitle || block.headingLevel === 1) {
        const text = block.runs
          .map((run) => (run.kind === "text" ? run.text : ""))
          .join("")
          .trim();
        if (text) return text;
      }
    }
  }
  return undefined;
}

/**
 * Parse a Word (.docx) archive into structured pages, styled paragraphs, lists,
 * tables, images, hyperlinks, headers/footers, and footnotes for visual preview.
 */
export async function extractDocxDocument(bytes: Uint8Array): Promise<DocxDocument> {
  const entryList = listZipEntries(bytes, {
    maxCompressedBytes: MAX_COMPRESSED_BYTES,
    maxEntries: MAX_DOCX_ENTRIES,
    maxEntryUncompressedBytes: MAX_DOCX_ENTRY_BYTES,
    maxTotalUncompressedBytes: MAX_DOCX_TOTAL_UNCOMPRESSED,
  });
  const entries = zipEntryMap(entryList);

  const documentXml = await readZipTextEntry(bytes, entries, "word/document.xml");
  if (documentXml === null) throw new Error("Missing word/document.xml in DOCX archive.");
  const documentRoot = parseXml(documentXml);
  const body = documentRoot && firstChild(documentRoot, "body");
  if (!body) throw new Error("Missing document body in word/document.xml.");

  const { rels: docRels, raw: docRawRels } = await readPartRels(bytes, entries, "word/document.xml");

  const themeRel = docRawRels.find((r) => r.type.endsWith("/theme"));
  const themePath = themeRel?.target ?? "word/theme/theme1.xml";
  const theme = parseTheme(await readZipTextEntry(bytes, entries, themePath));

  const stylesRel = docRawRels.find((r) => r.type.endsWith("/styles"));
  const stylesPath = stylesRel?.target ?? "word/styles.xml";
  const styles = parseStyles(await readZipTextEntry(bytes, entries, stylesPath), theme);

  const numberingRel = docRawRels.find((r) => r.type.endsWith("/numbering"));
  const numberingPath = numberingRel?.target ?? "word/numbering.xml";
  const numbering = parseNumbering(await readZipTextEntry(bytes, entries, numberingPath), theme);

  const footnoteDefs = new Map<string, { element: Element; rels: PartRels }>();
  const footnotesRel = docRawRels.find((r) => r.type.endsWith("/footnotes"));
  const footnotesPath = footnotesRel?.target ?? "word/footnotes.xml";
  const footnotesXml = await readZipTextEntry(bytes, entries, footnotesPath);
  if (footnotesXml) {
    const fnRoot = parseXml(footnotesXml);
    const { rels: fnRels } = await readPartRels(bytes, entries, footnotesPath);
    for (const fnEl of childTags(fnRoot, "footnote")) {
      const id = attr(fnEl, "id");
      const type = attr(fnEl, "type");
      if (!id) continue;
      if (type === "separator" || type === "continuationSeparator" || type === "continuationNotice") continue;
      const numericId = Number(id);
      if (Number.isFinite(numericId) && numericId <= 0) continue;
      footnoteDefs.set(id, { element: fnEl, rels: fnRels });
    }
  }

  const ctx: ParseContext = {
    theme,
    styles,
    numbering,
    listCounters: new Map(),
    bytes,
    entries,
    media: {},
    mediaBytesTotal: 0,
    footnotes: {
      definitions: footnoteDefs,
      nextNumber: 1,
      assignedNumbers: new Map(),
      pageOrder: [],
    },
  };

  type RawPage = {
    blocks: DocxBlock[];
    footnoteIds: string[];
  };
  type RawSection = {
    layout: SectionLayout;
    pages: RawPage[];
  };

  const sections: RawSection[] = [];
  let currentPages: RawPage[] = [{ blocks: [], footnoteIds: [] }];

  const currentPage = (): RawPage => currentPages[currentPages.length - 1];

  const flushFootnotesToCurrentPage = () => {
    if (ctx.footnotes.pageOrder.length > 0) {
      currentPage().footnoteIds.push(...ctx.footnotes.pageOrder);
      ctx.footnotes.pageOrder = [];
    }
  };

  const startNewPage = () => {
    flushFootnotesToCurrentPage();
    currentPages.push({ blocks: [], footnoteIds: [] });
  };

  const bodyElements: Element[] = [];
  const collectBodyChildren = (container: Element) => {
    for (const child of childTags(container)) {
      const name = localName(child.name);
      if (name === "p" || name === "tbl") {
        bodyElements.push(child);
      } else if (name === "sdt") {
        const content = firstChild(child, "sdtContent");
        if (content) collectBodyChildren(content);
      }
    }
  };
  collectBodyChildren(body);

  for (const el of bodyElements) {
    const name = localName(el.name);
    if (name === "p") {
      const parsed = await parseParagraph(el, docRels, ctx, {}, {}, false);
      if (parsed.pageBreakBefore && currentPage().blocks.length > 0) {
        startNewPage();
      }
      for (let fragIdx = 0; fragIdx < parsed.fragments.length; fragIdx += 1) {
        const frag = parsed.fragments[fragIdx];
        if (fragIdx > 0) {
          startNewPage();
        }
        const isEmptyBreakWrapper = parsed.fragments.length > 1 && frag.runs.length === 0 && !frag.listMarker && !frag.borders && !frag.background;
        if (!isEmptyBreakWrapper) {
          currentPage().blocks.push(frag);
          flushFootnotesToCurrentPage();
        }
      }
      if (parsed.sectPr) {
        const nextLayout = parseSectionLayout(parsed.sectPr);
        if (nextLayout.breakType !== "continuous") {
          flushFootnotesToCurrentPage();
          sections.push({
            layout: nextLayout,
            pages: currentPages,
          });
          currentPages = [{ blocks: [], footnoteIds: [] }];
        }
      }
    } else if (name === "tbl") {
      const table = await parseTable(el, docRels, ctx, 0, false);
      currentPage().blocks.push(table);
      flushFootnotesToCurrentPage();
    }
  }

  flushFootnotesToCurrentPage();
  const finalSectPr = firstChild(body, "sectPr");
  const finalLayout = parseSectionLayout(finalSectPr);
  const hasRemainingContent = currentPages.some((p) => p.blocks.length > 0);
  if (hasRemainingContent || sections.length === 0) {
    sections.push({
      layout: finalLayout,
      pages: currentPages,
    });
  }

  const headerFooterCache = new Map<string, DocxBlock[] | null>();
  const pages: DocxPage[] = [];

  for (const section of sections) {
    for (let pageInSection = 0; pageInSection < section.pages.length; pageInSection += 1) {
      const rawPage = section.pages[pageInSection];
      if (sections.length > 1 || section.pages.length > 1) {
        if (!hasVisibleBlocks(rawPage.blocks) && rawPage.footnoteIds.length === 0 && pages.length > 0) {
          continue;
        }
      }
      const refKey = section.layout.titlePg && pageInSection === 0
        ? "first"
        : (pageInSection % 2 === 1 && section.layout.headerRefs.has("even") ? "even" : "default");
      const footerRefKey = section.layout.titlePg && pageInSection === 0
        ? "first"
        : (pageInSection % 2 === 1 && section.layout.footerRefs.has("even") ? "even" : "default");

      const header = await loadHeaderOrFooter(section.layout.headerRefs.get(refKey), docRels, ctx, headerFooterCache);
      const footer = await loadHeaderOrFooter(section.layout.footerRefs.get(footerRefKey), docRels, ctx, headerFooterCache);
      const footnotes = await resolvePageFootnotes(rawPage.footnoteIds, ctx);

      pages.push({
        index: pages.length,
        width: section.layout.width,
        height: section.layout.height,
        marginTop: section.layout.marginTop,
        marginRight: section.layout.marginRight,
        marginBottom: section.layout.marginBottom,
        marginLeft: section.layout.marginLeft,
        headerMargin: section.layout.headerMargin,
        footerMargin: section.layout.footerMargin,
        header,
        footer,
        blocks: rawPage.blocks,
        footnotes,
      });
    }
  }

  const totalPages = pages.length;
  const finalizedPages = pages.map((page) => {
    const pageNumber = page.index + 1;
    return {
      ...page,
      header: page.header ? resolveDynamicFieldsInBlocks(page.header, pageNumber, totalPages) : undefined,
      footer: page.footer ? resolveDynamicFieldsInBlocks(page.footer, pageNumber, totalPages) : undefined,
      blocks: resolveDynamicFieldsInBlocks(page.blocks, pageNumber, totalPages),
    };
  });

  const hasAnyContent = finalizedPages.some((p) => hasVisibleBlocks(p.blocks) || (p.header && hasVisibleBlocks(p.header)) || (p.footer && hasVisibleBlocks(p.footer)));
  if (!hasAnyContent) {
    return { pages: [], media: ctx.media };
  }

  return {
    pages: finalizedPages,
    media: ctx.media,
    title: extractDocumentTitle(finalizedPages),
  };
}
