# Artifact List

A client-only module that opens Artifacts in list view by default. **Grid view** switches to cards; **List view** switches back. Neither action changes the artifacts or makes a server call.

From the repository root, validate the manifest locally:

```sh
openwork dev examples/modules/artifact-list --once
```

In a test org with OpenWork modules enabled, install and approve the module, then open Artifacts with at least one item. Verify that it starts in list view and that both controls switch the presentation of the same items.
