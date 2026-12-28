# Local notes

From this directory, run `node module.ts > openwork.json` with Node 24 and the repository dependencies installed. The typed authoring helper compiles into an editable manifest. The CLI never imports the author's TypeScript.

In a [local development window](../../../docs/features/openwork-modules/README.md#preview-from-an-agent), run `openwork dev . --preview --once`. Or run `openwork dev . --once --json` and ask the agent to pass the `manifest` field to `modules.preview`. Review the proposal. The preview lives in this window. `modules.inspect` reads it back. An edit goes through review again. `modules.discard` removes it.

Try **Add note** beside Send and enter a draft under **Library > Notes workspace**. Press Enter to count the characters. The program receives only the reviewed text and action ID. The worker runs on this device, with no server entry, model or connector. Switch between list and grid under Artifacts.

To share this module with a test organization, review `openwork publish . --dry-run` and use `openwork publish .` with a publisher account.
