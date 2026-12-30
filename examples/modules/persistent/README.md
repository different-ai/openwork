# Persistent reasoning on the native Effort picker

**Alpha.** This example is a behavior-only extension for GPT-6.3 Astra on an explicitly approved OpenAI Responses route. It needs the matching OpenWork host and a signed-in member. The `openworkModules` feature defaults to off. Ordinary chat remains available without this release.

## Inspect it locally

Run these commands from a prepared repository checkout. They work without a login or provider request.

```sh
cli=packages/cli/bin/openwork.mjs
out="$(mktemp -d)"
node "$cli" extensions build examples/modules/persistent --out "$out/release.json"
node "$cli" extensions review "$out/release.json" --json
cat "$out/release.json"
```

The release contains the typed [variant](behavior.ts) and no executable client, service, agent tools or credentials. Read the [operator setup](../../../packages/docs/extensions/persistent.mdx) before doing a pilot. An administrator assigns the reviewed digest to the tester. An operator independently approves the exact route. The member must already be allowed to use the model.

## Try it with a test organization

Use a recent administrator sign-in. Check the preview before the final install command. Use the same shell as the build.

```sh
node "$cli" auth whoami
node "$cli" org list
printf 'Test organization ID > '
read -r org
node "$cli" members list --org "$org"
printf 'Test membership ID > '
read -r tester
printf 'Reviewed release digest > '
read -r approved
node "$cli" extensions install "$out/release.json" --org "$org" --approve "$approved" --members "$tester" --dry-run
node "$cli" extensions install "$out/release.json" --org "$org" --approve "$approved" --members "$tester"
```

1. Refresh Web or reopen Desktop as the assigned member. Choose an eligible GPT-6.3 Astra model, open **Effort** and select **Persistent**.
2. Inspect the cost warning and deadline. Switching models or choosing a standard effort clears the selection. Sending a message to a real provider can incur charges. The checks below use local fixtures.
3. Confirm an excluded member or a route without operator approval has only standard controls. **Stop** cancels the current task, including a host wait.
4. Pause assignment or remove the release. Open clients recheck the grant. New sessions use the normal controls.

```sh
node "$cli" extensions audience astra-persistent --org "$org" --none
node "$cli" extensions remove astra-persistent --org "$org" --approve "$approved"
```

## Exercise the protocol without a provider key

From the repository root with workspace dependencies built, run the compiler, engine, Gateway and runner suites.

```sh
(cd packages/cli && node --test test/extension-variants.test.ts)
(cd apps/app && bun test --isolate tests/model-picker-composition.test.tsx tests/opencode-v2-external-engine.test.ts tests/composer-submit.test.ts)
(cd apps/server && OPENCODE_DB=:memory: node --conditions=development --import tsx --test --test-concurrency=1 test/persistent*.test.ts ../../packages/agent-rules/src/plugins/persistent.test.ts)
(cd ee/packages/den-db && node --conditions=development --import tsx --test test/persistent-*.test.ts)
(cd ee/apps/gateway && node --conditions=development --import tsx --test test/persistent-responses.test.ts)
(cd ee/packages/gateway-upstreams && node --conditions=development --import tsx --test test/persistent-responses.test.ts)
(cd ee/apps/headless-runner/cloud-chats && node --conditions=development --import tsx --test persistent*.test.mjs)
```

Set `OPENWORK_TEST_OPENCODE2` to the absolute path of the packaged OpenCode 2.4.6 executable to include the native tests. Set `WORKERD_BIN` to the local workerd executable and `NODE_PATH` to the local Cloud SDK's `node_modules` directory to include the worker tests. Check the skip counts. The native and worker tests start loopback servers and return synthetic Responses events.

The host carries the original deadline, encrypted reasoning, timing items and tool outputs within the same turn. A host wait uses a timer. A queued follow-up is a separate message. This HTTP implementation has no WebSocket mid-turn steering, automatic deadline renewal or recovery after process death.
