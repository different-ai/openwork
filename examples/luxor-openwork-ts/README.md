# Run OpenWork in a Luxor sandbox

This standalone TypeScript example starts a headless OpenWork server in a [Luxor sandbox](https://luxor.ai/docs/sandbox/sdk) with [`@luxorai/sandbox`](https://www.npmjs.com/package/@luxorai/sandbox). It checks the public preview URL, verifies that the workspace requires a token, and creates and reads an OpenCode session and its messages. It sends no model prompts.

## Run the smoke test

Use Node.js 22 or newer and pnpm. Set `LUXOR_API_KEY` in your environment, then run these commands from the repository root.

```bash
cd examples/luxor-openwork-ts
pnpm install --ignore-workspace --frozen-lockfile
pnpm typecheck
pnpm start
```

The install stays local to this directory. Inside a Linux x64 sandbox, the example installs the published `openwork-server` package, Node.js from the root `.nvmrc` pin and OpenCode from the root `constants.json` pin. OpenWork manages the OpenCode v2 engine used for the session checks.

The script prints startup timings and closes the sandbox after success, failure or interruption. A 30-minute lifetime limits resource use if the script stops abruptly. Sandbox usage may incur charges.

## Connect the desktop app

```bash
OPENWORK_LUXOR_KEEP_ALIVE=1 pnpm start
```

Use the printed URL and client token to connect a remote worker. Press Ctrl+C to stop the sandbox. Keep-alive runs have a two-hour lifetime.

**Keep the client token private.** The preview URL is public and `OPENWORK_APPROVAL_MODE=auto` lets the token holder run commands in the sandbox. Run keep-alive mode only in a private terminal. Workspace storage and tailnet defaults are disabled.

## Optional settings

- `OPENWORK_SERVER_VERSION` selects the npm version of `openwork-server` (default `latest`).
- `OPENCODE_VERSION` overrides the managed OpenCode v1 binary version, for example `v1.18.33`.
- `OPENWORK_PORT` sets the guest server port (default `8787`).
- `OPENWORK_TOKEN` and `OPENWORK_HOST_TOKEN` override the randomly generated client and admin tokens.
- `LUXOR_PREVIEW_SLUG` sets a stable preview URL slug.
- `OPENWORK_LUXOR_FORWARD_PROVIDER_KEYS=1` passes any configured `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` and `OPENROUTER_API_KEY` to the server. Enable this only if you trust everyone with access to the sandbox to use those keys.
