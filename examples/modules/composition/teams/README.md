# Office and Field Sales with shared UI

[teams.json](../teams.json) adds two client packages to the original local demo. Both apps run as the same demo seller. [Team tools](team/workspace.ts) changes individual controls. [Field outreach](outreach/visits.tsx) places a visit count under the native chat panels and keeps the extensions and rail slots.

## Launch

Use the [local prerequisites](../README.md#start-a-local-release) and run from the repository root.

```sh
demo=examples/modules/composition
cli=packages/module-host/source/cli.mjs
node "$cli" review "$demo/teams.json"
```

Read the listed files, dependencies and permissions. Trusted clients run in the app's page. Trusted server code runs in the operator process. After reviewing the code, paste the final release digest when prompted.

```sh
printf 'Approved digest > '
read -r digest
dir="$(mktemp -d)"
node "$cli" build "$demo/teams.json" --approve "$digest" --out "$dir/release"
node "$demo/start.mjs" "$dir/release" --approve "$digest" --snapshots "$dir/inspections"
```

Open the printed URL with a fresh browser profile. Press Enter in the terminal to capture the current public tree. Ctrl+C stops the demo and clears its in-memory records. The default launch has no speech backend. [Local Whisper](../README.md#add-real-local-transcription) is optional.

## Try it

1. In **Office 1.5.0**, open **AI providers**. Inspect `settings.providers.row.usage`. The `team/quota` feature adds **Remaining** after native content. Eligible organization connections can show the member's remaining allowance. Local rows leave it empty. In **Customize app**, turn off just **Remaining** to keep the native row intact.
2. In **Customize app**, clear just **Keyboard shortcuts** under **Workspace links**. Check the preview and apply. **AI providers** and **Team library** remain. Re-enable the item. In **Start dictation**, recording a clip temporarily hides that shortcut. Stopping brings it back.
3. Switch to **Field Sales 2.2.0**. Save a sample under **Log a visit**, return to chat and click **Check visits**. The `outreach` source can only read `sales.board@1`. Return to Office and open **Visit reports**. The same report is visible and the seller still cannot approve it.
4. In Field Sales, enter a draft without sending. Two sources offer `composer.submit.label`. The enabled send button keeps its native name until you choose **Field outreach / Update label** under **Control ownership** and apply. Its accessible name becomes **Send update**. Office retains **Send message**. **Automatic** restores conflict handling and **App defaults** resets this app's choices.

## Check

```sh
pnpm exec tsc -p examples/modules/composition/tsconfig.json
node --test examples/modules/composition/teams/teams.test.mjs
```

The tests load the reviewed bundle with the app's React and SDK. They use a simulated DOM, service responses and quota content. The launcher uses the local Sales service.
