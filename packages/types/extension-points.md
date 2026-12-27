# Adding an extension point

Use `@openwork/types/extension-points` at a host's composition root. A point is a
versioned agreement about one part of the product. A **view** renders existing
state, an **action** requests an effect, a **policy** can restrict it, a
**provider** supplies a particular implementation, and a **service** owns a
longer-lived resource. The host still owns credentials, authorization, resource
limits and approval.

These functions are for trusted code linked into an application. They do not
load a package, run a manifest or isolate JavaScript. Make the source small
enough to copy into an installation. Pass the resulting bindings when creating
the host. To undo a change, construct a new host with the original binding list.

## Replace a default

```ts
import { createExtensionBindings, type ExtensionBinding } from "@openwork/types/extension-points"

type Label = (count: number) => string

export function fileLabel(overrides: readonly ExtensionBinding<Label>[] = []) {
  const labels = createExtensionBindings<Label>(
    { id: "files.label", kind: "view", version: 1 }, overrides,
  )
  const original: Label = n => `${n} ${n === 1 ? "file" : "files"}`
  return labels.get("selection") ?? original
}

const render = fileLabel([{ version: 1, key: "selection", value: n => `Selected: ${n}` }])
```

The binding keys are exact and local to this instance. Duplicates and
incompatible versions fail at setup. Registration snapshots the keys and
implementation references. Treat the implementations as immutable. Use
`describe()` for local diagnostics. It omits code and values, but keys can
themselves identify resources, so check access before sharing them.

## Apply a rule to an action

```ts
import { createExtensionPolicy, dispatchExtensionAction } from "@openwork/types/extension-points"

const policy = createExtensionPolicy<{ count: number }>(
  { id: "files.attach", version: 1, kind: "policy" },
  [{ id: "bulk", version: 1, evaluate: ({ count }) => count > 3 ? "ask" : "pass" }],
)

export function attach(
  count: number, signal: AbortSignal, canAttach: () => Promise<boolean>,
  approveSelection: () => Promise<boolean>, stageSelection: (signal: AbortSignal) => Promise<string>,
) {
  return dispatchExtensionAction({ ...policy, confirm: approveSelection }, {
    facts: { count }, signal, authorized: canAttach, execute: stageSelection,
  })
}
```

In a real handler, validate and bind the selection to its owner and revision
before calling this function. Capture that same selection in all three callbacks.
`authorized` must be a repeatable, side-effect-free host check. `confirm` must
obtain a human decision for that exact selection. Never take a grant from
request data. Keep bytes and credentials out of the flat policy facts.

Rules run in ascending priority, then by ID. A denial wins, a pass cannot
clear an earlier question, and an unanswered question never runs the action.
The default one-second deadline applies to the whole policy pass. A timeout,
error or unknown reply denies it. Handlers must cooperate with cancellation;
the timer cannot preempt blocking JavaScript. The dispatcher checks authority
again before the effect. Once started, the effect owns cancellation and
settlement. A late failure never triggers an automatic retry.
