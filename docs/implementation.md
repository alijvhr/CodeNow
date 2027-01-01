# Implementation

## Layout

| Path | What |
|---|---|
| `public/logo.svg`, `public/icon.svg` | Transparent welcome logo and square favicon. Regenerate the native icons with `npx tauri icon public/icon.svg`, then redraw the Android `ic_launcher_foreground.png` files with the tile at 77% of the canvas (331 of 432 px), centered on transparency, as ControlNow does: `tauri icon` fills the adaptive foreground and the launcher mask cuts it. |
| `src-tauri/src/ssh.rs` | SSH transport (russh): host-key pinning, password, key, agent and `~/.ssh` key authentication, one pooled connection with its SFTP session per connection profile, exec with exit code and separate stdout/stderr. Taken from ControlNow's `ssh.rs`. |
| `src-tauri/src/fsops.rs` | File and process operations on a target (`local` or `ssh`): list, read (UTF-8, ≤10 MiB), bytes (≤50 MiB), atomic write through a temp file with an optional SHA-256 check that the file did not change since it was read (on SSH the check and the `mv` run in one remote shell), create, rename, delete, and `run` (a program with arguments, no shell; on SSH the arguments are single-quoted). |
| `src-tauri/src/terminal.rs` | Terminals: an SSH PTY channel, or a local PTY (`portable-pty`, desktop only). Output is sent base64-encoded over a Tauri channel. |
| `src/backend.js` | The one call surface for the UI; `src/mock-backend.js` replaces it in a plain browser (in-memory demo files) and, when `CODENOW_BRIDGE=1`, forwards file and command calls to `tests/bridge.mjs` so browser tests use real files and git. |
| `packages/editor` (submodule `alijvhr/ide-editor`) | The shared CodeMirror 6 editor, also used by ControlNow: settings through `config()`, languages, JetBrains keymap, Ctrl+W selection growth, doc blocks, rainbow brackets, folding, bookmarks, parameter hints and completion, go to definition, pure helpers for symbols, code path, usages/rename and translation keys. |
| `packages/terminal` (submodule `alijvhr/ide-terminal`) | The shared xterm.js terminal tabs, also used by ControlNow: tab strip and `+` menu, tools, phone key row with sticky modifiers, touch selection, snippets, theme from `--term*` tokens. The host gives each tab its transport. |
| `src/editor.js`, `keymap.js`, `languages.js` | CodeNow's wrapper over the editor package (settings, inline conflict actions, symbol and definition callbacks) and re-exports. |
| `src/workbench.js`, `windows.js`, `diff-view.js` | Documents, tabs (with untitled files), the split-pane layout tree, saving, previews, recent files, navigation history, per-project session restore; detached windows; diff tabs (`@codemirror/merge`). |
| `src/project-symbols.js`, `breadcrumbs.js`, `rename.js`, `i18n.js`, `bookmarks.js` | Project symbol index, status-bar code path, rename refactoring, translation-key lookup, bookmark list and storage. |
| `src/git.js`, `git-parse.js`, `merge-resolve.js` | Git UI over `git` commands; pure parsers; the conflict resolver. |
| `packages/vault` (submodule `alijvhr/ssh-vault`) | The SSH vault shared with ControlNow: profiles and named keys encrypted in IndexedDB, two-way sync with a ControlNow sync server. |
| `src/explorer.js`, `find.js`, `palette.js`, `project-files.js`, `terminal-panel.js`, `projects.js`, `vault.js`, `main.js` | Tool windows, Search Everywhere, projects, connections and the welcome screen, CodeNow's vault (and the move of 1.1 connections), the terminal adapter, the shell (toolbar, actions, phone key row and gestures). |

## Shared packages

The editor, terminal and vault are git submodules in `packages/`, tracking `dev` here and `1.x` in ControlNow, and npm `file:` dependencies (`@alijvhr/ide-editor`, `@alijvhr/ide-terminal`). Their CodeMirror and xterm dependencies are peer dependencies installed by the app. A package change is committed and pushed in the submodule, then the pointer is committed here; ControlNow moves its pointer when `1.x` advances. CI checks out with `submodules: true`.

## Windows

A detached window is a same-origin `about:blank` popup (`window.open`), so it shares the main window's JavaScript state: the live DOM of a pane or tool window moves into it, CodeMirror views are re-rooted with `setRoot`, and closing the window moves the content back. `windows.js` mirrors the main document's stylesheets (including those Vite adds later) and `<html>` attributes, attaches the global shortcut listeners to every window, and tracks the active document so dialogs, menus and Search Everywhere open where the user is. In the desktop app the main window allows new windows only for `about:blank` (`onNewWindow: allowTauriWindow`); popups get no capabilities, and `core:window:allow-destroy` lets the main window close them. Phones have no detach buttons. Detached code windows reopen as panes on the next start.

## Code intelligence without language servers

The project symbol index is one `git grep -n --column -I --untracked -E` run with a definition pattern for the bundled languages (classes, interfaces, traits, enums, structs, types, functions, methods, constants), or a scan of at most 5000 files without Git; it is rebuilt after saves and file changes. It feeds Search Everywhere, completion, parameter hints and go to definition (current file first). Rename finds whole-word usages (`git grep -w`) in files of the same language, skips strings and comments in open files by their syntax tree, and keeps local variables inside their function; unopened files are written only if unchanged since the preview. Translation keys are resolved by reading the project's language files (Laravel PHP arrays and JSON, JS locale JSON, Symfony YAML/XLIFF).

## Remote projects without a server agent

Every operation is either SFTP or a single exec on the SSH connection: listing and file I/O use SFTP; Git, search (`git grep`, else a scan), Go to File (`git ls-files`, else `find`) and saving's hash check run as commands. The connection is pooled in `ssh::Pool` and reopened when the server dropped it; a changed host key, credential or host opens a new one. Host keys are pinned (SHA-256 fingerprint approved on first use).

Saved connections are ControlNow profiles in the shared vault (`@alijvhr/ssh-vault`, database `codenow`): IndexedDB, encrypted with a non-extractable AES-GCM key. Signed in to a ControlNow sync server, local changes are queued and replayed on the server's copy (`PUT /api/profiles` with its revision, retried on a conflict), so CodeNow and ControlNow share servers and named SSH keys; the server validates every profile, and the connection form uses its limits (name ≤ 100, username pattern) so a CodeNow connection never stalls the sync. A connection with a `keyId` gets the key's secret when it is opened (`resolveSshKey`). Fields CodeNow does not know (`persistent`) are kept. CodeNow 1.1's `connections` record (same store and key) is moved into the vault at start and then deleted. The CSP allows `https:` and loopback for the sync server. Projects (no secrets) and settings are in `localStorage`.

Local folders are picked with the system folder dialog (`tauri-plugin-dialog`, desktop only, `dialog:allow-open`). Android keeps the in-app browser: its folder dialog returns `content://` URIs, which the app's file access cannot open, and the app has no storage permission beyond its own folder. SSH folders always use the in-app browser.

## Git

Commands that can conflict run with `-c merge.conflictStyle=diff3 -c rerere.enabled=true -c rerere.autoUpdate=true -c core.editor=true`. diff3 markers carry the base version, which the resolver needs; rerere replays earlier resolutions; `core.editor=true` keeps `rebase --continue` and merge commits non-interactive.

`merge-resolve.js` resolves a conflict block when both sides are equal, one side equals the base, the sides differ only in whitespace, or a line-level three-way merge of base/ours/theirs (LCS diffs) finds the two sides changed different base lines. Edits clash only if their base ranges overlap or start on the same line, so edits on adjacent lines merge (Git reports those as conflicts). Fully resolved files are `git add`ed.

Commit uses `git add -A -- <checked paths>` then `git commit --only -- <paths>`, so unchecked files stay out even if staged; during a merge the whole index is committed. During a rebase, "Yours" maps to `--theirs` because Git's sides swap.

Auto fetch runs `git fetch --all --prune --quiet` on the configured interval while the window is visible; status refreshes on focus, saves and file changes.

## Updates

`update_platform` (Rust) reports how the running build updates, from the bundle type Tauri stamps into the binary: `nsis`, `appimage` and `deb` use `tauri-plugin-updater` with `latest.json` from the latest GitHub release (minisign-signed artifacts, verified in CI before publishing; the release lists `<os>-<arch>-<bundle>` entries so a `.deb` install updates with the `.deb`); `android` uses the local plugin `src-tauri/plugins/apk-update` (Kotlin: GitHub API for the latest release, then the APK is handed to `DownloadManager`, whose completed-download notification opens the system installer, which checks the signing key). The app declares no `REQUEST_INSTALL_PACKAGES` and starts no installer itself: an app that holds that permission and installs an APK it downloaded looks like a dropper to Play Protect, the likely reason 1.1.0 was flagged as unsafe. Dev builds and other bundles report none and show no updater. Residual files: the Windows updater keeps `%TEMP%\CodeNow-<version>-updater-*` with the installer and exits, so `run()` removes those folders at startup; the Android plugin removes its finished download (`DownloadManager.remove`, which deletes the file) when it loads; on Linux the updater removes its temporary files itself. `src/updates.js` runs the check and install and saves open files first; the status bar button, the welcome card and Settings draw from its `updatechange` event. On phones the title bar, the project view, the welcome screen and Search Everywhere add `env(safe-area-inset-top)`: Android draws the app edge to edge under the status bar.

## Size

The release profile uses `opt-level = "s"`, LTO, one codegen unit, `panic = "abort"` and stripping. Languages, the diff view, Markdown and the terminal are separate chunks loaded on first use.

## Tests

- `npm test`: resolver, git parsers, fuzzy matching and search patterns, settings, and the packages' tests (symbols and their grep pattern, doc blocks, hints, selection growth, folding, rename, code path, translation keys; terminal input, touch selection, snippets).
- `cargo test --manifest-path src-tauri/Cargo.toml`: path checks and quoting, local atomic write with the changed-file check, local `run`.
- Browser UI against the demo project: `npx vite` and `node tests/ui.browser.mjs http://localhost:5173 [screenshot dir]` (open folder, edit, JetBrains keys, completion, save, Search Everywhere, split panes, Find in Files, Markdown preview, settings, session restore, phone layout and key row).
- Browser checks of the newer parts, each against `npx vite` and run as `node tests/<name>.browser.mjs <url>`: `editor` (symbols in Search Everywhere, Ctrl+click, doc blocks, Ctrl+W, parameter info, symbol completion, code path, translation keys, rename), `windows` (detach a tab and a tool window, tabs in a window, untitled files, toolbar, phone button and gesture), `terminal` (tabs, `+` menu, font size, paste, snippets, detached panel, phone key row with Ctrl), `themes` (bookmarks, rainbow brackets, every theme, folding).
- Vault against a real ControlNow sync server: `npx vite` and `node tests/vault.browser.mjs` (`CONTROLNOW_BACKEND`, default `/var/www/controlnow/backend`): move of 1.1 connections, project search, sign in, ControlNow's servers and named key in CodeNow, a CodeNow connection and deletion on the server, a ControlNow change in CodeNow, sign out.
- Browser Git against real repositories: `CODENOW_BRIDGE=1 npx vite --port 5174` and `node tests/git.browser.mjs` (commit, update project with an auto-resolved conflict, Accept Yours and continue, push, log graph, new branch, branch widget, compare branches, smart checkout, merge and pull, diff navigation and editing, compare two files and with the clipboard).

The browser checks use Playwright from `PLAYWRIGHT` (default `/usr/lib/node_modules/playwright`) and Chrome from `CHROME` (default `/opt/google/chrome/chrome`).
