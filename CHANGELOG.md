# Changelog

## Unreleased

### 2026-12-26 · 十轮升级 / Ten preview updates

升级前的源码固定在 `checkpoint-20261226-before-10`（`9630ab6`）。新版源码在 `iteration/20261226-ten`，不改变正式安装包。切换程序版本不会撤销已经保存的文章。

| 操作 | 变化 |
| --- | --- |
| 画布多选 | 选中两张以上卡片后可对齐，三张以上可等间距排列。每次排列都可以单独撤销。 |
| 关系列表 | 展开更多关系，点标签旁的查证图标查看同篇共现文章，或按双链方向跳至原文行。 |
| 属性数据库 | 在“视图”里保存多个筛选、搜索、列和排序组合。在当前设备按知识库标识保存，不同步正文。 |
| 离线智能体 | 提问“[[甲]] 和 [[乙]] 有什么联系？”可查看最短链路、逐段方向和原文证据。没有链接不推断。 |
| 全库搜索 | 使用 `has:broken`、`is:unreferenced`、`is:isolated` 检查文档链接，不检查章节是否存在。 |
| 候选标签 | 依照颗粒度生成建议，按来源和类别审阅后批量采纳。 |
| 正文编辑 | Ctrl+F 查找，Ctrl+H 替换。批量替换先确认数量，跳过开头的属性区。 |
| 图谱 → 文章作用 | 统计不同引用文章数，查看双向直接引用和经一篇中间笔记的间接引用。引用数不等于内容质量。 |
| 桌面文件冲突 | 分开的改动可以预览合并，确认后重新检查磁盘再写入。交叠改动仍需人工处理。 |
| 改动面板 | 多份草稿可按相对目录导出 ZIP，不包含移除的文件或受限路径。最多 10,000 份、64 MiB；不会自动写回。 |

The pre-upgrade snapshot is `checkpoint-20261226-before-10` (`9630ab6`). These changes are on the preview branch, not a stable installer release. Rolling back the app does not revert saved notes.

- **Organize:** Align or distribute canvas cards with undo. Save multiple property views locally per library. Check suggested tags against source passages and accept them in batches.
- **Find:** Filter search by broken, unreferenced or isolated notes using the operators above. Use Ctrl+F or Ctrl+H in the editor without changing frontmatter.
- **Verify:** Inspect the evidence behind tag connections. Ask the offline agent “How are [[A]] and [[B]] connected?” for the shortest linked path. Article impact counts distinct citing notes and shows direct and two-hop references, not a quality score.
- **Recover:** Review separated edits before merging a desktop conflict. Download multiple drafts as a ZIP with relative folders, excluding deletions and restricted paths (10,000 notes and 64 MiB maximum).

### 中文 · 预览分支

本节记录开发分支的变化，不代表 GitHub Releases 中的安装包或线上网站已经更新。

- **阅读与检索**：检索结果可以定位到长文里的具体行，包括表格和代码块。前进、后退按浏览顺序跳转，切换标签仍按标签栏顺序。支持预览表格、切换任务状态、查看标题和同名文档的引用。
- **分类与整理**：资料卡和标签分别编辑。属性数据库可以组合筛选缺少元数据的笔记。候选标签与原文核对后再选择应用。重命名和移动前可以检查哪些引用会随之改变。
- **图谱与画布**：同一知识库会话中，三维图谱记住各域镜头、小地图、列表筛选及当前根图；静止后暂停绘制。不能使用 WebGL 时可用关系列表。文件图支持框选和拖动；画布支持撤销、标注连线，以及保存冲突时导出副本。
- **智能体**：本地工具模式可以检索原文并跳回出处。工具回执区分已执行、待确认和未执行，即使最后的模型回复失败也能核查已完成的写入。各模型提供方的会话与附件分开管理。只有支持图像的 Codex 模型才接收原图。
- **本地文件**：桌面端在关闭和切库前等待保存。外部同时修改时可保留两份、下载草稿，或确认后重新读取磁盘版本。删除进入本库回收站，恢复时保护同名文件。浏览器中的 Markdown 改动是临时草稿，可下载；文件夹快照不能写回画布。
- **读取边界**：支持根目录 `.kbignore`，单篇无效 UTF-8 不再阻止打开其余笔记。网页端可读取 GitHub 公开仓库默认分支下的目录，通过 GitHub API 发现的内容按固定提交读取，静态清单则使用清单指定的引用。无需 GitHub 凭据。
- **写作与图片**：保留 Windows 换行，记住同一会话中的阅读位置和选区，补全双链及章节。桌面拆分章节会先创建目标文件，再核对原文。支持按需加载本地 PNG、JPEG、GIF 和 WebP；不自动请求外部图片。重启后可能需要重新选择文件夹来授权图片读取。
- **核对与恢复**：侧栏安全状态可打开文件清单，按路径或原因查看扫描结果。网页的“最近移除”可逐篇预览、下载或恢复本次会话中的笔记。桌面安装更新前先检查并等待保存，遇到冲突时暂停安装。

### English · Preview branch

These changes are on the development branch. They are not a release announcement for the installer or hosted site.

- **Reading and search**: Jump to matching lines, including tables and fenced code. Back and Forward follow your reading history; tab shortcuts still follow tab order. Preview tables, check tasks and follow links to headings.
- **Organization**: Edit article fields and tags independently. Combine property filters to find incomplete notes. Review tag suggestions and inspect affected links before a rename or move.
- **Maps and canvas**: Each graph domain remembers its camera, with the minimap, list filter and selected root retained for the current vault session. The renderer sleeps when idle. Browse relationships in a list without WebGL. Select and drag file nodes, undo canvas edits, label connections and export a copy on a save conflict.
- **Agent**: Follow offline search citations back to their sources. Tool receipts distinguish completed, pending and declined operations even if a final reply fails. Conversations and attachments stay separate by provider. Original images require a vision-capable Codex model.
- **Files**: The desktop app waits for pending saves on close and before switching folders. Keep both versions, download a draft or explicitly reload from disk after a conflict. Restore without overwriting a namesake. Browser Markdown drafts can be downloaded; folder snapshots cannot write canvas data.
- **Reading scope**: Honor root `.kbignore` rules and isolate malformed UTF-8 files. The web app can open a public repository subfolder on its default branch, without GitHub credentials. API discovery pins a commit per load; a static manifest supplies its own ref.
- **Writing and images**: Preserve Windows line endings, return to the last selection and scroll position in a session, and complete wiki links to notes and headings. Desktop extraction creates the destination before checking the original again. Preview local PNG, JPEG, GIF and WebP images on demand without requesting remote images. After restarting you may need to select the folder again to grant image access.
- **Review and recovery**: Filter the scan report by path or reason. Preview, download or restore browser notes removed during this session. Desktop updates now wait for saves and pause if there is a conflict.

### .kbignore

在所选知识库根目录使用 UTF-8 文本，最多 64 KiB、512 条规则。内置敏感路径规则始终生效。以 `#` 开头的行和空行会被忽略，路径不区分大小写。不支持 `!` 反选。无效规则会阻止扫描，修复后再加载。已发送给外部服务的内容无法通过修改规则撤回。

Place this optional UTF-8 file at the selected vault root (64 KiB, up to 512 rules). Built-in restrictions always apply. Blank lines and lines starting with `#` are ignored. Paths are case-insensitive. Negation with `!` is unsupported. Invalid rules stop the scan until corrected. Changing a rule cannot recall content previously sent to an external service.

| 示例 / Pattern | 排除范围 / Excludes |
| --- | --- |
| `Archive/` | 任意层级的同名目录及其内容 / Any matching directory and its descendants |
| `/OnlyHere/` | 只匹配根目录下的路径 / Only at the vault root |
| `*.draft.md` | 任意目录中以此后缀结尾的文件 / Files with this suffix at any depth |
| `lab/**/x?.md` | lab 下任意层级的 x 加一个字符 / Under lab at any depth, x followed by one character |

## 0.2.7 - 2026-08-08

### Added and improved

- Added a desktop-only Codex provider backed by the signed-in local Codex App Server, including real model discovery, connection state, independent Agent sessions, read-only text conversations, and original-image attachments without storing ChatGPT credentials in the repository.
- Fixed the desktop startup flash by rendering the Agent panel collapsed from the first frame instead of opening it and hiding it after a delay.
- Added a two-system document organization model: cross-document keyword tags plus a canonical article profile with summary, document type, category, source, author, entry date, and publication date.
- Added an editable article profile card above every note, automatic metadata initialization for newly created notes, semantic tag-type filtering, clickable sidebar tag filters, and type/category labels in the file tree.
- Added `docs/METADATA_AND_TAGS.md` to keep the metadata contract stable across Desktop, Web, GitHub, and future Agent workflows.
- Removed the visible Windows system title bar from the desktop app and integrated drag, minimize, maximize/restore, and close controls into the existing workspace toolbar.
- Consolidated appearance, language, storage, note workflow, graph, Agent, update, security, and hotkey controls into one settings center opened from the bottom-left gear.
- Added a keyboard-first command registry with 37 configurable actions, Obsidian-inspired defaults, persistent per-device overrides, conflict prevention, clear/reset controls, and a full reset-to-default action.
- Removed the separate top-bar theme/language controls and routed the Agent settings shortcut into the unified settings center.
- Added a shared light theme for Web and Desktop with a persistent sun/moon switch, purpose-built light graph, canvas, editor, dialog, Trash, updater, and Agent surfaces, while preserving the existing dark theme.
- Added a shared Obsidian-style command palette for Web and Desktop (`Ctrl+P`).
- Added a quick switcher with title, path, and alias lookup (`Ctrl+O`), exact note creation, and new-tab opening.
- Added full-vault search with content, path, tag, task, property, regular-expression, exclusion, and OR queries (`Ctrl+Shift+F`).
- Added command actions for new, daily, and random notes plus graph, canvas, storage, Trash, sidebar, Agent, and settings navigation.
- Made the Canvas entry open an editable blank canvas even before a local knowledge base is connected.
- Fixed the Canvas entry so it always dismisses the storage chooser and navigates directly to the canvas, including on first launch.
- Kept temporary notes visible and editable before a local knowledge base is connected instead of covering them with the empty-state screen.
- Reserved `Ctrl+P` for the command palette in the desktop WebView instead of the browser print dialog.
- Added editable frontmatter properties, a heading outline, backlinks/outgoing links, and per-vault local bookmarks.
- Added configurable template and daily-note folders, date formatting, template variables, template insertion, and daily-note templates.
- Added visible word, character, and estimated reading-time statistics that ignore frontmatter and Markdown syntax.
- Added clickable wikilinks with resolved-note hover previews for title, path, excerpt, and tags.
- Added keyboard-driven slash commands for headings, lists, tasks, quotes, code blocks, wikilinks, dividers, dates, and times.
- Added unique timestamp notes plus native split-by-heading and non-destructive merge-note commands.
- Added `docs/OBSIDIAN_PARITY_ROADMAP.md` as the verified core-feature matrix and implementation sequence.

## 0.2.6 - 2026-07-23

### Added

- Added a first-class knowledge canvas shared by the Windows App and Web workspace.
- Added editable text cards, tables, and live references to real Markdown notes.
- Added labeled relationship lines for related, supporting, contradicting, dependent, and reference relationships.
- Added multi-card topic groups, canvas pan/zoom, fit-to-content, card resizing, selection deletion, and undo/redo.
- Added durable canvas metadata at `.knowledge-agent/canvas.json` for writable local knowledge bases.
- Added graph camera controls for fit-to-content, reset, top-level folder clustering, and a live minimap.
- Added docked, floating, hidden, and focus modes for the Agent panel, including automatic idle collapse.
- Added a full Trash workspace with storage location, exact remaining retention time, read-only previews, and guarded restore actions.
- Added an updater trust panel showing the current version, publisher, signature policy, release notes, and automatic-check preference.

### Safety

- Canvas persistence never rewrites existing Markdown note bodies.
- Public GitHub repositories and read-only disk structure sources expose the canvas as read only.
- Browser persistence only begins after the user explicitly grants read/write access to a local folder.
- Pending canvas changes are flushed before switching storage sources so metadata cannot cross between knowledge bases.
- DeepSeek API keys are encrypted for the current Windows user with DPAPI instead of being stored as plaintext JSON.
- API-key rotation replaces the encrypted secret atomically; users can validate or delete the credential and inspect its latest validation time.
- Multi-note rename and move operations are validated first and committed as one native transaction, including Windows case-only renames.
- Deleted Markdown documents remain recoverable for exactly 30 days under the current vault's `.knowledge-agent-trash` directory.

### Improved

- Reduced dense-graph label collisions, kept nodes inside the usable viewport, and exposed hierarchy clustering without changing note contents.
- Localized remaining visible Agent, updater, graph, and credential-state strings across Chinese and English interfaces.
- Kept the main workspace usable while the Agent is hidden or floating, and restored the full-width center workspace in focus mode.

### Fixed

- Fixed credential rotation failing when an encrypted secret already existed on Windows.
- Fixed deleted credentials retaining stale rotation or validation timestamps in settings.
- Fixed persisted credential validation status being lost after an App restart.
- Fixed case-only Markdown renames being skipped on Windows.
- Fixed the offline model identity leaking as `offline:offline` in the Chinese interface.
- Fixed Agent auto-collapse reading its active prompt before that session state was initialized.

### Verification

- Added document-normalization, card-creation, browser persistence, native Rust round-trip, DPAPI, atomic replacement, case-only rename, Trash retention, and desktop-adapter tests.
- Verified all workspace type checks and unit tests, including 87 JavaScript/TypeScript tests and 22 native Rust tests.

## 0.2.5 - 2026-07-20

### Added

- Added editable per-note word clouds backed by the existing tag metadata, with five extraction granularity levels.
- Added local and model-assisted tag extraction that preserves user-confirmed tags and continues to work without a configured model.
- Added a tag-first 3D knowledge map with classification, connection, application, and source domains.
- Added tag detail cards with distribution, connection, application, and source-document evidence.

### Improved

- Separated the file-relationship graph from the new tag-system perspective instead of presenting folder structure as knowledge understanding.
- Added responsive label ranking and center-panel container rules so dense graphs remain readable in narrow desktop windows.
- Added wider three-axis layouts, smoother domain transitions, hover isolation, and evidence-backed relation highlighting.
- Kept each tag's base sphere size and each relation's base brightness stable across domains; domain-specific importance now appears through position and outer-rim emphasis.
- Restored the 3D-to-2D drill-down: clicking a tag sphere now opens its document root map, and returning reliably remounts the 3D canvas.
- Compressed the global sphere-size range and compensated perspective depth so the same tag keeps a comparable on-screen size across domains.

### Verification

- Added parser, tag editing, extraction, relationship-model, and word-cloud interaction tests.
- Verified the shared Web and Desktop builds against the same workspace implementation.

## 0.2.4 - 2026-07-16

### Fixed

- Fixed the Windows updater manifest workflow so multiple release installers can never be concatenated into one invalid download URL.
- Matched the selected installer to the manifest's actual signature instead of relying on ambiguous release asset ordering.
- Repaired the published `v0.2.3` manifest immediately, allowing existing clients to retry without waiting for this release.
- Separated update-check failures from update-installation failures and made installation errors retry the same signed update.
- Preserved string and object error details so the update window reports the real failure instead of a generic fallback.

### Verification

- Added release-manifest regression tests for exact URLs, whitespace rejection, and required signatures.
- Added a desktop updater regression test for installation failure, visible diagnostics, and successful retry.

## 0.2.3 - 2026-07-16

### Added

- Added a complete Chinese/English workspace language system shared by the Web App and Windows App, with browser-language detection, a persistent language switch, and URL overrides through `?lang=en` or `?lang=zh`.
- Added English product documentation and an English user guide while keeping the Chinese and English introductions clearly separated.
- Added localized graph terminology, Agent controls, storage panels, Trash details, safety summaries, live context labels, and desktop update dialogs.
- Added a read-only Web data source for public GitHub Markdown repositories using the repository default branch.
- Added repository URL parsing, GitHub API error handling, safety filtering, bounded concurrent Markdown loading, and browser memory limits.
- Added an optional one-click public example source while preserving the zero-content first-run contract.
- Added an optional repository-side static manifest so public demonstrations remain available when anonymous GitHub API quota is exhausted.
- Added YAML frontmatter tag indexing and explicit `domain` metadata support for authored macro-graph taxonomy.

### Safety

- Public GitHub sources cannot create, edit, rename, delete, apply Agent diffs, or write changes back to the repository.
- Sensitive paths continue to be excluded before Markdown content is fetched.
- Static manifests are validated for version, Markdown-only paths, duplicates, declared sizes, actual response sizes, file count, and total byte limits.
- Private repositories are not requested; authenticated GitHub write access remains outside the current release.

### Verification

- Added localization tests for language priority, browser defaults, static labels, and dynamic graph summaries.
- Added an English Agent interface regression test and a real-browser DOM check for the empty English workspace.

## 0.2.2 - 2026-07-15

### Changed

- Removed the bundled 36-note demonstration vault from the shared workspace package and all App/Web startup paths.
- Replaced Demo fallback behavior with an explicit empty source containing zero notes and zero allowed files.
- Added a focused first-run screen that asks the user to open or create a Markdown folder without implying any bundled content.
- Rebuilt the public README around first-run privacy, real local-folder behavior, graph semantics, Agent permissions, recovery, and App/Web differences.
- Replaced public screenshots with the current interface. Complex graph screenshots use a browser-memory external fixture that is never included in production bundles.

### Fixed

- New desktop installations no longer load fallback documents when no vault is configured or settings cannot be read.
- Unsupported browsers remain empty and show a compatibility message instead of receiving fallback notes.
- Empty startup no longer reports that a knowledge base has already loaded or repeats the disconnected source label.
- API-key onboarding no longer opens before a real knowledge source is connected.

### Verification

- Added Web, shared-workspace, and Desktop adapter tests that require zero bundled notes at startup.
- Public build checks now include source scans for removed Demo loaders and production-bundle scans for synthetic note titles.

## 0.2.1 - 2026-07-15

### Improved

- Unified the Windows App and public Web workspace around one shared 36-note, 12-domain knowledge terrain demo.
- Refined the 3D knowledge terrain with wider angular separation, responsive camera fitting, ink-wash nodes, clearer hover focus, and softer node boundaries.
- Added Cloudflare Pages security headers, immutable asset caching, and a guarded one-command deployment path for the canonical public site.
- Added Web/App release version parity checks so the two product surfaces cannot silently ship different versions.

### Fixed

- Restored desktop settings and model-secret loading when Windows writes UTF-8 JSON with a byte-order mark.
- Removed the stale three-note desktop fallback and the mismatched Web-only demo that caused App/Web graph drift.
- Locked the public demo baseline to 36 notes, 12 domains, 36 cross-domain relations, and zero excluded synthetic files.
- Added a post-publish UTF-8 manifest check and stable installer URL so signed in-app updates are verified before a release is considered complete.

### Privacy

- Cloud deployments fail before upload if the generated Web bundle contains an API key, private key marker, Windows user path, or the private F-drive demo path.
- Local visual artifacts, OMX state, vault content, API keys, and updater signing material remain excluded from source control.

## 0.2.0 - 2026-07-14

### Added

- Knowledge terrain experiment: a semantic 3D overview plus rooted role maps for questions, evidence, decisions, outputs, and supporting notes.
- Independent numbered Agent conversations with left-click switching and right-click deletion.
- Signed Windows in-app updates backed by GitHub Releases, including release notes, download progress, six-hour snooze, and automatic periodic checks.
- One-command Windows release tooling with version synchronization, signed NSIS packaging, GitHub Release upload, and `latest.json` generation.

### Preserved

- The original whole-vault file relationship graph remains available as a separate view.
- Local vault contents, DeepSeek API keys, updater private keys, and local project memory are excluded from public releases and source control.

### Upgrade note

Versions before `0.2.0` did not include the updater and must install `0.2.0` manually once. Later releases can be discovered and installed from inside the App.
