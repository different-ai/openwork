import { truncateText } from "./binary-content.js"
import type { Microsoft365Site, Microsoft365SitePage, Microsoft365SitePageSection, MicrosoftGraphClient } from "./microsoft-graph.js"

const SHAREPOINT_HOST_SUFFIXES: readonly string[] = [
  ".sharepoint.com",
  ".sharepoint.us",
  ".sharepoint-mil.us",
  ".sharepoint.cn",
  ".sharepoint.de",
]

const SITE_PAGE_LOOKUP_MAX_PAGES = 10

export class InvalidSitePageUrlError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "InvalidSitePageUrlError"
  }
}

export type ParsedSharePointPageUrl = {
  hostname: string
  sitePath: string
  pageName: string
  normalizedPath: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function readString(record: Record<string, unknown>, key: string): string {
  const value = record[key]
  return typeof value === "string" ? value : ""
}

function readArray(record: Record<string, unknown>, key: string): unknown[] {
  const value = record[key]
  return Array.isArray(value) ? value : []
}

function decodePath(pathname: string): string | null {
  try {
    return decodeURIComponent(pathname)
  } catch {
    return null
  }
}

export function parseSharePointPageUrl(rawUrl: string): ParsedSharePointPageUrl | null {
  if (/[\s\u0000-\u001f\u007f]/.test(rawUrl)) return null
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    return null
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.port) return null
  const hostname = parsed.hostname.toLowerCase()
  if (!SHAREPOINT_HOST_SUFFIXES.some((suffix) => hostname.endsWith(suffix) && hostname.length > suffix.length)) return null
  const decodedPath = decodePath(parsed.pathname)
  if (!decodedPath) return null
  const segments = decodedPath.split("/").filter(Boolean)
  if (segments.some((segment) => segment === "." || segment === ".." || segment.includes("\\"))) return null
  const sitePagesIndex = segments.findIndex((segment) => segment.toLowerCase() === "sitepages")
  if (sitePagesIndex === -1) return null
  const pageSegments = segments.slice(sitePagesIndex + 1)
  if (pageSegments.length === 0) return null
  const pageName = pageSegments.join("/")
  if (!pageName.toLowerCase().endsWith(".aspx")) return null
  const sitePath = segments.slice(0, sitePagesIndex).join("/")
  return {
    hostname,
    sitePath,
    pageName,
    normalizedPath: `/${segments.join("/")}`.toLowerCase(),
  }
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-fA-F]{1,6});/g, (_, hex: string) => {
      const code = Number.parseInt(hex, 16)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ""
    })
    .replace(/&#(\d{1,7});/g, (_, dec: string) => {
      const code = Number.parseInt(dec, 10)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ""
    })
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
}

function htmlToPlainText(html: string): string {
  if (!html) return ""
  const withBreaks = html
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|h[1-6]|li|tr|blockquote|section)>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "- ")
    .replace(/<t[dh]\b[^>]*>/gi, " ")
    .replace(/<[^>]+>/g, "")
  return decodeHtmlEntities(withBreaks)
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}

function extractWebPartsText(webparts: unknown[]): { parts: string[]; unsupportedWebPartCount: number } {
  const parts: string[] = []
  let unsupportedWebPartCount = 0
  for (const entry of webparts) {
    if (!isRecord(entry)) continue
    const innerHtml = readString(entry, "innerHtml")
    if (innerHtml) {
      const text = htmlToPlainText(innerHtml)
      if (text) parts.push(text)
      continue
    }
    const data = isRecord(entry.data) ? entry.data : null
    const title = (data && readString(data, "title")) || readString(entry, "title")
    const description = (data && readString(data, "description")) || ""
    const combined = [title, description].map((item) => item.trim()).filter(Boolean).join("\n")
    if (combined) parts.push(combined)
    else unsupportedWebPartCount += 1
  }
  return { parts, unsupportedWebPartCount }
}

export function extractSitePageCanvas(canvasLayout: unknown, maxCharacters: number): {
  sectionCount: number
  sections: Microsoft365SitePageSection[]
  text: string
  truncated: boolean
} {
  if (!isRecord(canvasLayout)) {
    return { sectionCount: 0, sections: [], text: "", truncated: false }
  }
  const sections: Microsoft365SitePageSection[] = []

  for (const rawSection of readArray(canvasLayout, "horizontalSections")) {
    if (!isRecord(rawSection)) continue
    const layout = readString(rawSection, "layout") || "horizontal"
    const sectionParts: string[] = []
    let unsupportedWebPartCount = 0
    for (const column of readArray(rawSection, "columns")) {
      if (!isRecord(column)) continue
      const extracted = extractWebPartsText(readArray(column, "webparts"))
      sectionParts.push(...extracted.parts)
      unsupportedWebPartCount += extracted.unsupportedWebPartCount
    }
    sections.push({
      layout,
      text: sectionParts.join("\n\n").trim(),
      unsupportedWebPartCount,
    })
  }

  if (isRecord(canvasLayout.verticalSection)) {
    const extracted = extractWebPartsText(readArray(canvasLayout.verticalSection, "webparts"))
    sections.push({
      layout: "vertical",
      text: extracted.parts.join("\n\n").trim(),
      unsupportedWebPartCount: extracted.unsupportedWebPartCount,
    })
  }

  const combinedText = sections.map((section) => section.text).filter(Boolean).join("\n\n")
  const bounded = truncateText(combinedText, maxCharacters)
  return {
    sectionCount: sections.length,
    sections,
    text: bounded.text,
    truncated: bounded.truncated,
  }
}

function normalizedUrlPath(rawUrl: string): string | null {
  try {
    const url = new URL(rawUrl)
    const decoded = decodePath(url.pathname)
    return decoded ? decoded.replace(/\/+$/, "").toLowerCase() : null
  } catch {
    return null
  }
}

export type ResolvedMicrosoftSitePageResult =
  | { status: "page"; site: Microsoft365Site; page: Microsoft365SitePage }
  | { status: "not_found"; site: Microsoft365Site; message: string }

export async function resolveMicrosoftSitePageByLink(
  graph: MicrosoftGraphClient,
  rawUrl: string,
): Promise<ResolvedMicrosoftSitePageResult> {
  const parsed = parseSharePointPageUrl(rawUrl)
  if (!parsed) {
    throw new InvalidSitePageUrlError("Provide an https:// SharePoint modern page link ending in .aspx under SitePages.")
  }
  const site = await graph.getSiteByPath(parsed.hostname, parsed.sitePath)
  const targetName = parsed.pageName.toLowerCase()
  const targetLeaf = parsed.pageName.split("/").pop()?.toLowerCase() ?? targetName

  let pageToken: string | undefined
  for (let pageNumber = 1; pageNumber <= SITE_PAGE_LOOKUP_MAX_PAGES; pageNumber++) {
    const listed = await graph.listSitePages(site.id, 50, pageToken)
    const matched = listed.items.find((candidate) => {
      const candidatePath = normalizedUrlPath(candidate.webUrl)
      if (candidatePath && candidatePath === parsed.normalizedPath) return true
      const candidateName = candidate.name.toLowerCase()
      return candidateName === targetName || candidateName === targetLeaf
    })
    if (matched) {
      const page = await graph.getSitePage(site.id, matched.id)
      return { status: "page", site, page }
    }
    if (!listed.hasMore || !listed.nextPageToken) break
    pageToken = listed.nextPageToken
  }

  return {
    status: "not_found",
    site,
    message: `No SharePoint page matching "${parsed.pageName}" was found on site "${site.name || site.webUrl}".`,
  }
}
