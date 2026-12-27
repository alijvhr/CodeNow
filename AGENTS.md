# CodeNow

- Follow `/root/CONVENTIONS.md` when available. Conventional commits. Work on `dev`; merge `dev` into `main` to release (GitHub Actions builds and publishes the AppImage, deb, Windows installer and Android APK for the version in `package.json`).
- Keep the npm, Cargo and Tauri versions equal (`package.json`, `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json`); bump them from the conventional commits before merging to `main`.
- Frontend: plain ES modules and CodeMirror 6, no framework. One module per component with a contract comment. Keep the app under 100 MB installed: no Monaco, no bundled language servers.
- The backend never needs anything installed on an SSH host beyond `sshd` (and `git` for Git features).
- Before reporting work done: `npm test`, `cargo test --manifest-path src-tauri/Cargo.toml`, and the browser checks in `docs/implementation.md#tests`. Update `README.md` (use) and `docs/` (implementation) in the same change.
