# Chat and Projects

`chatAndProjects` is off by default. Enable it for a test organization or deployment through the feature registry. It works on desktop and in OpenWork on the web. On hosted Web with `cloudChats`, the existing Cloud chat home supports the same Projects switch. Creating a project never provisions a computer.

Existing profiles keep Classic until they opt in. **Preview switch** shows the connected folders and their groups. Choose **Keep classic** to dismiss the offer or **Switch to Projects** to try it. You can change this later in **Settings → Appearance**. A new desktop install with a newly created, app-managed chat folder starts in Projects when eligible. A folder name alone never identifies that folder.

## Finding your work

When you switch from Classic, every workspace appears once in **Projects** with its original folder, name, order, chats and drafts. If you already use Projects, you see the same flat list on update. There is no second switch. Open a project to see its history, including chats outside sections.

**New project** works without connecting a folder. A chat-only project keeps its own identity even if a connected project has the same name. On desktop, **Connect a folder** adds a project for that folder. On the web, your workspace is already a project and new projects start without a folder. **New chat**, its keyboard shortcut and the command palette still use OpenWork Chat. A missing or ambiguous chat home blocks the shortcut.

## On the web

In Cloud, choose **Switch to Projects** or enable Projects in Appearance. Create a project and move an existing chat into it or start a new chat there. Project names, ordering, filing and instructions are private to your account in the organization. The current instructions apply to new turns, including turns in owned side chats. Removing a project keeps the conversations. Switching to Classic keeps Cloud project instructions active. Turning off `chatAndProjects` disables Cloud project reads and edits and pauses those instructions on new turns. Turning it back on restores access to saved projects, assignments and instructions. Neither action deletes chats. Existing Web history is unfiled unless it has been assigned in Cloud. Project membership never selects a computer or grants folder access.

In a workspace-backed Web session, switching creates OpenWork Chat inside your web workspace's saved storage. It stays connected when the workspace restarts, and a chat running there keeps the workspace awake. Automations and remote tasks still run in your main workspace. If the web workspace is on a version that can't keep the chat location across restarts, switching asks you to try again after it updates.

## Sections across projects

Each section is its own group in the sidebar with the same look as **Pinned**, and nothing appears until you have one. When North and South both have a group named Sales, **Sales** lists chats from both projects. They are the same rows as in Recent chats, with activity, archive and the chat menu, and each opens in its original location. A linked side chat reopens in its original pane. Sections start open. A collapsed one stays collapsed and shows a dot when a chat inside needs you or is unread.

- **Drag a chat** onto a section to file it, from one section to another to move it, or back to **Recent chats** to take it out of every section. Selected chats move together, and **Undo** follows a move out of a section. **Remove from section** in the chat menu does the same for one section.
- A filed chat is listed in its section and leaves Recent chats. A pinned one also stays under Pinned.
- Dropping a chat on a section that its own project has assigns it to that group, unless it is already in another. Any other drop links it, and no drop changes a chat's project.
- Names match regardless of capitalization or surrounding spaces. **Sales** and **Enterprise Sales** stay separate. A chat appears only once even if several links point to it.
- New assignments appear automatically. If South renames Sales to Deals, its assigned chats appear under Deals. North keeps Sales. In the section editor, use the menu beside a project to manage only its original group.
- **Move to project** moves a chat to any project in the list, including a chat-only project or another connected folder. Chats from another project move their conversation with their attached side chats. **Move to project section** changes the original assignment within a connected folder, including in Classic. Owned side chats follow their main chat.
- **Add to section** links a chat without moving it. Right-click **Recent chats** or a section heading and choose **New section** to create an empty personal list. The **+** on a section starts a new chat in its first project. An empty personal list uses the usual New chat destination. Right-click a list to rename it, add several chats at once or remove it. **•••** on its heading opens the same choices in one dialog. Personal lists with a matching name share one section. Removing a personal list preserves the original chats and groups. **Undo** restores the list.

Personal lists and direct links are saved on this device for the current profile and organization. Unavailable or archived chats stay hidden until they return. An empty section shows just its name until you drop a chat on it. Switching to Classic hides the lists and keeps them for the next switch back.

[Projects and sections](groups.png) ([before](groups-before.png)) · [Section actions](section-actions.png) · [New section](new-section.png) ([before](new-section-before.png)) · [Manage Sales across projects](group-editor.png) · [Right-click menu in a browser](right-click-menu.png) ([beside the macOS menu](right-click-menu-native.png))

## Recent chats

The filter beside **Recent chats** opens one menu. Checkmarks show the current sort order and scheduled chat visibility.

- **Sort by** last activity, date created or name. Last activity uses the latest work in the main chat or its side chats, even while collapsed. Date created uses the main chat's creation date.
- **Scheduled** runs can appear alongside other chats, in a collapsible section, or stay hidden from Recent chats. The separate section shows just the run names. Hiding runs keeps section links and pins available and does not pause any automation.

Both choices are saved on this device for the current profile and organization.

**Archived chats** in the same menu replaces the list with archived chats from every project, newest first. Search by title or project, open one to read it, or use **Restore** on its row. Each project's page also has its own **Archived chats** list below its chats. Classic keeps its archived group at the bottom of the sidebar.

[Recent chat options](scheduled.png) · [Archived chats](archived.png) · [Grouped runs](scheduled-group.png) · [Current selections](sort.png)

**Add folder** in the composer reviews files before attaching copies to the message. It does not connect a live folder or change permissions. Copies use the existing attachment storage in the destination workspace. Project membership is not a filesystem boundary.

To switch back, use **Undo**, choose **Use classic sidebar** in Appearance, or turn the flag off. Classic retains its previous Feed or Workspaces selection. The chat workspace and its groups remain accessible. Switching layouts does not move conversations, change their URLs, or rewrite draft keys.

[Preview for existing users](preview.png) · [Independent side chat drafts](projects.png) · [Connected project](folder.png) · [Review folder copies](files.png)

In Recent chats, use the chevron after a title to show or hide indented side chats without opening the parent. Hold Command (macOS) or Control (Windows/Linux) to reveal shortcut keycaps in the same column on every row. The keycap temporarily covers Archive and More. The chevron and working indicators stay visible.

The [main chat and its side chat](recent-selected.png) share the same full-width highlight. Only the contents of the side-chat row are indented.

| Recent chats | Before | After |
| --- | --- | --- |
| Hover over the arrow | ![Square hover](arrow-before.png) | ![Small circular hover](arrow.png) |
| Latest side chat selected | ![Inset selection below older chats](recent-selected-before.png) | ![Full-width selection at the top](recent-selected.png) |
| Working | ![Crowded indicators](working-before.png) | ![Main and side chat indicators](working.png) |
| Shortcuts | ![Bare numbers beside titles](shortcuts-before.png) | ![Aligned shortcuts with activity visible](shortcuts.png) |

## Settings

In Projects, Settings has no workspace picker. **App** settings are the same wherever you open them. Authorized folders, the sandbox and auto context compaction say **Applies to all projects**. The other preferences, such as reasoning, follow-up messages, notifications and links, belong to this device.

Each project has one page for its own settings. Open **Project settings** from the project's menu in the sidebar, or use the gear on the project's page.

- **Name** renames the project. **Folder** shows where it lives.
- **Instructions** edits `AGENTS.md` in the project's folder. If the file changed after you opened it, saving keeps the newer copy and your edits, and offers to load the latest. If the folder has only a `CLAUDE.md`, the page says that agents may read `AGENTS.md` instead once you save.
- **Default model** is used for new chats in the project. It is remembered on this device for the current account. Until you choose one, a project without a folder uses OpenWork Chat's.
- **Skills** and **Connections** list what this project adds. **Manage** opens them in Library. Items available everywhere are not repeated here.

A project without a folder has its own name, instructions and default model. Its instructions are added to OpenWork Chat's in every chat in the project, including the main chat's side chats and helper agents. They take effect from the next message, also after a chat moves to another project, and they keep applying in Classic. Deleting the project removes them. Files, skills and connections are shared with OpenWork Chat, and the page says so. You can also open these shared settings from the **OpenWork Chat** card in Settings.

Classic keeps the workspace picker and its **Workspace** and **Global** groups.

[Project settings](project-settings.png) · [Project without a folder](project-settings-shared.png) · [Project menu](project-settings-menu.png)

| Permissions in Projects | Before | After |
| --- | --- | --- |
| Settings for everything | ![Workspace picker above the settings](settings-before.png) | ![App settings with no picker](settings.png) |

To verify, open the settings of a connected project and of one without a folder. Edit the instructions, change the file outside OpenWork and save again. Then check that Settings has no picker in Projects and still has one in Classic.

## Verification

Check the same profile with the flag off and on. Try a fresh launch, a restored Classic profile and a saved Projects profile. Verify that the existing folders appear immediately in Projects and that similarly named projects remain distinct. Open Sales across two projects, drag a chat in and back out, restore one from Archived chats, rename just one source and check both histories. Check a linked side chat, a saved draft and rollback to Classic. Verify that restricted profiles cannot connect another directory.
