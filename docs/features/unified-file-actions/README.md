# Unified file actions

`unifiedFileActions` is an experience flag available on all deployments and off by default. PR 2A registers it and adds the shared core; chat, viewer, trees, compact rows, and attachments are migrated in follow-up PRs.

- **Off:** Each surface keeps its existing menu.
- **On (for migrated surfaces):** The same resolved file in the same runtime gets the same ordered actions. The artifact header omits `Open in panel` because the file is already there. Local Desktop offers OS-native actions and `Save a copy...`; remote, sandboxed, and web runtimes offer `Download` instead. Verified conversation files support preview and saving even when stored outside the workspace root, but native apps cannot launch them there. Remote conversation files copy paths relative to the chat folder, never server absolute paths.

The UI layer builds typed action descriptors without I/O and renders them with Base UI. Open With loads compatible applications only on submenu entry. The session domain binds resolution, editor state, downloads, and native execution to the owning chat's runtime; a named app receives exactly the path used for discovery and never silently falls back to another action.

Regardless of the flag, visible menus overlapping an embedded browser now temporarily hide the native browser view. Explicit preview and named-app requests no longer fall through into unrelated native actions, and verification errors are reported separately from confirmed missing files.
