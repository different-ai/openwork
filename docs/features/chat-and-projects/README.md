# Chat and Projects

`chatAndProjects` is off by default. Enable it for a test organization or deployment through the feature registry. The preview requires a local workspace-capable runtime. Gateway sessions keep their existing navigation.

Existing profiles keep Classic until they opt in. **Preview switch** shows the connected folders and their groups. Choose **Keep classic** to dismiss the offer or **Switch to Projects** to try it. You can change this later in **Settings → Appearance**. A new desktop install with a newly created, app-managed chat folder starts in Projects when eligible. A folder name alone never identifies that folder.

## Finding your work

When you switch from Classic, each workspace appears in **Projects** with its original folder, name, order, chats and drafts. Open a project to see its history, including chats without a section. Expand it to find its sections. A dot marks a draft in that destination.

If you already use the previous preview, your folders stay under **By folder**. Choose **Show folders in Projects** there to put them after your existing projects. In the combined list, use **Project list options** to filter **By folder** or **Show folders separately**. Switching views keeps the original order. On desktop, **Connect a folder** adds a connected project.

**New chat**, the keyboard shortcut and the command palette use the dedicated OpenWork Chat workspace. A missing or ambiguous chat home blocks the shortcut. **New project** creates a chat-only project there. It has a layers icon and stays separate from any connected folder with the same name.

## Organizing chats

- Each group in a connected folder becomes a project section. Select **Sales** inside **South** to open that section's history and composer. **Move to project section** changes a chat's original group in that folder, including in Classic. For chat-only projects, **Move to project** changes the project assignment. Owned side chats follow their main chat.
- Use **Sections → +** or **Add to section** to collect links to individual chats. A personal section such as **This week** can include chats from South, North and chats without a project. In South, the list shows only South's chats. Choose **View across projects** or open **This week** under **Sections** to see them all. A linked side chat reopens in its original pane.
- The global list shows the project name beside each folder section. Two sections called Sales stay independent. You can add links to either without moving a chat. Edit a section to remove a link. Removing a personal section keeps all chats, drafts and assignments. **Undo** restores the list.

Personal sections and extra links are saved on this device for the current profile and organization. Archived or unavailable chats are omitted until they return. Switching to Classic hides personal lists and preserves them for the next switch back.

[Projects and sections](groups.png) · [Choose chats across projects](group-editor.png)

## Recent chats

The filter beside **Recent chats** opens one menu. **New section** comes first. Checkmarks show the current sort order and scheduled chat visibility.

- **Sort by** last activity, date created or name. Last activity uses the latest work in the main chat or its side chats, even while collapsed. Date created uses the main chat's creation date.
- **Scheduled** runs can appear alongside other chats, in a collapsible section, or stay hidden from Recent chats. The separate section shows just the run names. Hiding runs keeps section links and pins available and does not pause any automation.

Both choices are saved on this device for the current profile and organization.

[Recent chat options](scheduled.png) · [Grouped runs](scheduled-group.png) · [Current selections](sort.png)

**Add folder** in the composer reviews files before attaching copies to the message. It does not connect a live folder or change permissions. Copies use the existing attachment storage in the destination workspace. Project membership is not a filesystem boundary.

To switch back, use **Undo**, choose **Use classic sidebar** in Appearance, or turn the flag off. Classic retains its previous Feed or Workspaces selection. The chat workspace and its groups remain accessible. Switching layouts does not move conversations, change their URLs, or rewrite draft keys.

[Preview for existing users](preview.png) · [Independent side chat drafts](projects.png) · [By folder](folder.png) · [Review folder copies](files.png)

In Recent chats, use the chevron after a title to show or hide indented side chats without opening the parent. Hold Command (macOS) or Control (Windows/Linux) to reveal shortcut keycaps in the same column on every row. The keycap temporarily covers Archive and More. The chevron and working indicators stay visible.

The [main chat and its side chat](recent-selected.png) share the same full-width highlight. Only the contents of the side-chat row are indented.

| Recent chats | Before | After |
| --- | --- | --- |
| Hover over the arrow | ![Square hover](arrow-before.png) | ![Small circular hover](arrow.png) |
| Latest side chat selected | ![Inset selection below older chats](recent-selected-before.png) | ![Full-width selection at the top](recent-selected.png) |
| Working | ![Crowded indicators](working-before.png) | ![Main and side chat indicators](working.png) |
| Shortcuts | ![Bare numbers beside titles](shortcuts-before.png) | ![Aligned shortcuts with activity visible](shortcuts.png) |

## Verification

Compare flag off and on with the same profile. Test a fresh launch, a restored profile and a same-named user folder. Create a project, find a connected folder, switch between drafts, link chats from two identically named sections, remove and restore the personal section, expand a side chat, then switch back. Check that restricted profiles cannot connect a new directory.
