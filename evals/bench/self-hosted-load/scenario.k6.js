// Optional k6 2.0 HTTP load companion. Use the Node harness for semantic SSE verdicts.
import exec from 'k6/execution'
import http from 'k6/http'
import { check, sleep } from 'k6'

const profiles = { smoke: 5, 100: 100, 250: 250, 500: 500, 1000: 1000 }
const profile = __ENV.PROFILE || 'smoke'
const actors = integer(__ENV.USERS || profiles[profile], 1, 1000, 'USERS or PROFILE')
const duration = integer(__ENV.DURATION_SEC || 30, 1, 900, 'DURATION_SEC')
const timeout = integer(__ENV.REQUEST_TIMEOUT_MS || 10000, 1, 120000, 'REQUEST_TIMEOUT_MS')
const origin = __ENV.TARGET_API || ''
const hostname = /^https?:\/\/([a-z0-9.-]+)(?::[0-9]+)?\/?$/.exec(origin)?.[1]
if (!hostname || hostname !== __ENV.CONFIRM_NON_PRODUCTION_HOST) {
  throw new Error('Set TARGET_API to an approved HTTP(S) staging origin and repeat its exact lowercase hostname in CONFIRM_NON_PRODUCTION_HOST')
}
const api = target(__ENV.API_PATH)
const stream = target(__ENV.SSE_PATH)

function integer(value, min, max, name) {
  const n = Number(value)
  if (!/^\d+$/.test(String(value)) || !Number.isInteger(n) || n < min || n > max) {
    throw new Error(`${name} must select an integer from ${min} to ${max}`)
  }
  return n
}

function target(path) {
  if (!/^\/(?!\/)[A-Za-z0-9._~/-]*$/.test(path || '') || /(?:^|\/)\.{1,2}(?:\/|$)/.test(path) ||
    /^\/(?:health|ready|api\/health)$/i.test(path.replace(/\/{2,}/g, '/').replace(/\/$/, ''))) {
    throw new Error('Set API_PATH and SSE_PATH to explicit, approved read-only paths, never health or readiness probes')
  }
  return origin.replace(/\/$/, '') + path
}

const drain = `${Math.ceil(timeout / 1000) + 1}s`
const burst = (fn) => ({ executor: 'per-vu-iterations', vus: actors, iterations: 1, maxDuration: drain, exec: fn })
const arrivals = (fn, start, unit) => ({
  executor: 'constant-arrival-rate', rate: actors, timeUnit: `${unit}s`, startTime: `${start}s`,
  duration: `${duration - start}s`, preAllocatedVUs: actors, gracefulStop: drain, exec: fn,
})

export const options = {
  discardResponseBodies: true,
  maxRedirects: 0,
  systemTags: ['method', 'status', 'scenario', 'expected_response', 'check'],
  scenarios: {
    api_burst: burst('apiBurst'),
    sse_burst: burst('sseBurst'),
    ...(duration > 1 && { api_arrivals: arrivals('apiArrival', 1, 1) }),
    ...(duration > 5 && { sse_arrivals: arrivals('sseArrival', 5, 5) }),
  },
  thresholds: { dropped_iterations: ['count==0'], checks: ['rate==1'] },
}

function request(url, isStream) {
  const res = http.get(url, {
    timeout: `${timeout}ms`, redirects: 0,
    headers: { Accept: isStream ? 'text/event-stream' : '*/*', 'Accept-Encoding': 'identity' },
  })
  check(res, { '2xx HTTP response': (r) => r.status >= 200 && r.status < 300 })
}

export function apiArrival() { request(api, false) }
export function sseArrival() { request(stream, true) }

function paceBurst() {
  sleep(Math.floor(exec.scenario.iterationInTest / 16) * 0.006)
}

export function apiBurst() { paceBurst(); apiArrival() }
export function sseBurst() { paceBurst(); sseArrival() }
