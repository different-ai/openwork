# @openwork/agent-rules

The rules an OpenWork agent follows, written once and loaded by both the
Desktop server (`apps/server`) and the Cloud chat engine
(`ee/apps/headless-runner/cloud-chats`): model setup, instructions, engine
plugins and approvals.

Desktop and Cloud run the same OpenCode engine and get OpenWork tools from the
same server. This package is where the rules around the engine live so they
are not written twice.

## What belongs here

- A rule that decides what the agent is told, which tools it sees, how a model
  is configured, or when it must ask first.
- Nothing that needs a computer. No file system, processes, sockets, local
  database, Electron or `undici`. `src/portable.test.ts` fails otherwise.
- No import that climbs out of the package (`../../`). Depend on
  `@openwork/types` and `zod` only.

Computer work stays in `apps/server`. Workerd plumbing stays in the Cloud
engine. Accounts, permissions and tools stay in Den.

## Layout

```text
src/models/         model and provider rules
src/instructions/   prompt and context text
src/plugins/        engine plugins shared by both sides
src/approvals/      what runs, what asks, what is refused
src/host.ts         what a rule may ask of the place it runs
src/plugin-parity.ts  every Desktop plugin, classified
```

Import a module by path: `@openwork/agent-rules/models/compatibility`.

## Shape of a shared plugin

OpenCode loads Desktop plugins from files and Cloud plugins from objects, so a
shared plugin is a function over a structural context, with no SDK import:

```ts
export type ExampleContext = { readonly session: { hook(name: "context", run: (event: Event) => void): Promise<{ dispose(): Promise<void> }> } }
export async function registerExample(context: ExampleContext, options?: Options): Promise<() => Promise<void>>
export default { id: "openwork.example", setup: (context: ExampleContext) => registerExample(context) }
```

- Declare only the parts of the context the rule uses.
- Desktop keeps its file at `apps/server/src/opencode-plugins/<name>.ts`,
  reduced to a re-export, because packaged builds load plugins by that path.
- Cloud wraps it in `ee/apps/headless-runner/cloud-chats/plugins/<name>.mjs`
  with `Plugin.define` and is added to the host in `durable-chat.mjs`.

## Rules for changing this package

1. A move changes no behaviour. Prove Desktop's output is identical before and
   after with the existing tests or a snapshot.
2. When Cloud adopts a shared rule, delete the Cloud copy in the same change.
3. Den deploys before the chat fleet is rolled. Every Den response must be
   accepted by the engine version already running: add fields only where the
   running engine ignores unknown ones, and keep a route until no running
   engine calls it.
4. `opencode-openwork` (`packages/opencode-plugin`) is published to npm and
   cannot depend on this private package. A rule it also needs is kept there
   as a copy with a test that feeds both the same cases.
5. A Desktop plugin that is not shared needs an entry in `plugin-parity.ts`
   saying what Cloud does instead, or why it is Desktop only.

## Tests

`node --test` in this folder. Cloud wrappers are tested from `apps/server`
with the local SDK, like the other Cloud engine tests.
