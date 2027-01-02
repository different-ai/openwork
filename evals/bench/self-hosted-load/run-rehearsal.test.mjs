import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { main } from './run-rehearsal.mjs'

const exec = promisify(execFile)
const entry = fileURLToPath(new URL('./run-rehearsal.mjs', import.meta.url))

async function files(t) {
  const dir = await mkdtemp(join(tmpdir(), 'load-rehearsal-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const json = join(dir, 'receipt.json')
  const md = join(dir, 'report.md')
  return {
    flags: ['--out-json', json, '--out-md', md],
    async read() { return { report: JSON.parse(await readFile(json, 'utf8')), markdown: await readFile(md, 'utf8') } },
  }
}

function openSse(response) {
  response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
  response.flushHeaders()
}

function after(response, ms, action) {
  const timer = setTimeout(action, ms)
  response.once('close', () => clearTimeout(timer))
}

async function fixture(t, handler, { onRequest = () => {}, output: suppliedOutput } = {}) {
  const server = createServer((req, res) => {
    onRequest(req)
    if (['/health', '/ready', '/api/health', '/work'].includes(req.url)) return res.end('ok')
    handler(req, res)
  })
  await new Promise((ready, reject) => server.once('error', reject).listen(0, '127.0.0.1', ready))
  t.after(() => new Promise((closed) => {
    server.close(closed)
    server.closeAllConnections()
  }))
  const target = `http://127.0.0.1:${server.address().port}`
  const output = suppliedOutput ?? await files(t)
  const args = ['--target-api', target, '--target-web', target, '--sse-path', '/stream', '--confirm-non-production-host', '127.0.0.1', ...output.flags]
  return async (...flags) => {
    const defaultPath = flags.includes('--api-path') ? [] : ['--api-path', '/work']
    const code = await main([...args, ...flags, ...defaultPath])
    const result = await output.read()
    for (const lane of [result.report.api, result.report.stream]) {
      assert.equal(lane.offered, lane.admitted + lane.generatorDropped)
      assert.equal(lane.admitted, lane.completed + lane.failed + lane.timedOut)
      assert.equal(lane.admitted, Object.values(lane.terminal).reduce((a, b) => a + b, 0))
    }
    return { code, ...result }
  }
}

test('loopback CLI self-test writes both receipts without exposing destinations or response content', async (t) => {
  const output = await files(t)
  await exec(process.execPath, [entry, '--self-test', ...output.flags])
  const { report, markdown } = await output.read()
  assert.equal(report.schemaVersion, 2)
  assert.equal(report.mode, 'loopback_mock')
  assert.equal(report.stream.gsm.completedNormally.percent, 100)
  assert.equal(report.envelope.peakOpenStreams, 5)
  assert.match(markdown, /100\.00% \(5\/5\)/)
  assert.match(markdown, /\| SSE \| 5 \| 5 \| 5 \| 0 \| 0 \| 0 \|/)
  assert.doesNotMatch(markdown + JSON.stringify(report), /127\.0\.0\.1|data:|http:\/\//)
  await assert.rejects(exec(process.execPath, [entry, '--self-test', ...output.flags]), { code: 2 })
  assert.deepEqual((await output.read()).report, report)
})

test('the 1,000-actor CLI self-test completes every API and SSE offer with zero drops', async (t) => {
  const output = await files(t)
  await exec(process.execPath, [entry, '--self-test', '--profile', '1000', ...output.flags])
  const { report, markdown } = await output.read()
  assert.equal(report.verdict, 'review_required')
  assert.equal(report.envelope.targetSyntheticUsers, 1000)
  assert.equal(report.envelope.launchCoverage, 'all_offers_dispatched')
  for (const lane of [report.api, report.stream]) {
    assert.equal(lane.offered, 1000)
    assert.equal(lane.completed, 1000)
    assert.equal(lane.generatorDropped, 0)
  }
  const { p95, p99, max, samples, budgetMs } = report.envelope.generatorEventLoopLagMs
  assert.ok(samples > 0 && p95 >= 0 && p95 <= p99 && p99 <= max && max <= budgetMs)
  assert.match(markdown, /Generator event-loop lag: p95 .*p99 .*max /)
})

test('an overloaded generator is flagged and late offers are not replayed', async (t) => {
  const blocked = new Int32Array(new SharedArrayBuffer(4))
  const run = await fixture(t, (req, res) => {
    if (req.url === '/block') {
      Atomics.wait(blocked, 0, 0, 1_850)
      return res.end('ok')
    }
    openSse(res)
    res.end('data: first\n\ndata: [DONE]\n\n')
  })
  const { code, report, markdown } = await run('--duration-sec', '2', '--users', '1', '--api-path', '/block')
  assert.equal(code, 1)
  assert.equal(report.verdict, 'generator_unhealthy')
  assert.equal(report.envelope.launchCoverage, 'target_missed')
  assert.ok(report.envelope.generatorEventLoopLagMs.max > 50)
  assert.equal(report.api.generatorDropped, 1)
  assert.match(markdown, /Timing evidence is inconclusive/)
})

test('measures semantic arrival and gap, not comments, split fields or partial UTF-8 frames', async (t) => {
  let active = 0, peak = 0
  const run = await fixture(t, (_req, res) => {
    peak = Math.max(peak, ++active)
    res.once('close', () => active--)
    openSse(res)
    res.write(': keepalive\r\n\r\ni')
    const utf8 = Buffer.from('é')
    after(res, 20, () => res.write(Buffer.concat([Buffer.from('d: 1\r\ndata: hel'), utf8.subarray(0, 1)])))
    after(res, 100, () => {
      res.write(Buffer.concat([utf8.subarray(1), Buffer.from('\r\ndata: world\r\n\r')]))
      after(res, 85, () => res.write('\ndata: second\n\n'))
      after(res, 125, () => res.end('data: [DONE]\n\n'))
    })
  })
  const { code, report } = await run('--duration-sec', '1', '--users', '3', '--stall-threshold-ms', '900')
  const { stream } = report
  assert.equal(code, 0)
  assert.equal(peak, 3)
  assert.equal(stream.gsm.completedNormally.percent, 100)
  assert.equal(stream.gsm.stalledPostHeader.percent, 0)
  assert.equal(stream.timings.acceptToHeadersMs.samples, 3)
  for (const [metric, minimum] of [['headersToFirstSemanticChunkMs', 65], ['maxInterChunkGapMs', 55]]) {
    const { samples, p50, p95, p99, max } = stream.timings[metric]
    assert.equal(samples, 3)
    assert.ok(p50 >= minimum && p50 <= p95 && p95 <= p99 && p99 <= max && max < 900, JSON.stringify(stream.timings))
  }
})

for (const progress of [false, true]) {
  test(`keepalives cannot hide idle stall ${progress ? 'after useful content' : 'before the first useful chunk'}`, async (t) => {
    const run = await fixture(t, (_req, res) => {
      openSse(res)
      if (progress) res.write('data: started\n\n')
      const heartbeat = setInterval(() => res.write(': keepalive\n\n\ndata: \n\n'), 15)
      res.once('close', () => clearInterval(heartbeat))
    })
    const { code, report, markdown } = await run('--duration-sec', '1', '--users', '2', '--stall-threshold-ms', '120')
    assert.equal(code, 1)
    assert.ok(report.baseline.every((row) => row.status === 200))
    assert.equal(report.stream.terminal.idle_stall, 2)
    assert.equal(report.stream.terminal.normal, 0)
    assert.equal(report.stream.gsm.stalledPostHeader.percent, 100)
    assert.equal(report.stream.gsm.missingFirstSemanticChunk.percent, progress ? 0 : 100)
    assert.ok(report.stream.timings.maxPostHeaderIdleMs.p50 >= 120)
    assert.equal(report.stream.timings.maxInterChunkGapMs.p50, null)
    assert.match(markdown, /Stalled after headers: \*\*100\.00% \(2\/2\)\*\*/)
  })
}

test('EOF without a fully framed terminal event never completes normally', async (t) => {
  const run = await fixture(t, (_req, res) => {
    openSse(res)
    res.end('data: first\n\nevent: done\ndata: {}\n')
  })
  const { code, report } = await run('--duration-sec', '1', '--users', '1')
  assert.equal(code, 1)
  assert.equal(report.stream.terminal.premature_eof, 1)
  assert.equal(report.stream.timings.headersToFirstSemanticChunkMs.samples, 1)
  assert.equal(report.stream.gsm.failed.percent, 100)
})

test('records 503/413 without manufacturing a zero stall rate for no SSE responses', async (t) => {
  const run = await fixture(t, (req, res) => res.writeHead(req.url === '/stream' ? 503 : 413).end('private response body'))
  const { code, report, markdown } = await run('--duration-sec', '1', '--users', '2', '--api-path', '/read-only')
  assert.equal(code, 1)
  assert.deepEqual(report.api.statusCodes, { 413: 2 })
  assert.deepEqual(report.stream.statusCodes, { 503: 2 })
  for (const lane of [report.api, report.stream]) {
    assert.equal(lane.gsm.failed.percent, 100)
    assert.equal(lane.timings.acceptToHeadersMs.p95, null)
    assert.equal(lane.timings.non2xxAcceptToHeadersMs.samples, 2)
  }
  assert.match(markdown, /SSE 2xx headers \| 0 \|/)
  assert.match(markdown, /SSE non-2xx headers \| 2 \|/)
  assert.deepEqual(report.stream.gsm.stalledPostHeader, { numerator: 0, denominator: 0, percent: null, state: 'no_data' })
  assert.equal(report.stream.timings.headersToFirstSemanticChunkMs.p95, null)
  assert.match(markdown, /no_data \(0\/0\)/)
  assert.doesNotMatch(markdown + JSON.stringify(report), /read-only|private response body/)
})

test('a progressing stream can hit the absolute deadline without an idle stall', async (t) => {
  const run = await fixture(t, (_req, res) => {
    openSse(res)
    res.write('data: started\n\n')
    const progress = setInterval(() => res.write('data: progress\n\n'), 25)
    res.once('close', () => clearInterval(progress))
  })
  const { code, report } = await run('--duration-sec', '1', '--users', '1', '--request-timeout-ms', '250', '--stall-threshold-ms', '800')
  assert.equal(code, 1)
  assert.equal(report.stream.timedOut, 1)
  assert.equal(report.stream.terminal.idle_stall, 0)
  assert.equal(report.stream.timings.maxInterChunkGapMs.samples, 1)
})

test('work blocked in a prior slot is dropped separately from the deadline outcome', async (t) => {
  const run = await fixture(t, (req, res) => {
    if (req.url === '/stream') {
      openSse(res)
      res.end('data: first\n\nevent: done\ndata: {}\n\n')
    }
    // Never send headers on the synthetic API workload path.
  })
  const { code, report } = await run('--duration-sec', '2', '--users', '2', '--api-path', '/slow', '--request-timeout-ms', '2300')
  assert.equal(code, 1)
  assert.equal(report.envelope.launchCoverage, 'target_missed')
  assert.equal(report.envelope.inFlightAtWindowEnd, 2)
  assert.equal(report.api.offered, 4)
  assert.equal(report.api.admitted, 2)
  assert.equal(report.api.generatorDropped, 2)
  assert.equal(report.api.timedOut, 2)
  assert.equal(report.api.failed, 0)
  assert.equal(report.api.gsm.failed.percent, 100)
})

test('pre-header socket resets are distinguished from HTTP response statuses', async (t) => {
  const run = await fixture(t, (req) => req.socket.destroy())
  const { code, report, markdown } = await run('--duration-sec', '1', '--users', '1')
  assert.equal(code, 1)
  assert.equal(report.stream.terminal.http_error, 1)
  assert.deepEqual(report.stream.statusCodes, {})
  assert.deepEqual(report.stream.transportErrors, { ECONNRESET: 1 })
  assert.match(markdown, /SSE ECONNRESET: 1/)
})

test('both report paths are reserved before contacting any target', async (t) => {
  const output = await files(t)
  const [, json, , md] = output.flags
  await writeFile(md, 'previous report')
  let requests = 0
  const run = await fixture(t, () => {}, { onRequest: () => requests++, output })
  await assert.rejects(run('--duration-sec', '1'), { code: 'EEXIST' })
  assert.equal(requests, 0)
  assert.equal(await readFile(md, 'utf8'), 'previous report')
  await assert.rejects(readFile(json), { code: 'ENOENT' })
})

test('health probes run once before and after and are never workload routes', async (t) => {
  const paths = []
  const run = await fixture(t, (_req, res) => {
    openSse(res)
    res.end('data: first\n\ndata: [DONE]\n\n')
  }, { onRequest: (req) => paths.push(req.url) })
  await assert.rejects(run('--api-path', '/ready/'), /reserved for baseline/)
  assert.deepEqual(paths, [])
  const { code, report } = await run('--duration-sec', '1', '--users', '2')
  assert.equal(code, 0)
  assert.equal(report.baseline.length, 6)
  for (const path of ['/health', '/ready', '/api/health']) {
    assert.equal(paths.slice(0, 3).filter((x) => x === path).length, 1)
    assert.equal(paths.slice(-3).filter((x) => x === path).length, 1)
    assert.equal(paths.filter((x) => x === path).length, 2)
  }
})

test('rejects unsafe destinations and never follows redirects', async (t) => {
  const output = await files(t)
  const targets = ['--target-api', 'http://127.0.0.1', '--target-web', 'http://127.0.0.1:9999']
  const confirm = ['--confirm-non-production-host', '127.0.0.1']
  await assert.rejects(main([...targets, ...output.flags]), /confirm-non-production-host/)
  await assert.rejects(main(['--self-test', '--target-web', 'http://127.0.0.1', ...output.flags]), /cannot be combined/)
  await assert.rejects(main([...confirm, '--target-api', 'http://x:y@127.0.0.1', ...output.flags]), /without credentials/)
  await assert.rejects(main([...confirm, '--target-api', 'http://127.0.0.1', '--target-web', 'http://localhost', ...output.flags]), /exact hostname/)
  await assert.rejects(main([...confirm, ...confirm, ...targets, ...output.flags]), /exact hostname/)
  await assert.rejects(main([...confirm, ...targets, '--sse-path', '/stream', ...output.flags]), /read-only --api-path/)
  await assert.rejects(main([...confirm, ...targets, '--sse-path', '//elsewhere', '--api-path', '/work', ...output.flags]), /same-origin/)
  let redirected = 0
  const run = await fixture(t, (req, res) => {
    if (req.url === '/redirected') redirected++
    res.writeHead(302, { location: '/redirected' }).end()
  })
  const { code, report } = await run('--duration-sec', '1', '--users', '1')
  assert.equal(code, 1)
  assert.equal(redirected, 0)
  assert.deepEqual(report.stream.statusCodes, { 302: 1 })
})
