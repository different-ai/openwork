# Run Office and Field Sales

These examples use the real OpenWork web client, its composer, the local OpenWork server and an independent Node operation host. They run with a temporary workspace. Use sample data. Only install code you have reviewed for the same privileges as the app.

## Start a local release

Run from the repository root with workspace dependencies installed and Node 24.24, pnpm 11.4 and Bun 1.3.10 on the path. The local OpenWork runtime also needs pnpm and the OpenCode binary used by the web development world. Set `OPENWORK_OPENCODE_BIN` if it is installed separately.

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

Open the loopback URL printed in the terminal. The first page load can take a minute while Vite compiles the client. Press Enter there to save the active public UI as JSON. Ctrl+C stops the example. Reports and notes are in memory unless you pass `--database ./demo.sqlite`. The demo credential expires after an hour. Use a fresh browser profile for each run.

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

## Run the signed-in AI Gateway proof

The same [server entry](provider/transcription.ts) calls `gateway.voice@1` under two deployments. Choose exactly one implementation for that dependency.

| Deployment | Identity and accounting |
| --- | --- |
| Local launcher | The [Workbench gateway](../workbench/gateway.mjs) checks a demo member, reserves a fixed amount and settles a test receipt. The signed-out launcher never needs a Den token. |
| Organization | The [AI Gateway binding](den-gateway.mjs) checks the signed-in member with Den and connects to an approved model. OpenWork AI Gateway checks the member's grant, applies their usage policy and meters the call. The Workbench rate and ledger are inactive. |

From the repository root, with the disposable local Den environment available, run the following command. Set the same optional speech variables as for `module-source` to run real local Whisper. A run with neither variable uses a fixed transcript for protocol testing.

```sh
pnpm evals:e2e module-source-gateway --local
```

The [test environment](../../../evals/worlds/module-source-gateway.ts) starts Den, the OpenWork AI Gateway server and an authenticated loopback speech endpoint. It grants a custom audio model to one test member. The [browser scenario](../../../evals/proofs/module-source-gateway.proof.test.ts) uses a synthetic microphone and checks that the native composer keeps the transcript as a draft. It queries the member's provider allowance and reads the actual request records in the disposable database. The upstream supplies test usage of 1,000 input and 8 output units at a sample rate of 10 dollars per million inputs and zero per output. One request uses the member's one-cent allowance. The Gateway rejects the next request before reaching the model. No real provider receives audio and no money changes hands.

Use the operator's service process for a deployment. Supply `scope` and `denVoice` to `startServices` in [services.mjs](services.mjs), together with a matching signed-in release. Each instance here is bound to one member. Never serialize a Den session, Gateway key or upstream secret into an author manifest or a browser bundle.

```js
const services = await startServices({
  directory, digest, actor: userId,
  scope: { denOrigin, organizationId, userId },
  denVoice: { gatewayOrigin, providerId, model: grantedAlias, token: memberSession },
})
```

An administrator chooses the exact Gateway origin, provider and member-visible model alias. The binding verifies the returned route and audio modality on each invocation. It submits an inline WebM clip to a custom audio-input Chat Completions endpoint and expects a single complete text response. This is the JSON transport supported by the example upstream. A provider that needs WAV, multipart uploads or a proprietary speech protocol needs an appropriate adapter. The Gateway marks generic audio passthrough as unaccountable under hard limits. The binding never retries on an unmetered route.

The browser gets only its service catalog and operation results. The returned `services.binding` goes to the private local OpenWork server. UI consent, the local speech policy and the verified release still apply. The deployment must approve audio egress to its endpoint and manage session renewal. The example makes no paid network requests. It refuses to send a second request with the same operation id after dispatch. Check the Gateway log after an ambiguous result.

## Verify

```sh
pnpm exec tsc -p examples/modules/composition/tsconfig.json
node --test packages/module-host/test/*.test.mjs examples/modules/composition/test/*.test.mjs
(cd apps/app && bun test tests/composition.test.ts tests/local-dictation-composer.test.tsx)
pnpm evals:e2e module-source --local
pnpm evals:e2e module-source-managed --local
pnpm evals:e2e module-source-gateway --local
```

The local browser proof defaults to a protocol fixture. To run actual Whisper, set `OPENWORK_TEST_WHISPER_PYTHON` and `OPENWORK_TEST_SPEECH_WAV` together. Use a synthetic WAV saying "Send the project notes tomorrow morning". Set `OPENWORK_COMPOSITION_EVIDENCE` to a new directory for captured JSON. The signed-in proof uses the local Den evaluation environment and requires disposable MySQL and Redis services.

With the local Whisper launcher running, set `OPENWORK_TEST_COMPOSITION_URL` to its loopback URL and `OPENWORK_TEST_CHROMIUM` to a Chromium executable. Run `node --test examples/modules/composition/test/discovery.mjs`. The test holds the initial catalog request, verifies that the app switcher remains available, then releases it. It repeats with a denied catalog to check that UI changes still work without service access.

With the optional transcript integration running, also set `OPENWORK_TEST_SPEECH_WAV` to a synthetic WAV. Run `node --test examples/modules/composition/test/whisper-web.mjs` to create a test note and check all three downloads.

[Source contract and trust model](../../../docs/features/openwork-modules/SOURCE.md) · [60 cases](../../../docs/features/openwork-modules/EXPERIMENTS.md)
