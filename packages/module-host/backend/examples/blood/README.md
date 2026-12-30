# A meeting notebook in Blood on workerd

Run this example to save a meeting, change a detail and read the edit through OpenWork's MCP bridge. A synthetic member can use all nine operations. Their delegated agent can search titles and read the latest notes and summary. The raw transcript stays out of those two responses.

## Run the example

Use the repository's Node and pnpm versions with the workspace dependencies installed. Install [Blood](https://github.com/anomalyco/blood) and put `blood`, `clang` and `wasm-ld` on your PATH. The example was tested using Blood 0.0.26, LLVM and LLD 20. You can also set absolute paths in `BLOOD_BIN`, `BLOOD_CC`, `BLOOD_WASM_LD` and `WORKERD_BIN`. The default workerd executable comes from `ee/apps/headless-runner`.

From the repository root, run

```sh
pnpm --dir packages/module-host test:backend:blood
```

The command checks, tests and compiles the [Blood package](guest/lib.blood). It writes a local bundle and a [protocol v1](../../CONTRACT.md) descriptor under `dist/`. Tests start disposable workers and loopback services using random credentials. The harness removes the database and test credentials on exit. The generated bundle contains no credentials.

Review the published functions and the separate [test policy](test-policy.json) locally after the build.

```sh
cd packages/module-host/backend/examples/blood
node ../../cli.mjs review dist/descriptor.json
node ../../cli.mjs plan dist/descriptor.json test-policy.json
```

The default model fixture records two prompts and returns deterministic text. To exercise a local Ollama server with `qwen3:4b` already installed, run the following in the same directory. The test sends synthetic text to loopback only and checks the summary color and attendee name.

```sh
OLLAMA_PORT=11434 node http.mjs --ollama
```

## Where to look

| File | What it proves |
| --- | --- |
| [service.mjs](service.mjs) and [caller.mjs](caller.mjs) | A private workerd service binding can discover the backend, save and read an edit, and reject an agent write. |
| [broker.mjs](broker.mjs) | A generated TypeScript client saves a note. The MCP client sees two tools, reads new revisions and loses access on revocation. |
| [http.mjs](http.mjs) | The same worker accepts authenticated loopback HTTP. SQLite data and retry receipts survive a worker restart. Other members, installations and organizations cannot see the record. |
| [schema.mjs](schema.mjs) | The build emits closed JSON schemas. The main backend test suite reviews the delegated permissions even without a Blood compiler. |

## Runtime boundary

[Blood](guest/lib.blood) validates meeting data, formats Markdown, finds titles, paginates note text, extracts tasks and builds model prompts. It has no Wasm imports. For storage and generation, it returns a command to the [adapter](worker.mjs). The adapter validates the request and result, selects a SQLite Durable Object per organization, installation and member, and controls access to the test model relay. A save writes the record, Markdown and retry receipt in one transaction.

This is a local experiment. The test harness approves its own synthetic policy. A deployed operator must authenticate users, review and pin the release independently, manage credentials and enforce resource limits. Only saves have durable retry receipts. Pages have a 50-record cap and can exceed the 1 MiB response limit. The example excludes live accounts, organization sharing, hosted Gateway billing and managed deployment.
