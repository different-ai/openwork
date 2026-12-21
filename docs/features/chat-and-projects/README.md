# Chat and Projects

`chatAndProjects` is off by default. Enable it for a test organization or deployment through the feature registry. The preview requires a local workspace-capable runtime. Gateway sessions keep their existing navigation.

Existing profiles can preview the change in the sidebar, choose **Not now**, or switch in **Settings → Appearance**. A new desktop install with a newly created, app-managed chat folder starts in Projects when eligible. A folder name alone never identifies that folder. Restored and previously configured profiles keep Classic until they opt in.

**New chat** and the keyboard and palette actions use the dedicated OpenWork Chat workspace. This is a real directory with the usual runtime permissions. A missing or ambiguous location blocks the shortcut. **By folder** opens existing folder histories and lets desktop users connect another folder.

**Projects** give a chat an optional home. **Move to project** changes that assignment. Owned side chats follow their main chat's project. Opening a project shows its chats and a scoped composer.

**Groups** are personal lists. Use **Groups → +** or **Add to group** to collect chats across projects and folders. A chat can appear in several groups. For example, "This week" can link a launch plan, a workshop chat from Events, and a standalone lunch chat. Opening a linked side chat opens its original pane. Editing or removing the list leaves the chats, project assignments, drafts and permissions intact.

Select a group name to expand it. Hover over the name to see its folder, or use **…** to edit the group. Original assignments stay in the folder; extra links and new lists are saved locally for this profile and organization. Archived or unavailable chats are omitted until they return. Switching to Classic hides these lists and preserves them for the next switch back.

[Groups in the sidebar](groups.png) · [Choose chats across projects and folders](group-editor.png)

The filter beside **Recent chats** opens one menu. **New group** comes first. Checkmarks show the current sort order and scheduled chat visibility.

- **Sort by** last activity, date created or name. Last activity uses the latest work in the main chat or its side chats, even while collapsed. Date created uses the main chat's creation date.
- **Scheduled** runs can appear alongside other chats, in a collapsible section, or stay hidden from Recent chats. The separate section shows just the run names. Hiding runs keeps group links and pins available and does not pause any automation.

Both choices are saved on this device for the current profile and organization.

[Recent chat options](scheduled.png) · [Grouped runs](scheduled-group.png) · [Current selections](sort.png)

**Add folder** in the composer reviews files before attaching copies to the message. It does not connect a live folder or change permissions. Copies use the existing attachment storage in the destination workspace. Project membership is not a filesystem boundary.

**Rollback:** use Undo, choose **Use classic sidebar** in Appearance, or turn the flag off. Classic retains its previous Feed or Workspaces selection. The chat workspace and its groups remain accessible. Switching layouts does not move conversations, change their URLs, or rewrite draft keys.

[Preview for existing users](preview.png) · [Independent side chat drafts](projects.png) · [By folder](folder.png) · [Review folder copies](files.png)

In Recent chats, use the chevron after a title to show or hide indented side chats without opening the parent. Hold Command (macOS) or Control (Windows/Linux) to reveal shortcut keycaps in the same column on every row. The keycap temporarily covers Archive and More. The chevron and working indicators stay visible.

The [main chat and its side chat](recent-selected.png) share the same full-width highlight. Only the contents of the side-chat row are indented.

| Recent chats | Before | After |
| --- | --- | --- |
| Hover over the arrow | ![Square hover](arrow-before.png) | ![Small circular hover](arrow.png) |
| Latest side chat selected | ![Inset selection below older chats](recent-selected-before.png) | ![Full-width selection at the top](recent-selected.png) |
| Working | ![Crowded indicators](working-before.png) | ![Main and side chat indicators](working.png) |
| Shortcuts | ![Bare numbers beside titles](shortcuts-before.png) | ![Aligned shortcuts with activity visible](shortcuts.png) |

**Verify:** compare flag off and on with the same profile. Test a fresh launch, a restored profile and a same-named user folder. Create a project, find a connected folder, switch between drafts, try a removed group, expand a side chat, then switch back. Check that restricted profiles cannot connect a new directory.
