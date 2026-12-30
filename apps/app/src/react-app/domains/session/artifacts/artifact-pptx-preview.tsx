/** @jsxImportSource react */
import { useCallback, useId, useMemo, useState, type CSSProperties } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import {
  extractPptxDeck,
  OfficeSizeLimitError,
  type PptxBounds,
  type PptxChart,
  type PptxDeck,
  type PptxElement,
  type PptxFill,
  type PptxParagraph,
  type PptxShadow,
  type PptxSlide,
  type PptxStroke,
  type PptxTextBody,
} from "@openwork/workbook";

import { t } from "@/i18n";
import { PublicPart } from "@/react-app/kernel/modules/public-part";

import { OfficePreviewLoading, PreviewError } from "./preview";

const bufferIds = new WeakMap<ArrayBuffer, number>();
let nextBufferId = 0;
function bufferId(bytes: ArrayBuffer): number {
  const existing = bufferIds.get(bytes);
  if (existing !== undefined) return existing;
  const id = nextBufferId++;
  bufferIds.set(bytes, id);
  return id;
}

const SANS_FALLBACK = '-apple-system, BlinkMacSystemFont, "Segoe UI", "Helvetica Neue", Arial, sans-serif';
const SERIF_FALLBACK = 'Georgia, "Times New Roman", Times, serif';
const MONO_FALLBACK = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';

function resolveCssFontFamily(name: string | undefined): string {
  if (!name) return SANS_FALLBACK;
  const clean = name.replace(/["';{}<>]/g, "").trim();
  if (!clean) return SANS_FALLBACK;
  const lower = clean.toLowerCase();
  if (lower === "calibri" || lower === "aptos" || lower === "carlito") {
    return `"${clean}", "Carlito", ${SANS_FALLBACK}`;
  }
  if (lower.includes("mono") || lower === "consolas" || lower === "courier new" || lower === "courier") {
    return `"${clean}", ${MONO_FALLBACK}`;
  }
  if (lower === "cambria" || lower === "georgia" || lower.includes("times") || lower.includes("serif") && !lower.includes("sans")) {
    return `"${clean}", ${SERIF_FALLBACK}`;
  }
  return `"${clean}", ${SANS_FALLBACK}`;
}

function cssFillStyle(fill: PptxFill | undefined, mediaUrls: Record<string, string>): CSSProperties {
  if (!fill || fill.kind === "none") return {};
  if (fill.kind === "solid") return { backgroundColor: fill.color };
  if (fill.kind === "gradient") {
    const stops = fill.stops.map((s) => `${s.color} ${(s.position * 100).toFixed(1)}%`).join(", ");
    return {
      backgroundImage: fill.radial
        ? `radial-gradient(circle, ${stops})`
        : `linear-gradient(${fill.angle.toFixed(1)}deg, ${stops})`,
    };
  }
  if (fill.kind === "image") {
    const url = mediaUrls[fill.mediaPath];
    if (!url) return {};
    return {
      backgroundImage: `url("${url}")`,
      backgroundSize: fill.tile ? "auto" : "cover",
      backgroundRepeat: fill.tile ? "repeat" : "no-repeat",
      backgroundPosition: "center",
    };
  }
  return {};
}

function cssShadowFilter(shadow: PptxShadow | undefined): string | undefined {
  if (!shadow) return undefined;
  return `drop-shadow(${shadow.offsetX.toFixed(1)}px ${shadow.offsetY.toFixed(1)}px ${Math.max(1, shadow.blur * 0.6).toFixed(1)}px ${shadow.color})`;
}

function cssBoxShadow(shadow: PptxShadow | undefined): string | undefined {
  if (!shadow) return undefined;
  return `${shadow.offsetX.toFixed(1)}px ${shadow.offsetY.toFixed(1)}px ${shadow.blur.toFixed(1)}px ${shadow.color}`;
}

function strokeDashArray(dash: PptxStroke["dash"], width: number): string | undefined {
  const w = Math.max(1, width);
  if (!dash || dash === "solid") return undefined;
  if (dash === "dot") return `${w} ${w * 2}`;
  if (dash === "dash") return `${w * 4} ${w * 3}`;
  if (dash === "lgDash") return `${w * 8} ${w * 3}`;
  if (dash === "dashDot") return `${w * 4} ${w * 2} ${w} ${w * 2}`;
  return undefined;
}

function formatAutoNum(type: string | undefined, value: number): string {
  const safe = Math.max(1, value);
  const toAlpha = (n: number, upper: boolean) => {
    let rem = n;
    let out = "";
    while (rem > 0) {
      rem -= 1;
      out = String.fromCharCode((upper ? 65 : 97) + (rem % 26)) + out;
      rem = Math.floor(rem / 26);
    }
    return out;
  };
  const toRoman = (n: number, upper: boolean) => {
    const table: Array<[number, string]> = [
      [1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"], [90, "XC"],
      [50, "L"], [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"],
    ];
    let rem = Math.min(3999, n);
    let out = "";
    for (const [val, sym] of table) {
      while (rem >= val) {
        out += sym;
        rem -= val;
      }
    }
    return upper ? out : out.toLowerCase();
  };
  switch (type) {
    case "alphaLcPeriod": return `${toAlpha(safe, false)}.`;
    case "alphaUcPeriod": return `${toAlpha(safe, true)}.`;
    case "alphaLcParenR": return `${toAlpha(safe, false)})`;
    case "alphaUcParenR": return `${toAlpha(safe, true)})`;
    case "alphaLcParenBoth": return `(${toAlpha(safe, false)})`;
    case "romanLcPeriod": return `${toRoman(safe, false)}.`;
    case "romanUcPeriod": return `${toRoman(safe, true)}.`;
    case "arabicParenR": return `${safe})`;
    case "arabicParenBoth": return `(${safe})`;
    case "arabicPlain": return `${safe}`;
    default: return `${safe}.`;
  }
}

function presetPathD(preset: string, w: number, h: number, adj?: Record<string, number>): string | null {
  const a1 = adj?.adj ?? adj?.adj1;
  switch (preset) {
    case "triangle": {
      const tip = w * ((a1 ?? 50_000) / 100_000);
      return `M ${tip} 0 L ${w} ${h} L 0 ${h} Z`;
    }
    case "rtTriangle":
      return `M 0 0 L ${w} ${h} L 0 ${h} Z`;
    case "diamond":
      return `M ${w / 2} 0 L ${w} ${h / 2} L ${w / 2} ${h} L 0 ${h / 2} Z`;
    case "parallelogram": {
      const dx = Math.min(w * 0.45, Math.min(w, h) * ((a1 ?? 25_000) / 100_000));
      return `M ${dx} 0 L ${w} 0 L ${w - dx} ${h} L 0 ${h} Z`;
    }
    case "trapezoid": {
      const dx = Math.min(w * 0.45, Math.min(w, h) * ((a1 ?? 25_000) / 100_000));
      return `M ${dx} 0 L ${w - dx} 0 L ${w} ${h} L 0 ${h} Z`;
    }
    case "pentagon":
      return `M ${w / 2} 0 L ${w} ${h * 0.38} L ${w * 0.81} ${h} L ${w * 0.19} ${h} L 0 ${h * 0.38} Z`;
    case "hexagon": {
      const dx = w * 0.22;
      return `M ${dx} 0 L ${w - dx} 0 L ${w} ${h / 2} L ${w - dx} ${h} L ${dx} ${h} L 0 ${h / 2} Z`;
    }
    case "octagon": {
      const d = Math.min(w, h) * 0.29;
      return `M ${d} 0 L ${w - d} 0 L ${w} ${d} L ${w} ${h - d} L ${w - d} ${h} L ${d} ${h} L 0 ${h - d} L 0 ${d} Z`;
    }
    case "chevron": {
      const tip = Math.min(w * 0.45, h * ((a1 ?? 50_000) / 100_000));
      return `M 0 0 L ${w - tip} 0 L ${w} ${h / 2} L ${w - tip} ${h} L 0 ${h} L ${tip} ${h / 2} Z`;
    }
    case "homePlate": {
      const tip = Math.min(w * 0.45, h * ((a1 ?? 50_000) / 100_000));
      return `M 0 0 L ${w - tip} 0 L ${w} ${h / 2} L ${w - tip} ${h} L 0 ${h} Z`;
    }
    case "rightArrow":
    case "notchedRightArrow": {
      const headW = Math.min(w * 0.5, h * ((adj?.adj2 ?? 50_000) / 100_000));
      const shaftInset = h * (0.5 - ((adj?.adj1 ?? 50_000) / 200_000));
      return `M 0 ${shaftInset} L ${w - headW} ${shaftInset} L ${w - headW} 0 L ${w} ${h / 2} L ${w - headW} ${h} L ${w - headW} ${h - shaftInset} L 0 ${h - shaftInset} Z`;
    }
    case "leftArrow": {
      const headW = Math.min(w * 0.5, h * ((adj?.adj2 ?? 50_000) / 100_000));
      const shaftInset = h * (0.5 - ((adj?.adj1 ?? 50_000) / 200_000));
      return `M ${w} ${shaftInset} L ${headW} ${shaftInset} L ${headW} 0 L 0 ${h / 2} L ${headW} ${h} L ${headW} ${h - shaftInset} L ${w} ${h - shaftInset} Z`;
    }
    case "upArrow": {
      const headH = Math.min(h * 0.5, w * ((adj?.adj2 ?? 50_000) / 100_000));
      const shaftInset = w * (0.5 - ((adj?.adj1 ?? 50_000) / 200_000));
      return `M ${shaftInset} ${h} L ${shaftInset} ${headH} L 0 ${headH} L ${w / 2} 0 L ${w} ${headH} L ${w - shaftInset} ${headH} L ${w - shaftInset} ${h} Z`;
    }
    case "downArrow": {
      const headH = Math.min(h * 0.5, w * ((adj?.adj2 ?? 50_000) / 100_000));
      const shaftInset = w * (0.5 - ((adj?.adj1 ?? 50_000) / 200_000));
      return `M ${shaftInset} 0 L ${w - shaftInset} 0 L ${w - shaftInset} ${h - headH} L ${w} ${h - headH} L ${w / 2} ${h} L 0 ${h - headH} L ${shaftInset} ${h - headH} Z`;
    }
    case "leftRightArrow": {
      const headW = Math.min(w * 0.35, h * 0.5);
      const shaftInset = h * 0.25;
      return `M 0 ${h / 2} L ${headW} 0 L ${headW} ${shaftInset} L ${w - headW} ${shaftInset} L ${w - headW} 0 L ${w} ${h / 2} L ${w - headW} ${h} L ${w - headW} ${h - shaftInset} L ${headW} ${h - shaftInset} L ${headW} ${h} Z`;
    }
    case "upDownArrow": {
      const headH = Math.min(h * 0.35, w * 0.5);
      const shaftInset = w * 0.25;
      return `M ${w / 2} 0 L ${w} ${headH} L ${w - shaftInset} ${headH} L ${w - shaftInset} ${h - headH} L ${w} ${h - headH} L ${w / 2} ${h} L 0 ${h - headH} L ${shaftInset} ${h - headH} L ${shaftInset} ${headH} L 0 ${headH} Z`;
    }
    case "plus": {
      const t = Math.min(w, h) * 0.3;
      const x1 = (w - t) / 2;
      const y1 = (h - t) / 2;
      return `M ${x1} 0 L ${x1 + t} 0 L ${x1 + t} ${y1} L ${w} ${y1} L ${w} ${y1 + t} L ${x1 + t} ${y1 + t} L ${x1 + t} ${h} L ${x1} ${h} L ${x1} ${y1 + t} L 0 ${y1 + t} L 0 ${y1} L ${x1} ${y1} Z`;
    }
    case "star5":
    case "star4": {
      const points = preset === "star4" ? 4 : 5;
      const cx = w / 2;
      const cy = h / 2;
      const rx = w / 2;
      const ry = h / 2;
      const inner = preset === "star4" ? 0.38 : 0.4;
      const coords: string[] = [];
      for (let i = 0; i < points * 2; i += 1) {
        const ang = (i * Math.PI) / points - Math.PI / 2;
        const scale = i % 2 === 0 ? 1 : inner;
        coords.push(`${i === 0 ? "M" : "L"} ${(cx + Math.cos(ang) * rx * scale).toFixed(1)} ${(cy + Math.sin(ang) * ry * scale).toFixed(1)}`);
      }
      return `${coords.join(" ")} Z`;
    }
    default:
      return null;
  }
}

function roundRectRadius(preset: string, w: number, h: number, adj?: Record<string, number>): number {
  if (preset === "roundRect" || preset === "round1Rect" || preset === "round2SameRect" || preset === "round2DiagRect" || preset === "wedgeRoundRectCallout") {
    const ratio = (adj?.adj ?? adj?.adj1 ?? 16_667) / 100_000;
    return Math.max(0, Math.min(Math.min(w, h) / 2, Math.min(w, h) * ratio));
  }
  return 0;
}

function boundsTransform(bounds: PptxBounds): string | undefined {
  const parts: string[] = [];
  if (bounds.rotation) parts.push(`rotate(${bounds.rotation}deg)`);
  if (bounds.flipH) parts.push("scaleX(-1)");
  if (bounds.flipV) parts.push("scaleY(-1)");
  return parts.length > 0 ? parts.join(" ") : undefined;
}

function ShapeSvg({
  idPrefix,
  element,
  mediaUrls,
}: {
  idPrefix: string;
  element: Extract<PptxElement, { kind: "shape" }>;
  mediaUrls: Record<string, string>;
}) {
  const { bounds, preset, adjustments, customPath, fill, stroke } = element;
  const w = Math.max(1, bounds.width);
  const h = Math.max(1, bounds.height);
  const isLine = preset === "line" || preset === "straightConnector1";
  const strokeWidth = stroke?.width ?? 0;
  const dash = stroke ? strokeDashArray(stroke.dash, stroke.width) : undefined;
  const fillId = `${idPrefix}-fill`;
  const headMarkerId = `${idPrefix}-head`;
  const tailMarkerId = `${idPrefix}-tail`;

  let svgFill = "none";
  if (!isLine && fill) {
    if (fill.kind === "solid") svgFill = fill.color;
    else if (fill.kind === "gradient" || fill.kind === "image") svgFill = `url(#${fillId})`;
  }

  const gradRad = fill?.kind === "gradient" ? ((fill.angle - 90) * Math.PI) / 180 : 0;
  const gx1 = 50 - Math.cos(gradRad) * 50;
  const gy1 = 50 - Math.sin(gradRad) * 50;
  const gx2 = 50 + Math.cos(gradRad) * 50;
  const gy2 = 50 + Math.sin(gradRad) * 50;

  const markerDef = (markerId: string, color: string, reverse: boolean) => (
    <marker
      id={markerId}
      viewBox="0 0 10 10"
      refX={reverse ? "2" : "8"}
      refY="5"
      markerWidth="6"
      markerHeight="6"
      orient="auto"
    >
      <path d={reverse ? "M 10 1 L 0 5 L 10 9 z" : "M 0 1 L 10 5 L 0 9 z"} fill={color} />
    </marker>
  );

  const renderDefs = () => (
    <defs>
      {fill?.kind === "gradient" && !fill.radial ? (
        <linearGradient id={fillId} x1={`${gx1}%`} y1={`${gy1}%`} x2={`${gx2}%`} y2={`${gy2}%`}>
          {fill.stops.map((stop, i) => (
            <stop key={i} offset={`${(stop.position * 100).toFixed(1)}%`} stopColor={stop.color} />
          ))}
        </linearGradient>
      ) : null}
      {fill?.kind === "gradient" && fill.radial ? (
        <radialGradient id={fillId} cx="50%" cy="50%" r="50%">
          {fill.stops.map((stop, i) => (
            <stop key={i} offset={`${(stop.position * 100).toFixed(1)}%`} stopColor={stop.color} />
          ))}
        </radialGradient>
      ) : null}
      {fill?.kind === "image" && mediaUrls[fill.mediaPath] ? (
        <pattern id={fillId} width="100%" height="100%" patternContentUnits="objectBoundingBox">
          <image href={mediaUrls[fill.mediaPath]} width="1" height="1" preserveAspectRatio="xMidYMid slice" />
        </pattern>
      ) : null}
      {stroke?.headEnd ? markerDef(headMarkerId, stroke.color, true) : null}
      {stroke?.tailEnd ? markerDef(tailMarkerId, stroke.color, false) : null}
    </defs>
  );

  if (customPath) {
    return (
      <svg
        viewBox={`0 0 ${customPath.width} ${customPath.height}`}
        preserveAspectRatio="none"
        className="pointer-events-none block h-full w-full overflow-visible"
        aria-hidden
      >
        {renderDefs()}
        <path
          d={customPath.d}
          fill={svgFill}
          stroke={stroke?.color ?? "none"}
          strokeWidth={strokeWidth}
          vectorEffect="non-scaling-stroke"
          strokeDasharray={dash}
        />
      </svg>
    );
  }

  if (isLine) {
    const x1 = 0;
    const y1 = 0;
    const x2 = bounds.width;
    const y2 = bounds.height;
    return (
      <svg
        viewBox={`0 0 ${w} ${h}`}
        className="pointer-events-none block h-full w-full overflow-visible"
        aria-hidden
      >
        {renderDefs()}
        <line
          x1={x1}
          y1={y1}
          x2={x2}
          y2={y2}
          stroke={stroke?.color ?? "none"}
          strokeWidth={Math.max(1, strokeWidth)}
          strokeDasharray={dash}
          markerStart={stroke?.headEnd ? `url(#${headMarkerId})` : undefined}
          markerEnd={stroke?.tailEnd ? `url(#${tailMarkerId})` : undefined}
        />
      </svg>
    );
  }

  const inset = strokeWidth / 2;
  const rx = roundRectRadius(preset, w, h, adjustments);
  const pathD = presetPathD(preset, w, h, adjustments);

  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      className="pointer-events-none block h-full w-full overflow-visible"
      aria-hidden
    >
      {renderDefs()}
      {preset === "ellipse" || preset === "flowChartConnector" ? (
        <ellipse
          cx={w / 2}
          cy={h / 2}
          rx={Math.max(0.5, w / 2 - inset)}
          ry={Math.max(0.5, h / 2 - inset)}
          fill={svgFill}
          stroke={stroke?.color ?? "none"}
          strokeWidth={strokeWidth}
          strokeDasharray={dash}
        />
      ) : preset === "donut" ? (
        <circle
          cx={w / 2}
          cy={h / 2}
          r={Math.max(1, Math.min(w, h) * 0.375)}
          fill="none"
          stroke={fill?.kind === "solid" ? fill.color : stroke?.color ?? "none"}
          strokeWidth={Math.min(w, h) * 0.25}
        />
      ) : pathD ? (
        <path
          d={pathD}
          fill={svgFill}
          stroke={stroke?.color ?? "none"}
          strokeWidth={strokeWidth}
          strokeLinejoin="round"
          strokeDasharray={dash}
        />
      ) : (
        <rect
          x={inset}
          y={inset}
          width={Math.max(0.5, w - strokeWidth)}
          height={Math.max(0.5, h - strokeWidth)}
          rx={rx}
          ry={rx}
          fill={svgFill}
          stroke={stroke?.color ?? "none"}
          strokeWidth={strokeWidth}
          strokeDasharray={dash}
        />
      )}
    </svg>
  );
}

function ConnectorView({
  idPrefix,
  element,
}: {
  idPrefix: string;
  element: Extract<PptxElement, { kind: "connector" }>;
}) {
  const { bounds, preset, stroke } = element;
  if (!stroke) return null;
  const w = Math.max(1, bounds.width);
  const h = Math.max(1, bounds.height);
  const x1 = bounds.flipH ? bounds.width : 0;
  const y1 = bounds.flipV ? bounds.height : 0;
  const x2 = bounds.flipH ? 0 : bounds.width;
  const y2 = bounds.flipV ? 0 : bounds.height;
  const headId = `${idPrefix}-ch`;
  const tailId = `${idPrefix}-ct`;
  const dash = strokeDashArray(stroke.dash, stroke.width);
  const isElbow = preset.includes("bent") || preset.includes("elbow");
  const elbowD = `M ${x1} ${y1} L ${(x1 + x2) / 2} ${y1} L ${(x1 + x2) / 2} ${y2} L ${x2} ${y2}`;

  return (
    <div
      style={{
        position: "absolute",
        left: bounds.x,
        top: bounds.y,
        width: w,
        height: h,
        transform: bounds.rotation ? `rotate(${bounds.rotation}deg)` : undefined,
        pointerEvents: "none",
      }}
    >
      <svg viewBox={`0 0 ${w} ${h}`} className="block h-full w-full overflow-visible" aria-hidden>
        <defs>
          {stroke.headEnd ? (
            <marker id={headId} viewBox="0 0 10 10" refX="2" refY="5" markerWidth="6" markerHeight="6" orient="auto">
              <path d="M 10 1 L 0 5 L 10 9 z" fill={stroke.color} />
            </marker>
          ) : null}
          {stroke.tailEnd ? (
            <marker id={tailId} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
              <path d="M 0 1 L 10 5 L 0 9 z" fill={stroke.color} />
            </marker>
          ) : null}
        </defs>
        {isElbow ? (
          <path
            d={elbowD}
            fill="none"
            stroke={stroke.color}
            strokeWidth={stroke.width}
            strokeDasharray={dash}
            markerStart={stroke.headEnd ? `url(#${headId})` : undefined}
            markerEnd={stroke.tailEnd ? `url(#${tailId})` : undefined}
          />
        ) : (
          <line
            x1={x1}
            y1={y1}
            x2={x2}
            y2={y2}
            stroke={stroke.color}
            strokeWidth={stroke.width}
            strokeDasharray={dash}
            markerStart={stroke.headEnd ? `url(#${headId})` : undefined}
            markerEnd={stroke.tailEnd ? `url(#${tailId})` : undefined}
          />
        )}
      </svg>
    </div>
  );
}

function TextBodyView({ textBody }: { textBody: PptxTextBody }) {
  const fontScale = textBody.fontScale ?? 1;
  const justifyContent =
    textBody.verticalAlign === "middle" ? "center"
      : textBody.verticalAlign === "bottom" ? "flex-end"
        : "flex-start";

  const autoNumCounters = new Map<number, number>();
  const bulletLabels = textBody.paragraphs.map((p) => {
    const level = p.level ?? 0;
    if (p.bullet?.kind === "autoNum") {
      const current = autoNumCounters.get(level);
      const next = current === undefined ? (p.bullet.startAt ?? 1) : current + 1;
      autoNumCounters.set(level, next);
      return formatAutoNum(p.bullet.autoNumType, next);
    }
    if (p.bullet?.kind === "char") {
      autoNumCounters.delete(level);
      return p.bullet.char || "•";
    }
    autoNumCounters.delete(level);
    return null;
  });

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        justifyContent,
        width: "100%",
        height: "100%",
        paddingTop: textBody.paddingTop,
        paddingRight: textBody.paddingRight,
        paddingBottom: textBody.paddingBottom,
        paddingLeft: textBody.paddingLeft,
        boxSizing: "border-box",
        whiteSpace: textBody.wrap ? "pre-wrap" : "pre",
        wordBreak: "break-word",
      }}
    >
      {textBody.paragraphs.map((paragraph, pIndex) => (
        <ParagraphView
          key={pIndex}
          paragraph={paragraph}
          bulletLabel={bulletLabels[pIndex]}
          fontScale={fontScale}
          isFirst={pIndex === 0}
        />
      ))}
    </div>
  );
}

function ParagraphView({
  paragraph,
  bulletLabel,
  fontScale,
  isFirst,
}: {
  paragraph: PptxParagraph;
  bulletLabel: string | null;
  fontScale: number;
  isFirst: boolean;
}) {
  const firstRun = paragraph.runs[0];
  const baseFontSize = (firstRun?.fontSize ?? 18) * fontScale;
  const lineHeight = paragraph.lineHeightPx
    ? `${(paragraph.lineHeightPx * fontScale).toFixed(1)}px`
    : paragraph.lineHeightPct
      ? Number(paragraph.lineHeightPct.toFixed(3))
      : 1.18;
  const marL = paragraph.marginLeft ?? (bulletLabel ? Math.max(18, baseFontSize * 1.1) : 0);
  const indent = paragraph.indent ?? (bulletLabel ? -Math.min(marL, Math.max(14, baseFontSize * 0.9)) : 0);
  const hasBullet = Boolean(bulletLabel);
  const isEmpty = paragraph.runs.every((run) => run.text.length === 0);

  const renderRuns = () =>
    isEmpty ? (
      <span style={{ fontSize: baseFontSize }}>{"\u00A0"}</span>
    ) : (
      paragraph.runs.map((run, rIndex) => {
        if (run.isBreak) return <br key={rIndex} />;
        const isSuper = (run.baseline ?? 0) > 0;
        const isSub = (run.baseline ?? 0) < 0;
        const runSize = (run.fontSize ?? 18) * fontScale * (isSuper || isSub ? 0.65 : 1);
        const decorations: string[] = [];
        if (run.underline) decorations.push("underline");
        if (run.strike) decorations.push("line-through");
        return (
          <span
            key={rIndex}
            style={{
              fontSize: runSize,
              fontFamily: resolveCssFontFamily(run.fontFamily),
              fontWeight: run.bold ? 700 : 400,
              fontStyle: run.italic ? "italic" : "normal",
              textDecoration: decorations.length > 0 ? decorations.join(" ") : undefined,
              color: run.color,
              backgroundColor: run.highlight,
              letterSpacing: run.letterSpacing ? `${run.letterSpacing}px` : undefined,
              verticalAlign: isSuper ? "super" : isSub ? "sub" : undefined,
            }}
          >
            {run.text}
          </span>
        );
      })
    );

  const commonStyle: CSSProperties = {
    textAlign: paragraph.align ?? "left",
    lineHeight,
    marginTop: isFirst ? 0 : (paragraph.spaceBefore ?? 0),
    marginBottom: paragraph.spaceAfter ?? 0,
  };

  if (hasBullet) {
    const bulletWidth = Math.max(14, Math.abs(indent) || baseFontSize * 0.9);
    const leftPad = Math.max(0, marL + (indent < 0 ? indent : 0));
    const bulletColor = paragraph.bullet?.color ?? firstRun?.color;
    const bulletSize = baseFontSize * (paragraph.bullet?.sizePct ?? 1);
    return (
      <div style={{ ...commonStyle, display: "flex", alignItems: "baseline", paddingLeft: leftPad }}>
        <span
          style={{
            flexShrink: 0,
            minWidth: bulletWidth,
            paddingRight: 4,
            color: bulletColor,
            fontSize: bulletSize,
            fontFamily: resolveCssFontFamily(firstRun?.fontFamily),
          }}
        >
          {bulletLabel}
        </span>
        <span style={{ flex: 1, minWidth: 0 }}>{renderRuns()}</span>
      </div>
    );
  }

  return (
    <div
      style={{
        ...commonStyle,
        paddingLeft: Math.max(0, marL),
        textIndent: indent > 0 ? indent : undefined,
      }}
    >
      {renderRuns()}
    </div>
  );
}

function ImageView({
  element,
  mediaUrls,
}: {
  element: Extract<PptxElement, { kind: "image" }>;
  mediaUrls: Record<string, string>;
}) {
  const url = mediaUrls[element.mediaPath];
  if (!url) return null;
  const { bounds, crop, preset, adjustments, stroke, shadow, alt } = element;
  const radius = preset === "ellipse"
    ? "50%"
    : preset
      ? `${roundRectRadius(preset, bounds.width, bounds.height, adjustments)}px`
      : undefined;

  const vw = crop ? Math.max(0.01, 1 - crop.l - crop.r) : 1;
  const vh = crop ? Math.max(0.01, 1 - crop.t - crop.b) : 1;

  return (
    <div
      style={{
        position: "absolute",
        left: bounds.x,
        top: bounds.y,
        width: bounds.width,
        height: bounds.height,
        transform: boundsTransform(bounds),
        overflow: "hidden",
        borderRadius: radius,
        border: stroke ? `${stroke.width}px ${stroke.dash === "dot" ? "dotted" : stroke.dash && stroke.dash !== "solid" ? "dashed" : "solid"} ${stroke.color}` : undefined,
        boxShadow: cssBoxShadow(shadow),
        boxSizing: "border-box",
      }}
    >
      <img
        src={url}
        alt={alt ?? ""}
        draggable={false}
        style={crop ? {
          position: "absolute",
          left: `${-(crop.l / vw) * 100}%`,
          top: `${-(crop.t / vh) * 100}%`,
          width: `${(1 / vw) * 100}%`,
          height: `${(1 / vh) * 100}%`,
          maxWidth: "none",
          objectFit: "fill",
        } : {
          display: "block",
          width: "100%",
          height: "100%",
          objectFit: "fill",
        }}
      />
    </div>
  );
}

function TableView({
  element,
  mediaUrls,
}: {
  element: Extract<PptxElement, { kind: "table" }>;
  mediaUrls: Record<string, string>;
}) {
  const { bounds, columnWidths, rows } = element;
  return (
    <div
      style={{
        position: "absolute",
        left: bounds.x,
        top: bounds.y,
        width: bounds.width,
        minHeight: bounds.height,
      }}
    >
      <table
        style={{
          width: "100%",
          height: bounds.height,
          borderCollapse: "collapse",
          tableLayout: "fixed",
        }}
      >
        {columnWidths.length > 0 ? (
          <colgroup>
            {columnWidths.map((w, i) => (
              <col key={i} style={{ width: `${w}px` }} />
            ))}
          </colgroup>
        ) : null}
        <tbody>
          {rows.map((row, rowIndex) => (
            <tr key={rowIndex} style={{ height: row.height > 0 ? `${row.height}px` : undefined }}>
              {row.cells.map((cell, cellIndex) => (
                <td
                  key={cellIndex}
                  colSpan={cell.colSpan > 1 ? cell.colSpan : undefined}
                  rowSpan={cell.rowSpan > 1 ? cell.rowSpan : undefined}
                  style={{
                    ...cssFillStyle(cell.fill, mediaUrls),
                    borderTop: cell.borderTop ? `${cell.borderTop.width}px solid ${cell.borderTop.color}` : undefined,
                    borderRight: cell.borderRight ? `${cell.borderRight.width}px solid ${cell.borderRight.color}` : undefined,
                    borderBottom: cell.borderBottom ? `${cell.borderBottom.width}px solid ${cell.borderBottom.color}` : undefined,
                    borderLeft: cell.borderLeft ? `${cell.borderLeft.width}px solid ${cell.borderLeft.color}` : undefined,
                    verticalAlign: cell.verticalAlign ?? "middle",
                    padding: 0,
                    overflow: "hidden",
                  }}
                >
                  {cell.text ? <TextBodyView textBody={cell.text} /> : null}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function formatChartTick(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(abs % 1_000_000 === 0 ? 0 : 1)}M`;
  if (abs >= 1_000) return `${(value / 1_000).toFixed(abs % 1_000 === 0 ? 0 : 1)}K`;
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function niceAxisMax(rawMax: number): number {
  if (rawMax <= 0) return 1;
  const stepRaw = rawMax / 4;
  const magnitude = 10 ** Math.floor(Math.log10(stepRaw));
  const normalized = stepRaw / magnitude;
  const niceStep = (normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 2.5 ? 2.5 : normalized <= 5 ? 5 : 10) * magnitude;
  return niceStep * 4;
}

function ChartView({ element }: { element: Extract<PptxElement, { kind: "chart" }> }) {
  const { bounds, chart } = element;
  const w = Math.max(120, bounds.width);
  const h = Math.max(90, bounds.height);
  const titleHeight = chart.title ? 30 : 8;
  const showLegend = Boolean(chart.showLegend || chart.series.length > 1 || chart.chartType === "pie" || chart.chartType === "doughnut");
  const legendHeight = showLegend ? 28 : 8;
  const seriesColor = (index: number, explicit?: string) => explicit ?? chart.accentColors[index % chart.accentColors.length] ?? "#2563eb";

  const renderPlot = () => {
    const plotTop = titleHeight + 8;
    const plotBottom = h - legendHeight - 28;
    const plotLeft = chart.chartType === "bar" ? Math.min(130, w * 0.28) : 52;
    const plotRight = w - 16;
    const plotW = Math.max(40, plotRight - plotLeft);
    const plotH = Math.max(30, plotBottom - plotTop);

    const catCount = Math.max(
      chart.categories.length,
      ...chart.series.map((s) => s.values.length),
      1,
    );

    if (chart.chartType === "pie" || chart.chartType === "doughnut") {
      const first = chart.series[0];
      const values = first?.values ?? [];
      const total = values.reduce((sum, v) => sum + Math.max(0, v), 0);
      if (total <= 0) return null;
      const cx = w / 2;
      const cy = titleHeight + (h - titleHeight - legendHeight) / 2;
      const r = Math.max(20, Math.min(w - 40, h - titleHeight - legendHeight - 20) / 2);
      const innerR = chart.chartType === "doughnut" ? r * 0.55 : 0;
      let startAngle = -Math.PI / 2;

      return (
        <g>
          {values.map((val, idx) => {
            const frac = Math.max(0, val) / total;
            if (frac <= 0) return null;
            const sweep = frac * Math.PI * 2;
            const endAngle = startAngle + sweep;
            const midAngle = startAngle + sweep / 2;
            const color = first.pointColors?.[idx] ?? seriesColor(idx);
            const path = (() => {
              if (frac >= 0.999) {
                return innerR > 0
                  ? `M ${cx} ${cy - r} A ${r} ${r} 0 1 1 ${cx - 0.01} ${cy - r} Z M ${cx} ${cy - innerR} A ${innerR} ${innerR} 0 1 0 ${cx - 0.01} ${cy - innerR} Z`
                  : `M ${cx} ${cy - r} A ${r} ${r} 0 1 1 ${cx - 0.01} ${cy - r} Z`;
              }
              const x1 = cx + Math.cos(startAngle) * r;
              const y1 = cy + Math.sin(startAngle) * r;
              const x2 = cx + Math.cos(endAngle) * r;
              const y2 = cy + Math.sin(endAngle) * r;
              const largeArc = sweep > Math.PI ? 1 : 0;
              if (innerR > 0) {
                const ix1 = cx + Math.cos(endAngle) * innerR;
                const iy1 = cy + Math.sin(endAngle) * innerR;
                const ix2 = cx + Math.cos(startAngle) * innerR;
                const iy2 = cy + Math.sin(startAngle) * innerR;
                return `M ${x1} ${y1} A ${r} ${r} 0 ${largeArc} 1 ${x2} ${y2} L ${ix1} ${iy1} A ${innerR} ${innerR} 0 ${largeArc} 0 ${ix2} ${iy2} Z`;
              }
              return `M ${cx} ${cy} L ${x1} ${y1} A ${r} ${r} 0 ${largeArc} 1 ${x2} ${y2} Z`;
            })();
            startAngle = endAngle;
            const labelR = innerR > 0 ? (r + innerR) / 2 : r * 0.65;
            return (
              <g key={idx}>
                <path d={path} fill={color} fillRule="evenodd" stroke="#ffffff" strokeWidth="1.5" />
                {frac >= 0.07 ? (
                  <text
                    x={cx + Math.cos(midAngle) * labelR}
                    y={cy + Math.sin(midAngle) * labelR}
                    textAnchor="middle"
                    dominantBaseline="central"
                    fill="#ffffff"
                    fontSize={12}
                    fontWeight={600}
                  >
                    {`${Math.round(frac * 100)}%`}
                  </text>
                ) : null}
              </g>
            );
          })}
        </g>
      );
    }

    const isStacked = chart.grouping === "stacked" || chart.grouping === "percentStacked";
    const maxVal = (() => {
      if (chart.grouping === "percentStacked") return 100;
      if (isStacked) {
        let best = 0;
        for (let c = 0; c < catCount; c += 1) {
          const sum = chart.series.reduce((acc, s) => acc + Math.max(0, s.values[c] ?? 0), 0);
          if (sum > best) best = sum;
        }
        return niceAxisMax(best || 1);
      }
      const all = chart.series.flatMap((s) => s.values);
      return niceAxisMax(Math.max(1, ...all.map((v) => Math.max(0, v))));
    })();

    if (chart.chartType === "bar") {
      const slotH = plotH / catCount;
      const groupH = slotH * 0.72;
      const barH = isStacked ? groupH : groupH / Math.max(1, chart.series.length);
      return (
        <g>
          {[0, 0.25, 0.5, 0.75, 1].map((t, i) => {
            const x = plotLeft + plotW * t;
            return (
              <g key={i}>
                <line x1={x} y1={plotTop} x2={x} y2={plotBottom} stroke="#e2e8f0" strokeWidth={1} />
                <text x={x} y={plotBottom + 15} textAnchor="middle" fill="#64748b" fontSize={11}>
                  {chart.grouping === "percentStacked" ? `${Math.round(t * 100)}%` : formatChartTick(maxVal * t)}
                </text>
              </g>
            );
          })}
          {Array.from({ length: catCount }, (_, c) => {
            const slotY = plotTop + c * slotH;
            const label = chart.categories[c] ?? `${c + 1}`;
            const stackTotal = chart.series.reduce((acc, s) => acc + Math.max(0, s.values[c] ?? 0), 0) || 1;
            let cursorX = plotLeft;
            return (
              <g key={c}>
                <text
                  x={plotLeft - 8}
                  y={slotY + slotH / 2}
                  textAnchor="end"
                  dominantBaseline="central"
                  fill="#475569"
                  fontSize={12}
                >
                  {label.length > 16 ? `${label.slice(0, 15)}…` : label}
                </text>
                {chart.series.map((s, sIdx) => {
                  const raw = Math.max(0, s.values[c] ?? 0);
                  const pct = chart.grouping === "percentStacked" ? (raw / stackTotal) : (raw / maxVal);
                  const bw = Math.max(0, pct * plotW);
                  const bx = isStacked ? cursorX : plotLeft;
                  const by = slotY + (slotH - groupH) / 2 + (isStacked ? 0 : sIdx * barH);
                  if (isStacked) cursorX += bw;
                  return (
                    <rect
                      key={sIdx}
                      x={bx}
                      y={by}
                      width={bw}
                      height={Math.max(2, barH - 1)}
                      rx={isStacked ? 0 : 2}
                      fill={seriesColor(sIdx, s.color)}
                    />
                  );
                })}
              </g>
            );
          })}
        </g>
      );
    }

    const slotW = plotW / catCount;
    const groupW = slotW * 0.68;
    const barW = isStacked ? groupW : groupW / Math.max(1, chart.series.length);

    return (
      <g>
        {[0, 0.25, 0.5, 0.75, 1].map((t, i) => {
          const y = plotBottom - plotH * t;
          return (
            <g key={i}>
              <line x1={plotLeft} y1={y} x2={plotRight} y2={y} stroke="#e2e8f0" strokeWidth={1} />
              <text x={plotLeft - 8} y={y} textAnchor="end" dominantBaseline="central" fill="#64748b" fontSize={11}>
                {chart.grouping === "percentStacked" ? `${Math.round(t * 100)}%` : formatChartTick(maxVal * t)}
              </text>
            </g>
          );
        })}
        {Array.from({ length: catCount }, (_, c) => {
          const label = chart.categories[c] ?? `${c + 1}`;
          return (
            <text
              key={c}
              x={plotLeft + c * slotW + slotW / 2}
              y={plotBottom + 16}
              textAnchor="middle"
              fill="#475569"
              fontSize={11}
            >
              {label.length > 14 ? `${label.slice(0, 13)}…` : label}
            </text>
          );
        })}
        {chart.chartType === "col" || chart.chartType === "other" ? (
          Array.from({ length: catCount }, (_, c) => {
            const slotX = plotLeft + c * slotW;
            const stackTotal = chart.series.reduce((acc, s) => acc + Math.max(0, s.values[c] ?? 0), 0) || 1;
            let cursorY = plotBottom;
            return (
              <g key={c}>
                {chart.series.map((s, sIdx) => {
                  const raw = Math.max(0, s.values[c] ?? 0);
                  const pct = chart.grouping === "percentStacked" ? (raw / stackTotal) : (raw / maxVal);
                  const bh = Math.max(0, pct * plotH);
                  const by = isStacked ? cursorY - bh : plotBottom - bh;
                  const bx = slotX + (slotW - groupW) / 2 + (isStacked ? 0 : sIdx * barW);
                  if (isStacked) cursorY -= bh;
                  return (
                    <rect
                      key={sIdx}
                      x={bx}
                      y={by}
                      width={Math.max(2, barW - 1)}
                      height={bh}
                      rx={isStacked ? 0 : 2}
                      fill={seriesColor(sIdx, s.color)}
                    />
                  );
                })}
              </g>
            );
          })
        ) : (
          chart.series.map((s, sIdx) => {
            const color = seriesColor(sIdx, s.color);
            const points = s.values.map((v, c) => {
              const x = plotLeft + c * slotW + slotW / 2;
              const y = plotBottom - (Math.max(0, v) / maxVal) * plotH;
              return { x, y };
            });
            if (points.length === 0) return null;
            const lineD = points.map((pt, i) => `${i === 0 ? "M" : "L"} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`).join(" ");
            const areaD = `${lineD} L ${points[points.length - 1].x.toFixed(1)} ${plotBottom} L ${points[0].x.toFixed(1)} ${plotBottom} Z`;
            return (
              <g key={sIdx}>
                {chart.chartType === "area" ? <path d={areaD} fill={color} fillOpacity={0.2} /> : null}
                <path d={lineD} fill="none" stroke={color} strokeWidth={2.5} strokeLinejoin="round" />
                {points.map((pt, i) => (
                  <circle key={i} cx={pt.x} cy={pt.y} r={3.5} fill={color} stroke="#ffffff" strokeWidth={1.5} />
                ))}
              </g>
            );
          })
        )}
      </g>
    );
  };

  const legendItems = chart.chartType === "pie" || chart.chartType === "doughnut"
    ? (chart.series[0]?.values ?? []).map((_, idx) => ({
        label: chart.categories[idx] ?? `${idx + 1}`,
        color: chart.series[0]?.pointColors?.[idx] ?? seriesColor(idx),
      }))
    : chart.series.map((s, idx) => ({ label: s.name, color: seriesColor(idx, s.color) }));

  return (
    <div
      style={{
        position: "absolute",
        left: bounds.x,
        top: bounds.y,
        width: bounds.width,
        height: bounds.height,
        fontFamily: SANS_FALLBACK,
      }}
    >
      <svg viewBox={`0 0 ${w} ${h}`} className="block h-full w-full" aria-label={chart.title ?? "Chart"}>
        {chart.title ? (
          <text x={w / 2} y={20} textAnchor="middle" fill="#1e293b" fontSize={15} fontWeight={600}>
            {chart.title}
          </text>
        ) : null}
        {renderPlot()}
        {showLegend && legendItems.length > 0 ? (
          <g transform={`translate(0, ${h - 14})`}>
            {legendItems.slice(0, 6).map((item, idx, list) => {
              const step = Math.min(130, (w - 24) / list.length);
              const startX = (w - step * list.length) / 2;
              const x = startX + idx * step;
              return (
                <g key={idx} transform={`translate(${x}, 0)`}>
                  <rect x={0} y={-5} width={10} height={10} rx={2} fill={item.color} />
                  <text x={14} y={0} dominantBaseline="central" fill="#475569" fontSize={11}>
                    {item.label.length > 14 ? `${item.label.slice(0, 13)}…` : item.label}
                  </text>
                </g>
              );
            })}
          </g>
        ) : null}
      </svg>
    </div>
  );
}

function SlideElementView({
  idPrefix,
  element,
  mediaUrls,
}: {
  idPrefix: string;
  element: PptxElement;
  mediaUrls: Record<string, string>;
}) {
  if (element.kind === "image") {
    return <ImageView element={element} mediaUrls={mediaUrls} />;
  }
  if (element.kind === "connector") {
    return <ConnectorView idPrefix={idPrefix} element={element} />;
  }
  if (element.kind === "table") {
    return <TableView element={element} mediaUrls={mediaUrls} />;
  }
  if (element.kind === "chart") {
    return <ChartView element={element} />;
  }

  const { bounds, fill, stroke, shadow, text } = element;
  const hasGraphic = Boolean(fill) || Boolean(stroke);
  const w = Math.max(1, bounds.width);
  const h = Math.max(1, bounds.height);

  return (
    <div
      style={{
        position: "absolute",
        left: bounds.x,
        top: bounds.y,
        width: w,
        height: h,
        transform: boundsTransform(bounds),
        filter: cssShadowFilter(shadow),
      }}
    >
      {hasGraphic ? (
        <div style={{ position: "absolute", inset: 0 }}>
          <ShapeSvg idPrefix={idPrefix} element={element} mediaUrls={mediaUrls} />
        </div>
      ) : null}
      {text ? (
        <div
          style={{
            position: "relative",
            width: "100%",
            height: "100%",
            transform: bounds.flipH || bounds.flipV
              ? `${bounds.flipH ? "scaleX(-1) " : ""}${bounds.flipV ? "scaleY(-1)" : ""}`.trim()
              : undefined,
          }}
        >
          <TextBodyView textBody={text} />
        </div>
      ) : null}
    </div>
  );
}

function SlideCanvas({
  deck,
  slide,
  scale,
  mediaUrls,
  idPrefix,
}: {
  deck: PptxDeck;
  slide: PptxSlide;
  scale: number;
  mediaUrls: Record<string, string>;
  idPrefix: string;
}) {
  const bgStyle = useMemo(() => cssFillStyle(slide.background, mediaUrls), [slide.background, mediaUrls]);
  const hasVisualElements = slide.elements.length > 0;

  if (!hasVisualElements && slide.fallback) {
    const { title, blocks } = slide.fallback;
    return (
      <div className="space-y-2 rounded-lg bg-background p-4 text-sm leading-5 text-foreground shadow-[0_1px_3px_rgba(0,0,0,0.08),0_1px_2px_rgba(0,0,0,0.04)]">
        {title ? <h4 className="whitespace-pre-line font-semibold">{title}</h4> : null}
        {blocks.length > 0 ? (
          <div className="space-y-2">
            {blocks.map((block, bIdx) => (
              <div key={bIdx} className="space-y-1">
                {block.paragraphs.map((line, lIdx) =>
                  block.heading ? (
                    <p key={lIdx} className="font-medium text-foreground">{line}</p>
                  ) : (
                    <p key={lIdx} className="whitespace-pre-wrap text-foreground">{line}</p>
                  ),
                )}
              </div>
            ))}
          </div>
        ) : !title ? (
          <p className="text-muted-foreground">{t("artifact.office_empty_slide")}</p>
        ) : null}
      </div>
    );
  }

  return (
    <div
      data-pptx-slide={slide.index + 1}
      aria-label={slide.title ? `${t("artifact.office_slide", { number: slide.index + 1 })}: ${slide.title}` : t("artifact.office_slide", { number: slide.index + 1 })}
      className="relative w-full overflow-hidden rounded-lg bg-background shadow-[0_1px_3px_rgba(0,0,0,0.08),0_1px_2px_rgba(0,0,0,0.04)]"
      style={{ aspectRatio: `${deck.width} / ${deck.height}` }}
    >
      <div
        style={{
          width: deck.width,
          height: deck.height,
          transform: `scale(${scale})`,
          transformOrigin: "top left",
          position: "relative",
          overflow: "hidden",
          ...bgStyle,
        }}
      >
        {slide.elements.map((element, elIndex) => (
          <SlideElementView
            key={elIndex}
            idPrefix={`${idPrefix}-s${slide.index}-e${elIndex}`}
            element={element}
            mediaUrls={mediaUrls}
          />
        ))}
      </div>
    </div>
  );
}

function encodeMediaDataUrl(mimeType: string, bytes: Uint8Array): string {
  const chunks: string[] = [];
  const step = 0x8000;
  for (let offset = 0; offset < bytes.byteLength; offset += step) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + step)));
  }
  return `data:${mimeType};base64,${btoa(chunks.join(""))}`;
}

export function ArtifactPptxPreview({ bytes }: { bytes: ArrayBuffer }) {
  const idPrefix = useId().replace(/:/g, "");
  const [containerWidth, setContainerWidth] = useState(0);

  const { data: deck, error, isPending } = useQuery({
    queryKey: ["artifact-pptx-deck", bufferId(bytes)],
    queryFn: () => extractPptxDeck(new Uint8Array(bytes)),
    networkMode: "always",
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
  });

  const mediaUrls = useMemo(() => {
    if (!deck) return {};
    const urls: Record<string, string> = {};
    for (const [path, asset] of Object.entries(deck.media)) {
      urls[path] = encodeMediaDataUrl(asset.mimeType, asset.bytes);
    }
    return urls;
  }, [deck]);

  const observeWidthRef = useCallback((node: HTMLOListElement | null) => {
    if (!node) return;
    const measure = () => {
      const next = node.clientWidth;
      if (next > 0) setContainerWidth(next);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  if (isPending) return <OfficePreviewLoading />;
  if (error || !deck) {
    return (
      <PreviewError
        message={t(error instanceof OfficeSizeLimitError ? "artifact.office_too_large" : "artifact.office_unreadable")}
        role="status"
      />
    );
  }
  if (deck.slides.length === 0) {
    return (
      <PublicPart path="artifacts.editor.office.empty" value={{ format: "pptx", label: t("artifact.office_empty") }}>
        {({ label }) => <PreviewError message={label} role="status" />}
      </PublicPart>
    );
  }

  const scale = containerWidth > 0 ? containerWidth / deck.width : 1;

  return (
    <div className="h-full overflow-auto bg-muted/30 p-4">
      <ol ref={observeWidthRef} role="list" className="mx-auto flex max-w-[960px] flex-col gap-5">
        {deck.slides.map((slide) => (
          <li key={slide.index} className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between px-0.5 text-xs tabular-nums text-muted-foreground">
              <PublicPart path="artifacts.editor.office.slideNumber" value={{ number: slide.index + 1, count: deck.slides.length, hidden: Boolean(slide.hidden) }}>
                <span>{t("artifact.office_slide", { number: slide.index + 1 })}</span>
              </PublicPart>
              {slide.hidden ? (
                <PublicPart path="artifacts.editor.office.hiddenSlide" value={{ number: slide.index + 1, label: "Hidden" }}>
                  {({ label }) => <span>{label}</span>}
                </PublicPart>
              ) : null}
            </div>
            <SlideCanvas
              deck={deck}
              slide={slide}
              scale={scale}
              mediaUrls={mediaUrls}
              idPrefix={idPrefix}
            />
            {slide.notes ? (
              <PublicPart path="artifacts.editor.office.speakerNotes" value={{ number: slide.index + 1, label: "Speaker notes", Icon: ChevronRight }}>
                {({ Icon, label }) => <details className="group rounded-md px-1 py-0.5 text-xs text-muted-foreground">
                  <summary className="flex cursor-pointer list-none items-center gap-1 select-none hover:text-foreground">
                    <Icon className="size-3.5 transition-transform duration-150 group-open:rotate-90" />
                    <span>{label}</span>
                  </summary>
                  <p className="mt-1.5 whitespace-pre-wrap ps-4 text-xs leading-5 text-foreground">
                    {slide.notes}
                  </p>
                </details>}
              </PublicPart>
            ) : null}
          </li>
        ))}
      </ol>
    </div>
  );
}
