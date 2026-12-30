# Moving Web chat history into Cloud chats

The Den transfer job calls `transferWebHistory` for one verified organization and member at a time. Give it isolated SQLite snapshots from that member's computer, including the matching WAL when present. The caller establishes ownership before it takes the snapshots. Keep the source available until the member has confirmed the move.

1. Use `mode: "inspect"` on all snapshots together. This opens read-only transactions, checks the parent graph and file bytes, and returns counts and a digest. It makes no service request.
2. Use `mode: "copy"` with that digest as `expectedDigest`. Den sends each session to the private chat service, parents first. The service imports settled messages without running a prompt. It registers a private conversation and reads back the native transcript and saved files. Each successful receipt counts the sessions created and the sessions verified.
3. Use `mode: "verify"` with the same digest to check the stored history without resending content. Check that the verified count matches the inspection count before changing routes.

The digest covers the owner, titles, dates, parent links, usage, ordered messages and original attachment contents. An interrupted copy can resume from the same snapshot. A changed, deleted or conflicting chat stops the transfer. No history is overwritten. The receipt excludes titles, IDs, message bodies and file names.

When both generations of a chat exist, the current transcript must include the legacy messages and files in order. The receipt counts these as `reconciled`. The job merges extra selection events by time. Some upgrades assigned new IDs to synthetic attachment context. Those records must still follow the matching prompt and keep identical timestamps and content. For equivalent replies, the native error remains visible and earlier diagnostic details stay in private metadata.

If the two transcripts diverge, inspection stops unless the caller explicitly requests `divergentHistory: "preserve"`. That mode copies both revisions, giving the earlier branch a separate title and stable IDs for the whole private thread. The `legacyBranches` count records those extra sessions. Conflicts within one generation always stop the transfer.

For a stopped source, pass the provider-confirmed Unix stop time in milliseconds as `stoppedAtMs`. A reply or tool without a terminal record keeps its partial content and reports an interruption only if the last recorded write was at least an hour before the stop. Recent activity or missing timestamps still stop the transfer.

A completed native v1 upgrade leaves obsolete tables behind. In that case the transfer reads the current v2 tables only. Partial upgrades, pending turns, unreadable files and conflicting source sessions stop inspection. The transfer never follows external file links. Each converted session must fit the 30 MiB request limit. Runtime settings, computer bindings, permissions and provider credentials stay on the source computer.

The test in `test/web-history.test.ts` includes a local workerd round trip. Set `WORKERD_BIN` and `NODE_PATH` using the Cloud chat host setup, then run `node --conditions=development --import tsx --test test/web-history.test.ts` from the Den API directory.

Side chats keep their main chat ID and sidebar ownership. The importer reads only the side link from session metadata and copies the main chat first. Forks and delegated tasks ignore inherited links. If the main chat was deleted, its side chat remains available on its own. Deploy the history reader in the Cloud worker first and repeat inspection before copying a source with links.
