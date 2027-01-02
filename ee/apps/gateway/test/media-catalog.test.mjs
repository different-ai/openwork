import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { resolveMediaCapabilities, recordingMime } from '../../../../packages/types/src/den/media-capabilities.ts'

const catalog = name => JSON.parse(readFileSync(new URL(`../src/models/${name}.json`, import.meta.url), 'utf8'))
const sources = [catalog('base'), catalog('base-v2')]
const resolve = (npm, upstreamModelId, input) => resolveMediaCapabilities({ npm, upstreamModelId, modalities: { input } })
const liveSessionVideo = new Set(['gpt-live-1.2'])

for (const [index, source] of sources.entries()) {
  test(`catalog v${index + 1}: all advertised recording routes have a compatible transport`, t => {
    let checked = 0
    for (const vendor of ['google-vertex', 'google', 'anthropic', 'openai']) {
      const provider = source[vendor]
      for (const [id, model] of Object.entries(provider.models)) {
        const input = model.modalities?.input ?? []
        const caps = resolveMediaCapabilities({ npm: provider.npm ?? sources[0][vendor].npm, upstreamModelId: id, modalities: model.modalities, modelType: model.type })
        if (model.type && model.type !== 'chat') assert.equal(caps.protocol, null, `${vendor}/${id}`)
        const key = `${vendor}/${id}`
        if (vendor === 'openai' && model.type === 'realtime' && model.recommended_api === 'live') {
          assert.deepEqual(caps, { audio: [], video: [], protocol: null }, key)
          continue
        }
        if (vendor === 'anthropic' && input.some(value => /^(audio|video)(\/|$)/.test(value))) {
          assert.fail(`${key} added recording inputs. Review Messages API transport before enabling them.`)
        }
        if (vendor === 'openai' && input.some(value => /^video(\/|$)/.test(value)) && !caps.video.length) {
          assert.ok(liveSessionVideo.has(id), `${key} added video. Verify its protocol before adding video support.`)
          assert.ok(!model.type || model.type === 'realtime', `${key} was reviewed as a Live API model whose video is a camera or screen stream. Review it again as a ${model.type} model.`)
          assert.equal(caps.protocol, null, `${key} takes video only inside a live session, so it must not get a recording route.`)
        }
        if (!caps.protocol) {
          assert.deepEqual([...caps.audio, ...caps.video], [], key)
          continue
        }
        checked++
        assert.equal(caps.protocol, vendor === 'openai' ? 'responses' : 'vertex', key)
        for (const kind of ['audio', 'video']) for (const mime of caps[kind]) {
          assert.ok(mime.startsWith(`${kind}/`), key)
          if (kind === 'video' && id === 'gpt-6.3-astra') continue
          assert.ok(input.includes(kind) || input.includes(mime) || (mime === 'audio/mpeg' && input.includes('audio/mp3')), `${key} ${mime}`)
        }
      }
    }
    t.diagnostic(`${checked} recording routes checked`)
    const capabilities = (vendor, id) => resolve(source[vendor].npm ?? sources[0][vendor].npm, id, source[vendor].models[id].modalities.input)
    const neon = capabilities('google-vertex', 'gemini-4-neon')
    const astra = capabilities('openai', 'gpt-6.3-astra')
    for (const model of [neon, astra]) {
      assert.ok(model.audio.includes(recordingMime('sample.WAV')))
      assert.ok(model.video.includes(recordingMime('clip.mp4')))
    }
    assert.equal(capabilities('anthropic', 'claude-fable-5-2').protocol, null)
  })
}

test('new models inherit only the intersection of declared media and transport support', () => {
  const future = resolve('@ai-sdk/google', 'gemini-future', ['audio/flac', 'video/mp4', 'video/unknown'])
  assert.deepEqual(future, { audio: ['audio/flac'], video: ['video/mp4'], protocol: 'vertex' })
  assert.equal(resolve('@ai-sdk/google', 'gemini-embedding-2', ['audio']).protocol, null)
  assert.equal(resolve('@ai-sdk/openai', 'gpt-9-future', ['audio']).video.length, 0)
  assert.equal(resolve('@ai-sdk/openai', 'gpt-9-future', ['audio']).protocol, 'responses')
  assert.equal(resolve('@ai-sdk/anthropic', 'gpt-6.3-astra', ['audio']).protocol, null)
  assert.equal(resolve('unknown', 'gemini-4-neon', ['audio', 'video']).protocol, null)
  assert.equal(resolve('@ai-sdk/google', 'gemini-future', ['image']).protocol, null)
  assert.deepEqual(resolve('@ai-sdk/openai', 'gpt-live-1.2', ['text', 'audio/pcm', 'video']), { audio: [], video: [], protocol: null })
})
