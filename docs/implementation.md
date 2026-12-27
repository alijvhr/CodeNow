# Implementation

## Layout

| Path | What |
|---|---|
| `src-tauri/src/ssh.rs` | SSH transport (russh): host-key pinning, password, key, agent and `~/.ssh` key authentication, one pooled connection with its SFTP session per connection profile, exec with exit code and separate stdout/stderr. Taken from ControlNow's `ssh.rs`. |
| `src-tauri/src/fsops.rs` | File and process operations on a target (`local` or `ssh`): list, read (UTF-8, ≤10 MiB), bytes (≤50 MiB), atomic write through a temp file with an optional SHA-256 check that the file did not change since it was read (on SSH the check and the `mv` run in one remote shell), create, rename, delete, and `run` (a program with arguments, no shell; on SSH the arguments are single-quoted). |
| `src-tauri/src/terminal.rs` | Terminals: an SSH PTY channel, or a local PTY (`portable-pty`, desktop only). Output is sent base64-encoded over a Tauri channel. |
| `src/backend.js` | The one call surface for the UI; `src/mock-backend.js` replaces it in a plain browser (in-memory demo files) and, when `CODENOW_BRIDGE=1`, forwards file and command calls to `tests/bridge.mjs` so browser tests use real files and git. |
| `src/editor.js`, `keymap.js`, `languages.js` | CodeMirror 6 editor: compartments for settings, the JetBrains keymap, lazily loaded languages with keyword/snippet/buffer-word completion, inline conflict actions. |
| `src/workbench.js` | Documents, tabs, the split-pane layout tree, saving, previews, diff tabs (`@codemirror/merge`), recent files, navigation history, per-project session restore. |
| `src/git.js`, `git-parse.js`, `merge-resolve.js` | Git UI over `git` commands; pure parsers; the conflict resolver. |
| `src/explorer.js`, `find.js`, `palette.js`, `project-files.js`, `terminal-panel.js`, `projects.js`, `vault.js`, `main.js` | Tool windows, Search Everywhere, projects and connections, the shell. |

## Remote projects without a server agent

Every operation is either SFTP or a single exec on the SSH connection: listing and file I/O use SFTP; Git, search (`git grep`, else a scan), Go to File (`git ls-files`, else `find`) and saving's hash check run as commands. The connection is pooled in `ssh::Pool` and reopened when the server dropped it; a changed host key, credential or host opens a new one. Host keys are pinned (SHA-256 fingerprint approved on first use).

Saved connections are kept in IndexedDB encrypted with a non-extractable AES-GCM key, as ControlNow does. Projects (no secrets) and settings are in `localStorage`.

## Git

Commands that can conflict run with `-c merge.conflictStyle=diff3 -c rerere.enabled=true -c rerere.autoUpdate=true -c core.editor=true`. diff3 markers carry the base version, which the resolver needs; rerere replays earlier resolutions; `core.editor=true` keeps `rebase --continue` and merge commits non-interactive.

`merge-resolve.js` resolves a conflict block when both sides are equal, one side equals the base, the sides differ only in whitespace, or a line-level three-way merge of base/ours/theirs (LCS diffs) finds the two sides changed different base lines. Edits clash only if their base ranges overlap or start on the same line, so edits on adjacent lines merge (Git reports those as conflicts). Fully resolved files are `git add`ed.

Commit uses `git add -A -- <checked paths>` then `git commit --only -- <paths>`, so unchecked files stay out even if staged; during a merge the whole index is committed. During a rebase, "Yours" maps to `--theirs` because Git's sides swap.

Auto fetch runs `git fetch --all --prune --quiet` on the configured interval while the window is visible; status refreshes on focus, saves and file changes.

## Size

The release profile uses `opt-level = "s"`, LTO, one codegen unit, `panic = "abort"` and stripping. Languages, the diff view, Markdown and the terminal are separate chunks loaded on first use.

## Tests

- `npm test`: resolver, git parsers, fuzzy matching and search patterns, settings.
- `cargo test --manifest-path src-tauri/Cargo.toml`: path checks and quoting, local atomic write with the changed-file check, local `run`.
- Browser UI against the demo project: `npx vite` and `node tests/ui.browser.mjs http://localhost:5173 [screenshot dir]` (open folder, edit, JetBrains keys, completion, save, Search Everywhere, split panes, Find in Files, Markdown preview, settings, session restore, phone layout and key row).
- Browser Git against real repositories: `CODENOW_BRIDGE=1 npx vite --port 5174` and `node tests/git.browser.mjs` (commit, update project with an auto-resolved conflict, Accept Yours and continue, push, log graph, new branch).

The browser checks use Playwright from `PLAYWRIGHT` (default `/usr/lib/node_modules/playwright`) and Chrome from `CHROME` (default `/opt/google/chrome/chrome`).
