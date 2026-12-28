# Run Office and Field Sales

These examples use the real OpenWork web client, its composer, the local OpenWork server and an independent Node operation host. They run with a temporary workspace. Use sample data. Only install code you have reviewed for the same privileges as the app.

## Start a local release

Run from the repository root with the workspace dependencies installed and Node 24.24 on the path. The local OpenWork runtime also needs pnpm and the OpenCode binary used by the web development world. Set `OPENWORK_OPENCODE_BIN` if it is installed separately.

```sh
source_cli=packages/module-host/source/cli.mjs
apps=examples/modules/composition
node "$source_cli" review "$apps/deployment.json"
```

Check the application versions, source files, access and trust statement. Review the listed files, including their dependencies. The command bundles the sources without running the entry points. Enter the reviewed digest and create a fresh release.

```sh
printf 'Approved digest > '
read -r digest
release="$(mktemp -d)/release"
node "$source_cli" build "$apps/deployment.json" --approve "$digest" --out "$release"
node "$apps/start.mjs" "$release" --approve "$digest" --snapshots ./inspections
```

Open the loopback URL printed in the terminal. Press Enter there to save the active public UI as JSON. Ctrl+C stops the example. Reports and notes are in memory unless you pass `--database ./demo.sqlite`. The demo credential expires after an hour. Use a fresh browser profile for each run.

### Add real local transcription

The launcher installs no fake recognizer. For audio, follow the [local speech prerequisites](../local-speech/README.md). Use a Python interpreter with Whisper, NumPy and PyTorch, FFmpeg on the path, and a trusted cached checkpoint. The default is `~/.cache/whisper/base.en.pt`. Run this command in place of the previous start command.

```sh
node "$apps/start.mjs" "$release" --approve "$digest" --whisper "$(command -v python3)" --snapshots ./inspections
```

In **Customize app**, enable **Team dictation** and apply. The operating system and browser may ask for microphone permission. A clip goes to a locally running speech service, and the example gateway charges three test cents per accepted clip, up to sixty cents. There is no paid API call. Turning off the service restores the ordinary platform selection.

## Try four flows

1. **Integrate a recorder.** Open **Start dictation**, choose **Record clip** and check **Microphone on**. Stop, transcribe explicitly and save a note. Leaving the page stops capture. The [standalone recorder](../workbench/README.md) shares the controller. [Two optional files](../whisper-web) connect the existing Whisper Web transcript component.
2. **Own one control.** In Office, enable **Waveform icon**, apply and inspect. Undo it. Try **Stop after eight seconds** with the palette or your configured dictation shortcut. Undo it. Try **Speak a note button**, then discard the recording. Each edit leaves provider selection and the original draft intact.
3. **Resolve and undo.** Enable both icons. Check the conflict and choose the notebook under **Control ownership**. Disable only the replacement button. The native button keeps the notebook icon. **Restore OpenWork UI** disables all source features for that app. **App defaults** recovers the shipped composition.
4. **Switch apps.** In Field Sales open **Log a visit** and submit a report. Switch to Office and open **Visit reports**. A seller can see their own submission and cannot approve it. Log another visit without saving. An unrelated microphone edit keeps the form. Switching apps clears that unsaved form. Previously submitted records survive.

## Use an existing React transcript component

[Whisper Web](../whisper-web) is an optional two-file overlay. The verified upstream checkout was at commit `37a4ba8030170c14588ae392a870740802c9b06d`. Use a clean compatible checkout with the upstream dependencies installed. From the OpenWork root, set `checkout` to that directory. The original application keeps its own entry and build. Its standalone recorder and model are independent of the example gateway.

```sh
cp -n examples/modules/whisper-web/openwork.json examples/modules/whisper-web/openwork.tsx "$checkout/"
node "$apps/with-transcript.mjs" "$checkout" ./office-with-transcript.json
node "$source_cli" review ./office-with-transcript.json
```

Review this new digest. Repeat the approved build and local speech start commands using the new deployment path and an unused release directory. Record and save a note. **Export transcript** in Office opens the original component. It exports the most recent note as TXT, JSON or SRT. The adapter provides one time range for the whole note. It sends no audio to the viewer. Both Daybook and Whisper Web declare `@start`, and OpenWork maps them to different scoped routes.

## Verify

```sh
pnpm exec tsc -p examples/modules/composition/tsconfig.json
node --test packages/module-host/test/*.test.mjs examples/modules/composition/test/services.test.mjs
(cd apps/app && bun test tests/composition.test.ts tests/local-dictation-composer.test.tsx)
pnpm evals:e2e module-source --local
pnpm evals:e2e module-source-managed --local
```

The local browser proof defaults to a protocol fixture. To run actual Whisper, set `OPENWORK_TEST_WHISPER_PYTHON` and `OPENWORK_TEST_SPEECH_WAV` together. Use a synthetic WAV saying "Send the project notes tomorrow morning". Set `OPENWORK_COMPOSITION_EVIDENCE` to a new directory for captured JSON. The signed-in proof uses the local Den evaluation environment and requires disposable MySQL and Redis services.

With the optional integration running, set `OPENWORK_TEST_COMPOSITION_URL` to its loopback URL, `OPENWORK_TEST_CHROMIUM` to a Chromium executable and `OPENWORK_TEST_SPEECH_WAV` to a synthetic WAV. Run `node --test examples/modules/composition/test/whisper-web.mjs`. This creates a test note and checks all three downloads.

[Source contract and trust model](../../../docs/features/openwork-modules/SOURCE.md) · [60 cases](../../../docs/features/openwork-modules/EXPERIMENTS.md)
