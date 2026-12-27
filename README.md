# CodeNow

CodeNow is a small IDE for Linux, Windows and Android. It edits projects on this device or on any SSH host: nothing is installed on the server, CodeNow talks to `sshd` directly (SFTP for files, exec for Git, search and terminals). It uses JetBrains (IntelliJ) shortcuts and has Git built in.

Download the AppImage, `.deb`, Windows installer or Android APK from [Releases](https://github.com/alijvhr/CodeNow/releases). Sizes: Windows installer 2 MB, `.deb` 3 MB, Android APK 8 MB, AppImage 78 MB (it carries its own WebKit; the `.deb` uses the system one).

## Use

- **Projects.** The welcome screen lists your projects. **Open folder** opens a folder on this device, **Open on SSH host** opens one on a server, **Clone repository** clones into either. CodeNow reopens the last project with its open files and layout. Click the project name or the grid button to switch.
- **SSH connections.** Enter the host, port, user and either a password, a pasted private key, or nothing to use your SSH agent and `~/.ssh` keys. On first connect CodeNow shows the server's host-key fingerprint; trust it once and every later connection must present the same key. Connections, with their secrets, are encrypted on the device. One connection per server is kept open and reused.
- **Editor.** Syntax highlighting and completion (keywords, snippets and words in the file; tags, properties and scope-aware names for HTML, CSS, SQL, JavaScript, TypeScript and Python) for JavaScript, TypeScript, Python, Java, C, C++, C#, Go, Rust, PHP, Ruby, Kotlin, Swift, Dart, Scala, HTML, CSS, SCSS, Less, SQL, Shell, PowerShell, JSON, YAML, TOML, Markdown, XML, Lua, R, Perl, Dockerfile and Nginx. Find and replace with case, whole-word and regex, multiple carets, folding, bracket matching, right-to-left lines. Markdown and HTML files have a **Preview** button. Images, audio, video and PDF files open as previews.
- **View mode.** **Settings → View mode** switches between one window with tabs and split panes. In panes mode split from the pane buttons, a tab's menu or `Ctrl+\`; drag the gutter between panes. The same file can be open in two panes and stays in sync.
- **Saving.** `Ctrl+S` saves all files. Files are also saved when the window loses focus (change in **Settings → Autosave**). If a file changed on disk since you opened it, CodeNow asks before overwriting.
- **Find.** `Shift Shift` searches files and actions, `Ctrl+Shift+N` goes to a file (`name:line` jumps to a line), `Ctrl+E` lists recent files, `Ctrl+Shift+A` finds an action, `Ctrl+Shift+F` / `Ctrl+Shift+R` find and replace in files, with a file mask.
- **Git.** The **Commit** tool window (`Alt+0`, `Ctrl+K`) lists changes with checkboxes, as in JetBrains IDEs: commit only the checked files, amend, commit and push. Click a file for its diff; its menu rolls it back, adds it to Git or to `.gitignore`, or shows its history. `Ctrl+T` updates the project (merge or rebase, local changes stashed and restored), `Ctrl+Shift+K` pushes (with force-with-lease and tags), the branch button in the status bar (`Ctrl+Shift+\``) checks out, creates, merges, rebases, compares, renames and deletes branches; a blocked checkout offers a smart checkout. The **Git** panel (`Alt+9`) shows the log with its graph, a commit's files and diffs, and cherry-pick, revert, reset, tag and branch from a commit. CodeNow fetches every 5 minutes (**Settings → Git**) and shows incoming ↓ and outgoing ↑ commits.
- **Conflicts.** After a merge, rebase, pull, cherry-pick or unstash, CodeNow resolves the simple conflicts itself: identical changes, changes on one side only, whitespace-only differences and edits to different lines inside one conflict (which Git reports as a conflict). Git's rerere also replays resolutions you made before. For what is left, the **Conflicts** dialog accepts yours or theirs per file, or **Merge…** opens the file with **Accept Yours / Accept Theirs / Accept Both** above each conflict. Saving a file without conflict markers marks it resolved, and CodeNow offers to continue or abort the merge or rebase.
- **Terminal.** `Alt+F12` opens a terminal in the project folder, on this device (desktop) or on the SSH host.
- **Phones.** Tool windows open full screen from the bottom bar. A key row above the keyboard has Esc, Tab, arrows, brackets and symbols, undo, redo, find, comment, duplicate, completion and save; in a terminal it sends the keys to the shell. Pinch the editor or terminal to change the font size.
- **Settings** (`Ctrl+Alt+S`): theme (Darcula or IntelliJ Light), editor font, size and line height, keymap, view mode, tabs, wrapping, line numbers, whitespace, autosave, Git auto fetch, update method and automatic conflict resolution, and the full keymap reference.

Remote Git uses the server's `git` and credentials. Local Git, search and file listing use `git` on your PATH (search and Go to File fall back to scanning files without it). The Android app edits SSH projects and folders in its own storage; local terminals and local Git need the desktop app.

## Build

Requirements: Node 22+, Rust stable, and the [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/) for your platform (on Linux `libwebkit2gtk-4.1-dev`).

```bash
npm ci
npm test                      # unit tests (merge resolver, git parsing, search, settings)
npm run tauri dev             # run the desktop app
npm run tauri build           # installers in src-tauri/target/release/bundle
npm run tauri android build   # Android (after `npm run tauri android init`)
```

`npm run dev` serves the UI in a browser against an in-memory demo project. The browser checks in `tests/` are described in [docs/implementation.md](docs/implementation.md#tests). Pushing `main` builds and publishes a release through GitHub Actions.
