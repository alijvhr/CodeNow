//! Interactive terminals: an SSH PTY channel for remote projects, a local PTY on desktop.
use crate::fsops::Target;
use crate::ssh::{Pool, Result, error, quote};
use base64::{Engine, engine::general_purpose::STANDARD};
use russh::ChannelMsg;
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, sync::Arc};
use tauri::ipc::Channel;
use tokio::sync::{Mutex, mpsc};

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Input {
    Text { data: String },
    Resize { cols: u16, rows: u16 },
}

#[derive(Serialize, Clone)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Event {
    Output { data: String },
    Error { message: String },
    Closed,
}

#[derive(Default)]
pub struct Terminals(Arc<Mutex<HashMap<String, mpsc::Sender<Input>>>>);

impl Terminals {
    pub async fn send(&self, id: &str, input: Input) -> Result<()> {
        let writer = self.0.lock().await.get(id).cloned().ok_or("The terminal is closed.")?;
        writer.send(input).await.map_err(error)
    }

    pub async fn close(&self, id: &str) {
        self.0.lock().await.remove(id);
    }
}

#[allow(clippy::too_many_arguments)]
pub async fn start(pool: &Pool, terminals: &Terminals, target: Target, cwd: String, id: String, cols: u16, rows: u16, events: Channel<Event>) -> Result<()> {
    let (tx, rx) = mpsc::channel(256);
    {
        let mut active = terminals.0.lock().await;
        if active.len() >= 16 {
            return Err("Close a terminal before opening another.".into());
        }
        active.insert(id.clone(), tx);
    }
    let active = Arc::clone(&terminals.0);
    let key = id.clone();
    let result = match target {
        Target::Ssh { profile } => {
            let connection = pool.get(&profile).await;
            match connection {
                Ok(connection) => {
                    tauri::async_runtime::spawn(async move {
                        if let Err(message) = remote(&connection.session, &cwd, cols, rows, &events, rx).await {
                            events.send(Event::Error { message }).ok();
                        }
                        events.send(Event::Closed).ok();
                        active.lock().await.remove(&id);
                    });
                    Ok(())
                }
                Err(err) => Err(err),
            }
        }
        Target::Local => local(cwd, cols, rows, events, rx, active, id),
    };
    if result.is_err() {
        terminals.0.lock().await.remove(&key);
    }
    result
}

async fn remote(session: &russh::client::Handle<crate::ssh::Pin>, cwd: &str, cols: u16, rows: u16, events: &Channel<Event>, mut input: mpsc::Receiver<Input>) -> Result<()> {
    let mut channel = session.channel_open_session().await.map_err(error)?;
    channel
        .request_pty(false, "xterm-256color", cols.into(), rows.into(), 0, 0, &[(russh::Pty::IUTF8, 1)])
        .await
        .map_err(error)?;
    channel
        .exec(true, format!("cd {} 2>/dev/null; exec \"${{SHELL:-/bin/sh}}\" -l", quote(cwd)))
        .await
        .map_err(error)?;
    loop {
        tokio::select! {
            next = input.recv() => match next {
                Some(Input::Text { data }) => channel.data(data.as_bytes()).await.map_err(error)?,
                Some(Input::Resize { cols, rows }) => channel.window_change(cols.into(), rows.into(), 0, 0).await.map_err(error)?,
                None => break,
            },
            message = channel.wait() => match message {
                Some(ChannelMsg::Data { data } | ChannelMsg::ExtendedData { data, .. }) =>
                    { events.send(Event::Output { data: STANDARD.encode(data) }).map_err(error)?; }
                Some(ChannelMsg::Eof | ChannelMsg::Close) | None => break,
                Some(_) => {}
            },
        }
    }
    channel.close().await.ok();
    Ok(())
}

#[cfg(any(target_os = "android", target_os = "ios"))]
fn local(_: String, _: u16, _: u16, _: Channel<Event>, _: mpsc::Receiver<Input>, _: Arc<Mutex<HashMap<String, mpsc::Sender<Input>>>>, _: String) -> Result<()> {
    Err("Local terminals need the desktop app; open a terminal in an SSH project.".into())
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn local(cwd: String, cols: u16, rows: u16, events: Channel<Event>, mut input: mpsc::Receiver<Input>, active: Arc<Mutex<HashMap<String, mpsc::Sender<Input>>>>, id: String) -> Result<()> {
    use portable_pty::{CommandBuilder, PtySize, native_pty_system};
    use std::io::{Read, Write};
    let size = PtySize { rows, cols, pixel_width: 0, pixel_height: 0 };
    let pair = native_pty_system().openpty(size).map_err(error)?;
    let shell = if cfg!(windows) {
        std::env::var("COMSPEC").unwrap_or_else(|_| "powershell.exe".into())
    } else {
        std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".into())
    };
    let mut command = CommandBuilder::new(shell);
    command.cwd(cwd);
    command.env("TERM", "xterm-256color");
    let mut child = pair.slave.spawn_command(command).map_err(error)?;
    drop(pair.slave);
    let mut reader = pair.master.try_clone_reader().map_err(error)?;
    let mut writer = pair.master.take_writer().map_err(error)?;
    let master = pair.master;
    let output = events.clone();
    std::thread::spawn(move || {
        let mut buffer = [0u8; 16384];
        while let Ok(read) = reader.read(&mut buffer) {
            if read == 0 || output.send(Event::Output { data: STANDARD.encode(&buffer[..read]) }).is_err() {
                break;
            }
        }
        output.send(Event::Closed).ok();
    });
    std::thread::spawn(move || {
        while let Some(next) = input.blocking_recv() {
            match next {
                Input::Text { data } => {
                    if writer.write_all(data.as_bytes()).is_err() {
                        break;
                    }
                }
                Input::Resize { cols, rows } => {
                    master.resize(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 }).ok();
                }
            }
        }
        // The input side closed: the tab was closed, so end the shell.
        child.kill().ok();
        child.wait().ok();
        tauri::async_runtime::block_on(async { active.lock().await.remove(&id) });
    });
    Ok(())
}
