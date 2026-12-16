# Hosted Web parity proof

Run from `apps/server` with the [local Cloud prerequisites](../../../../docs/features/cloud-chats/README.md#run-locally-on-apple-silicon). Build `@openwork/mcp-apps` first if its `dist/connection-action.js` is missing. Leave local model overrides unset.

```sh
export HOSTED_WEB_OUT=/absolute/path/to/private/proof-directory
node --conditions=development --import tsx ../../ee/apps/headless-runner/cloud-chats/bench-hosted-web.mjs
```

`HOSTED_WEB_OUT` must be an owned directory with mode `0700`; the runner creates it if absent. Use a new output directory for each run. Set `CHROME_BIN` only to override the local Chrome executable. `HOSTED_WEB_OFFICE=1` enables the local Office fixture; omit it to skip the PowerPoint step. Use the local Node environment wrapper if your checkout requires it to locate the SDK and MySQL.

The runner starts disposable stacks for the flag-on and flag-off organizations. Chrome signs in with the disposable fixture account and lands directly on `/session`. The first-send step creates a chat through the ordinary composer. The edit/branch and feature steps use separately seeded existing chats on the normal route so a failed earlier turn does not block them. The feature steps use the shared deterministic model prompts; connector writes use a loopback fixture, never a connected third-party account. The runner captures screenshots, prints one `HOSTED_WEB_RESULT`, and exits nonzero on failure. A feature that is absent does not count as passed.

## Flag-off comparator

The expectation is source-derived, not a second build: `git show origin/dev:<path>` at `f309711006abab9c77022976c271af87192d9b71`. `apps/app/src/react-app/shell/cloud-workspace-overlay.tsx` calls `getCloudInstance`; `apps/app/src/app/lib/den.ts` maps it to `/v1/cloud/instance`. `use-engine-routing.ts` polls the resolved runtime and `apps/app/src/react-app/kernel/server-provider.tsx` checks health. `apps/app/src/app/lib/openwork-server.ts` maps those to `/experimental/engine-v2-preview/status` and `/health`. `cloud-workspace-status.ts` specifies the visible takeover. The standalone local Web fixture does not run `ee/apps/den-gateway`: the gateway's server-to-server `/v1/cloud/gateway/resolve` call is not a browser requirement in the flag-off test. The network observer counts an attempted browser call to it if one occurs.

## Desktop layout, flag off

Use a disposable world from this checkout, not an installed or shared Desktop profile. Run the following from the checkout root, substituting the printed loopback addresses:

```sh
pnpm world up dev-app-web --detach -- --browser
(cd apps/server && node --experimental-transform-types ../../ee/apps/headless-runner/cloud-chats/bench-hosted-desktop.mjs "$WEB_URL" "$CDP_URL")
pnpm world down dev-app-web
```

The Desktop-layout check uses a loopback model to put a link to a local fixture file into a real session. It verifies the exact HTML sent to the preview and the rendered heading, not only the presence of a file tab. No packaged Electron window is involved.
