import type { Context, Env, Hono, MiddlewareHandler } from "hono"
import { HTTPException } from "hono/http-exception"
import type { AppLogger } from "./logger.js"
import { appLogger } from "./logger.js"
import { countDbQueries } from "./db-query-count.js"
import { withRequestReads } from "../request-reads.js"
import { countOutcome, httpOutcome } from "./outcome-metrics.js"
import { normalizedHonoRoute } from "./hono-route.js"
import { attachRequestContext, getRuntimeState } from "./runtime.js"
import { sanitizeExceptionForTelemetry, sanitizeText } from "./safe-fields.js"

export function statusFromError(error: unknown) {
  if (error instanceof HTTPException) {
    return error.status
  }

  if (typeof error === "object" && error !== null && "status" in error) {
    const status = Number(error.status)
    if (Number.isInteger(status) && status >= 400 && status <= 599) {
      return status
    }
  }

  return 500
}

function healthPath(path: string) {
  return path === "/health" || path === "/ready"
}

export function registerObservabilityMiddleware<E extends Env>(app: Hono<E>) {
  const state = getRuntimeState()
  if (state.honoMiddlewareFactory) {
    app.use("*", state.honoMiddlewareFactory(app))
  }
  for (const middleware of state.honoMiddlewares) {
    app.use("*", middleware)
  }
}

export function createRequestAccessLogMiddleware(logger: AppLogger = appLogger.child({ component: "http" })): MiddlewareHandler {
  return async (c, next) => {
    if (healthPath(c.req.path)) {
      await next()
      return
    }

    const startedAt = performance.now()
    const queries = { count: 0 }
    let thrownError: unknown
    const requestId = c.get("requestId")

    attachRequestContext({
      request_id: typeof requestId === "string" ? requestId : undefined,
    })

    try {
      await countDbQueries(queries, () => withRequestReads(next))
    } catch (error) {
      thrownError = error
      throw error
    } finally {
      const route = normalizedHonoRoute(c)
      const status = thrownError === undefined ? c.res.status : statusFromError(thrownError)
      attachRequestContext({
        request_id: typeof requestId === "string" ? requestId : undefined,
        http_route: route,
        http_status_code: status,
      })
      const draining = thrownError === undefined && status === 503 && route === "/mcp/agent"
        && c.req.method === "POST" && c.res.headers.get("x-openwork-mcp-reason") === "subscription_draining"
      const outcome = draining
        ? { http_status_class: "5xx", final_outcome: "draining", reason: "subscription_draining" }
        : httpOutcome(status)
      countOutcome("openwork.den.requests", { http_route: route, ...outcome })
      logger.info("request completed", {
        ...outcome,
        request_id: typeof requestId === "string" ? requestId : undefined,
        http_method: c.req.method,
        http_route: route,
        http_status_code: status,
        duration_ms: Math.round((performance.now() - startedAt) * 100) / 100,
        db_queries: queries.count,
      })
    }
  }
}

function sanitizeRequestError(error: unknown) {
  if (error instanceof HTTPException) {
    return new HTTPException(error.status, {
      message: sanitizeText(error.message),
      res: error.res,
    })
  }

  return sanitizeExceptionForTelemetry(error)
}

export function createTelemetryErrorSanitizerMiddleware(): MiddlewareHandler {
  return async (c, next) => {
    try {
      await next()
      if (c.error) {
        c.error = sanitizeRequestError(c.error)
      }
    } catch (error) {
      throw sanitizeRequestError(error)
    }
  }
}

const MYSQL_INCORRECT_STRING_VALUE = 1366
const MAX_CAUSE_DEPTH = 5

export function isUnsupportedCharacterError(error: unknown, depth = 0): boolean {
  if (!(error instanceof Error) || depth > MAX_CAUSE_DEPTH) return false
  if ("errno" in error && error.errno === MYSQL_INCORRECT_STRING_VALUE) return true
  return isUnsupportedCharacterError(error.cause, depth + 1)
}

type ErrorResponseFactory<E extends Env> = (error: Error, c: Context<E>, requestId: string) => Response | undefined | Promise<Response | undefined>

export function registerAppErrorHandler<E extends Env>(app: Hono<E>, responseForError?: ErrorResponseFactory<E>) {
  const logger = appLogger.child({ component: "http" })

  app.onError(async (error, c) => {
    const safeError = sanitizeRequestError(error)
    const status = statusFromError(safeError)
    const requestId = c.get("requestId")
    const unsupportedCharacters = isUnsupportedCharacterError(safeError)
    const fields = {
      request_id: typeof requestId === "string" ? requestId : undefined,
      http_method: c.req.method,
      http_route: normalizedHonoRoute(c),
      http_status_code: status,
      error: safeError,
      ...(unsupportedCharacters ? { hint: "The database rejected characters such as emoji. Convert its tables to utf8mb4; information_schema.COLUMNS shows each column's character set." } : {}),
    }

    if (status >= 500) {
      logger.error("request failed", fields)
    } else {
      logger.warn("request rejected", fields)
    }

    const customResponse = await responseForError?.(safeError, c, requestId)
    if (customResponse) {
      return customResponse
    }

    if (safeError instanceof HTTPException) {
      return safeError.getResponse()
    }

    if (unsupportedCharacters) {
      return c.json({ error: "unsupported_characters", message: "The database cannot store some characters in this request, such as emoji. Ask your administrator to convert the Den database to utf8mb4." }, 500)
    }

    return c.json({ error: "internal_server_error" }, 500)
  })
}
