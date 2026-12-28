# Workbench

Run a set of independent OpenWork examples with a local service, authenticated HTTP clients and durable sample data. Each example owns its domain model. The shell knows about approved launch destinations. The [operation host](../../../packages/module-host/README.md) knows about identities, operations, bindings, revisions and grants.

## Start locally

Use Node 24.24, the workspace dependencies and FFmpeg with the H.264 encoder. Run this from the repository root.

```sh
node examples/modules/workbench/start.mjs
```

Use `--blender` to enable the two design tools with Blender 5. Set `OPENWORK_BLENDER` to the Blender executable if it is outside the default installation. Rendering uses separate background processes with two threads each. The examples use local test credits.

Open the **owner** link printed in the terminal. Use separate tabs for the other links. The browser removes the fragment from the address and keeps the key in that tab. The links are private bearer credentials for a sample installation, valid for eight hours. A noninteractive run omits them unless `--show-keys` is set. Keep those links and any access keys out of logs or screenshots.

The default service binds to `127.0.0.1:45837`. Use `--port 0` for a free port. `--data ./private-directory` changes the data directory. By default the directory is `examples/modules/workbench/.data`. Stop with Control-C. Restart with the same directory to keep committed edits. Use a fresh directory for a clean run. Consider everything in the directory private. Use test data only.

## Try the workflows

| Account and view | What to do | What to look for |
| --- | --- | --- |
| Lobby and editor | Open the lobby link in a tablet-sized window. Open **Arrivals** in the editor tab. Tap **Ask** and draw an optional mark. | The staff list updates. Only authorized staff can open the drawing. The tablet has no settings grant. Visit `/apps` to sign out on that device. This is a local check-in demonstration. |
| Owner and reviewer | In **Inbox**, request review. In **Decisions**, approve the displayed destination and amount. Return to Inbox and post to the local ledger. | One run resumes. A changed request needs a new approval. Nothing is sent to a payment system. |
| Editor and owner | Move a card on **Project board**. Keep **Progress** visible in the other tab. | The counter and revision follow the edit. |
| Owner | In **Visit planner**, draw a region, pin the first stop and select another route. In **Invoice breakdown**, compare two identical charges and exclude one. | A pinned stop cannot silently move. The comparison leaves the source document intact. The downloaded report uses a local read-only accounting projection. |
| Owner | In **Home**, switch a light, set a one-time routine and choose **Start here**. Reopen `/`, then use the OpenWork link for `/apps`. | Each change reads back the controller state. Use **Customize** to export the layout or restore defaults. |
| Owner | In **Company memory**, search for “delivery” and open the citation. | An approved excerpt and a source revision are returned. Forgetting a source invalidates derived records. |
| Owner and reviewer | Use **Transcript** with two players. Open **Presenter**, pair a separate audience screen and click a cue. Open **Recording review** as the reviewer. | Only the targeted player seeks. The audience screen has playback permissions only. The review queue survives a restart. |
| Owner | In **Computer pool**, choose a revision, reserve a device, open its preview, pause, resume, restart and release. | Resume preserves visits. Restart changes the worker. Release resets the slot. Device profiles are simulated. Each manifest preview runs in a real worker. |
| Owner and reviewer | Start with `--blender`. Compare treatments in **Scene lighting**, then render a measured version in **Vessel workshop**. Reopen it as reviewer. | A changed selection invalidates the original preview. The workshop stores PNGs by revision. |
| Owner | In **Daybook**, record a short test clip or arm F8 while editing a note. Press Escape to stop. Save a note and reopen it after a restart. | Only the saved note persists. A local double clap can mark a moment. Recording requires browser microphone permission. |
| Owner | Open **Two-track recorder**, record two takes, change levels, try a pitch shift or vocoder, undo, and export WAV or a local `.forma` project. | Playback and export stay on the device. Use headphones when monitoring. The recorder uses mono 48 kHz samples and stops at one minute. The viewer can open its standard 16-bit mono WAV exports up to one minute. |
| Owner and helper | Start with `--mix-agent`. Allow agent editing and save settings. Use the temporary helper key with the terminal below. Record another take before saving. | A conflict offers review or a new project. Local recordings remain intact. A local file imports as a fresh project. |

The public launcher is a separate app. Its startup preferences affect this client. OpenWork and its native composer remain available. Use [the Library setup](../../../docs/features/openwork-modules/EXTENDING.md) for the reviewed link from the product.

## Call from another client

To watch the seeded run, use a private terminal and paste only the key from the owner link after `#key=`. The commands below use Bash. Set the origin to the port the service printed.

```sh
export OPENWORK_MODULE_ORIGIN=http://127.0.0.1:45837
read -rs OPENWORK_MODULE_CREDENTIAL
export OPENWORK_MODULE_CREDENTIAL
node packages/module-host/cli.mjs actions
printf '%s' '{"key":"delivery","cursor":0}' | node packages/module-host/cli.mjs watch sessions.observe@1
```

Stop the watcher with Control-C. Resume with the last returned cursor. For a shared mix, repeat the hidden prompt with the separate 15-minute FORMA agent key. Read the current settings before editing. Replace the example ID and revision with the values from the recorder.

```sh
printf '%s' '{"key":"mix-id"}' | node packages/module-host/cli.mjs call forma.open@1
printf '%s' '{"key":"mix-id","revision":1,"name":"A","level":42,"semitones":3,"vocoder":true}' | node packages/module-host/cli.mjs call forma.adjust@1 edit-one
unset OPENWORK_MODULE_CREDENTIAL
```

Each new logical edit needs its own request ID. Keep the same ID and inputs to retry a lost response. The helper grant allows only reading and adjusting the mix of its member when the member opts in.

To enable optional, local Daybook transcription, set `OPENWORK_DAYBOOK_SPEECH` to a JSON object containing `port` and `token` for the [local transcriber](../local-speech/README.md). Audio stays in the browser until the person explicitly requests transcription. The Daybook service accepts only a short WebM clip and sends it to that loopback provider.

## Develop another implementation

1. Define a versioned operation using [contracts.mjs](contracts.mjs) or the host API. Declare a closed input and an authorization rule. Use a stable resource key and an expected revision.
2. Register the package and its required actions in [catalog.mjs](catalog.mjs). The operator wires services in [start.mjs](start.mjs). Keep API tokens, routing and availability there. A second service can instead operate independently using the same portable client.
3. Build a view using the public client. Give its static shell a path and allow only the operations the user needs. For a new standalone product, the operator can declare its own Library destination without touching this example launcher.
4. Verify denial, duplicate delivery, restarts and uninstallation. The [slide test](test/slides.test.mjs) pins the original player contract and adapter. The review and slide packages depend only on its public operations.

Run tests from the repo root. Install the optional browser test client in this example if it is missing. Point `OPENWORK_TEST_CHROMIUM` at a local Chromium executable on other platforms. The full suite requires Blender and FFmpeg. Browser tests use synthetic microphone input, disposable data directories and loopback services.

```sh
npm install --prefix examples/modules/workbench --ignore-scripts --no-package-lock
node --test --test-concurrency=2 examples/modules/workbench/test/*.test.mjs
```

Set `OPENWORK_EVIDENCE_DIR` to an empty directory to capture browser evidence. The examples exercise local provider contracts. They do not provision physical computers, send messages, enroll real devices, use public models or charge a payment method. The support runs are owned by this example. Native OpenCode sessions are separate.
