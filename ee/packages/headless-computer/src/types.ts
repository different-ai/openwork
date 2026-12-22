/**
 * What the computer needs from the runner that hosts it, as plain shapes: the runner's own types match them, so
 * neither package imports the other.
 */

export type ToolSpec = { name: string; description: string; inputSchema: Record<string, unknown> }
export type ToolImage = { mediaType: string; data: string }
export type ToolDocument = { mediaType: "application/pdf"; data: string; name: string }

export type SiteLogin = { name: string; origin: string; username: string; version: number; usable: boolean }
export type SiteLoginReleaseInput = { sessionId: string; origin: string; publicKey: string }
export type SiteLoginRelease = {
  sealed: string | null
  logins: { name: string; username: string; version: number; label: string }[]
  waiting: { name: string }[]
}
export type SiteLoginFailure =
  | { ok: false; code: "invalid_request"; status: 400 }
  | { ok: false; code: "unauthorized"; status: 401 }
  | { ok: false; code: "token_invalid" | "read_only" | "agent_unavailable"; status: 403 }
  | { ok: false; code: "not_found" | "feature_disabled"; status: 404 }
  | { ok: false; code: "den_unreachable" }
  | { ok: false; code: "invalid_response" | "den_http_error"; status: number }
export type SiteLoginSource = {
  list(): Promise<{ ok: true; logins: SiteLogin[] } | SiteLoginFailure>
  release(input: SiteLoginReleaseInput): Promise<({ ok: true } & SiteLoginRelease) | SiteLoginFailure>
}
export type DesktopRunPolicy = { browserRecovery: boolean; siteLogins?: SiteLoginSource }
export type PresentationReview = {
  enabled(sessionId: string): boolean
  maxBytes: number
  inspect(bytes: Uint8Array): Promise<{ slideCount: number; issues: Array<{ slide: number; kind: string; message: string }> }>
}
export type ToolResult = { output: string; isError: boolean; images?: ToolImage[]; documents?: ToolDocument[] }

/** A file kept for the person (an upload, or something the agent handed back). */
export type ComputerFile = { id: string; name: string; size: number; source: "user" | "agent"; updatedAt: number }

/** The conversation's kept files: uploads are copied in, files in /workspace/out are handed back. */
export interface ComputerFiles {
  readonly maxFileBytes: number
  list(sessionId: string): ComputerFile[]
  read(sessionId: string, id: string): Promise<{ file: ComputerFile; bytes: Uint8Array<ArrayBuffer> } | null>
  add(sessionId: string, input: { name: string; bytes: Uint8Array<ArrayBuffer>; source: "agent" }): Promise<ComputerFile>
  replace(sessionId: string, id: string, input: { bytes: Uint8Array<ArrayBuffer> }): Promise<ComputerFile | null>
  putPreview(sessionId: string, id: string, pages: Array<Uint8Array<ArrayBuffer>>, size: { width: number; height: number }): Promise<boolean>
  readPreviewPage?(sessionId: string, id: string, page: number): Promise<Uint8Array | null>
  downloadUrl?(sessionId: string, id: string, expiresSeconds: number): Promise<string | null>
  receive?(
    sessionId: string,
    input: { name: string; size: number; source: "agent"; replaces?: string; expiresSeconds: number },
  ): Promise<{ url: string; finish(): Promise<ComputerFile | null> } | null>
}

/**
 * Turns a file into what the model can see: an image or PDF as model input, text as text, or a note. `counts`
 * caps images and PDFs per result across the files of one call.
 */
export type FileReader = (
  file: { name: string; bytes: Uint8Array },
  counts: { images: number; documents: number },
) => Promise<{ text: string; image?: ToolImage; document?: ToolDocument }>
