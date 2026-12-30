# One rule for product UI

Every independently changeable product decision gets a stable typed path, a native implementation and a way back. Ask what someone could want to add, relabel, move, replace or keep when changing a sibling. Give the answer a name that survives a file move or a redesign. Apply this to new UI and to existing decisions as you change them.

A Settings provider row, its usage area and its Manage action are separate decisions. A spacing div and an SVG path are implementation details. A permission check belongs to the host even when its presentation has a public path. This distinction is a design review decision. A JSX scan cannot infer authority, intent or state lifetime.

[Author a reviewed feature](../features/openwork-modules/SOURCE.md) · [Browse contracts](../../packages/ui/src/react/modules/parts) · [Inspect the guard](../../scripts/check-ui-composition.mjs)

## Find a contract first

```sh
pnpm ui:path
pnpm ui:path settings.providers.row
pnpm ui:path settings.providers.row.usage --json
pnpm ui:path settings.providers.row.usage --example after
```

These commands describe source and supported edits. A path can be mounted repeatedly and can have more than one call site. Use the running app's inspector to check the selected release, decisions, owner, mounted instances and fallback. The running inspector distinguishes declared order from the DOM order of measured instances. Provide an existing native element ref in the optional `anchor` prop when an otherwise opaque component needs visibility measurement. Omit the anchor for components that have no reliable marker. A public path is an API. Keep it stable across refactors. For an incompatible change, add a replacement and migrate clients before retiring the original.

## Add a path

1. Extend the closest `Parts` type under `packages/ui/src/react/modules/parts`. Use a quoted lower camel case dotted key and an inline object type. Keep each path unique. The generator builds the nested TypeScript API and the allowed top-level exports. The module manifest stays unchanged.
2. Mount `PublicPart` at the decision. Supply a literal path, an explicit public value and a native child. Use a function child to consume editable fields. Use the same primitive, key, ref, keyboard handling and accessible name as the native control. Render a real React component for hooks.
3. Prove the default, apply, selective disable and restore paths. Exercise keyboard activation, errors, narrow screens, disabled state, account changes and interrupted work where applicable. Include before and after screenshots under DESIGN P10.
4. Generate, prune the historical inventory, then check. Commit the source contracts and generated files together.

For example, this is the contract for the existing Settings heading.

```ts
export type Parts = {
  "settings.providers.heading": { label: string }
}
```

A minimal host uses the same title in the default view and the accessible name.

```tsx
import { PublicPart } from "@openwork/ui/modules"

function Heading({ title }: { title: string }) {
  return (
    <PublicPart path="settings.providers.heading" value={{ label: title }}>
      {({ label }) => <h2>{label}</h2>}
    </PublicPart>
  )
}
```

Keep the host value small. A component can receive read-only presentation data. Private drafts, tokens, raw service payloads, internal stores and privileged handlers must stay out. Never spread private props into a public value. The derived inspector describes decisions and ownership without serializing arbitrary component inputs.

| Host value or choice | What an author can change |
| --- | --- |
| `label`, `title`, `placeholder` or `compact` | The declared field alone. Declare only fields the native render function actually uses. |
| `EditableField<boolean>` or a finite set of strings | Set a named display preference. The generated types and runtime reject unlisted choices. |
| `Icon: Glyph` | `icon` using a supported name or React glyph. |
| `invoke: () => void` | `action` can call the guarded host callback. Keep disabled and authorization checks in the host. |
| `before` and `after` | Additions have stable IDs. They receive presentation data and no layout slots. |
| Regular part | An author can supply `render` with `native`, `wrap` with `children` or turn off `visible`. |
| Part with `slots` | The replacement can arrange existing children. Visibility cannot be switched off at this level. Use `required` for children that must survive replacement. |
| `/** @preserve */` on the property | Restrict edits to additions and explicitly declared fields. Omit editable fields for strictly additive surfaces. |
| `active={false}` on the host | The current instance renders natively. Keep this guard local to the host. |

Place the boundary outside the decision without disrupting parent and child protocols. Avoid inserting an element between a router and its routes, around a child cloned by a trigger or between a collection and required direct children. Put an independent path on the leaf or its content. Preserve forms and keyboard behavior. Use explicit button types, guard duplicate dispatch and test a nested button with no type. Keep approval, destructive confirmation, sensitive recovery, authentication and policy enforcement outside replaceable UI.

### Add a display choice

The [tool group](../../packages/ui/src/react/modules/parts/tools.ts) has a finite choice and still owns every tool action.

```ts
import type { EditableField } from "@openwork/ui/modules"

export type Parts = {
  /** @preserve */
  "tools.group": { results: EditableField<"all" | "hideSuccessfulReads"> }
}
```

The default is supplied in the host's `value`. Its native render callback must use the resolved value. The generator checks for collisions with child names. A client can then set only `results`. It cannot supply raw output or introduce a retry operation.

A portable native renderer can live in a separate file under `packages/ui/src/react/modules`. Export a named function taking `PartProps<"your.path">` and pass that function directly as the child of the matching `PublicPart`. Keep hooks in components. The [Library category](../../packages/ui/src/react/modules/library-category.tsx) illustrates an editable button. Do not introduce a nested button, input or link inside a clickable label. Use a sibling of the action instead.

You can also write a self-contained inline `PublicPart` child. The [portable renderer pass](../../scripts/portable-renderers.mjs) extracts eligible render functions from the host during SDK generation. Each reference must resolve within the function or to a supported public dependency. The bodies at all sites for a given path must agree. A closure over user state, a protected control or a private helper stays with the host. A base comparison rejects removal of an existing portable implementation. Check the author experience with the same commands an extension developer uses.

```sh
pnpm ui:path chat.reply.duration
node packages/module-host/source/cli.mjs eject chat.reply.duration ./my-duration
node packages/module-host/source/cli.mjs diff ./my-duration
```

## State and recovery

Resolve ordinary TypeScript objects. Keep conditions pure since preview can evaluate them again. Use stable component definitions and item IDs. Changing a label or adding a sibling should leave focused fields mounted. Replacing a renderer or wrapper can remount its subtree. Keep important drafts and running operations above that boundary. Use `useLayoutProtection` for an unsaved editor and `required` for essential layout children. The host can restore native rendering if a committed required slot is missing or duplicated. This check cannot detect a component concealed by CSS or undo work a component has already started.

Mount the review, permission and recovery controls outside replaceable layouts. A trusted React package executes with the privileges of the page. Restrict installation and review the code. Use the native recovery option `?openwork-ui=native` when troubleshooting. It bypasses reviewed UI for that navigation. Remove the release and rebuild for a deployment rollback. A UI reset cannot reverse a service write.

## Mechanical checks

```sh
pnpm ui:generate
pnpm ui:check --prune
pnpm ui:check
pnpm ui:examples
pnpm check
```

The [generator](../../scripts/generate-ui-parts.mjs) validates the public shapes and checks generated output. The [example check](../../scripts/check-ui-examples.mjs) compiles an author example for every supported path and edit mode, the editable source packages and the TypeScript examples in this guide and the source guide. The [scanner](../../scripts/check-ui-composition.mjs) reads production JavaScript and TypeScript under `apps`, `packages`, `ee/apps` and `ee/packages`. It looks for components, control tags, roles, handlers, factory calls and independently actionable siblings. It rejects unregistered paths, unmounted contracts, unlinked portable renderers, malformed hosts and new unowned candidates. The [field check](../../scripts/check-ui-fields.mjs) catches known undeclared values, missing native defaults and ignored editable fields. It follows local symbols and the typed portable functions above. It cannot prove what an opaque factory does. The PR check also compares the inventory with its base commit when available.

Run `pnpm ui:check --base <commit>` to compare with a published revision. CI uses the pull request base. The [compatibility check](../../scripts/check-ui-compatibility.mjs) permits file moves and additional paths. It rejects lost paths, removed edits, narrowed editable choices and changes to host protection. It asks TypeScript whether existing renderers can still consume the current props and nested slots. Keep the old contract available when changing a public name. Check semantic changes, shared SDK types, specialized controls and required slot behavior in product tests.

[Historical fingerprints](../../scripts/ui-legacy.json) identify pre-existing candidates that still require review. The list can only shrink. Run `--prune` after migrating a decision or removing old UI. Do not regenerate a larger baseline. One entry can represent a helper, an internal primitive or an entire control. This count cannot measure completed product coverage.

When safety or a framework requires host ownership, record the narrowest file, owner and optional control in [the protected list](../../scripts/ui-protected.json), name the responsible reviewer and state the specific failure the exception prevents. Unused entries fail the check. A protected owner can host named children only if the exact paths are in its `approvedParts` list. Review additions to this file like changes to an authorization boundary.

The scan checks syntax. It cannot adjudicate indirect component creation, computed event wiring, dynamic HTML, CSS visibility, non-JavaScript clients or behavior across processes. Use product tests and review for these. A declared path alone does not prove that a deployment mounts the host or grants access. The primary renderer and the signed-in dashboard have separate deployment gates.
