# Run Office, Field Sales, Atelier and Planner

These examples use the real OpenWork web client, its composer, the local OpenWork server and an independent Node operation host. They run with a temporary workspace. Use sample data. Only install code you have reviewed for the same privileges as the app.

Choose a deployment before review. Use the same file for the review and build commands.

| File in this directory | Example |
| --- | --- |
| [deployment.json](deployment.json) | Office and Field Sales, with the independent recorder and a separate dictation service. |
| [functions.json](functions.json) | [Typed handoff](../../../docs/features/openwork-modules/FUNCTIONS.md) with versioned storage, blobs and a local model fixture. Add `--demo-model` when starting this release. |
| [teams.json](teams.json) | [Team changes](teams/README.md) with a conflict, quota, links, scoped sales service and another session layout. |
| [atelier.json](atelier.json) | [Atelier](atelier/workspace.tsx) replaces the workspace layout. It keeps the native navigation, supports an independent divider and changes a Library label. It also installs [Quiet](quiet/tools.ts), which can hide successful text reads and rename the safe view retry. Neither client requests service permissions. |
| [board.json](board.json) | [Planner](board/board.tsx) replaces the Library view with an editable or read-only project board. |
| [dashboard-demo.json](dashboard-demo.json) | A separate reviewed [Den dashboard build](../../../docs/features/openwork-modules/SOURCE.md#the-signed-in-dashboard) for a synthetic organization. Skip the local launcher for this file. |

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

## Try the Planner board

Repeat review and build with `"$apps/board.json"` in both commands. Use the new release directory and digest. Start with an in-memory sample board.

```sh
node "$apps/start.mjs" "$release" --approve "$digest" --demo-board edit --snapshots ./inspections
```

Open **Library**. Move a card, choose **Show Library** and switch back. The same board appears with the committed move. In **Customize app**, disable the board to return to the native view. Launch with `--demo-board read` to try the same UI without write access. Omit `--database` for either sample so the records and receipts reset together.

The [operator](services.mjs) can instead supply a [Linear binding](adapters/linear.mjs) for a local release. Keep the API key in the service process. Choose a single team and a list of permitted workflow state IDs. All IDs in this example come from the operator, including the mapping to column names.

```js
import { linearBoard } from "./adapters/linear.mjs"
import { startServices } from "./services.mjs"

const board = linearBoard({
  apiKey, teamId, writable: false,
  columns: [{ id: readyId, name: "Ready" }, { id: startedId, name: "In progress" }],
})
const services = await startServices({ directory, digest, board })
```

This adapter requests the first 50 issues and shows only the selected states. It uses the [Linear GraphQL API](https://linear.app/developers/graphql) and [issue update schema](https://raw.githubusercontent.com/linear/linear/master/packages/sdk/src/schema.graphql). [Tests](test/board.test.mjs) inject responses without a live account. The operator must enable writes separately. The broker checks the actor, grant, card revision and target before a move. One move reserves that card revision. After an uncertain reply the client reads again. If the upstream revision has not changed, the reservation blocks another attempt until reconciliation. Another Linear client can still change an issue between the read and update.

## Try four flows

1. **Integrate a recorder.** Open **Start dictation**, choose **Record clip** and check **Microphone on**. Stop, transcribe explicitly and save a note. Leaving the page stops capture. The [standalone recorder](../workbench/README.md) shares the controller. [Two optional files](../whisper-web) connect the existing Whisper Web transcript component.
2. **Own one control.** In Office, enable **Waveform icon**, apply and inspect. Undo it. Try **Stop after eight seconds** with the palette or your configured dictation shortcut. Undo it. Try **Speak a note button**, then discard the recording. Each edit leaves provider selection and the original draft intact.
3. **Resolve and undo.** Enable both icons. Check the conflict and choose the notebook under **Control ownership**. Disable only the replacement button. The native button keeps the notebook icon. **Restore OpenWork UI** disables all source features for that app. **App defaults** recovers the shipped composition.
4. **Switch apps.** In Field Sales open **Log a visit** and submit a report. Switch to Office and open **Visit reports**. A seller can see their own submission and cannot approve it. Log another visit without saving. An unrelated microphone edit keeps the form. Switching apps clears that unsaved form. Previously submitted records survive.

### Recover a visit after a lost response

**Refresh visits** checks a pending save or approval without submitting it. **Retry save** and **Retry approval** check the receipt first. If the service cannot verify the receipt, the form keeps the original values and waits. If the receipt is absent and the original visit is still eligible, retry sends the same request again.

The [Sales client](sales/requests.ts) creates one random ID per action and passes it as the fourth argument to `call(operation, input, signal, requestId)`. Use the same ID and input for the matching `sales.board@1` receipt check. The broker scopes the ID to the verified caller, source and service. The [Sales service](sales/service.mjs) records the operation and input fingerprint in the same transaction as the visit. A changed input under an existing ID conflicts. A new ID represents a separate visit, even with identical details.

The page keeps pending input only in memory. Leaving the page or reloading clears it. Check the board before starting another submission. Use `--database` to keep committed visits and receipts across service restarts. These guarantees apply to the Sales operations. Other services need their own reconciliation policy.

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
(cd apps/app && bun test tests/composition.test.ts tests/local-dictation-composer.test.tsx tests/module-visit-retry.test.tsx)
(cd apps/server && node --conditions=development --import tsx --test test/module-service-retry.test.ts)
pnpm evals:e2e module-source --local
pnpm evals:e2e module-board --local
pnpm evals:e2e module-source-managed --local
pnpm evals:e2e module-source-gateway --local
```

Run `pnpm evals:e2e module-teams --local` for the team deployment, `pnpm evals:e2e module-windows --local` for simultaneous windows or `pnpm evals:e2e module-atelier --local` for the workspace. The Atelier proof adds a deliberately broken package from the test folder. The user example leaves it out.

The local browser proof defaults to a protocol fixture. To run actual Whisper, set `OPENWORK_TEST_WHISPER_PYTHON` and `OPENWORK_TEST_SPEECH_WAV` together. Use a synthetic WAV saying "Send the project notes tomorrow morning". Set `OPENWORK_COMPOSITION_EVIDENCE` to a new directory for captured JSON. The signed-in proof uses the local Den evaluation environment and requires disposable MySQL and Redis services.

With the local Whisper launcher running, set `OPENWORK_TEST_COMPOSITION_URL` to its loopback URL and `OPENWORK_TEST_CHROMIUM` to a Chromium executable. Run `node --test examples/modules/composition/test/discovery.mjs`. The test holds the initial catalog request, verifies that the app switcher remains available, then releases it. It repeats with a denied catalog to check that UI changes still work without service access.

With the optional transcript integration running, also set `OPENWORK_TEST_SPEECH_WAV` to a synthetic WAV. Run `node --test examples/modules/composition/test/whisper-web.mjs` to create a test note and check all three downloads.

[Source contract and trust model](../../../docs/features/openwork-modules/SOURCE.md) · [60 cases](../../../docs/features/openwork-modules/EXPERIMENTS.md)
