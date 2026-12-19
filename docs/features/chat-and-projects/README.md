# Chat and Projects

`chatAndProjects` is off by default. Enable it for a test organization or deployment through the feature registry. The preview requires a local workspace-capable runtime. Gateway sessions keep their existing navigation.

Existing profiles can preview the change in the sidebar, choose **Not now**, or switch in **Settings → Appearance**. A new desktop install with a newly created, app-managed chat folder starts in Projects when eligible. A folder name alone never identifies that folder. Restored and previously configured profiles keep Classic until they opt in.

**New chat** and the keyboard and palette actions use the dedicated OpenWork Chat workspace. This is a real directory with the usual runtime permissions. A missing or ambiguous location blocks the shortcut. Existing folders appear as projects. Projects without a connected folder use session groups in the chat workspace; they organize chats but do not provide separate filesystem boundaries. Owned side chats inherit their parent's project. Opening a project shows its chats and a scoped composer.

**Rollback:** use Undo, choose **Use classic sidebar** in Appearance, or turn the flag off. Classic retains its previous Feed or Workspaces selection. The chat workspace and its groups remain accessible. Switching layouts does not move conversations, change their URLs, or rewrite draft keys.

[Preview for existing users](preview.png) · [New chat and an expanded side chat](projects.png) · [Folder project](folder.png)

**Verify:** compare flag off and on with the same profile. Test a fresh launch, a restored profile and a same-named user folder. Create both kinds of projects, switch between drafts, try a removed group, expand a side chat, then switch back. Check that restricted profiles cannot add a new directory.
