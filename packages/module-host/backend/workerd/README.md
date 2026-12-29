# Local workerd service binding

This unmerged fixture runs two workers under the native `workerd test` command. The caller bundles the real [adapter](../transports.mjs) and [contract validator](../contract.mjs). The echo worker receives requests through a service binding. The test has no listening socket and its network allowlist is empty.

From the repository root with Node 24.24 and workspace dependencies installed, run

```sh
node packages/module-host/backend/cli.mjs review packages/module-host/backend/workerd/echo.json
node --test packages/module-host/backend/workerd/service-binding.test.mjs
```

The runner finds workerd in the pnpm installation and invokes it in a temporary directory. If the binary is absent, it reports a skip. To require a specific build, set `WORKERD_BIN` to its executable path. The local proof used workerd 2026-09-26. Run `node --test packages/module-host/backend/test/transports.test.mjs` for the shared failure cases and a real loopback HTTP exchange on a temporary port.

[config.capnp](config.capnp) injects the sample descriptor, a synthetic bearer token and the approved descriptor digest. Review any changes before updating the digest. In [caller.mjs](caller.mjs), the binding looks like this.

```js
const backend = workerdBackend({ service: env.BACKEND, token: env.TOKEN })
const review = await describeBackend(backend)
if (review.digest !== env.APPROVED_DIGEST) throw new Error("Unreviewed descriptor")
```

The caller checks the digest, validates the echo input and output, and tests rejection of a wrong token and a different organization. The service receives `GET /v1/describe` and `POST /v1/invoke` at a fixed `https://backend.invalid` URL through `env.BACKEND.fetch(request)`. The binding selects the destination without a DNS lookup. A replacement service in any language must implement the [same protocol](../CONTRACT.md). Supply its credentials through operator bindings.

The fixture uses one synthetic agent and a fixed scope. It does not run the SQLite host, provision accounts, issue grants, deploy a managed worker or demonstrate production isolation. The host still owns approval and authorization. Keep the caller's Node compatibility flag for its protocol dependencies. The echo worker runs without it.
