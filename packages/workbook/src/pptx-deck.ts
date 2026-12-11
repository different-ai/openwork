import { DomUtils, parseDocument } from "htmlparser2";
import {
  assertSafeOfficeXml,
  listZipEntries,
  MAX_COMPRESSED_BYTES,
  normalizedZipPath,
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
const DEFAULT_SLIDE_WIDTH_PX = 1280;
const DEFAULT_SLIDE_HEIGHT_PX = 720;
const DEFAULT_INSET_LR_PX = 9.6;
const DEFAULT_INSET_TB_PX = 4.8;
const MAX_PPTX_ENTRIES = 512;
const MAX_PPTX_ENTRY_BYTES = 5 * 1024 * 1024;
const MAX_PPTX_TOTAL_UNCOMPRESSED = 32 * 1024 * 1024;
const MAX_PPTX_MEDIA_BYTES = 16 * 1024 * 1024;
const MAX_GROUP_DEPTH = 16;

export type PptxBounds = {
  x: number;
  y: number;
  width: number;
  height: number;
  rotation?: number;
  flipH?: boolean;
  flipV?: boolean;
};

export type PptxGradientStop = {
  position: number;
  color: string;
};

export type PptxFill =
  | { kind: "none" }
  | { kind: "solid"; color: string }
  | { kind: "gradient"; angle: number; stops: PptxGradientStop[]; radial?: boolean }
  | { kind: "image"; mediaPath: string; crop?: PptxCrop; tile?: boolean };

export type PptxCrop = {
  l: number;
  t: number;
  r: number;
  b: number;
};

export type PptxArrowHead = "none" | "triangle" | "stealth" | "arrow" | "oval" | "diamond";

export type PptxStroke = {
  color: string;
  width: number;
  dash?: "solid" | "dash" | "dot" | "dashDot" | "lgDash";
  headEnd?: PptxArrowHead;
  tailEnd?: PptxArrowHead;
};

export type PptxShadow = {
  blur: number;
  offsetX: number;
  offsetY: number;
  color: string;
};

export type PptxTextRun = {
  text: string;
  fontSize?: number;
  fontFamily?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  color?: string;
  highlight?: string;
  baseline?: number;
  letterSpacing?: number;
  isBreak?: boolean;
};

export type PptxBullet = {
  kind: "none" | "char" | "autoNum";
  char?: string;
  autoNumType?: string;
  startAt?: number;
  color?: string;
  sizePct?: number;
};

export type PptxParagraph = {
  runs: PptxTextRun[];
  align?: "left" | "center" | "right" | "justify";
  level?: number;
  marginLeft?: number;
  indent?: number;
  spaceBefore?: number;
  spaceAfter?: number;
  lineHeightPct?: number;
  lineHeightPx?: number;
  bullet?: PptxBullet;
};

export type PptxTextBody = {
  paragraphs: PptxParagraph[];
  verticalAlign?: "top" | "middle" | "bottom";
  paddingTop: number;
  paddingRight: number;
  paddingBottom: number;
  paddingLeft: number;
  wrap: boolean;
  fontScale?: number;
};

export type PptxCustomPath = {
  width: number;
  height: number;
  d: string;
};

export type PptxTableCellBorder = {
  color: string;
  width: number;
};

export type PptxTableCell = {
  text?: PptxTextBody;
  fill?: PptxFill;
  colSpan: number;
  rowSpan: number;
  verticalAlign?: "top" | "middle" | "bottom";
  borderTop?: PptxTableCellBorder;
  borderRight?: PptxTableCellBorder;
  borderBottom?: PptxTableCellBorder;
  borderLeft?: PptxTableCellBorder;
};

export type PptxTableRow = {
  height: number;
  cells: PptxTableCell[];
};

export type PptxChartSeries = {
  name: string;
  values: number[];
  color?: string;
  pointColors?: Record<number, string>;
};

export type PptxChart = {
  chartType: "bar" | "col" | "line" | "pie" | "doughnut" | "area" | "other";
  title?: string;
  grouping?: "clustered" | "stacked" | "percentStacked";
  categories: string[];
  series: PptxChartSeries[];
  showLegend?: boolean;
  accentColors: string[];
};

export type PptxElement =
  | {
      kind: "shape";
      bounds: PptxBounds;
      preset: string;
      adjustments?: Record<string, number>;
      customPath?: PptxCustomPath;
      fill?: PptxFill;
      stroke?: PptxStroke;
      shadow?: PptxShadow;
      text?: PptxTextBody;
      placeholderType?: string;
    }
  | {
      kind: "image";
      bounds: PptxBounds;
      mediaPath: string;
      preset?: string;
      adjustments?: Record<string, number>;
      crop?: PptxCrop;
      stroke?: PptxStroke;
      shadow?: PptxShadow;
      alt?: string;
    }
  | {
      kind: "connector";
      bounds: PptxBounds;
      preset: string;
      stroke?: PptxStroke;
    }
  | {
      kind: "table";
      bounds: PptxBounds;
      columnWidths: number[];
      rows: PptxTableRow[];
    }
  | {
      kind: "chart";
      bounds: PptxBounds;
      chart: PptxChart;
    };

export type PptxFallbackBlock = {
  heading: boolean;
  paragraphs: string[];
};

export type PptxSlide = {
  index: number;
  hidden?: boolean;
  title?: string;
  background: PptxFill;
  elements: PptxElement[];
  fallback?: {
    title: string;
    blocks: PptxFallbackBlock[];
  };
  notes?: string;
};

export type PptxMediaAsset = {
  mimeType: string;
  bytes: Uint8Array;
};

export type PptxDeck = {
  width: number;
  height: number;
  slides: PptxSlide[];
  media: Record<string, PptxMediaAsset>;
};

const PRESET_COLORS: Record<string, string> = {
  aliceBlue: "F0F8FF", antiqueWhite: "FAEBD7", aqua: "00FFFF", aquamarine: "7FFFD4",
  azure: "F0FFFF", beige: "F5F5DC", bisque: "FFE4C4", black: "000000",
  blanchedAlmond: "FFEBCD", blue: "0000FF", blueViolet: "8A2BE2", brown: "A52A2A",
  burlyWood: "DEB887", cadetBlue: "5F9EA0", chartreuse: "7FFF00", chocolate: "D2691E",
  coral: "FF7F50", cornflowerBlue: "6495ED", cornsilk: "FFF8DC", crimson: "DC143C",
  cyan: "00FFFF", dkBlue: "00008B", dkCyan: "008B8B", dkGoldenrod: "B8860B",
  dkGray: "A9A9A9", dkGreen: "006400", dkKhaki: "BDB76B", dkMagenta: "8B008B",
  dkOliveGreen: "556B2F", dkOrange: "FF8C00", dkOrchid: "9932CC", dkRed: "8B0000",
  dkSalmon: "E9967A", dkSeaGreen: "8FBC8F", dkSlateBlue: "483D8B", dkSlateGray: "2F4F4F",
  dkTurquoise: "00CED1", dkViolet: "9400D3", deepPink: "FF1493", deepSkyBlue: "00BFFF",
  dimGray: "696969", dodgerBlue: "1E90FF", firebrick: "B22222", floralWhite: "FFFAF0",
  forestGreen: "228B22", fuchsia: "FF00FF", gainsboro: "DCDCDC", ghostWhite: "F8F8FF",
  gold: "FFD700", goldenrod: "DAA520", gray: "808080", green: "008000",
  greenYellow: "ADFF2F", honeydew: "F0FFF0", hotPink: "FF69B4", indianRed: "CD5C5C",
  indigo: "4B0082", ivory: "FFFFF0", khaki: "F0E68C", lavender: "E6E6FA",
  lavenderBlush: "FFF0F5", lawnGreen: "7CFC00", lemonChiffon: "FFFACD", ltBlue: "ADD8E6",
  ltCoral: "F08080", ltCyan: "E0FFFF", ltGoldenrodYellow: "FAFAD2", ltGray: "D3D3D3",
  ltGreen: "90EE90", ltPink: "FFB6C1", ltSalmon: "FFA07A", ltSeaGreen: "20B2AA",
  ltSkyBlue: "87CEFA", ltSlateGray: "778899", ltSteelBlue: "B0C4DE", ltYellow: "FFFFE0",
  lime: "00FF00", limeGreen: "32CD32", linen: "FAF0E6", magenta: "FF00FF",
  maroon: "800000", medAquamarine: "66CDAA", medBlue: "0000CD", medOrchid: "BA55D3",
  medPurple: "9370DB", medSeaGreen: "3CB371", medSlateBlue: "7B68EE", medSpringGreen: "00FA9A",
  medTurquoise: "48D1CC", medVioletRed: "C71585", midnightBlue: "191970", mintCream: "F5FFFA",
  mistyRose: "FFE4E1", moccasin: "FFE4B5", navajoWhite: "FFDEAD", navy: "000080",
  oldLace: "FDF5E6", olive: "808000", oliveDrab: "6B8E23", orange: "FFA500",
  orangeRed: "FF4500", orchid: "DA70D6", paleGoldenrod: "EEE8AA", paleGreen: "98FB98",
  paleTurquoise: "AFEEEE", paleVioletRed: "DB7093", papayaWhip: "FFEFD5", peachPuff: "FFDAB9",
  peru: "CD853F", pink: "FFC0CB", plum: "DDA0DD", powderBlue: "B0E0E6",
  purple: "800080", red: "FF0000", rosyBrown: "BC8F8F", royalBlue: "4169E1",
  saddleBrown: "8B4513", salmon: "FA8072", sandyBrown: "F4A460", seaGreen: "2E8B57",
  seaShell: "FFF5EE", sienna: "A0522D", silver: "C0C0C0", skyBlue: "87CEEB",
  slateBlue: "6A5ACD", slateGray: "708090", snow: "FFFAFA", springGreen: "00FF7F",
  steelBlue: "4682B4", tan: "D2B48C", teal: "008080", thistle: "D8BFD8",
  tomato: "FF6347", turquoise: "40E0D0", violet: "EE82EE", wheat: "F5DEB3",
  white: "FFFFFF", whiteSmoke: "F5F5F5", yellow: "FFFF00", yellowGreen: "9ACD32",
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

const DEFAULT_COLOR_MAP: Record<string, string> = {
  bg1: "lt1",
  tx1: "dk1",
  bg2: "lt2",
  tx2: "dk2",
  accent1: "accent1",
  accent2: "accent2",
  accent3: "accent3",
  accent4: "accent4",
  accent5: "accent5",
  accent6: "accent6",
  hlink: "hlink",
  folHlink: "folHlink",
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

function boolAttr(node: Element | undefined, name: string): boolean | undefined {
  const raw = attr(node, name);
  if (raw === undefined) return undefined;
  if (raw === "1" || raw === "true") return true;
  if (raw === "0" || raw === "false") return false;
  return undefined;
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

function emuToPx(emu: number): number {
  return emu / EMU_PER_PX;
}

function hundredthPtToPx(val: number): number {
  return (val / 100) * (96 / 72);
}

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)));
}

function clampUnit(n: number): number {
  return Math.max(0, Math.min(1, n));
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

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return [h / 6, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hn = ((h % 1) + 1) % 1;
  if (s === 0) {
    const v = clampByte(l * 255);
    return [v, v, v];
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const hue2rgb = (t: number) => {
    let tn = t;
    if (tn < 0) tn += 1;
    if (tn > 1) tn -= 1;
    if (tn < 1 / 6) return p + (q - p) * 6 * tn;
    if (tn < 1 / 2) return q;
    if (tn < 2 / 3) return p + (q - p) * (2 / 3 - tn) * 6;
    return p;
  };
  return [clampByte(hue2rgb(hn + 1 / 3) * 255), clampByte(hue2rgb(hn) * 255), clampByte(hue2rgb(hn - 1 / 3) * 255)];
}

function formatRgba(r: number, g: number, b: number, a: number): string {
  const rc = clampByte(r);
  const gc = clampByte(g);
  const bc = clampByte(b);
  if (a >= 0.999) {
    return `#${rc.toString(16).padStart(2, "0")}${gc.toString(16).padStart(2, "0")}${bc.toString(16).padStart(2, "0")}`;
  }
  return `rgba(${rc}, ${gc}, ${bc}, ${Number(clampUnit(a).toFixed(3))})`;
}

function cssColorLuminance(color: string): number | null {
  const hex = parseHexRgb(color);
  let r: number;
  let g: number;
  let b: number;
  if (hex) {
    [r, g, b] = hex;
  } else {
    const match = color.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
    if (!match) return null;
    r = Number(match[1]);
    g = Number(match[2]);
    b = Number(match[3]);
  }
  const linear = [r, g, b].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

function parseColorAlpha(color: string): number {
  const match = color.match(/^rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([0-9.]+)\s*\)$/);
  return match ? Number(match[1]) : 1;
}

type ThemeData = {
  colors: Record<string, string>;
  majorFont?: string;
  minorFont?: string;
  fillStyles: Element[];
  bgFillStyles: Element[];
  lnStyles: Element[];
};

type ColorContext = {
  theme: ThemeData;
  colorMap: Record<string, string>;
};

function applyColorTransforms(baseRgb: [number, number, number], colorNode: Element): string {
  let [r, g, b] = baseRgb;
  let a = 1;
  for (const child of childTags(colorNode)) {
    const name = localName(child.name);
    const val = numAttr(child, "val");
    if (name === "alpha" && val !== undefined) {
      a = clampUnit(val / 100_000);
    } else if (name === "alphaMod" && val !== undefined) {
      a = clampUnit(a * (val / 100_000));
    } else if (name === "alphaOff" && val !== undefined) {
      a = clampUnit(a + val / 100_000);
    } else if (name === "tint" && val !== undefined) {
      const f = clampUnit(val / 100_000);
      r = r * f + 255 * (1 - f);
      g = g * f + 255 * (1 - f);
      b = b * f + 255 * (1 - f);
    } else if (name === "shade" && val !== undefined) {
      const f = clampUnit(val / 100_000);
      r = r * f;
      g = g * f;
      b = b * f;
    } else if (name === "lumMod" && val !== undefined) {
      const [h, s, l] = rgbToHsl(r, g, b);
      [r, g, b] = hslToRgb(h, s, clampUnit(l * (val / 100_000)));
    } else if (name === "lumOff" && val !== undefined) {
      const [h, s, l] = rgbToHsl(r, g, b);
      [r, g, b] = hslToRgb(h, s, clampUnit(l + val / 100_000));
    } else if (name === "satMod" && val !== undefined) {
      const [h, s, l] = rgbToHsl(r, g, b);
      [r, g, b] = hslToRgb(h, clampUnit(s * (val / 100_000)), l);
    } else if (name === "satOff" && val !== undefined) {
      const [h, s, l] = rgbToHsl(r, g, b);
      [r, g, b] = hslToRgb(h, clampUnit(s + val / 100_000), l);
    } else if (name === "hueMod" && val !== undefined) {
      const [h, s, l] = rgbToHsl(r, g, b);
      [r, g, b] = hslToRgb(h * (val / 100_000), s, l);
    } else if (name === "hueOff" && val !== undefined) {
      const [h, s, l] = rgbToHsl(r, g, b);
      [r, g, b] = hslToRgb(h + val / 21_600_000, s, l);
    } else if (name === "comp") {
      const [h, s, l] = rgbToHsl(r, g, b);
      [r, g, b] = hslToRgb((h + 0.5) % 1, s, l);
    } else if (name === "inv") {
      r = 255 - r;
      g = 255 - g;
      b = 255 - b;
    }
  }
  return formatRgba(r, g, b, a);
}

function resolveColor(container: Element | undefined, ctx: ColorContext, phClr?: string): string | undefined {
  if (!container) return undefined;
  for (const child of childTags(container)) {
    const name = localName(child.name);
    if (name === "srgbClr") {
      const rgb = parseHexRgb(attr(child, "val") ?? "");
      if (rgb) return applyColorTransforms(rgb, child);
    } else if (name === "schemeClr") {
      const key = attr(child, "val") ?? "";
      let hex: string | undefined;
      if (key === "phClr" && phClr) {
        const parsed = parseHexRgb(phClr);
        if (parsed) return applyColorTransforms(parsed, child);
        return phClr;
      } else {
        const mapped = ctx.colorMap[key] ?? key;
        hex = ctx.theme.colors[mapped] ?? ctx.theme.colors[key] ?? DEFAULT_THEME_COLORS[mapped] ?? DEFAULT_THEME_COLORS[key];
      }
      const rgb = hex ? parseHexRgb(hex) : null;
      if (rgb) return applyColorTransforms(rgb, child);
    } else if (name === "prstClr") {
      const key = attr(child, "val") ?? "";
      const hex = PRESET_COLORS[key];
      const rgb = hex ? parseHexRgb(hex) : null;
      if (rgb) return applyColorTransforms(rgb, child);
    } else if (name === "sysClr") {
      const hex = attr(child, "lastClr") ?? (attr(child, "val") === "windowText" ? "000000" : "FFFFFF");
      const rgb = parseHexRgb(hex);
      if (rgb) return applyColorTransforms(rgb, child);
    } else if (name === "scrgbClr") {
      const rn = clampByte(((numAttr(child, "r") ?? 0) / 100_000) * 255);
      const gn = clampByte(((numAttr(child, "g") ?? 0) / 100_000) * 255);
      const bn = clampByte(((numAttr(child, "b") ?? 0) / 100_000) * 255);
      return applyColorTransforms([rn, gn, bn], child);
    } else if (name === "hslClr") {
      const h = (numAttr(child, "hue") ?? 0) / 21_600_000;
      const s = clampUnit((numAttr(child, "sat") ?? 0) / 100_000);
      const l = clampUnit((numAttr(child, "lum") ?? 0) / 100_000);
      return applyColorTransforms(hslToRgb(h, s, l), child);
    }
  }
  return undefined;
}

function resolveSchemeHex(key: string, ctx: ColorContext): string {
  const mapped = ctx.colorMap[key] ?? key;
  const hex = ctx.theme.colors[mapped] ?? ctx.theme.colors[key] ?? DEFAULT_THEME_COLORS[mapped] ?? DEFAULT_THEME_COLORS[key] ?? "000000";
  return `#${hex}`;
}

function parseTheme(xml: string | null): ThemeData {
  const colors: Record<string, string> = { ...DEFAULT_THEME_COLORS };
  const fillStyles: Element[] = [];
  const bgFillStyles: Element[] = [];
  const lnStyles: Element[] = [];
  let majorFont: string | undefined;
  let minorFont: string | undefined;
  if (!xml) return { colors, majorFont, minorFont, fillStyles, bgFillStyles, lnStyles };
  const root = parseXml(xml);
  const themeElements = root && descendants([root], "themeElements").next().value;
  if (!themeElements) return { colors, majorFont, minorFont, fillStyles, bgFillStyles, lnStyles };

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

  const fmtScheme = firstChild(themeElements, "fmtScheme");
  if (fmtScheme) {
    const fills = firstChild(fmtScheme, "fillStyleLst");
    if (fills) fillStyles.push(...childTags(fills));
    const bgFills = firstChild(fmtScheme, "bgFillStyleLst");
    if (bgFills) bgFillStyles.push(...childTags(bgFills));
    const lns = firstChild(fmtScheme, "lnStyleLst");
    if (lns) lnStyles.push(...childTags(lns));
  }

  return { colors, majorFont, minorFont, fillStyles, bgFillStyles, lnStyles };
}

function parseColorMap(node: Element | undefined, base: Record<string, string> = DEFAULT_COLOR_MAP): Record<string, string> {
  if (!node) return { ...base };
  const map: Record<string, string> = { ...base };
  for (const key of Object.keys(DEFAULT_COLOR_MAP)) {
    const val = attr(node, key);
    if (val) map[key] = val;
  }
  return map;
}

function resolveFontFamily(typeface: string | undefined, theme: ThemeData): string | undefined {
  if (!typeface) return undefined;
  if (typeface.startsWith("+mj")) return theme.majorFont;
  if (typeface.startsWith("+mn")) return theme.minorFont;
  return typeface;
}

function parseCrop(srcRect: Element | undefined): PptxCrop | undefined {
  if (!srcRect) return undefined;
  const l = (numAttr(srcRect, "l") ?? 0) / 100_000;
  const t = (numAttr(srcRect, "t") ?? 0) / 100_000;
  const r = (numAttr(srcRect, "r") ?? 0) / 100_000;
  const b = (numAttr(srcRect, "b") ?? 0) / 100_000;
  if (l === 0 && t === 0 && r === 0 && b === 0) return undefined;
  return { l, t, r, b };
}

function supportedImageMime(path: string): string | null {
  const lower = path.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".svg")) return "image/svg+xml";
  if (lower.endsWith(".bmp")) return "image/bmp";
  return null;
}

function resolveBlipMediaPath(blipFill: Element, relsById: Map<string, string>): string | undefined {
  const blip = firstChild(blipFill, "blip");
  if (!blip) return undefined;
  const mainId = attr(blip, "embed") ?? attr(blip, "link");
  const mainPath = mainId ? relsById.get(mainId) : undefined;
  if (mainPath && supportedImageMime(mainPath)) return mainPath;
  const svgBlip = descendants([blip], "svgBlip").next().value;
  const svgId = svgBlip && (attr(svgBlip, "embed") ?? attr(svgBlip, "link"));
  const svgPath = svgId ? relsById.get(svgId) : undefined;
  if (svgPath && supportedImageMime(svgPath)) return svgPath;
  return mainPath && supportedImageMime(mainPath) ? mainPath : undefined;
}

function resolveFillNode(fillNode: Element, relsById: Map<string, string>, ctx: ColorContext, phClr?: string): PptxFill | undefined {
  const name = localName(fillNode.name);
  if (name === "noFill") return { kind: "none" };
  if (name === "solidFill") {
    const color = resolveColor(fillNode, ctx, phClr);
    return color ? { kind: "solid", color } : undefined;
  }
  if (name === "gradFill") {
    const gsLst = firstChild(fillNode, "gsLst");
    const stops: PptxGradientStop[] = [];
    for (const gs of childTags(gsLst, "gs")) {
      const pos = clampUnit((numAttr(gs, "pos") ?? 0) / 100_000);
      const color = resolveColor(gs, ctx, phClr);
      if (color) stops.push({ position: pos, color });
    }
    if (stops.length === 0) return undefined;
    stops.sort((a, b) => a.position - b.position);
    const path = firstChild(fillNode, "path");
    const lin = firstChild(fillNode, "lin");
    const ooxmlDeg = ((numAttr(lin, "ang") ?? 0) / 60_000);
    const angle = (ooxmlDeg + 90) % 360;
    return { kind: "gradient", angle, stops, radial: Boolean(path) };
  }
  if (name === "blipFill") {
    const mediaPath = resolveBlipMediaPath(fillNode, relsById);
    if (!mediaPath) return undefined;
    const crop = parseCrop(firstChild(fillNode, "srcRect"));
    const tile = Boolean(firstChild(fillNode, "tile"));
    return { kind: "image", mediaPath, crop, tile };
  }
  return undefined;
}

function resolveFill(container: Element | undefined, relsById: Map<string, string>, ctx: ColorContext, phClr?: string): PptxFill | undefined {
  if (!container) return undefined;
  for (const child of childTags(container)) {
    const resolved = resolveFillNode(child, relsById, ctx, phClr);
    if (resolved) return resolved;
  }
  return undefined;
}

function parseDash(prstDash: Element | undefined): PptxStroke["dash"] {
  const val = attr(prstDash, "val");
  if (!val || val === "solid") return "solid";
  if (val.includes("Dot") && val.includes("Dash")) return "dashDot";
  if (val.includes("Dot")) return "dot";
  if (val === "lgDash" || val === "sysDash") return "lgDash";
  return "dash";
}

function parseArrowHead(node: Element | undefined): PptxArrowHead | undefined {
  const type = attr(node, "type");
  if (!type || type === "none") return undefined;
  if (type === "triangle" || type === "stealth" || type === "arrow" || type === "oval" || type === "diamond") return type;
  return "triangle";
}

function resolveStroke(lnNode: Element | undefined, ctx: ColorContext, phClr?: string): PptxStroke | undefined {
  if (!lnNode) return undefined;
  if (firstChild(lnNode, "noFill")) return undefined;
  const solidFill = firstChild(lnNode, "solidFill");
  let color = resolveColor(solidFill, ctx, phClr);
  if (!color) {
    const gradFill = firstChild(lnNode, "gradFill");
    const firstGs = gradFill && descendants([gradFill], "gs").next().value;
    color = resolveColor(firstGs, ctx, phClr);
  }
  if (!color) return undefined;
  const wEmu = numAttr(lnNode, "w");
  const width = wEmu !== undefined ? Math.max(0.75, emuToPx(wEmu)) : 1;
  return {
    color,
    width,
    dash: parseDash(firstChild(lnNode, "prstDash")),
    headEnd: parseArrowHead(firstChild(lnNode, "headEnd")),
    tailEnd: parseArrowHead(firstChild(lnNode, "tailEnd")),
  };
}

function resolveShadow(container: Element | undefined, ctx: ColorContext): PptxShadow | undefined {
  const effectLst = firstChild(container, "effectLst");
  const shdw = firstChild(effectLst, "outerShdw");
  if (!shdw) return undefined;
  const color = resolveColor(shdw, ctx) ?? "rgba(0, 0, 0, 0.25)";
  const blur = emuToPx(numAttr(shdw, "blurRad") ?? 38100);
  const dist = emuToPx(numAttr(shdw, "dist") ?? 38100);
  const dirRad = (((numAttr(shdw, "dir") ?? 2700000) / 60_000) * Math.PI) / 180;
  return {
    blur,
    offsetX: Math.cos(dirRad) * dist,
    offsetY: Math.sin(dirRad) * dist,
    color,
  };
}

function parseBounds(xfrm: Element | undefined): PptxBounds | undefined {
  if (!xfrm) return undefined;
  const off = firstChild(xfrm, "off");
  const ext = firstChild(xfrm, "ext");
  if (!off || !ext) return undefined;
  const x = emuToPx(numAttr(off, "x") ?? 0);
  const y = emuToPx(numAttr(off, "y") ?? 0);
  const width = emuToPx(numAttr(ext, "cx") ?? 0);
  const height = emuToPx(numAttr(ext, "cy") ?? 0);
  const rotRaw = numAttr(xfrm, "rot");
  const rotation = rotRaw ? rotRaw / 60_000 : undefined;
  const flipH = boolAttr(xfrm, "flipH") || undefined;
  const flipV = boolAttr(xfrm, "flipV") || undefined;
  return { x, y, width, height, rotation, flipH, flipV };
}

type LevelStyle = {
  fontSize?: number;
  fontFamily?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  color?: string;
  align?: PptxParagraph["align"];
  marginLeft?: number;
  indent?: number;
  spaceBefore?: number;
  spaceBeforePct?: number;
  spaceAfter?: number;
  spaceAfterPct?: number;
  lineHeightPct?: number;
  lineHeightPx?: number;
  bullet?: PptxBullet;
};

type LevelStyleMap = Record<number, LevelStyle>;

function parseAlign(val: string | undefined): PptxParagraph["align"] | undefined {
  if (val === "l") return "left";
  if (val === "ctr") return "center";
  if (val === "r") return "right";
  if (val === "just" || val === "justLow" || val === "dist") return "justify";
  return undefined;
}

function parseSpacing(node: Element | undefined): { pct?: number; px?: number } {
  if (!node) return {};
  const spcPct = firstChild(node, "spcPct");
  const pctVal = numAttr(spcPct, "val");
  if (pctVal !== undefined) return { pct: pctVal / 100_000 };
  const spcPts = firstChild(node, "spcPts");
  const ptsVal = numAttr(spcPts, "val");
  if (ptsVal !== undefined) return { px: hundredthPtToPx(ptsVal) };
  return {};
}

function parseBullet(pPr: Element | undefined, ctx: ColorContext): PptxBullet | undefined {
  if (!pPr) return undefined;
  if (firstChild(pPr, "buNone")) return { kind: "none" };
  const buClr = firstChild(pPr, "buClr");
  const color = resolveColor(buClr, ctx);
  const buSzPct = firstChild(pPr, "buSzPct");
  const sizePctVal = numAttr(buSzPct, "val");
  const sizePct = sizePctVal !== undefined ? sizePctVal / 100_000 : undefined;
  const buChar = firstChild(pPr, "buChar");
  if (buChar) {
    return { kind: "char", char: attr(buChar, "char") || "•", color, sizePct };
  }
  const buAutoNum = firstChild(pPr, "buAutoNum");
  if (buAutoNum) {
    return {
      kind: "autoNum",
      autoNumType: attr(buAutoNum, "type") || "arabicPeriod",
      startAt: numAttr(buAutoNum, "startAt") ?? 1,
      color,
      sizePct,
    };
  }
  return undefined;
}

function parseRunStyle(rPr: Element | undefined, ctx: ColorContext): Partial<LevelStyle> & { highlight?: string; baseline?: number; letterSpacing?: number } {
  if (!rPr) return {};
  const out: Partial<LevelStyle> & { highlight?: string; baseline?: number; letterSpacing?: number } = {};
  const sz = numAttr(rPr, "sz");
  if (sz !== undefined) out.fontSize = hundredthPtToPx(sz);
  const b = boolAttr(rPr, "b");
  if (b !== undefined) out.bold = b;
  const i = boolAttr(rPr, "i");
  if (i !== undefined) out.italic = i;
  const u = attr(rPr, "u");
  if (u !== undefined) out.underline = u !== "none";
  const strike = attr(rPr, "strike");
  if (strike !== undefined) out.strike = strike !== "noStrike";
  const baseline = numAttr(rPr, "baseline");
  if (baseline !== undefined && baseline !== 0) out.baseline = baseline;
  const spc = numAttr(rPr, "spc");
  if (spc !== undefined) out.letterSpacing = hundredthPtToPx(spc);

  const latin = firstChild(rPr, "latin") ?? firstChild(rPr, "ea") ?? firstChild(rPr, "cs");
  const font = resolveFontFamily(attr(latin, "typeface"), ctx.theme);
  if (font) out.fontFamily = font;

  const solidFill = firstChild(rPr, "solidFill");
  const color = resolveColor(solidFill, ctx);
  if (color) out.color = color;

  const highlight = firstChild(rPr, "highlight");
  const hlColor = resolveColor(highlight, ctx);
  if (hlColor) out.highlight = hlColor;

  return out;
}

function parseParagraphStyle(pPr: Element | undefined, ctx: ColorContext): LevelStyle {
  if (!pPr) return {};
  const defRPr = parseRunStyle(firstChild(pPr, "defRPr"), ctx);
  const style: LevelStyle = { ...defRPr };
  const align = parseAlign(attr(pPr, "algn"));
  if (align) style.align = align;
  const marL = numAttr(pPr, "marL");
  if (marL !== undefined) style.marginLeft = emuToPx(marL);
  const indent = numAttr(pPr, "indent");
  if (indent !== undefined) style.indent = emuToPx(indent);

  const spcBef = parseSpacing(firstChild(pPr, "spcBef"));
  if (spcBef.px !== undefined) style.spaceBefore = spcBef.px;
  else if (spcBef.pct !== undefined) style.spaceBeforePct = spcBef.pct;

  const spcAft = parseSpacing(firstChild(pPr, "spcAft"));
  if (spcAft.px !== undefined) style.spaceAfter = spcAft.px;
  else if (spcAft.pct !== undefined) style.spaceAfterPct = spcAft.pct;

  const lnSpc = parseSpacing(firstChild(pPr, "lnSpc"));
  if (lnSpc.pct !== undefined) style.lineHeightPct = lnSpc.pct;
  if (lnSpc.px !== undefined) style.lineHeightPx = lnSpc.px;

  const bullet = parseBullet(pPr, ctx);
  if (bullet) style.bullet = bullet;

  return style;
}

function parseLevelStyleMap(container: Element | undefined, ctx: ColorContext): LevelStyleMap {
  const map: LevelStyleMap = {};
  if (!container) return map;
  const defPPr = firstChild(container, "defPPr");
  if (defPPr) map[-1] = parseParagraphStyle(defPPr, ctx);
  for (let lvl = 1; lvl <= 9; lvl += 1) {
    const node = firstChild(container, `lvl${lvl}pPr`);
    if (node) map[lvl - 1] = parseParagraphStyle(node, ctx);
  }
  return map;
}

function mergeLevelStyle(...styles: Array<LevelStyle | undefined>): LevelStyle {
  const out: LevelStyle = {};
  for (const style of styles) {
    if (!style) continue;
    if (style.fontSize !== undefined) out.fontSize = style.fontSize;
    if (style.fontFamily !== undefined) out.fontFamily = style.fontFamily;
    if (style.bold !== undefined) out.bold = style.bold;
    if (style.italic !== undefined) out.italic = style.italic;
    if (style.underline !== undefined) out.underline = style.underline;
    if (style.strike !== undefined) out.strike = style.strike;
    if (style.color !== undefined) out.color = style.color;
    if (style.align !== undefined) out.align = style.align;
    if (style.marginLeft !== undefined) out.marginLeft = style.marginLeft;
    if (style.indent !== undefined) out.indent = style.indent;
    if (style.spaceBefore !== undefined) out.spaceBefore = style.spaceBefore;
    if (style.spaceBeforePct !== undefined) out.spaceBeforePct = style.spaceBeforePct;
    if (style.spaceAfter !== undefined) out.spaceAfter = style.spaceAfter;
    if (style.spaceAfterPct !== undefined) out.spaceAfterPct = style.spaceAfterPct;
    if (style.lineHeightPct !== undefined) out.lineHeightPct = style.lineHeightPct;
    if (style.lineHeightPx !== undefined) out.lineHeightPx = style.lineHeightPx;
    if (style.bullet !== undefined) out.bullet = style.bullet;
  }
  return out;
}

type PlaceholderTemplate = {
  type?: string;
  idx?: string;
  bounds?: PptxBounds;
  preset?: string;
  adjustments?: Record<string, number>;
  fill?: PptxFill;
  stroke?: PptxStroke;
  lstStyle: LevelStyleMap;
  bodyPr?: Element;
};

type ParsedMaster = {
  path: string;
  theme: ThemeData;
  colorMap: Record<string, string>;
  background?: PptxFill;
  txStyles: {
    title: LevelStyleMap;
    body: LevelStyleMap;
    other: LevelStyleMap;
  };
  placeholdersByIdx: Map<string, PlaceholderTemplate>;
  placeholdersByType: Map<string, PlaceholderTemplate>;
  decorativeElements: PptxElement[];
};

type ParsedLayout = {
  path: string;
  master: ParsedMaster;
  colorMap: Record<string, string>;
  background?: PptxFill;
  showMasterSp: boolean;
  placeholdersByIdx: Map<string, PlaceholderTemplate>;
  placeholdersByType: Map<string, PlaceholderTemplate>;
  decorativeElements: PptxElement[];
};

function parseAdjustments(geom: Element | undefined): Record<string, number> | undefined {
  const avLst = firstChild(geom, "avLst");
  if (!avLst) return undefined;
  const out: Record<string, number> = {};
  let count = 0;
  for (const gd of childTags(avLst, "gd")) {
    const name = attr(gd, "name");
    const fmla = attr(gd, "fmla");
    if (!name || !fmla) continue;
    const match = fmla.match(/^val\s+(-?\d+(?:\.\d+)?)$/);
    if (match) {
      out[name] = Number(match[1]);
      count += 1;
    }
  }
  return count > 0 ? out : undefined;
}

function parseCustomGeom(custGeom: Element | undefined, bounds: PptxBounds): PptxCustomPath | undefined {
  const pathLst = firstChild(custGeom, "pathLst");
  const pathEl = firstChild(pathLst, "path");
  if (!pathEl) return undefined;
  const pw = numAttr(pathEl, "w") ?? Math.max(1, Math.round(bounds.width * EMU_PER_PX));
  const ph = numAttr(pathEl, "h") ?? Math.max(1, Math.round(bounds.height * EMU_PER_PX));
  const commands: string[] = [];
  let cx = 0;
  let cy = 0;
  for (const cmd of childTags(pathEl)) {
    const name = localName(cmd.name);
    if (name === "moveTo") {
      const pt = firstChild(cmd, "pt");
      cx = numAttr(pt, "x") ?? 0;
      cy = numAttr(pt, "y") ?? 0;
      commands.push(`M ${cx} ${cy}`);
    } else if (name === "lnTo") {
      const pt = firstChild(cmd, "pt");
      cx = numAttr(pt, "x") ?? cx;
      cy = numAttr(pt, "y") ?? cy;
      commands.push(`L ${cx} ${cy}`);
    } else if (name === "cubicBezTo") {
      const pts = childTags(cmd, "pt");
      if (pts.length >= 3) {
        const x1 = numAttr(pts[0], "x") ?? 0;
        const y1 = numAttr(pts[0], "y") ?? 0;
        const x2 = numAttr(pts[1], "x") ?? 0;
        const y2 = numAttr(pts[1], "y") ?? 0;
        cx = numAttr(pts[2], "x") ?? 0;
        cy = numAttr(pts[2], "y") ?? 0;
        commands.push(`C ${x1} ${y1} ${x2} ${y2} ${cx} ${cy}`);
      }
    } else if (name === "quadBezTo") {
      const pts = childTags(cmd, "pt");
      if (pts.length >= 2) {
        const x1 = numAttr(pts[0], "x") ?? 0;
        const y1 = numAttr(pts[0], "y") ?? 0;
        cx = numAttr(pts[1], "x") ?? 0;
        cy = numAttr(pts[1], "y") ?? 0;
        commands.push(`Q ${x1} ${y1} ${cx} ${cy}`);
      }
    } else if (name === "arcTo") {
      const wr = numAttr(cmd, "wR") ?? 0;
      const hr = numAttr(cmd, "hR") ?? 0;
      const stAng = ((numAttr(cmd, "stAng") ?? 0) / 60_000) * (Math.PI / 180);
      const swAng = ((numAttr(cmd, "swAng") ?? 0) / 60_000) * (Math.PI / 180);
      const endAng = stAng + swAng;
      const centerX = cx - wr * Math.cos(stAng);
      const centerY = cy - hr * Math.sin(stAng);
      cx = centerX + wr * Math.cos(endAng);
      cy = centerY + hr * Math.sin(endAng);
      const largeArc = Math.abs(swAng) > Math.PI ? 1 : 0;
      const sweep = swAng >= 0 ? 1 : 0;
      commands.push(`A ${wr} ${hr} 0 ${largeArc} ${sweep} ${cx} ${cy}`);
    } else if (name === "close") {
      commands.push("Z");
    }
  }
  if (commands.length === 0) return undefined;
  return { width: Math.max(1, pw), height: Math.max(1, ph), d: commands.join(" ") };
}

function resolveBackground(cSld: Element | undefined, relsById: Map<string, string>, ctx: ColorContext): PptxFill | undefined {
  const bg = firstChild(cSld, "bg");
  if (!bg) return undefined;
  const bgPr = firstChild(bg, "bgPr");
  if (bgPr) {
    const fill = resolveFill(bgPr, relsById, ctx);
    if (fill) return fill;
  }
  const bgRef = firstChild(bg, "bgRef");
  if (bgRef) {
    const idx = numAttr(bgRef, "idx") ?? 0;
    const phClr = resolveColor(bgRef, ctx);
    if (idx >= 1001 && ctx.theme.bgFillStyles[idx - 1001]) {
      const styled = resolveFillNode(ctx.theme.bgFillStyles[idx - 1001], relsById, ctx, phClr);
      if (styled) return styled;
    } else if (idx >= 1 && idx <= ctx.theme.fillStyles.length) {
      const styled = resolveFillNode(ctx.theme.fillStyles[idx - 1], relsById, ctx, phClr);
      if (styled) return styled;
    }
    if (phClr) return { kind: "solid", color: phClr };
  }
  return undefined;
}

function getPlaceholderInfo(sp: Element): { type?: string; idx?: string } | null {
  const nvSpPr = firstChild(sp, "nvSpPr");
  const nvPr = firstChild(nvSpPr, "nvPr");
  const ph = firstChild(nvPr, "ph");
  if (!ph) return null;
  return { type: attr(ph, "type"), idx: attr(ph, "idx") };
}

function findPlaceholderTemplate(
  ph: { type?: string; idx?: string } | null,
  layout?: ParsedLayout,
  master?: ParsedMaster,
): { layoutPh?: PlaceholderTemplate; masterPh?: PlaceholderTemplate } {
  if (!ph) return {};
  const lookup = (byIdx: Map<string, PlaceholderTemplate>, byType: Map<string, PlaceholderTemplate>) => {
    if (ph.idx !== undefined && byIdx.has(ph.idx)) return byIdx.get(ph.idx);
    if (ph.type && byType.has(ph.type)) return byType.get(ph.type);
    if (ph.type === "ctrTitle" && byType.has("title")) return byType.get("title");
    if (ph.type === "subTitle" && byType.has("body")) return byType.get("body");
    if (!ph.type && ph.idx === undefined && byType.has("body")) return byType.get("body");
    return undefined;
  };
  return {
    layoutPh: layout ? lookup(layout.placeholdersByIdx, layout.placeholdersByType) : undefined,
    masterPh: master ? lookup(master.placeholdersByIdx, master.placeholdersByType) : undefined,
  };
}

function resolveStyleRefFill(styleNode: Element | undefined, relsById: Map<string, string>, ctx: ColorContext): PptxFill | undefined {
  const fillRef = firstChild(styleNode, "fillRef");
  if (!fillRef) return undefined;
  const idx = numAttr(fillRef, "idx") ?? 0;
  if (idx <= 0) return undefined;
  const phClr = resolveColor(fillRef, ctx);
  if (idx >= 1001 && ctx.theme.bgFillStyles[idx - 1001]) {
    const styled = resolveFillNode(ctx.theme.bgFillStyles[idx - 1001], relsById, ctx, phClr);
    if (styled) return styled;
  } else if (idx >= 1 && idx <= ctx.theme.fillStyles.length) {
    const styled = resolveFillNode(ctx.theme.fillStyles[idx - 1], relsById, ctx, phClr);
    if (styled) return styled;
  }
  return phClr ? { kind: "solid", color: phClr } : undefined;
}

function resolveStyleRefStroke(styleNode: Element | undefined, ctx: ColorContext): PptxStroke | undefined {
  const lnRef = firstChild(styleNode, "lnRef");
  if (!lnRef) return undefined;
  const idx = numAttr(lnRef, "idx") ?? 0;
  if (idx <= 0) return undefined;
  const phClr = resolveColor(lnRef, ctx);
  if (idx >= 1 && idx <= ctx.theme.lnStyles.length) {
    const styled = resolveStroke(ctx.theme.lnStyles[idx - 1], ctx, phClr);
    if (styled) return styled;
  }
  return phClr ? { color: phClr, width: 1 } : undefined;
}

function resolveStyleFontRef(styleNode: Element | undefined, ctx: ColorContext): { color?: string; fontFamily?: string } {
  const fontRef = firstChild(styleNode, "fontRef");
  if (!fontRef) return {};
  const idx = attr(fontRef, "idx");
  const fontFamily = idx === "major" ? ctx.theme.majorFont : idx === "minor" ? ctx.theme.minorFont : undefined;
  const color = resolveColor(fontRef, ctx);
  return { color, fontFamily };
}

function parseVerticalAnchor(anchor: string | undefined): PptxTextBody["verticalAlign"] {
  if (anchor === "ctr") return "middle";
  if (anchor === "b") return "bottom";
  return "top";
}

function unwrapAlternateContent(children: Element[]): Element[] {
  const out: Element[] = [];
  for (const child of children) {
    if (localName(child.name) === "AlternateContent") {
      const fallback = firstChild(child, "Fallback");
      const choice = firstChild(child, "Choice");
      const preferred = fallback && childTags(fallback).length > 0 ? fallback : choice;
      if (preferred) out.push(...unwrapAlternateContent(childTags(preferred)));
    } else {
      out.push(child);
    }
  }
  return out;
}

function relsPathFor(partPath: string): string {
  const slash = partPath.lastIndexOf("/");
  const dir = slash === -1 ? "" : partPath.slice(0, slash + 1);
  const file = slash === -1 ? partPath : partPath.slice(slash + 1);
  return `${dir}_rels/${file}.rels`;
}

function dirOf(partPath: string): string {
  const slash = partPath.lastIndexOf("/");
  return slash === -1 ? "" : partPath.slice(0, slash);
}

const NON_BULLET_PLACEHOLDERS = new Set(["title", "ctrTitle", "subTitle", "sldNum", "dt", "ftr", "hdr"]);

function parseTextBody(
  txBody: Element | undefined,
  options: {
    ctx: ColorContext;
    slideNumber: number;
    placeholderType?: string;
    fill?: PptxFill;
    fontRef?: { color?: string; fontFamily?: string };
    defaultTextStyle: LevelStyleMap;
    masterTxStyles?: ParsedMaster["txStyles"];
    masterPh?: PlaceholderTemplate;
    layoutPh?: PlaceholderTemplate;
    defaultFontSizePx?: number;
    defaultVerticalAlign?: PptxTextBody["verticalAlign"];
    defaultPadding?: { top?: number; right?: number; bottom?: number; left?: number };
  },
): PptxTextBody | undefined {
  if (!txBody) return undefined;
  const { ctx, slideNumber, placeholderType, fill, fontRef, defaultTextStyle, masterTxStyles, masterPh, layoutPh } = options;
  const bodyPr = firstChild(txBody, "bodyPr") ?? layoutPh?.bodyPr ?? masterPh?.bodyPr;
  const lstStyle = parseLevelStyleMap(firstChild(txBody, "lstStyle"), ctx);

  const lIns = numAttr(bodyPr, "lIns");
  const rIns = numAttr(bodyPr, "rIns");
  const tIns = numAttr(bodyPr, "tIns");
  const bIns = numAttr(bodyPr, "bIns");
  const anchor = attr(bodyPr, "anchor") ?? attr(layoutPh?.bodyPr, "anchor") ?? attr(masterPh?.bodyPr, "anchor");
  const wrapAttr = attr(bodyPr, "wrap");
  const normAutofit = firstChild(bodyPr, "normAutofit");
  const fontScaleRaw = numAttr(normAutofit, "fontScale");
  const fontScale = fontScaleRaw !== undefined ? Math.max(0.4, Math.min(1, fontScaleRaw / 100_000)) : undefined;

  const isTitlePh = placeholderType === "title" || placeholderType === "ctrTitle";
  const isBodyPh = placeholderType === "body" || placeholderType === "obj" || placeholderType === "subTitle";
  const masterGroup = isTitlePh
    ? masterTxStyles?.title
    : isBodyPh
      ? masterTxStyles?.body
      : masterTxStyles?.other;

  let fallbackColor = resolveSchemeHex("tx1", ctx);
  if (fill?.kind === "solid") {
    const lum = cssColorLuminance(fill.color);
    const alpha = parseColorAlpha(fill.color);
    if (lum !== null && alpha > 0.5 && lum < 0.35) {
      fallbackColor = "#ffffff";
    }
  }

  const paragraphs: PptxParagraph[] = [];
  let hasAnyContent = false;

  for (const pNode of childTags(txBody, "p")) {
    const pPr = firstChild(pNode, "pPr");
    const lvl = numAttr(pPr, "lvl") ?? 0;
    const explicitPStyle = parseParagraphStyle(pPr, ctx);
    const inherited = mergeLevelStyle(
      defaultTextStyle[-1],
      defaultTextStyle[lvl],
      masterGroup?.[-1],
      masterGroup?.[lvl],
      masterPh?.lstStyle[-1],
      masterPh?.lstStyle[lvl],
      layoutPh?.lstStyle[-1],
      layoutPh?.lstStyle[lvl],
      fontRef ? { color: fontRef.color, fontFamily: fontRef.fontFamily } : undefined,
      lstStyle[-1],
      lstStyle[lvl],
      explicitPStyle,
    );

    const baseFontSize = inherited.fontSize ?? options.defaultFontSizePx ?? (isTitlePh ? 44 : 24);
    const baseFontFamily = inherited.fontFamily ?? (isTitlePh ? ctx.theme.majorFont : ctx.theme.minorFont);
    const baseColor = inherited.color ?? fallbackColor;

    const runs: PptxTextRun[] = [];
    for (const child of childTags(pNode)) {
      const name = localName(child.name);
      if (name === "r") {
        const textNode = firstChild(child, "t");
        const text = textContentOf(textNode);
        if (text.length === 0) continue;
        const rStyle = parseRunStyle(firstChild(child, "rPr"), ctx);
        runs.push({
          text,
          fontSize: rStyle.fontSize ?? baseFontSize,
          fontFamily: rStyle.fontFamily ?? baseFontFamily,
          bold: rStyle.bold ?? inherited.bold,
          italic: rStyle.italic ?? inherited.italic,
          underline: rStyle.underline ?? inherited.underline,
          strike: rStyle.strike ?? inherited.strike,
          color: rStyle.color ?? baseColor,
          highlight: rStyle.highlight,
          baseline: rStyle.baseline,
          letterSpacing: rStyle.letterSpacing,
        });
        if (text.trim().length > 0) hasAnyContent = true;
      } else if (name === "br") {
        const rStyle = parseRunStyle(firstChild(child, "rPr"), ctx);
        runs.push({
          text: "\n",
          isBreak: true,
          fontSize: rStyle.fontSize ?? baseFontSize,
        });
      } else if (name === "fld") {
        const fldType = attr(child, "type") ?? "";
        const textNode = firstChild(child, "t");
        const rawText = textContentOf(textNode);
        const text = fldType === "slidenum" ? String(slideNumber) : rawText;
        if (text.length === 0) continue;
        const rStyle = parseRunStyle(firstChild(child, "rPr"), ctx);
        runs.push({
          text,
          fontSize: rStyle.fontSize ?? baseFontSize,
          fontFamily: rStyle.fontFamily ?? baseFontFamily,
          bold: rStyle.bold ?? inherited.bold,
          italic: rStyle.italic ?? inherited.italic,
          underline: rStyle.underline ?? inherited.underline,
          strike: rStyle.strike ?? inherited.strike,
          color: rStyle.color ?? baseColor,
        });
        if (text.trim().length > 0) hasAnyContent = true;
      }
    }

    if (runs.length === 0) {
      const endRPr = parseRunStyle(firstChild(pNode, "endParaRPr"), ctx);
      runs.push({
        text: "",
        fontSize: endRPr.fontSize ?? baseFontSize,
      });
    }

    let bullet = inherited.bullet;
    if (placeholderType && NON_BULLET_PLACEHOLDERS.has(placeholderType) && !explicitPStyle.bullet) {
      bullet = { kind: "none" };
    }
    if (!placeholderType && !explicitPStyle.bullet && !lstStyle[lvl]?.bullet && !lstStyle[-1]?.bullet) {
      bullet = { kind: "none" };
    }
    if (runs.every((run) => run.text.trim().length === 0)) {
      bullet = { kind: "none" };
    }

    paragraphs.push({
      runs,
      align: inherited.align,
      level: lvl,
      marginLeft: inherited.marginLeft,
      indent: inherited.indent,
      spaceBefore: inherited.spaceBefore ?? (inherited.spaceBeforePct !== undefined ? inherited.spaceBeforePct * baseFontSize : undefined),
      spaceAfter: inherited.spaceAfter ?? (inherited.spaceAfterPct !== undefined ? inherited.spaceAfterPct * baseFontSize : undefined),
      lineHeightPct: inherited.lineHeightPct,
      lineHeightPx: inherited.lineHeightPx,
      bullet,
    });
  }

  if (!hasAnyContent) return undefined;

  return {
    paragraphs,
    verticalAlign: anchor ? parseVerticalAnchor(anchor) : (options.defaultVerticalAlign ?? "top"),
    paddingTop: tIns !== undefined ? emuToPx(tIns) : (options.defaultPadding?.top ?? DEFAULT_INSET_TB_PX),
    paddingRight: rIns !== undefined ? emuToPx(rIns) : (options.defaultPadding?.right ?? DEFAULT_INSET_LR_PX),
    paddingBottom: bIns !== undefined ? emuToPx(bIns) : (options.defaultPadding?.bottom ?? DEFAULT_INSET_TB_PX),
    paddingLeft: lIns !== undefined ? emuToPx(lIns) : (options.defaultPadding?.left ?? DEFAULT_INSET_LR_PX),
    wrap: wrapAttr !== "none",
    fontScale,
  };
}

function parseTable(
  tbl: Element,
  bounds: PptxBounds,
  relsById: Map<string, string>,
  ctx: ColorContext,
  slideNumber: number,
  defaultTextStyle: LevelStyleMap,
): PptxElement | undefined {
  const tblGrid = firstChild(tbl, "tblGrid");
  const rawCols = childTags(tblGrid, "gridCol").map((col) => emuToPx(numAttr(col, "w") ?? 0));
  const rawTotalW = rawCols.reduce((sum, w) => sum + w, 0);
  const columnWidths = rawCols.length > 0 && rawTotalW > 0
    ? rawCols.map((w) => (w / rawTotalW) * bounds.width)
    : [];

  const tblPr = firstChild(tbl, "tblPr");
  const firstRow = boolAttr(tblPr, "firstRow") ?? false;
  const bandRow = boolAttr(tblPr, "bandRow") ?? false;
  const headerFillColor = resolveSchemeHex("accent1", ctx);
  const bandFillColor = "#f8fafc";
  const defaultBorderColor = "rgba(148, 163, 184, 0.35)";

  const rows: PptxTableRow[] = [];
  const trNodes = childTags(tbl, "tr");
  for (let rowIndex = 0; rowIndex < trNodes.length; rowIndex += 1) {
    const tr = trNodes[rowIndex];
    const height = emuToPx(numAttr(tr, "h") ?? 0);
    const cells: PptxTableCell[] = [];
    for (const tc of childTags(tr, "tc")) {
      if (boolAttr(tc, "hMerge") || boolAttr(tc, "vMerge")) continue;
      const colSpan = Math.max(1, numAttr(tc, "gridSpan") ?? 1);
      const rowSpan = Math.max(1, numAttr(tc, "rowSpan") ?? 1);
      const tcPr = firstChild(tc, "tcPr");
      let fill = resolveFill(tcPr, relsById, ctx);
      if (!fill) {
        if (firstRow && rowIndex === 0) fill = { kind: "solid", color: headerFillColor };
        else if (bandRow && rowIndex % 2 === 1) fill = { kind: "solid", color: bandFillColor };
      }
      const borderOf = (name: string): PptxTableCellBorder | undefined => {
        const ln = firstChild(tcPr, name);
        if (!ln) return { color: defaultBorderColor, width: 1 };
        if (firstChild(ln, "noFill")) return undefined;
        const stroke = resolveStroke(ln, ctx);
        return stroke ? { color: stroke.color, width: stroke.width } : { color: defaultBorderColor, width: 1 };
      };
      const cellVerticalAlign = parseVerticalAnchor(attr(tcPr, "anchor") ?? "ctr");
      const marL = numAttr(tcPr, "marL");
      const marR = numAttr(tcPr, "marR");
      const marT = numAttr(tcPr, "marT");
      const marB = numAttr(tcPr, "marB");
      const text = parseTextBody(firstChild(tc, "txBody"), {
        ctx,
        slideNumber,
        fill,
        defaultTextStyle,
        defaultFontSizePx: 16,
        defaultVerticalAlign: cellVerticalAlign,
        defaultPadding: {
          top: marT !== undefined ? emuToPx(marT) : 6,
          right: marR !== undefined ? emuToPx(marR) : 10,
          bottom: marB !== undefined ? emuToPx(marB) : 6,
          left: marL !== undefined ? emuToPx(marL) : 10,
        },
      });
      if (firstRow && rowIndex === 0 && text && fill?.kind === "solid") {
        const lum = cssColorLuminance(fill.color);
        if (lum !== null && lum < 0.35) {
          for (const p of text.paragraphs) {
            for (const run of p.runs) {
              if (!run.bold) run.bold = true;
            }
          }
        }
      }
      cells.push({
        text,
        fill,
        colSpan,
        rowSpan,
        verticalAlign: cellVerticalAlign,
        borderTop: borderOf("lnT"),
        borderRight: borderOf("lnR"),
        borderBottom: borderOf("lnB"),
        borderLeft: borderOf("lnL"),
      });
    }
    rows.push({ height, cells });
  }

  if (rows.length === 0) return undefined;
  return { kind: "table", bounds, columnWidths, rows };
}

function extractChartStringCache(node: Element | undefined): string[] {
  if (!node) return [];
  const pts: Array<{ idx: number; val: string }> = [];
  for (const pt of descendants([node], "pt")) {
    const idx = numAttr(pt, "idx") ?? pts.length;
    const v = firstChild(pt, "v");
    pts.push({ idx, val: textContentOf(v).trim() });
  }
  pts.sort((a, b) => a.idx - b.idx);
  return pts.map((p) => p.val);
}

function extractChartNumCache(node: Element | undefined): number[] {
  if (!node) return [];
  const pts: Array<{ idx: number; val: number }> = [];
  for (const pt of descendants([node], "pt")) {
    const idx = numAttr(pt, "idx") ?? pts.length;
    const v = firstChild(pt, "v");
    const parsed = Number(textContentOf(v).trim());
    pts.push({ idx, val: Number.isFinite(parsed) ? parsed : 0 });
  }
  pts.sort((a, b) => a.idx - b.idx);
  return pts.map((p) => p.val);
}

function parseChartXml(xml: string, ctx: ColorContext): PptxChart | undefined {
  const root = parseXml(xml);
  const chartNode = root && descendants([root], "chart").next().value;
  if (!chartNode) return undefined;

  const titleNode = firstChild(chartNode, "title");
  let title: string | undefined;
  if (titleNode) {
    const pieces = Array.from(descendants([titleNode], "t"), (t) => textContentOf(t)).join("").trim();
    if (pieces) title = pieces;
  }

  const plotArea = firstChild(chartNode, "plotArea");
  if (!plotArea) return undefined;

  let chartType: PptxChart["chartType"] = "other";
  let chartEl: Element | undefined;
  for (const child of childTags(plotArea)) {
    const name = localName(child.name);
    if (name === "barChart" || name === "bar3DChart") {
      const dir = attr(firstChild(child, "barDir"), "val");
      chartType = dir === "bar" ? "bar" : "col";
      chartEl = child;
      break;
    } else if (name === "lineChart" || name === "line3DChart") {
      chartType = "line";
      chartEl = child;
      break;
    } else if (name === "areaChart" || name === "area3DChart") {
      chartType = "area";
      chartEl = child;
      break;
    } else if (name === "pieChart" || name === "pie3DChart") {
      chartType = "pie";
      chartEl = child;
      break;
    } else if (name === "doughnutChart") {
      chartType = "doughnut";
      chartEl = child;
      break;
    } else if (name.endsWith("Chart")) {
      chartEl = child;
      break;
    }
  }
  if (!chartEl) return undefined;

  const groupingVal = attr(firstChild(chartEl, "grouping"), "val");
  const grouping: PptxChart["grouping"] =
    groupingVal === "stacked" ? "stacked"
      : groupingVal === "percentStacked" ? "percentStacked"
        : "clustered";

  const accentColors = [1, 2, 3, 4, 5, 6].map((n) => resolveSchemeHex(`accent${n}`, ctx));
  let categories: string[] = [];
  const series: PptxChartSeries[] = [];

  for (const ser of childTags(chartEl, "ser")) {
    const tx = firstChild(ser, "tx");
    let name = "";
    if (tx) {
      const v = descendants([tx], "v").next().value;
      name = textContentOf(v).trim();
    }
    const cat = firstChild(ser, "cat");
    if (categories.length === 0 && cat) {
      categories = extractChartStringCache(cat);
    }
    const val = firstChild(ser, "val");
    const values = extractChartNumCache(val);
    const spPr = firstChild(ser, "spPr");
    const fill = resolveFill(spPr, new Map(), ctx);
    const color = fill?.kind === "solid" ? fill.color : undefined;
    const pointColors: Record<number, string> = {};
    let hasPointColors = false;
    for (const dPt of childTags(ser, "dPt")) {
      const idx = numAttr(firstChild(dPt, "idx"), "val");
      const ptFill = resolveFill(firstChild(dPt, "spPr"), new Map(), ctx);
      if (idx !== undefined && ptFill?.kind === "solid") {
        pointColors[idx] = ptFill.color;
        hasPointColors = true;
      }
    }
    series.push({
      name: name || `Series ${series.length + 1}`,
      values,
      color,
      pointColors: hasPointColors ? pointColors : undefined,
    });
  }

  const showLegend = Boolean(firstChild(chartNode, "legend"));
  return { chartType, title, grouping, categories, series, showLegend, accentColors };
}

function transformBoundsInGroup(
  bounds: PptxBounds,
  groupBounds: PptxBounds,
  chOff: { x: number; y: number },
  chExt: { width: number; height: number },
): PptxBounds {
  const scaleX = chExt.width > 0 ? groupBounds.width / chExt.width : 1;
  const scaleY = chExt.height > 0 ? groupBounds.height / chExt.height : 1;
  let x = groupBounds.x + (bounds.x - chOff.x) * scaleX;
  let y = groupBounds.y + (bounds.y - chOff.y) * scaleY;
  const width = bounds.width * scaleX;
  const height = bounds.height * scaleY;
  if (groupBounds.flipH) {
    x = groupBounds.x + groupBounds.width - (x - groupBounds.x) - width;
  }
  if (groupBounds.flipV) {
    y = groupBounds.y + groupBounds.height - (y - groupBounds.y) - height;
  }
  return {
    x,
    y,
    width,
    height,
    rotation: ((bounds.rotation ?? 0) + (groupBounds.rotation ?? 0)) || undefined,
    flipH: Boolean(bounds.flipH) !== Boolean(groupBounds.flipH) || undefined,
    flipV: Boolean(bounds.flipV) !== Boolean(groupBounds.flipV) || undefined,
  };
}

function transformElementBounds(
  element: PptxElement,
  groupBounds: PptxBounds,
  chOff: { x: number; y: number },
  chExt: { width: number; height: number },
): PptxElement {
  return {
    ...element,
    bounds: transformBoundsInGroup(element.bounds, groupBounds, chOff, chExt),
  };
}

function paragraphPlainText(paragraph: Element): string {
  return Array.from(descendants(paragraph.children, "t"), (run) => textContentOf(run)).join("").trim();
}

function extractFallback(slideRoot: Element): { title: string; blocks: PptxFallbackBlock[] } {
  let title = "";
  const blocks: PptxFallbackBlock[] = [];
  const seenParagraphs = new Set<Element>();

  for (const sp of descendants([slideRoot], "sp")) {
    const ph = getPlaceholderInfo(sp);
    if (ph?.type === "sldNum" || ph?.type === "ftr" || ph?.type === "dt") {
      for (const p of descendants([sp], "p")) seenParagraphs.add(p);
      continue;
    }
    const isTitleShape = ph?.type === "title" || ph?.type === "ctrTitle";
    const lines: string[] = [];
    for (const p of descendants([sp], "p")) {
      seenParagraphs.add(p);
      const text = paragraphPlainText(p);
      if (text) lines.push(text);
    }
    if (lines.length === 0) continue;
    if (isTitleShape) {
      title = title ? `${title}\n${lines.join("\n")}` : lines.join("\n");
    } else {
      blocks.push({ heading: ph?.type === "subTitle", paragraphs: lines });
    }
  }

  const loose: string[] = [];
  for (const p of descendants([slideRoot], "p")) {
    if (seenParagraphs.has(p)) continue;
    const text = paragraphPlainText(p);
    if (text) loose.push(text);
  }
  if (loose.length > 0) {
    blocks.push({ heading: false, paragraphs: loose });
  }

  return { title, blocks };
}

function extractTitleText(elements: PptxElement[]): string | undefined {
  for (const el of elements) {
    if (el.kind === "shape" && (el.placeholderType === "title" || el.placeholderType === "ctrTitle") && el.text) {
      const joined = el.text.paragraphs
        .map((p) => p.runs.map((r) => r.text).join("").trim())
        .filter(Boolean)
        .join(" ");
      if (joined) return joined;
    }
  }
  return undefined;
}

async function resolveSlideParts(bytes: Uint8Array, entries: Map<string, ZipEntry>): Promise<{
  slideParts: string[];
  width: number;
  height: number;
  defaultTextStyleXml?: Element;
}> {
  const manifest = await readZipTextEntry(bytes, entries, "ppt/presentation.xml");
  if (manifest === null) {
    const slideParts = [...entries.keys()]
      .filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    if (slideParts.length === 0) throw new Error("Missing PowerPoint presentation part.");
    return { slideParts, width: DEFAULT_SLIDE_WIDTH_PX, height: DEFAULT_SLIDE_HEIGHT_PX };
  }
  const root = parseXml(manifest);
  const sldSz = root && firstChild(root, "sldSz");
  const cx = numAttr(sldSz, "cx");
  const cy = numAttr(sldSz, "cy");
  const width = cx && cx > 0 ? emuToPx(cx) : DEFAULT_SLIDE_WIDTH_PX;
  const height = cy && cy > 0 ? emuToPx(cy) : DEFAULT_SLIDE_HEIGHT_PX;
  const defaultTextStyleXml = root && firstChild(root, "defaultTextStyle");

  const rels = relationshipEntries(await readZipTextEntry(bytes, entries, "ppt/_rels/presentation.xml.rels"), "ppt");
  const relsById = new Map(rels.map((entry) => [entry.id, entry.target]));
  const list = root && firstChild(root, "sldIdLst");
  if (!list) return { slideParts: [], width, height, defaultTextStyleXml };

  const slideParts = childTags(list, "sldId").map((node) => {
    const id = Object.entries(node.attribs).find(([key]) => key.endsWith(":id") || key === "r:id")?.[1];
    const part = id && relsById.get(id);
    if (!part || !/^ppt\/slides\/[^/]+\.xml$/.test(part)) {
      throw new Error("Missing or unsupported Office slide part.");
    }
    return part;
  });

  return { slideParts, width, height, defaultTextStyleXml };
}

export async function extractPptxDeck(bytes: Uint8Array): Promise<PptxDeck> {
  const zipEntries = listZipEntries(bytes, {
    maxCompressedBytes: MAX_COMPRESSED_BYTES,
    maxEntries: MAX_PPTX_ENTRIES,
    maxEntryUncompressedBytes: MAX_PPTX_ENTRY_BYTES,
    maxTotalUncompressedBytes: MAX_PPTX_TOTAL_UNCOMPRESSED,
  });
  const entries = zipEntryMap(zipEntries);

  const { slideParts, width, height, defaultTextStyleXml } = await resolveSlideParts(bytes, entries);
  const mediaPathsNeeded = new Set<string>();
  const themeCache = new Map<string, ThemeData>();
  const masterCache = new Map<string, ParsedMaster>();
  const layoutCache = new Map<string, ParsedLayout>();

  const loadTheme = async (path: string | undefined): Promise<ThemeData> => {
    const resolved = path && entries.has(path) ? path : entries.has("ppt/theme/theme1.xml") ? "ppt/theme/theme1.xml" : "";
    if (!resolved) return parseTheme(null);
    const existing = themeCache.get(resolved);
    if (existing) return existing;
    const theme = parseTheme(await readZipTextEntry(bytes, entries, resolved));
    themeCache.set(resolved, theme);
    return theme;
  };

  const loadRels = async (partPath: string): Promise<{ entries: RelationshipEntry[]; byId: Map<string, string> }> => {
    const relsXml = await readZipTextEntry(bytes, entries, relsPathFor(partPath));
    const list = relationshipEntries(relsXml, dirOf(partPath));
    return { entries: list, byId: new Map(list.map((entry) => [entry.id, entry.target])) };
  };

  const parseShapeTree = async (
    spTree: Element | undefined,
    options: {
      relsById: Map<string, string>;
      ctx: ColorContext;
      slideNumber: number;
      defaultTextStyle: LevelStyleMap;
      layout?: ParsedLayout;
      master?: ParsedMaster;
      skipPlaceholders?: boolean;
      depth?: number;
    },
  ): Promise<PptxElement[]> => {
    if (!spTree) return [];
    const depth = options.depth ?? 0;
    if (depth > MAX_GROUP_DEPTH) return [];
    const elements: PptxElement[] = [];

    for (const node of unwrapAlternateContent(childTags(spTree))) {
      const name = localName(node.name);
      if (name === "sp") {
        const ph = getPlaceholderInfo(node);
        if (options.skipPlaceholders && ph) continue;

        const { layoutPh, masterPh } = findPlaceholderTemplate(ph, options.layout, options.master);
        const spPr = firstChild(node, "spPr");
        const styleNode = firstChild(node, "style");
        const bounds = parseBounds(firstChild(spPr, "xfrm")) ?? layoutPh?.bounds ?? masterPh?.bounds;
        if (!bounds || (bounds.width <= 0 && bounds.height <= 0)) continue;

        const prstGeom = firstChild(spPr, "prstGeom");
        const custGeom = firstChild(spPr, "custGeom");
        const preset = attr(prstGeom, "prst") ?? layoutPh?.preset ?? masterPh?.preset ?? "rect";
        const adjustments = parseAdjustments(prstGeom) ?? layoutPh?.adjustments ?? masterPh?.adjustments;
        const customPath = custGeom ? parseCustomGeom(custGeom, bounds) : undefined;

        const directFill = resolveFill(spPr, options.relsById, options.ctx);
        const fill = directFill
          ?? resolveStyleRefFill(styleNode, options.relsById, options.ctx)
          ?? layoutPh?.fill
          ?? masterPh?.fill;
        if (fill?.kind === "image") mediaPathsNeeded.add(fill.mediaPath);

        const lnNode = firstChild(spPr, "ln");
        const stroke = lnNode
          ? resolveStroke(lnNode, options.ctx)
          : resolveStyleRefStroke(styleNode, options.ctx) ?? layoutPh?.stroke ?? masterPh?.stroke;

        const shadow = resolveShadow(spPr, options.ctx);
        const fontRef = resolveStyleFontRef(styleNode, options.ctx);
        const text = parseTextBody(firstChild(node, "txBody"), {
          ctx: options.ctx,
          slideNumber: options.slideNumber,
          placeholderType: ph?.type ?? layoutPh?.type ?? masterPh?.type,
          fill: fill?.kind === "none" ? undefined : fill,
          fontRef,
          defaultTextStyle: options.defaultTextStyle,
          masterTxStyles: options.master?.txStyles,
          masterPh,
          layoutPh,
        });

        const hasVisual = (fill && fill.kind !== "none") || Boolean(stroke) || Boolean(text);
        if (!hasVisual) continue;

        elements.push({
          kind: "shape",
          bounds,
          preset,
          adjustments,
          customPath,
          fill: fill?.kind === "none" ? undefined : fill,
          stroke,
          shadow,
          text,
          placeholderType: ph?.type ?? layoutPh?.type ?? masterPh?.type,
        });
      } else if (name === "pic") {
        const nvPicPr = firstChild(node, "nvPicPr");
        const nvPr = firstChild(nvPicPr, "nvPr");
        if (options.skipPlaceholders && firstChild(nvPr, "ph")) continue;
        const cNvPr = firstChild(nvPicPr, "cNvPr");
        const alt = attr(cNvPr, "descr") || attr(cNvPr, "name") || undefined;

        const spPr = firstChild(node, "spPr");
        const bounds = parseBounds(firstChild(spPr, "xfrm"));
        if (!bounds || bounds.width <= 0 || bounds.height <= 0) continue;

        const blipFill = firstChild(node, "blipFill");
        if (!blipFill) continue;
        const mediaPath = resolveBlipMediaPath(blipFill, options.relsById);
        if (!mediaPath || !entries.has(mediaPath)) continue;
        mediaPathsNeeded.add(mediaPath);

        const prstGeom = firstChild(spPr, "prstGeom");
        const preset = attr(prstGeom, "prst");
        const adjustments = parseAdjustments(prstGeom);
        const crop = parseCrop(firstChild(blipFill, "srcRect"));
        const stroke = resolveStroke(firstChild(spPr, "ln"), options.ctx);
        const shadow = resolveShadow(spPr, options.ctx);

        elements.push({
          kind: "image",
          bounds,
          mediaPath,
          preset,
          adjustments,
          crop,
          stroke,
          shadow,
          alt,
        });
      } else if (name === "cxnSp") {
        const spPr = firstChild(node, "spPr");
        const styleNode = firstChild(node, "style");
        const bounds = parseBounds(firstChild(spPr, "xfrm"));
        if (!bounds) continue;
        const prstGeom = firstChild(spPr, "prstGeom");
        const preset = attr(prstGeom, "prst") ?? "straightConnector1";
        const lnNode = firstChild(spPr, "ln");
        const stroke = lnNode
          ? resolveStroke(lnNode, options.ctx)
          : resolveStyleRefStroke(styleNode, options.ctx) ?? { color: resolveSchemeHex("tx1", options.ctx), width: 1.5 };
        if (!stroke) continue;
        elements.push({
          kind: "connector",
          bounds,
          preset,
          stroke,
        });
      } else if (name === "grpSp") {
        const grpSpPr = firstChild(node, "grpSpPr");
        const xfrm = firstChild(grpSpPr, "xfrm");
        const groupBounds = parseBounds(xfrm);
        const chOffEl = firstChild(xfrm, "chOff");
        const chExtEl = firstChild(xfrm, "chExt");
        const children = await parseShapeTree(node, { ...options, depth: depth + 1 });
        if (groupBounds && chOffEl && chExtEl) {
          const chOff = { x: emuToPx(numAttr(chOffEl, "x") ?? 0), y: emuToPx(numAttr(chOffEl, "y") ?? 0) };
          const chExt = { width: emuToPx(numAttr(chExtEl, "cx") ?? 0), height: emuToPx(numAttr(chExtEl, "cy") ?? 0) };
          for (const child of children) {
            elements.push(transformElementBounds(child, groupBounds, chOff, chExt));
          }
        } else {
          elements.push(...children);
        }
      } else if (name === "graphicFrame") {
        const xfrm = firstChild(node, "xfrm");
        const bounds = parseBounds(xfrm);
        if (!bounds || bounds.width <= 0 || bounds.height <= 0) continue;
        const graphic = firstChild(node, "graphic");
        const graphicData = firstChild(graphic, "graphicData");
        const tbl = firstChild(graphicData, "tbl");
        if (tbl) {
          const tableEl = parseTable(tbl, bounds, options.relsById, options.ctx, options.slideNumber, options.defaultTextStyle);
          if (tableEl) elements.push(tableEl);
          continue;
        }
        const chartRef = firstChild(graphicData, "chart");
        const chartRelId = chartRef && (attr(chartRef, "id") ?? Object.entries(chartRef.attribs).find(([k]) => k.endsWith(":id"))?.[1]);
        const chartPath = chartRelId && options.relsById.get(chartRelId);
        if (chartPath && entries.has(chartPath)) {
          const chartXml = await readZipTextEntry(bytes, entries, chartPath);
          if (chartXml) {
            const chart = parseChartXml(chartXml, options.ctx);
            if (chart) elements.push({ kind: "chart", bounds, chart });
          }
        }
      }
    }

    return elements;
  };

  const collectPlaceholders = (
    spTree: Element | undefined,
    relsById: Map<string, string>,
    ctx: ColorContext,
  ): { byIdx: Map<string, PlaceholderTemplate>; byType: Map<string, PlaceholderTemplate> } => {
    const byIdx = new Map<string, PlaceholderTemplate>();
    const byType = new Map<string, PlaceholderTemplate>();
    if (!spTree) return { byIdx, byType };
    for (const node of unwrapAlternateContent(childTags(spTree))) {
      if (localName(node.name) !== "sp") continue;
      const ph = getPlaceholderInfo(node);
      if (!ph) continue;
      const spPr = firstChild(node, "spPr");
      const prstGeom = firstChild(spPr, "prstGeom");
      const txBody = firstChild(node, "txBody");
      const template: PlaceholderTemplate = {
        type: ph.type,
        idx: ph.idx,
        bounds: parseBounds(firstChild(spPr, "xfrm")),
        preset: attr(prstGeom, "prst"),
        adjustments: parseAdjustments(prstGeom),
        fill: resolveFill(spPr, relsById, ctx),
        stroke: resolveStroke(firstChild(spPr, "ln"), ctx),
        lstStyle: parseLevelStyleMap(firstChild(txBody, "lstStyle"), ctx),
        bodyPr: firstChild(txBody, "bodyPr"),
      };
      if (ph.idx !== undefined && !byIdx.has(ph.idx)) byIdx.set(ph.idx, template);
      if (ph.type && !byType.has(ph.type)) byType.set(ph.type, template);
    }
    return { byIdx, byType };
  };

  const loadMaster = async (masterPath: string): Promise<ParsedMaster> => {
    const existing = masterCache.get(masterPath);
    if (existing) return existing;
    const xml = await readZipTextEntry(bytes, entries, masterPath);
    const rels = await loadRels(masterPath);
    const themeRel = rels.entries.find((entry) => entry.type.endsWith("/theme") || entry.target.includes("/theme/"));
    const theme = await loadTheme(themeRel?.target);
    const root = xml ? parseXml(xml) : undefined;
    const colorMap = parseColorMap(firstChild(root, "clrMap"));
    const ctx: ColorContext = { theme, colorMap };
    const defaultTextStyle = parseLevelStyleMap(defaultTextStyleXml, ctx);
    const cSld = firstChild(root, "cSld");
    const background = resolveBackground(cSld, rels.byId, ctx);
    if (background?.kind === "image") mediaPathsNeeded.add(background.mediaPath);
    const txStylesNode = firstChild(root, "txStyles");
    const txStyles = {
      title: parseLevelStyleMap(firstChild(txStylesNode, "titleStyle"), ctx),
      body: parseLevelStyleMap(firstChild(txStylesNode, "bodyStyle"), ctx),
      other: parseLevelStyleMap(firstChild(txStylesNode, "otherStyle"), ctx),
    };
    const spTree = firstChild(cSld, "spTree");
    const { byIdx, byType } = collectPlaceholders(spTree, rels.byId, ctx);
    const decorativeElements = await parseShapeTree(spTree, {
      relsById: rels.byId,
      ctx,
      slideNumber: 1,
      defaultTextStyle,
      skipPlaceholders: true,
    });
    const parsed: ParsedMaster = {
      path: masterPath,
      theme,
      colorMap,
      background,
      txStyles,
      placeholdersByIdx: byIdx,
      placeholdersByType: byType,
      decorativeElements,
    };
    masterCache.set(masterPath, parsed);
    return parsed;
  };

  const loadLayout = async (layoutPath: string): Promise<ParsedLayout | undefined> => {
    if (!entries.has(layoutPath)) return undefined;
    const existing = layoutCache.get(layoutPath);
    if (existing) return existing;
    const xml = await readZipTextEntry(bytes, entries, layoutPath);
    if (!xml) return undefined;
    const root = parseXml(xml);
    const rels = await loadRels(layoutPath);
    const masterRel = rels.entries.find((entry) => entry.type.endsWith("/slideMaster") || entry.target.includes("/slideMasters/"));
    const masterPath = masterRel?.target ?? (entries.has("ppt/slideMasters/slideMaster1.xml") ? "ppt/slideMasters/slideMaster1.xml" : "");
    const master = masterPath && entries.has(masterPath)
      ? await loadMaster(masterPath)
      : {
          path: "",
          theme: await loadTheme(undefined),
          colorMap: { ...DEFAULT_COLOR_MAP },
          txStyles: { title: {}, body: {}, other: {} },
          placeholdersByIdx: new Map<string, PlaceholderTemplate>(),
          placeholdersByType: new Map<string, PlaceholderTemplate>(),
          decorativeElements: [],
        };

    const clrMapOvr = firstChild(root, "clrMapOvr");
    const override = firstChild(clrMapOvr, "overrideClrMapping");
    const colorMap = override ? parseColorMap(override, master.colorMap) : { ...master.colorMap };
    const ctx: ColorContext = { theme: master.theme, colorMap };
    const defaultTextStyle = parseLevelStyleMap(defaultTextStyleXml, ctx);
    const cSld = firstChild(root, "cSld");
    const background = resolveBackground(cSld, rels.byId, ctx);
    if (background?.kind === "image") mediaPathsNeeded.add(background.mediaPath);
    const showMasterSp = boolAttr(root, "showMasterSp") ?? true;
    const spTree = firstChild(cSld, "spTree");
    const { byIdx, byType } = collectPlaceholders(spTree, rels.byId, ctx);
    const decorativeElements = await parseShapeTree(spTree, {
      relsById: rels.byId,
      ctx,
      slideNumber: 1,
      defaultTextStyle,
      master,
      skipPlaceholders: true,
    });

    const parsed: ParsedLayout = {
      path: layoutPath,
      master,
      colorMap,
      background,
      showMasterSp,
      placeholdersByIdx: byIdx,
      placeholdersByType: byType,
      decorativeElements,
    };
    layoutCache.set(layoutPath, parsed);
    return parsed;
  };

  const fallbackTheme = await loadTheme(undefined);
  const slides: PptxSlide[] = [];

  for (let index = 0; index < slideParts.length; index += 1) {
    const part = slideParts[index];
    const xml = await readZipTextEntry(bytes, entries, part);
    if (xml === null) throw new Error("Missing or unreadable Office slide part.");
    const root = parseXml(xml);
    if (!root || localName(root.name) !== "sld") throw new Error("Missing or unreadable Office slide part.");

    const rels = await loadRels(part);
    const layoutRel = rels.entries.find((entry) => entry.type.endsWith("/slideLayout") || entry.target.includes("/slideLayouts/"));
    const layout = layoutRel ? await loadLayout(layoutRel.target) : undefined;
    const master = layout?.master;

    const theme = master?.theme ?? fallbackTheme;
    const baseColorMap = layout?.colorMap ?? master?.colorMap ?? DEFAULT_COLOR_MAP;
    const clrMapOvr = firstChild(root, "clrMapOvr");
    const override = firstChild(clrMapOvr, "overrideClrMapping");
    const colorMap = override ? parseColorMap(override, baseColorMap) : { ...baseColorMap };
    const ctx: ColorContext = { theme, colorMap };
    const defaultTextStyle = parseLevelStyleMap(defaultTextStyleXml, ctx);

    const cSld = firstChild(root, "cSld");
    const slideBg = resolveBackground(cSld, rels.byId, ctx);
    if (slideBg?.kind === "image") mediaPathsNeeded.add(slideBg.mediaPath);
    const background: PptxFill =
      slideBg
      ?? layout?.background
      ?? master?.background
      ?? { kind: "solid", color: resolveSchemeHex("bg1", ctx) };

    const showMasterSp = boolAttr(root, "showMasterSp") ?? true;
    const elements: PptxElement[] = [];
    if (showMasterSp && layout?.showMasterSp !== false && master) {
      elements.push(...master.decorativeElements);
    }
    if (showMasterSp && layout) {
      elements.push(...layout.decorativeElements);
    }

    const spTree = firstChild(cSld, "spTree");
    const slideElements = await parseShapeTree(spTree, {
      relsById: rels.byId,
      ctx,
      slideNumber: index + 1,
      defaultTextStyle,
      layout,
      master,
    });
    elements.push(...slideElements);

    let notes: string | undefined;
    const notesRel = rels.entries.find((entry) => entry.type.endsWith("/notesSlide") || entry.target.includes("/notesSlides/"));
    if (notesRel && entries.has(notesRel.target)) {
      const notesXml = await readZipTextEntry(bytes, entries, notesRel.target);
      if (notesXml) {
        const notesRoot = parseXml(notesXml);
        if (notesRoot) {
          const lines: string[] = [];
          for (const sp of descendants([notesRoot], "sp")) {
            const ph = getPlaceholderInfo(sp);
            if (ph?.type === "sldNum" || ph?.type === "sldImg") continue;
            for (const p of descendants([sp], "p")) {
              const line = paragraphPlainText(p);
              if (line) lines.push(line);
            }
          }
          if (lines.length > 0) notes = lines.join("\n");
        }
      }
    }

    const fallback = elements.length === 0 ? extractFallback(root) : undefined;
    const title = extractTitleText(elements) || fallback?.title || undefined;
    const hidden = boolAttr(root, "show") === false ? true : undefined;

    slides.push({
      index,
      hidden,
      title,
      background,
      elements,
      fallback,
      notes,
    });
  }

  const media: Record<string, PptxMediaAsset> = {};
  let totalMediaBytes = 0;
  for (const mediaPath of mediaPathsNeeded) {
    const entry = entries.get(normalizedZipPath(mediaPath));
    const mimeType = supportedImageMime(mediaPath);
    if (!entry || !mimeType) continue;
    if (totalMediaBytes + entry.uncompressedSize > MAX_PPTX_MEDIA_BYTES) continue;
    const data = await readZipEntryData(bytes, entry);
    totalMediaBytes += data.byteLength;
    media[mediaPath] = { mimeType, bytes: data };
  }

  return { width, height, slides, media };
}
