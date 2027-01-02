# Shared notes

This is a shared workspace extension. The installed page reads saved records and lets the notebook owner manage access. It needs no model, credential, service or backend.

## Try it locally

With Node 24.24 or newer in the 24.x line, run `npm test` to check the saved note format. This requires no install. The fixture contains a current note and an older record. Keep the compatibility notice until you can read both formats.

For a browser preview, run `npm install`, `npm run typecheck` and `npm run dev`. Open the displayed loopback URL. Select **Preview a lost connection** to see that an unsaved note stays on the page. Saving here changes only the preview's memory. Reload to reset. This is a UI example. It cannot verify your organization's access settings.

## Make it yours

Edit `notes.ts` and its test together. Read new fields defensively. Render the accepted records in `editor.tsx`. The local fixture and installed client use that same editor, so it takes its data, actions and `Button` as props and imports only types from OpenWork. `client.tsx` connects it to the workspace and sharing controls. Keep shared styles in `style.ts` and use theme colors such as `var(--border)`. The host counts rows that fail your record guard without erasing them.

`openwork extensions init` names the project after its folder. Check the ID and name in `openwork.json` before installing. Keep that ID stable across versions, because saved records belong to it. Keep the draft in `Notebook` so an unsaved note stays on the page while the connection is down. Review `workspace.read`, `workspace.write` and `workspace.share`. Remove the sharing permission and control if your extension has no owner-managed sharing.

## Build one reviewable file

```sh
openwork extensions build . --out release.json
openwork extensions review release.json
```

Both commands work offline. Compare the two digests. Keep the release file for review and choose a fresh filename when rebuilding. The build uses the installed client entry, never the sample records or local preview. The compiler accepts local files, the host's React and UI imports and explicitly granted OpenWork capabilities. It does not run project scripts.

`openwork.d.ts` contains the types for `@openwork/ui/modules`, `openwork:workspace` and the rest of the SDK, supplied by the CLI that created the project. Compare them with `openwork extensions sdk --out next.d.ts` when upgrading. Rerun the tests, review the new artifact and only then decide whether to install it.
