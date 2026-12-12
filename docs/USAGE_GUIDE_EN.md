# User Guide: From a Folder to a Daily Knowledge Workspace

**Documentation language:** [简体中文](USAGE_GUIDE.md) | [English](USAGE_GUIDE_EN.md)

This guide follows the development preview. The [stable download](https://github.com/yrupeechalco-cell/personal-knowledge-agent-generic-agent-base/releases/latest) and hosted site may differ. Local notes autosave in the desktop app. Browser note edits last only for the session.

## 1. Choose Where Knowledge Is Stored

Open **Storage** from the folder icon in the upper-left corner.

![Storage entry](images/local-storage.png)

The Windows App supports two real local operations:

1. **Open an existing folder:** choose any ordinary folder containing Markdown. It does not need to be an Obsidian vault.
2. **Choose a location and create:** create a new knowledge-base folder on a selected drive and keep future notes there.

The browser can only open folders after explicit permission and cannot create a folder at an arbitrary disk location. Use the Windows App for full daily read and write access.

The Web App can also open public GitHub repositories read only:

1. Enter `owner/repo` or a repository URL under **Public GitHub knowledge base**.
2. Select **Open**. You can also supply a folder URL on the default branch. Limits are 500 Markdown files, 1 MiB per note and 20 MiB total.
3. The file tree, wiki links, graph, tags, reader, and Agent question flow remain available.
4. Create, edit, rename, delete, Agent diff application, and repository write-back remain disabled.

The main product starts with no bundled notes. The official public example is loaded only when selected.

## 2. Browse and Organize Files

The left column follows the actual parent-child folder hierarchy. Folders can be collapsed and the filter can narrow the note list quickly.

For writable local sources, right-click a note or folder to create, rename, copy, cut, paste, or start the delete flow. Opening another note does not discard the current one; top tabs keep multiple documents available like browser tabs.

## 3. Use the Graphs

![Whole-collection tag knowledge map](images/workspace-graph.png)

The center workspace separates the tag system from explicit file relationships:

- **Tag system:** turns document tags into a three-dimensional knowledge cloud. Classification, connection, application, and source domains provide different viewpoints while keeping each tag's base size and each relation's base brightness stable.
- **File relationships:** show traceable `[[wiki links]]`, backlinks, and unresolved concepts.

Open a tag sphere to explore its roots and reach source notes. Returning to the graph within the same vault session restores your view. A searchable list is available without WebGL.

In **File relationships**:

- Drag empty space to pan.
- Use the mouse wheel to zoom around the pointer.
- Drag a node to adjust its local position.
- Hover a node to dim unrelated nodes and emphasize direct connections.
- Select a file node to open its note directly.
- Labels fade as their real screen size becomes unreadable and return when zoomed in.
- Hold `Ctrl` and drag with the left mouse button to select multiple file nodes.

Tag relations come from shared tags, explicit links, and traceable source evidence; file relationships come from note content such as `[[wiki links]]`. The App does not invent strong links merely because files share a folder.

## 4. Read, Edit, and Review Local Context

![Note workspace](images/note-and-agent.png)

Opening a note shows its Markdown reader or editor in the center. A miniature relationship graph below the note keeps direct links, backlinks, and unresolved concepts in view.

**Organize and find notes.** Tags group topics across notes. The article profile describes one source: summary, type, category, author, dates and origin. Use property filters to find missing fields. Type `[[` to find a link target by path or title. Full-text search jumps to the matching line, even in a table or code block.

**Windows folders.** The app saves edits automatically. Use `Ctrl+S` to save immediately. Check affected links before moving a document. Extracting a section creates the new file before replacing the original section with a link. When another program edits a note, compare versions in Changes. Keep both, download your draft, or confirm that you want the disk version. A canvas conflict also allows exporting a JSON copy.

Manual deletion requires confirmation. The vault keeps deleted notes in `.knowledge-agent-trash/files` for 30 days. Preview a note before restoring it. A file already at the original path is preserved under its own name; the restored copy receives a new name.

**Browser folders.** Download Markdown from Changes before leaving. Recently removed lets you preview, download or restore individual notes. Reloading, closing or switching vaults clears the list. Folder snapshots cannot save canvas changes.

## 5. Use Note Agent

1. Open the Agent at the bottom left. Its settings are also available at the bottom of the right panel.
2. Try `/search keyword` with local tools, then click a citation to open its source. On desktop, you can also connect DeepSeek or sign in to Codex locally.
3. Select attachments with the paperclip and check their status. Extracted text is different from an original image. Original images require a vision-capable Codex model. Online requests can share relevant note context and attachments with the provider.
4. Press Enter to send. Review proposed edits as diffs. Explicit instructions to create, delete or restore a specific note can authorize a desktop tool without another confirmation dialog. Check the tool receipt and actual file state.

Plus creates an independent session. Click a number to switch, or right-click to remove the session. Reset keeps a snapshot for History. Switching providers does not transfer conversations or attachments. Usage reflects the last request reported by the model, not a live chat estimate. A percentage requires a known context limit.

## 6. Safety Boundary

Open the file list beside Safety in the left sidebar. Switch between Allowed and Excluded and filter by path or reason, for example `.kbignore` or `UTF-8`. The list only shows entries recorded by the scan. It does not enumerate descendants of skipped folders.

The App excludes sensitive or tool paths such as `.git`, `.obsidian`, `.claude`, `.venv`, `node_modules`, `.env`, `secret`, `token`, password, and account paths by default.

Windows stores DeepSeek keys with user-scoped DPAPI. The installer does not bundle keys. See the [`.kbignore` examples](../CHANGELOG.md#kbignore) to exclude additional paths.

Return to the [English product overview](../README_EN.md) for architecture and capability details.
