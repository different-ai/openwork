# Chat and Projects

`chatAndProjects` is off by default. Enable it for a test organization or deployment through the feature registry. The preview requires a local workspace-capable runtime. Gateway sessions keep their existing navigation.

Existing profiles can preview the change in the sidebar, choose **Not now**, or switch in **Settings → Appearance**. A new desktop install with a newly created, app-managed chat folder starts in Projects when eligible. A folder name alone never identifies that folder. Restored and previously configured profiles keep Classic until they opt in.

**New chat** and the keyboard and palette actions use the dedicated OpenWork Chat workspace. This is a real directory with the usual runtime permissions. A missing or ambiguous location blocks the shortcut. **By folder** opens existing folder histories and lets desktop users connect another folder. **New project** creates a named group in the chat workspace. Owned side chats follow their main chat's project. Opening a project shows its chats and a scoped composer.

**Add folder** in the composer reviews files before attaching copies to the message. It does not connect a live folder or change permissions. Copies use the existing attachment storage in the destination workspace. Project membership is not a filesystem boundary.

**Rollback:** use Undo, choose **Use classic sidebar** in Appearance, or turn the flag off. Classic retains its previous Feed or Workspaces selection. The chat workspace and its groups remain accessible. Switching layouts does not move conversations, change their URLs, or rewrite draft keys.

[Preview for existing users](preview.png) · [Independent side chat drafts](projects.png) · [By folder](folder.png) · [Review folder copies](files.png)

**Verify:** compare flag off and on with the same profile. Test a fresh launch, a restored profile and a same-named user folder. Create a project, find a connected folder, switch between drafts, try a removed group, expand a side chat, then switch back. Check that restricted profiles cannot connect a new directory.
