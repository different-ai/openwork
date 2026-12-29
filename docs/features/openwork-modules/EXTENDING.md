# Extend the composer or launch an independent app

**ALPHA · Experimental.** [OpenWork extensions](README.md) are off by default. [Developer quickstart](../../../packages/docs/extensions/overview.mdx)

Use a reviewed [module manifest](README.md) to change an existing OpenWork surface. A separate service can implement operations for its own clients, with no native component required. The [Workbench](../../../examples/modules/workbench/README.md) shows both paths together. Module contributions in the product use the existing `openworkModules` flag.

## Own one React child

Use [reviewed source](SOURCE.md) to copy the real microphone TSX file, keep the upstream composer, or change one property from a typed feature. The [example](../../../examples/modules/composition/README.md) also installs an independent server provider. Only trusted code belongs in this deployment path.

## Change one declarative unit

The [microphone example](../../../examples/modules/one-button/openwork.json) reuses `dictation.toggle`. The composer decides whether the draft is empty, owns recording and submits the current message. The control, command palette and user-configured shortcut use the same action.

```sh
openwork modules fork composer.button.voice ./my-mic
openwork modules diff ./my-mic --json
openwork dev ./my-mic --preview --once
```

Choose a new directory. Edit `openwork.json`. Keep `upstream.json` as the base. The comparison after an upgrade reports changed fields, preserves local overrides and proposes an updated description. Review the proposed fields and permissions before previewing. The command does not rewrite the files. This exports the supported declarative unit and dependency names. This command leaves React source and editor internals host-owned. Use the source CLI's `eject` for the React child.

| Supported change | Required permission | Boundary |
| --- | --- | --- |
| `modifications["composer.button.voice"]` | `composer.style`, plus `composer.replace` for `when: "empty"` | Use `appearance` of `icon` or `label`. Set `when` to `always` or `empty`. |
| `modifications["composer.button.plus"]` | `composer.replace` | Use `hidden` or `files`. The native picker and existing attachment policy still apply. |
| `surfaces.composer.view` | `composer.replace` | The [Field notes example](../../../examples/modules/field-notes/openwork.json) declares a row or stack with `composer.draft`, `dictation.toggle` and `composer.send`. Unsupported states fall back to native controls. |
| `surfaces.composer.rewrite` | `composer.rewrite` | Point to a confined local text action. The person previews one plain-text range and accepts it only while the exact editor revision is current. |
| `speech` | `speech.local`, plus `speech.correct` for correction | A reviewed provider uses a host-configured binding. The author cannot choose a URL or supply credentials. |
| `surfaces.library.views` | `library.add` and `library.launch` | Reference operator-approved names. The person reviews the destination before a separate app opens. |

Run `modules.inspect` with `includeSchema` to discover current sources, layers, targets and the accepted schema. Propose `modules.preview` with a complete client manifest. Editing an installed client contribution also requires its current `installedRevision`. A proposal shows a diff and waits for the person. Invalid edits leave the current layer in place. The newest accepted local contribution takes precedence over earlier contributions on the same target. Install a service and a view under different IDs to remove either one independently.

Use `modules.undo` with `moduleId` to review the previous local version. `modules.discard` removes one layer with `moduleId` or all layers without it. Switching workspace, reloading, or a registry revision change retires temporary layers. None of these actions publishes to an organization.

## Bind a service

The operator sets these environment variables on the relevant services. Keep their values out of module source, the renderer and version control.

- `OPENWORK_MODULE_VIEWS` on the local server is a JSON list of `{binding, url}`. Use a canonical HTTPS address or a numeric IPv4 loopback address with an unprivileged port. Credentials, query strings, fragments and duplicate names are rejected. Workbench prints the exact setting for its listening port. Preview `examples/modules/workbench`, open Library, then choose the tool. Sign in separately in that tab. The launcher receives no OpenWork session, workspace ID or access token.
- `OPENWORK_LOCAL_TRANSCRIBERS` contains `{name, port, token}` entries. Follow the [local provider instructions](../../../examples/modules/local-speech/README.md). Managed sessions require the organization flag and an active local-model policy. There is no automatic remote audio fallback.
- `OPENWORK_TRANSCRIPT_CORRECTORS` is a list of `{name, origin, token, scope}`. Give the service only `gateway.correct@1`. Local signed-out development uses `scope: "local"`. A managed binding pins `{denOrigin, organizationId, userId}`. The server verifies the current member before a correction. The input contains text only. An unavailable correction retains the local transcript.
- `OPENWORK_REQUIRED_ATTACHMENT_RULES` is a JSON list of `{denOrigin, organizationId, decision}` with `decision` of `allow` or `deny`. Set it consistently on the managed local server and Den API. Omission leaves the existing behavior in place. Once configured, missing, invalid or ambiguous organization decisions fail closed. The local server verifies permitted organization membership. Enforcement covers the checked upload and structured message paths. Shell access, independent applications, unrelated browser uploads and arbitrary pasted data are outside this control.

The independent [operation host](../../../packages/module-host/README.md) separates registration from use. A browser or terminal can discover versioned schemas and invoke only actions its grant permits. A trusted service supplies bindings and owns mandatory checks. This example runs trusted operator code locally. Use the existing confined local actions or Den sandbox for untrusted programs. Installing a JSON file never loads arbitrary Node code into OpenWork.

## Verify and restore

Use a disposable installation. Exercise `local-module-preview`, `module-composition`, `module-selection` and `module-views` with `pnpm evals:e2e <proof> --local`. The managed proofs `openwork-modules` and `module-studio` need the Den test stack. The [acceptance map](EXPERIMENTS.md) links each case to the relevant tests.

Remove a temporary layer or uninstall a reviewed module to restore the standard controls. The product flag withdraws optional contributions. A required attachment restriction is enforced at the effect boundary and remains active when UI contributions disappear. Stop an independent service and revoke its grants separately.

The browser's **Take private control** command pauses capture and input for a conversation. Use **Return control to agent** on the visible tab or the trusted cloud control to return it. A new turn or reconnect cannot perform that handback. The application still owns the browser and the person controls when private entry ends.

Review the native surfaces against [DESIGN.md](../../../DESIGN.md). S6 covers one action per gesture, P5 reuse of product controls, P9 disclosure, P10 visible proof and P11 continuity. Check C6 for actionable failures.
