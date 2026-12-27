//! File and process operations on a project target: this machine, or an SSH host through SFTP and exec.
use crate::ssh::{self, Output, Pool, Profile, Result, error, quote};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{path::Path, time::Duration};
use tokio::io::AsyncWriteExt;
use uuid::Uuid;

pub const MAX_FILE: usize = 10 * 1024 * 1024;

#[derive(Deserialize, Clone)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Target {
    Local,
    Ssh { profile: Profile },
}

#[derive(Serialize)]
pub struct Entry {
    pub name: String,
    #[serde(rename = "type")]
    pub kind: &'static str,
}

#[derive(Serialize)]
pub struct FileText {
    pub content: String,
    pub hash: String,
}

pub fn hash(data: &[u8]) -> String {
    format!("{:x}", Sha256::digest(data))
}

fn check(target: &Target, path: &str) -> Result<()> {
    let ok = match target {
        Target::Local => Path::new(path).is_absolute() && !path.contains('\0'),
        Target::Ssh { .. } => ssh::safe_path(path),
    };
    if ok { Ok(()) } else { Err(format!("Invalid path: {path}")) }
}

fn text(bytes: Vec<u8>) -> Result<FileText> {
    if bytes.len() > MAX_FILE {
        return Err("File exceeds 10 MiB.".into());
    }
    let hash = hash(&bytes);
    let content = String::from_utf8(bytes).map_err(|_| "Only UTF-8 text files can be edited.".to_string())?;
    if content.contains('\0') {
        return Err("Only UTF-8 text files can be edited.".into());
    }
    Ok(FileText { content, hash })
}

pub async fn home(pool: &Pool, target: &Target) -> Result<String> {
    match target {
        Target::Local => std::env::home_dir()
            .map(|path| path.to_string_lossy().into_owned())
            .ok_or_else(|| "No home directory.".into()),
        Target::Ssh { profile } => pool.get(profile).await?.sftp.canonicalize(".").await.map_err(error),
    }
}

pub async fn list(pool: &Pool, target: &Target, path: &str) -> Result<Vec<Entry>> {
    check(target, path)?;
    let mut entries = Vec::new();
    match target {
        Target::Local => {
            let mut dir = tokio::fs::read_dir(path).await.map_err(error)?;
            while let Some(item) = dir.next_entry().await.map_err(error)? {
                let kind = match item.file_type().await {
                    Ok(kind) if kind.is_symlink() => match tokio::fs::metadata(item.path()).await {
                        Ok(meta) if meta.is_dir() => "directory",
                        _ => "file",
                    },
                    Ok(kind) if kind.is_dir() => "directory",
                    _ => "file",
                };
                entries.push(Entry { name: item.file_name().to_string_lossy().into_owned(), kind });
            }
        }
        Target::Ssh { profile } => {
            let connection = pool.get(profile).await?;
            for item in connection.sftp.read_dir(path).await.map_err(error)? {
                let name = item.file_name();
                if matches!(name.as_str(), "." | "..") {
                    continue;
                }
                let mut kind = if item.file_type().is_dir() { "directory" } else { "file" };
                if item.file_type().is_symlink() {
                    let full = format!("{}/{}", path.trim_end_matches('/'), name);
                    if connection.sftp.metadata(full).await.is_ok_and(|meta| meta.is_dir()) {
                        kind = "directory";
                    }
                }
                entries.push(Entry { name, kind });
            }
        }
    }
    entries.sort_by(|a, b| (a.kind != "directory", a.name.to_lowercase()).cmp(&(b.kind != "directory", b.name.to_lowercase())));
    Ok(entries)
}

pub async fn read(pool: &Pool, target: &Target, path: &str) -> Result<FileText> {
    check(target, path)?;
    match target {
        Target::Local => {
            let meta = tokio::fs::metadata(path).await.map_err(error)?;
            if meta.len() > MAX_FILE as u64 {
                return Err("File exceeds 10 MiB.".into());
            }
            text(tokio::fs::read(path).await.map_err(error)?)
        }
        Target::Ssh { profile } => {
            let connection = pool.get(profile).await?;
            let meta = connection.sftp.metadata(path).await.map_err(error)?;
            if meta.size.unwrap_or(0) > MAX_FILE as u64 {
                return Err("File exceeds 10 MiB.".into());
            }
            text(connection.sftp.read(path).await.map_err(error)?)
        }
    }
}

/// Raw bytes for media previews (at most 50 MiB).
pub async fn bytes(pool: &Pool, target: &Target, path: &str) -> Result<Vec<u8>> {
    check(target, path)?;
    let limit = 50 * 1024 * 1024;
    let data = match target {
        Target::Local => tokio::fs::read(path).await.map_err(error)?,
        Target::Ssh { profile } => {
            let connection = pool.get(profile).await?;
            if connection.sftp.metadata(path).await.map_err(error)?.size.unwrap_or(0) > limit as u64 {
                return Err("File exceeds 50 MiB.".into());
            }
            connection.sftp.read(path).await.map_err(error)?
        }
    };
    if data.len() > limit {
        return Err("File exceeds 50 MiB.".into());
    }
    Ok(data)
}

/// Writes atomically through a temp file. With `expected`, refuses to overwrite a file that
/// changed on disk since it was read; returns the new content hash.
pub async fn write(pool: &Pool, target: &Target, path: &str, content: &str, expected: Option<&str>) -> Result<String> {
    check(target, path)?;
    if content.len() > MAX_FILE {
        return Err("File exceeds 10 MiB.".into());
    }
    let changed = "The file changed on disk since it was opened.";
    match target {
        Target::Local => {
            if let Some(expected) = expected {
                if hash(&tokio::fs::read(path).await.map_err(error)?) != expected {
                    return Err(changed.into());
                }
            }
            let destination = Path::new(path);
            let temp = destination.with_file_name(format!(".codenow-{}", Uuid::new_v4()));
            tokio::fs::write(&temp, content).await.map_err(error)?;
            if let Ok(meta) = tokio::fs::metadata(destination).await {
                tokio::fs::set_permissions(&temp, meta.permissions()).await.ok();
            }
            if let Err(err) = tokio::fs::rename(&temp, destination).await {
                tokio::fs::remove_file(&temp).await.ok();
                return Err(error(err));
            }
        }
        Target::Ssh { profile } => {
            let connection = pool.get(profile).await?;
            let (parent, _) = path.rsplit_once('/').ok_or("Select a file.")?;
            let directory = if parent.is_empty() { "/" } else { parent };
            let temp = format!("{}/.codenow-{}", directory.trim_end_matches('/'), Uuid::new_v4());
            let mut file = connection.sftp.create(&temp).await.map_err(error)?;
            let written = async {
                file.write_all(content.as_bytes()).await.map_err(error)?;
                file.shutdown().await.map_err(error)
            }
            .await;
            if let Err(err) = written {
                connection.sftp.remove_file(&temp).await.ok();
                return Err(err);
            }
            // The hash check and the move run in one remote shell, so nothing slips in between.
            let guard = expected.map_or(String::new(), |expected| {
                format!("current=$(sha256sum < \"$target\"); [ \"${{current%% *}}\" = {} ] || {{ echo {} >&2; exit 43; }}; ", quote(expected), quote(changed))
            });
            let command = format!(
                "set -eu; target={target}; temp={temp}; {guard}if [ -e \"$target\" ]; then chmod --reference=\"$target\" \"$temp\" 2>/dev/null || true; fi; mv -f -- \"$temp\" \"$target\"",
                target = quote(path),
                temp = quote(&temp),
            );
            let output = ssh::exec(&connection.session, command, None).await?;
            if output.code != 0 {
                connection.sftp.remove_file(&temp).await.ok();
                return Err(if output.stderr.trim().is_empty() { "Could not save the file.".into() } else { output.stderr.trim().into() });
            }
        }
    }
    Ok(hash(content.as_bytes()))
}

pub async fn create(pool: &Pool, target: &Target, path: &str, directory: bool) -> Result<()> {
    check(target, path)?;
    match target {
        Target::Local if directory => tokio::fs::create_dir_all(path).await.map_err(error),
        Target::Local => tokio::fs::OpenOptions::new().write(true).create_new(true).open(path).await.map(|_| ()).map_err(error),
        Target::Ssh { profile } => {
            let connection = pool.get(profile).await?;
            if directory {
                return connection.sftp.create_dir(path).await.map_err(error);
            }
            if connection.sftp.try_exists(path).await.map_err(error)? {
                return Err("A file with that name exists.".into());
            }
            connection.sftp.create(path).await.map_err(error)?.shutdown().await.map_err(error)
        }
    }
}

pub async fn rename(pool: &Pool, target: &Target, from: &str, to: &str) -> Result<()> {
    check(target, from)?;
    check(target, to)?;
    match target {
        Target::Local => tokio::fs::rename(from, to).await.map_err(error),
        Target::Ssh { profile } => pool.get(profile).await?.sftp.rename(from, to).await.map_err(error),
    }
}

pub async fn delete(pool: &Pool, target: &Target, path: &str) -> Result<()> {
    check(target, path)?;
    if path == "/" || path.matches('/').count() < 2 && !matches!(target, Target::Local) {
        return Err("Refusing to delete a top-level directory.".into());
    }
    match target {
        Target::Local => match tokio::fs::symlink_metadata(path).await.map_err(error)? {
            meta if meta.is_dir() => tokio::fs::remove_dir_all(path).await.map_err(error),
            _ => tokio::fs::remove_file(path).await.map_err(error),
        },
        Target::Ssh { profile } => {
            let connection = pool.get(profile).await?;
            let output = ssh::exec(&connection.session, format!("rm -rf -- {}", quote(path)), None).await?;
            if output.code == 0 { Ok(()) } else { Err(output.stderr) }
        }
    }
}

/// Runs a program (no shell) in `cwd` and returns its exit code and output.
pub async fn run(pool: &Pool, target: &Target, cwd: &str, args: &[String], input: Option<&str>, seconds: u64) -> Result<Output> {
    check(target, cwd)?;
    let program = args.first().ok_or("No command.")?;
    let limit = Duration::from_secs(seconds.clamp(1, 3600));
    match target {
        Target::Local => {
            let mut command = tokio::process::Command::new(program);
            command
                .args(&args[1..])
                .current_dir(cwd)
                .env("GIT_TERMINAL_PROMPT", "0")
                .stdin(std::process::Stdio::piped())
                .stdout(std::process::Stdio::piped())
                .stderr(std::process::Stdio::piped())
                .kill_on_drop(true);
            #[cfg(windows)]
            command.creation_flags(0x0800_0000);
            let mut child = command.spawn().map_err(|err| format!("{program}: {err}"))?;
            let mut stdin = child.stdin.take();
            if let (Some(stdin), Some(input)) = (stdin.as_mut(), input) {
                stdin.write_all(input.as_bytes()).await.map_err(error)?;
            }
            drop(stdin);
            let output = tokio::time::timeout(limit, child.wait_with_output()).await.map_err(|_| "The command timed out.".to_string())?.map_err(error)?;
            Ok(Output {
                code: output.status.code().unwrap_or(-1),
                stdout: String::from_utf8_lossy(&output.stdout).into_owned(),
                stderr: String::from_utf8_lossy(&output.stderr).into_owned(),
            })
        }
        Target::Ssh { profile } => {
            let connection = pool.get(profile).await?;
            let line = args.iter().map(|arg| quote(arg)).collect::<Vec<_>>().join(" ");
            let command = format!("cd {} && GIT_TERMINAL_PROMPT=0 {line}", quote(cwd));
            tokio::time::timeout(limit, ssh::exec(&connection.session, command, input)).await.map_err(|_| "The command timed out.".to_string())?
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn local_write_refuses_a_changed_file() {
        let pool = Pool::default();
        let dir = std::env::temp_dir().join(format!("codenow-test-{}", Uuid::new_v4()));
        tokio::fs::create_dir_all(&dir).await.unwrap();
        let file = dir.join("a.txt").to_string_lossy().into_owned();
        let target = Target::Local;
        create(&pool, &target, &file, false).await.unwrap();
        let opened = read(&pool, &target, &file).await.unwrap();
        let saved = write(&pool, &target, &file, "one", Some(&opened.hash)).await.unwrap();
        assert!(write(&pool, &target, &file, "two", Some(&opened.hash)).await.is_err());
        write(&pool, &target, &file, "two", Some(&saved)).await.unwrap();
        assert_eq!(read(&pool, &target, &file).await.unwrap().content, "two");
        let names: Vec<_> = list(&pool, &target, &dir.to_string_lossy()).await.unwrap().into_iter().map(|e| e.name).collect();
        assert_eq!(names, ["a.txt"]);
        let output = run(&pool, &target, &dir.to_string_lossy(), &["cat".into()], Some("hi"), 5).await.unwrap();
        assert_eq!((output.code, output.stdout.as_str()), (0, "hi"));
        delete(&pool, &target, &dir.to_string_lossy()).await.unwrap();
    }
}
