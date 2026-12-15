#!/usr/bin/env node
import { writeFile } from 'node:fs/promises'
import * as http from 'node:http'
import * as https from 'node:https'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const profiles = { smoke: 5, 100: 100, 250: 250, 500: 500, 1000: 1000 }
const apiEveryMs = 1_000
const sseEveryMs = 5_000
const launchGraceMs = 250
const maxFrameChars = 256 * 1024
const transportCodes = new Set(['EACCES', 'EADDRNOTAVAIL', 'EAI_AGAIN', 'ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH', 'EMFILE', 'ENETUNREACH', 'ENFILE', 'ENOBUFS', 'ENOTFOUND', 'EPIPE', 'ETIMEDOUT'])
const usage = `Usage: node run-rehearsal.mjs [--profile smoke|100|250|500|1000]
  --target-api ORIGIN --target-web ORIGIN --sse-path /synthetic-stream
  --confirm-non-production   Required for any external-target run
  --api-path /ready         Optional read-only API workload path
  --duration-sec N --users N --stall-threshold-ms N --request-timeout-ms N
  --out-json FILE --out-md FILE
  --self-test                Uses only an embedded loopback mock; no target flags`

function origin(value) {
  let url
  try { url = new URL(value) } catch { throw new Error('Targets must be explicit HTTP(S) origins') }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || /[?#]/.test(value)) {
    throw new Error('Targets must be HTTP(S) origins without credentials, paths, queries or fragments')
  }
  return url.origin
}

function route(value) {
  if (!/^\/(?!\/)[A-Za-z0-9._~/-]*$/.test(value ?? '') || /(?:^|\/)\.{1,2}(?:\/|$)/.test(value)) {
    throw new Error('Workload paths must be absolute same-origin paths without a query or fragment')
  }
  return value
}

function parseArgs(args) {
  const flags = new Map()
  const toggles = new Set(['help', 'self-test', 'confirm-non-production'])
  const values = new Set(['profile', 'target-api', 'target-web', 'sse-path', 'api-path', 'duration-sec', 'users', 'stall-threshold-ms', 'request-timeout-ms', 'out-json', 'out-md'])
  for (let i = 0; i < args.length; i++) {
    const key = args[i].startsWith('--') ? args[i].slice(2) : ''
    if (flags.has(key) || (!toggles.has(key) && !values.has(key))) throw new Error('Unknown or repeated option; see --help')
    if (toggles.has(key)) flags.set(key, true)
    else {
      const value = args[++i]
      if (!value || value.startsWith('--')) throw new Error(`Missing value for --${key}`)
      flags.set(key, value)
    }
  }
  if (flags.has('help')) return { help: true }
  const selfTest = flags.has('self-test')
  const profile = flags.get('profile') ?? 'smoke'
  if (!Object.hasOwn(profiles, profile)) throw new Error('Invalid --profile; see --help')
  const integer = (key, fallback, max, min = 1) => {
    const raw = flags.get(key)
    const value = raw === undefined ? fallback : Number(raw)
    if ((raw !== undefined && !/^\d+$/.test(raw)) || !Number.isInteger(value) || value < min || value > max) {
      throw new Error(`--${key} must be an integer from ${min} to ${max}`)
    }
    return value
  }
  if (selfTest && ['target-api', 'target-web', 'sse-path', 'api-path'].some((key) => flags.has(key))) {
    throw new Error('--self-test cannot be combined with target or path overrides')
  }
  if (!selfTest && !flags.has('confirm-non-production')) throw new Error('External runs require --confirm-non-production')
  const outJson = resolve(flags.get('out-json') ?? 'rehearsal.json')
  const outMd = resolve(flags.get('out-md') ?? 'rehearsal.md')
  if (outJson === outMd) throw new Error('JSON and Markdown output paths must be different')
  return {
    selfTest, profile, users: integer('users', profiles[profile], 1000),
    durationSec: integer('duration-sec', selfTest ? 1 : 30, 900),
    stallThresholdMs: integer('stall-threshold-ms', 2_000, 120_000),
    requestTimeoutMs: integer('request-timeout-ms', 10_000, 120_000),
    targetApi: selfTest ? null : origin(flags.get('target-api')),
    targetWeb: selfTest ? null : origin(flags.get('target-web')),
    ssePath: selfTest ? '/stream' : route(flags.get('sse-path')),
    apiPath: route(flags.get('api-path') ?? '/ready'), outJson, outMd,
  }
}

// Parse full SSE frames, not TCP chunks. Support CR, LF, CRLF, split UTF-8,
// multiple data lines and blank-line dispatch. Bound buffered untrusted content.
function sseParser(onFrame) {
  const decoder = new TextDecoder()
  let line = ''
  let skipLF = false
  let event = ''
  let data = []
  let frameChars = 0
  return (bytes) => {
    for (const char of decoder.decode(bytes, { stream: true })) {
      if (skipLF) {
        skipLF = false
        if (char === '\n') continue
      }
      if (char !== '\n' && char !== '\r') {
        line += char
        if (++frameChars > maxFrameChars) return false
        continue
      }
      skipLF = char === '\r'
      if (!line) {
        if (onFrame(event, data.join('\n'))) return true
        event = ''
        data = []
        frameChars = 0
      } else {
        const colon = line.indexOf(':')
        const field = colon < 0 ? line : line.slice(0, colon)
        const value = colon < 0 ? '' : line.slice(colon + (line[colon + 1] === ' ' ? 2 : 1))
        if (field === 'event') event = value
        if (field === 'data') data.push(value)
        line = ''
      }
    }
    return true
  }
}

function attempt(url, kind, config, agents) {
  return new Promise((settle) => {
    const stream = kind === 'stream'
    const started = performance.now()
    const deadline = started + config.requestTimeoutMs
    let headersAt, firstAt, lastAt, maxGap, status, transportError, idleTimer, timeoutTimer, request, response
    let opened = false
    let done = false

    function finish(outcome) {
      if (done) return
      done = true
      clearTimeout(idleTimer)
      clearTimeout(timeoutTimer)
      const now = performance.now()
      if (opened) config.onStreamClose()
      if (!response?.complete) request?.destroy()
      settle({
        outcome, status, transportError, acceptToHeadersMs: headersAt === undefined ? undefined : headersAt - started,
        headersToFirstSemanticChunkMs: firstAt === undefined ? undefined : firstAt - headersAt,
        maxInterChunkGapMs: maxGap,
        maxPostHeaderIdleMs: opened ? Math.max(maxGap ?? 0, firstAt === undefined ? 0 : firstAt - headersAt, now - (lastAt ?? headersAt)) : undefined,
      })
    }

    function expired(now = performance.now()) {
      const idleDeadline = opened ? (lastAt ?? headersAt) + config.stallThresholdMs : Infinity
      if (now >= Math.min(idleDeadline, deadline)) {
        finish(idleDeadline < deadline ? 'idle_stall' : 'timeout')
        return true
      }
      return false
    }

    function armIdle() {
      clearTimeout(idleTimer)
      const check = () => {
        if (!expired()) idleTimer = setTimeout(check, Math.max(1, (lastAt ?? headersAt) + config.stallThresholdMs - performance.now()))
      }
      check()
    }
    function armTimeout() {
      if (!expired()) timeoutTimer = setTimeout(armTimeout, Math.max(1, deadline - performance.now()))
    }
    function transportFailed(error) {
      if (done || expired()) return
      if (error) transportError = transportCodes.has(error.code) ? error.code : 'other'
      finish(opened ? 'premature_eof' : 'http_error')
    }

    const client = url.protocol === 'https:' ? https : http
    request = client.get(url, {
      agent: agents[url.protocol],
      headers: { accept: stream ? 'text/event-stream' : '*/*', 'accept-encoding': 'identity' },
    }, (incoming) => {
      response = incoming
      status = response.statusCode
      response.on('error', transportFailed)
      response.on('close', () => { if (!done) transportFailed() })
      if (done || expired()) return
      headersAt = performance.now()
      if (status < 200 || status >= 300) return finish('http_error')
      if (!stream) {
        response.on('end', () => { if (!done && !expired()) finish('normal') })
        response.resume()
        return
      }
      const type = response.headers['content-type']?.split(';', 1)[0].trim().toLowerCase()
      if (type !== 'text/event-stream' || ![undefined, 'identity'].includes(response.headers['content-encoding'])) return finish('http_error')
      opened = true
      config.onStreamOpen()
      armIdle()
      const parse = sseParser((event, data) => {
        const now = performance.now()
        if (done || expired(now)) return true
        const payload = data.trim()
        if (!payload) return false
        if (event === 'done' || payload === '[DONE]') {
          finish('normal')
          return true
        }
        firstAt ??= now
        if (lastAt !== undefined) maxGap = Math.max(maxGap ?? 0, now - lastAt)
        lastAt = now
        armIdle()
        return done
      })
      response.on('data', (bytes) => {
        if (!done && !expired() && !parse(bytes)) finish('premature_eof')
      })
      response.on('end', transportFailed)
    })
    request.on('error', transportFailed)
    armTimeout()
  })
}

const ratio = (numerator, denominator) => ({
  numerator, denominator, percent: denominator ? +(100 * numerator / denominator).toFixed(2) : null,
  state: denominator ? 'observed' : 'no_data',
})
const outcomes = ['normal', 'premature_eof', 'idle_stall', 'timeout', 'http_error']
const timings = ['acceptToHeadersMs', 'headersToFirstSemanticChunkMs', 'maxInterChunkGapMs', 'maxPostHeaderIdleMs']

function quantiles(samples) {
  samples.sort((a, b) => a - b)
  const at = (p) => samples.length ? +samples[Math.ceil(samples.length * p) - 1].toFixed(2) : null
  return { samples: samples.length, p50: at(0.50), p95: at(0.95), p99: at(0.99), max: at(1) }
}

function ledger() {
  let offered = 0, generatorDropped = 0, postHeader = 0
  const terminal = Object.fromEntries(outcomes.map((key) => [key, 0]))
  const samples = Object.fromEntries(timings.map((key) => [key, []]))
  const statusCodes = {}
  const transportErrors = {}
  return {
    offer(count) { offered += count },
    drop(count) { generatorDropped += count },
    record(result) {
      terminal[result.outcome]++
      if (result.maxPostHeaderIdleMs !== undefined) postHeader++
      if (result.status !== undefined) statusCodes[result.status] = (statusCodes[result.status] ?? 0) + 1
      if (result.transportError) transportErrors[result.transportError] = (transportErrors[result.transportError] ?? 0) + 1
      for (const key of timings) if (result[key] !== undefined) samples[key].push(result[key])
    },
    summarize() {
      const completed = terminal.normal
      const timedOut = terminal.timeout
      const failed = terminal.premature_eof + terminal.idle_stall + terminal.http_error
      const admitted = completed + failed + timedOut
      return {
        offered, admitted, completed, failed, timedOut, generatorDropped, terminal, statusCodes, transportErrors,
        timings: Object.fromEntries(timings.map((key) => [key, quantiles(samples[key])])),
        gsm: {
          completedNormally: ratio(completed, admitted),
          stalledPostHeader: ratio(terminal.idle_stall, postHeader),
          failed: ratio(failed + timedOut, admitted),
          missingFirstSemanticChunk: ratio(postHeader - samples.headersToFirstSemanticChunkMs.length, postHeader),
        },
      }
    },
  }
}

async function run(config) {
  let openStreams = 0, peakOpenStreams = 0
  config = {
    ...config,
    onStreamOpen() { peakOpenStreams = Math.max(peakOpenStreams, ++openStreams) },
    onStreamClose() { openStreams-- },
  }
  const agents = { 'http:': new http.Agent({ keepAlive: true }), 'https:': new https.Agent({ keepAlive: true }) }
  try {
    const baseline = await Promise.all([
      ['apiHealth', config.targetApi, '/health'], ['apiReady', config.targetApi, '/ready'], ['webHealth', config.targetWeb, '/api/health'],
    ].map(async ([check, host, path]) => {
      const result = await attempt(new URL(path, host), 'api', config, agents)
      return { check, outcome: result.outcome, status: result.status ?? null, acceptToHeadersMs: result.acceptToHeadersMs ?? null }
    }))
    const startedAt = new Date().toISOString()
    const start = performance.now()
    const end = start + config.durationSec * 1000
    const actorWork = new Uint8Array(config.users)
    let active = 0, peakActive = 0, actorMs = 0, lastChange = start
    function changeActor(id, delta) {
      const now = Math.min(end, performance.now())
      actorMs += active * (now - lastChange)
      lastChange = now
      if (actorWork[id] === 0) active++
      actorWork[id] += delta
      if (actorWork[id] === 0) active--
      peakActive = Math.max(peakActive, active)
    }
    const lanes = [
      ['api', config.apiPath, apiEveryMs], ['stream', config.ssePath, sseEveryMs],
    ].map(([kind, path, interval]) => ({
      kind, url: new URL(path, config.targetApi), interval, next: start, ledger: ledger(), busy: new Set(),
    }))
    const pending = new Set()
    while (true) {
      const due = Math.min(end, ...lanes.map((lane) => lane.next))
      const now = performance.now()
      if (due === end && now >= end) break
      if (due === end || due > now) {
        await new Promise((wake) => setTimeout(wake, Math.max(1, due - performance.now())))
        continue
      }
      const wave = lanes.filter((lane) => lane.next === due)
      for (const lane of wave) {
        lane.next += lane.interval
        lane.ledger.offer(config.users)
      }
      for (let id = 0; id < config.users; id++) {
        // Let socket callbacks and the mock's accept loop advance within a
        // burst. Interleave the lanes so neither gets the whole launch window.
        if (id > 0 && id % 16 === 0 && performance.now() - due < launchGraceMs) {
          await new Promise((wake) => setTimeout(wake, 4))
        }
        for (const lane of wave) {
          const now = performance.now()
          if (now >= end || now - due >= launchGraceMs || lane.busy.has(id)) {
            lane.ledger.drop(1)
            continue
          }
          lane.busy.add(id)
          changeActor(id, 1)
          const task = attempt(lane.url, lane.kind, config, agents).then((result) => {
            lane.ledger.record(result)
            lane.busy.delete(id)
            changeActor(id, -1)
          }).finally(() => pending.delete(task))
          pending.add(task)
        }
      }
    }
    const admissionEndedAt = new Date().toISOString()
    const inFlightAtWindowEnd = pending.size
    await Promise.all(pending)
    const [api, stream] = lanes.map((lane) => lane.ledger.summarize())
    const targetMissed = api.generatorDropped + stream.generatorDropped > 0
    return {
      schemaVersion: 1, mode: config.selfTest ? 'loopback_mock' : 'external_rehearsal', startedAt, admissionEndedAt,
      finishedAt: new Date().toISOString(), baseline,
      envelope: { profile: config.profile, targetSyntheticUsers: config.users, durationSec: config.durationSec, apiEveryMs,
        sseEveryMs, launchGraceMs, stallThresholdMs: config.stallThresholdMs, requestTimeoutMs: config.requestTimeoutMs,
        peakConcurrentActors: peakActive, activeActorMinutes: +(actorMs / 60_000).toFixed(4), peakOpenStreams,
        inFlightAtWindowEnd, launchCoverage: targetMissed ? 'target_missed' : 'all_offers_dispatched' },
      api, stream,
    }
  } finally {
    Object.values(agents).forEach((agent) => agent.destroy())
  }
}

function markdown(report) {
  const { baseline, envelope: e, api, stream } = report
  const pct = (r) => r.percent === null ? 'no_data (0/0)' : `${r.percent.toFixed(2)}% (${r.numerator}/${r.denominator})`
  const counts = (name, l) => `| ${name} | ${l.offered} | ${l.admitted} | ${l.completed} | ${l.failed} | ${l.timedOut} | ${l.generatorDropped} |`
  const timing = (name, stats) => `| ${name} | ${stats.samples} | ${[stats.p50, stats.p95, stats.p99, stats.max].map((n) => n ?? '—').join(' | ')} |`
  return `# Self-hosted load rehearsal

- Evidence: **${report.mode}**; admission window ${report.startedAt} → ${report.admissionEndedAt} UTC; drained by ${report.finishedAt} UTC.
- Profile **${e.profile}**: ${e.targetSyntheticUsers} synthetic actors, ${e.durationSec}s; API every ${e.apiEveryMs} ms, SSE every ${e.sseEveryMs} ms per actor; synchronized first wave.
- Launch coverage: **${e.launchCoverage}**. Peak active actors: ${e.peakConcurrentActors}; active actor-minutes: ${e.activeActorMinutes}; peak open SSE: ${e.peakOpenStreams}; work still in flight at cutoff: ${e.inFlightAtWindowEnd} (included in totals after drain).
- Semantic idle threshold: ${e.stallThresholdMs} ms; absolute attempt deadline: ${e.requestTimeoutMs} ms.

## Health and readiness (before load)

| Check | HTTP status | Outcome |
| --- | --- | --- |
${baseline.map((b) => `| ${b.check} | ${b.status ?? '—'} | ${b.outcome} |`).join('\n')}

## Work accounting

| Lane | Offered | Admitted¹ | Completed | Failed | Timed out | Generator dropped |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
${counts('API', api)}
${counts('SSE', stream)}

¹ Admitted means dispatched by the generator, not accepted by the server. Failed excludes timed out in this table; the normalized failure rate below includes both.

| Lane | Completed normally / admitted | Failed incl. timeouts / admitted |
| --- | ---: | ---: |
| API | ${pct(api.gsm.completedNormally)} | ${pct(api.gsm.failed)} |
| SSE | ${pct(stream.gsm.completedNormally)} | ${pct(stream.gsm.failed)} |

## What happened after SSE headers?

- Stalled after headers: **${pct(stream.gsm.stalledPostHeader)}** valid SSE responses. Comments and empty data do not reset the clock.
- No first semantic chunk: **${pct(stream.gsm.missingFirstSemanticChunk)}** valid SSE responses.
- Terminal outcomes: ${outcomes.map((key) => `${key}: ${stream.terminal[key]}`).join('; ')}.
- HTTP statuses: API ${countSummary(api.statusCodes)}; SSE ${countSummary(stream.statusCodes)}.
- Transport errors: API ${countSummary(api.transportErrors)}; SSE ${countSummary(stream.transportErrors)}.

| Timing (ms) | Samples | p50 | p95 | p99 | Max |
| --- | ---: | ---: | ---: | ---: | ---: |
${timing('Dispatch → SSE response headers', stream.timings.acceptToHeadersMs)}
${timing('Headers → first semantic chunk', stream.timings.headersToFirstSemanticChunkMs)}
${timing('Per-stream max gap between semantic chunks', stream.timings.maxInterChunkGapMs)}
${timing('Per-stream max observed post-header idle', stream.timings.maxPostHeaderIdleMs)}

Compare with the agreed workload and acceptance limits before increasing load. A health 200, a quick header, or an all-dispatched run is not a capacity pass. If launch coverage was missed, hold and repeat with adequate generator capacity or investigate blocked slots first. Mock results only validate the harness.
`
}

function countSummary(counts) {
  return Object.entries(counts).map(([code, count]) => `${code}: ${count}`).join(', ') || 'none observed'
}

async function startMock() {
  const server = http.createServer((request, response) => {
    if (request.url !== '/stream') {
      response.end('ok')
      return
    }
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.flushHeaders()
    const first = setTimeout(() => response.write('data: first\n\n'), 40)
    const second = setTimeout(() => response.write('data: second\n\n'), 120)
    const terminal = setTimeout(() => response.end('event: done\ndata: {}\n\n'), 200)
    response.once('close', () => [first, second, terminal].forEach(clearTimeout))
  })
  await new Promise((ready, reject) => server.once('error', reject).listen(0, '127.0.0.1', 4096, ready))
  return { target: `http://127.0.0.1:${server.address().port}`, server }
}

export async function main(args) {
  const config = parseArgs(args)
  if (config.help) {
    console.log(usage)
    return 0
  }
  const mock = config.selfTest ? await startMock() : null
  if (mock) config.targetApi = config.targetWeb = mock.target
  try {
    const report = await run(config)
    // Never silently replace an earlier receipt (or an unrelated file).
    await writeFile(config.outJson, `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx', mode: 0o600 })
    await writeFile(config.outMd, markdown(report), { flag: 'wx', mode: 0o600 })
    console.log('Wrote JSON receipt and Markdown report.')
    if (report.envelope.launchCoverage === 'target_missed' || report.baseline.some((b) => b.outcome !== 'normal') ||
      [report.api, report.stream].some((l) => l.failed || l.timedOut || !l.completed) ||
      report.stream.gsm.missingFirstSemanticChunk.numerator) return 1
    return 0
  } finally {
    if (mock) await new Promise((closed) => mock.server.close(closed))
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { process.exitCode = await main(process.argv.slice(2)) } catch (error) {
    console.error(error.code ? `Rehearsal error (${error.code}); check inputs and output files.` : error.message)
    process.exitCode = 2
  }
}
