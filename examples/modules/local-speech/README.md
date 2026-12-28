# Local transcription provider

The Python process loads a trusted Whisper checkpoint from disk, decodes one bounded WebM recording at a time with FFmpeg and returns text over a loopback port. It never downloads a model. The OpenWork server knows the port and a fresh service key. The [manifest](openwork.json) knows only the name `desk`.

Use a Python environment that has `openai-whisper`, NumPy and PyTorch, with `ffmpeg` on the path. Set `SPEECH_CHECKPOINT` to an existing checkpoint or use the default `~/.cache/whisper/base.en.pt`. From the repository root, set these variables in a private shell that will also start the local OpenWork server.

```sh
export SPEECH_TOKEN="$(node -p 'require("node:crypto").randomBytes(32).toString("base64url")')"
export SPEECH_PORT=45838
export OPENWORK_LOCAL_TRANSCRIBERS="$(node -p 'JSON.stringify([{name:"desk",port:Number(process.env.SPEECH_PORT),token:process.env.SPEECH_TOKEN}])')"
export OPENWORK_DAYBOOK_SPEECH="$(node -p 'JSON.stringify({port:Number(process.env.SPEECH_PORT),token:process.env.SPEECH_TOKEN})')"
python3 examples/modules/local-speech/provider.py &
speech_pid=$!
```

Wait for the port announcement. Start the local server with `OPENWORK_LOCAL_TRANSCRIBERS`, or start Workbench from the same shell with `node examples/modules/workbench/start.mjs`. Preview the directory with `openwork dev ./examples/modules/local-speech --preview --once` in a configured development app. Approve microphone use in the browser and the local speech module in OpenWork. Stop the example with `kill "$speech_pid"` and unset the variables after testing.

The recorder releases its microphone before transcription. It caps the clip at 30 seconds and 2 MiB. A missing local provider fails the request. Optional text correction is a [different module](../polished-dictation/openwork.json) with a separate reviewed grant and an operator-defined destination. See [Extending OpenWork](../../../docs/features/openwork-modules/EXTENDING.md).

For automated verification, set `OPENWORK_TEST_WHISPER_PYTHON` to the absolute Python executable path and `OPENWORK_TEST_SPEECH_WAV` to a short 48 kHz mono PCM WAV of “Please send the project notes tomorrow morning.” Run `pnpm evals:e2e module-composition --local`. The test starts a temporary service. With both variables omitted it uses a protocol fixture and fake microphone input.
