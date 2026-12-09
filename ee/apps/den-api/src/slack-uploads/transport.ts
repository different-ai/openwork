import { z } from "zod"
import { isSandboxSlackToken, SLACK_API_BASE_URL } from "../slack-assistant/protocol.js"
import {
  SLACK_UPLOAD_MAX_BYTES,
  SLACK_UPLOAD_MAX_FILES,
  type SlackUploadedFile,
  type SlackUploadFailure,
  type UploadFilesToSlack,
} from "./contract.js"

const prepareResponse = z.object({
  ok: z.literal(true),
  upload_url: z.string().min(1),
  file_id: z.string().regex(/^[A-Za-z0-9_-]+$/),
})
const completeResponse = z.object({
  ok: z.literal(true),
  files: z.array(z.object({ id: z.string(), permalink: z.string().optional() })),
})
const slackRefusal = z.object({ ok: z.literal(false), error: z.string().optional() })
const refusalsThatMayHaveShared = new Set(["internal_error", "fatal_error", "request_timeout", "service_unavailable"])

function httpsUrl(value: string | undefined): string | undefined {
  try {
    return value && new URL(value).protocol === "https:" ? value : undefined
  } catch {
    return undefined
  }
}

type Stage = SlackUploadFailure["stage"]

function failure(
  stage: Stage,
  code: string,
  fileName?: string,
  outcome: SlackUploadFailure["outcome"] = "not_shared",
): SlackUploadFailure {
  return { ok: false, stage, code, outcome, ...(fileName === undefined ? {} : { fileName }) }
}

export function isTrustedSlackUploadUrl(uploadUrl: string, apiBaseUrl: string): boolean {
  try {
    const url = new URL(uploadUrl)
    const base = new URL(apiBaseUrl)
    if (url.username || url.password || base.username || base.password) return false
    if (url.protocol !== "https:" && url.protocol !== "http:") return false
    if (url.hostname === "files.slack.com" && url.port) return false
    return apiBaseUrl === SLACK_API_BASE_URL ? url.origin === "https://files.slack.com" : url.origin === base.origin
  } catch {
    return false
  }
}

export const uploadFilesToSlack: UploadFilesToSlack = async ({
  token, files, channelId, threadTs, initialComment, signal,
  fetch: request = fetch, apiBaseUrl = SLACK_API_BASE_URL,
}) => {
  const invalidFile = files.find((file) => !file.name.trim() || file.bytes.byteLength === 0)
  if (invalidFile || files.length === 0 || files.length > SLACK_UPLOAD_MAX_FILES ||
    files.reduce((size, file) => size + file.bytes.byteLength, 0) > SLACK_UPLOAD_MAX_BYTES) {
    return failure("prepare", "invalid_request", invalidFile?.name ?? files[0]?.name)
  }
  if (apiBaseUrl === SLACK_API_BASE_URL && isSandboxSlackToken(token)) {
    return failure("prepare", "sandbox_slack_unavailable", files[0]?.name)
  }

  const uploadUrls: string[] = []
  const containsSecret = (value: string) => (token.length > 0 && value.includes(token)) ||
    uploadUrls.some((url) => value.includes(url))

  async function post(
    stage: Stage, url: string, body: BodyInit, fileName?: string,
  ): Promise<{ ok: true; data: unknown } | SlackUploadFailure> {
    if (signal?.aborted) return failure(stage, "aborted", fileName)
    const bytes = stage === "bytes"
    const uncertain = stage === "complete" ? "unknown" : "not_shared"
    const timeout = AbortSignal.timeout(bytes ? 120_000 : 30_000)
    try {
      const response = await request(url, {
        method: "POST",
        redirect: "error",
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        body,
        headers: bytes
          ? { "Content-Type": "application/octet-stream" }
          : { "Content-Type": "application/x-www-form-urlencoded", Authorization: `Bearer ${token}` },
      })
      if (response.status === 429) {
        const retryAfter = response.headers.get("retry-after")?.trim()
        const retryAfterMs = Number(retryAfter) * 1000
        return {
          ...failure(stage, "ratelimited", fileName),
          retryAfterMs: retryAfter && Number.isFinite(retryAfterMs) && retryAfterMs >= 0 ? retryAfterMs : 30_000,
        }
      }
      if (!response.ok || (bytes && response.status !== 200)) {
        return failure(stage, "http_error", fileName, uncertain)
      }
      if (bytes) return { ok: true, data: null }

      const text = await response.text()
      let data: unknown
      try {
        data = JSON.parse(text)
      } catch {
        return failure(stage, "invalid_response", fileName, uncertain)
      }
      const refusal = slackRefusal.safeParse(data)
      if (refusal.success) {
        const reported = refusal.data.error
        const code = reported && /^[a-z][a-z0-9_]{0,127}$/.test(reported) && !containsSecret(reported) ? reported : "invalid_response"
        return failure(stage, code, fileName, refusalsThatMayHaveShared.has(code) ? uncertain : "not_shared")
      }
      return { ok: true, data }
    } catch (error) {
      const code = signal?.aborted ? "aborted"
        : timeout.aborted || (error instanceof Error && error.name === "TimeoutError") ? "timeout"
          : "network_error"
      return failure(stage, code, fileName, uncertain)
    }
  }

  const uploaded: SlackUploadedFile[] = []
  for (const file of files) {
    const size = file.bytes.byteLength
    const prepared = await post("prepare", `${apiBaseUrl}/files.getUploadURLExternal`, new URLSearchParams({
      filename: file.name,
      length: String(size),
    }), file.name)
    if (!prepared.ok) return prepared
    const parsed = prepareResponse.safeParse(prepared.data)
    if (!parsed.success) return failure("prepare", "invalid_response", file.name)
    const { upload_url: url, file_id: id } = parsed.data
    if (!isTrustedSlackUploadUrl(url, apiBaseUrl)) return failure("prepare", "untrusted_upload_url", file.name)
    if (containsSecret(id)) return failure("prepare", "invalid_response", file.name)
    uploadUrls.push(url)

    const sent = await post("bytes", url, new Uint8Array(file.bytes), file.name)
    if (!sent.ok) return sent
    uploaded.push({ id, name: file.name, size })
  }

  const form = new URLSearchParams({
    files: JSON.stringify(uploaded.map(({ id, name }) => ({ id, title: name }))),
    channel_id: channelId,
  })
  if (threadTs !== undefined) form.set("thread_ts", threadTs)
  if (initialComment !== undefined) form.set("initial_comment", initialComment)
  const completed = await post("complete", `${apiBaseUrl}/files.completeUploadExternal`, form)
  if (!completed.ok) return completed
  const parsed = completeResponse.safeParse(completed.data)
  if (!parsed.success) return failure("complete", "invalid_response", undefined, "unknown")
  const byId = new Map(parsed.data.files.map((file) => [file.id, file]))
  for (const file of uploaded) {
    const confirmed = byId.get(file.id)
    if (!confirmed) return failure("complete", "invalid_response", undefined, "unknown")
    const permalink = httpsUrl(confirmed.permalink)
    if (permalink && !containsSecret(permalink)) file.permalink = permalink
  }
  return { ok: true, files: uploaded }
}
