# Recording analysis

`mediaUnderstanding` · cloud and self-hosted · owner: benjaminshafii · default off

## What changes

![Model picker component with sample catalog data: muted audio and video icons on supported rows](picker.png)

The desktop picker shows small muted headphones and camera icons next to ready models that can analyze audio and video. Hover for details. The icons describe direct support, not the ability to delegate. Unsupported rows and the disabled state keep their existing layout.

When someone attaches a supported recording to an explicitly selected managed model, OpenWork runs a separate analysis using that model before the chat starts. The chat receives the findings as untrusted evidence. It does not receive the original recording on every turn. This incurs additional inference costs. Dictation remains text-only.

The composer, picker and worker use `@openwork/types/den/media-capabilities`. The resolver intersects declared inputs with supported transports. The worker checks the current assignment and effective feature before sending. Provider names and model display names never authorize a route. The special Astra video tool is identified by the upstream model ID because the catalog does not advertise it as a video input.

- Gemini on Vertex uses `generateContent` with inline recording data, up to 23 MiB. Den exposes Vertex's gateway transport as `@ai-sdk/google`. A selected Gemini model receives the whole eligible recording, not just keyframes. Supported extensions depend on declared inputs: WAV, MP3, FLAC, OGG, M4A, MP4, MOV and WebM.
- OpenAI Responses audio uses MP3 or WAV. Audio up to 23 MiB and 20 minutes goes inline. Larger recordings (up to 512 MiB and 56 minutes) are converted into at most eight mono WAV excerpts with timestamp offsets.
- GPT-6.3 Astra uses client-side `video_read` for MP4, MOV and WebM. The worker decodes requested frames and audio from a local source up to 1 GiB. It does not upload the original movie. Reads are bounded by time, frame count and a 32 MiB request budget including stateless replay.

## Delegated reads

In an eligible V2 workspace, `read_audio` and `read_video` can analyze a workspace file or an attachment from the current chat. Use `path`, `question`, and optional `start` and `end` in seconds (up to 120 seconds per excerpt). The worker offers one compatible model from the member's usable gateway inventory, preferring a Responses route. Before disclosure it asks for one-time approval naming the provider, model, file, question and scope. It rechecks identity, feature access and assignment after approval. A refusal or changed destination stops the request. No automatic cross-provider retry. Only findings go back to the original chat model. Fable and Auto do not gain native inputs.

The worker needs FFmpeg and FFprobe with seekable `fd:` support for local decoding, and appropriate encoders for excerpts. Temporary processing copies are removed after the request. The workspace original remains. Monitor failure rates, latency, disk space and gateway charges without logging media, prompts or provider responses.

## Verification and rollout

`pnpm check media-catalog` reads both checked-in catalogs, including newly added models, and verifies transport and MIME rules. This is a compatibility check, not a live inference test. Adding an unsupported transport requires an adapter and tests.

Trial in an isolated organization with the flag on for one member. Check selected Astra and Vertex Neon using a recording with a nonverbal sound and a shape visible only at that sound. Verify timing and shape; repeat without the attachment. Select a text-only model, request an excerpt, decline once, then approve a fresh call. Confirm provider usage only for the approved request. Check a disabled member sees no icons or tools, and open an older chat to verify attachment links. Disable the flag to stop new analyses; existing records and chats are preserved.
