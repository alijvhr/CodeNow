//! SSH transport: host-key pinning, password/key/agent authentication, and one pooled
//! connection (with its SFTP session) per profile, so a remote project needs only sshd.
use russh::keys::agent::client::AgentClient;
use russh::{ChannelMsg, Preferred, cipher, client, kex, keys, mac};
use russh_sftp::client::SftpSession;
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, path::Path, sync::Arc, time::Duration};
use tokio::sync::{Mutex, oneshot};

pub type Result<T> = std::result::Result<T, String>;
pub const MAX_OUTPUT: usize = 16 * 1024 * 1024;

#[derive(Deserialize, Clone)]
pub struct Profile {
    pub id: String,
    pub host: String,
    pub port: u16,
    pub username: String,
    #[serde(default)]
    pub fingerprint: String,
    pub auth: String,
    #[serde(default)]
    pub secret: String,
    pub passphrase: Option<String>,
}

impl Profile {
    /// Pool key: a changed credential or host key opens a new connection.
    fn key(&self) -> String {
        format!("{}\0{}\0{}\0{}\0{}\0{}", self.id, self.host, self.port, self.username, self.fingerprint, self.secret)
    }
}

pub struct Pin {
    fingerprint: String,
    observed: Option<oneshot::Sender<String>>,
}

impl client::Handler for Pin {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        key: &keys::PublicKeyOrCertificate,
    ) -> std::result::Result<bool, Self::Error> {
        let keys::PublicKeyOrCertificate::PublicKey { key, .. } = key else {
            return Ok(false);
        };
        let fingerprint = key.fingerprint(keys::HashAlg::Sha256).to_string();
        if let Some(observed) = self.observed.take() {
            let _ = observed.send(fingerprint);
            return Ok(false);
        }
        Ok(fingerprint == self.fingerprint)
    }
}

pub fn error(value: impl std::fmt::Display) -> String {
    value.to_string()
}

fn config() -> Arc<client::Config> {
    let mut preferred = Preferred::default();
    preferred.kex.to_mut().extend([
        kex::MLKEM768NISTP256_SHA256,
        kex::MLKEM1024NISTP384_SHA384,
        kex::ECDH_SHA2_NISTP256,
        kex::ECDH_SHA2_NISTP384,
        kex::ECDH_SHA2_NISTP521,
    ]);
    preferred.cipher.to_mut().push(cipher::AES_128_GCM);
    preferred.mac.to_mut().extend([mac::HMAC_SHA1_ETM, mac::HMAC_SHA1]);
    Arc::new(client::Config {
        preferred,
        keepalive_interval: Some(Duration::from_secs(10)),
        keepalive_max: 3,
        ..Default::default()
    })
}

pub async fn host_fingerprint(host: &str, port: u16) -> Result<String> {
    if host.is_empty() || port == 0 {
        return Err("Check the host and SSH port.".into());
    }
    let (observed, mut fingerprint) = oneshot::channel();
    let connection = tokio::time::timeout(
        Duration::from_secs(12),
        client::connect(config(), (host, port), Pin { fingerprint: String::new(), observed: Some(observed) }),
    )
    .await
    .map_err(|_| "SSH connection timed out.".to_string())?;
    fingerprint.try_recv().map_err(|_| match connection {
        Err(err) => format!("Could not read the SSH host key. ({err})"),
        Ok(_) => "The SSH server did not provide a host key.".into(),
    })
}

async fn connect(profile: &Profile) -> Result<client::Handle<Pin>> {
    if profile.host.is_empty() || profile.username.is_empty() || profile.port == 0 {
        return Err("Check the host, username, and SSH port.".into());
    }
    if !profile.fingerprint.starts_with("SHA256:") {
        return Err("Approve the SSH host fingerprint before connecting.".into());
    }
    tokio::time::timeout(Duration::from_secs(15), async {
        let mut session = client::connect(
            config(),
            (profile.host.as_str(), profile.port),
            Pin { fingerprint: profile.fingerprint.clone(), observed: None },
        )
        .await
        .map_err(|err| match err {
            russh::Error::UnknownKey => "The SSH host key differs from the trusted fingerprint. Verify the new key before updating the connection.".to_string(),
            _ => format!("SSH connection failed. ({err})"),
        })?;
        if profile.auth == "key" && profile.secret.trim().is_empty() {
            authenticate_local(&mut session, &profile.username, std::env::home_dir().as_deref()).await?;
            return Ok(session);
        }
        let result = match profile.auth.as_str() {
            "password" => session.authenticate_password(&profile.username, &profile.secret).await,
            "key" => {
                let private = keys::decode_secret_key(&profile.secret, profile.passphrase.as_deref())
                    .map_err(|_| "The private key or passphrase is invalid.".to_string())?;
                let algorithm = session.best_supported_rsa_hash().await.map_err(error)?.flatten();
                session
                    .authenticate_publickey(&profile.username, keys::PrivateKeyWithHashAlg::new(Arc::new(private), algorithm))
                    .await
            }
            _ => return Err("Choose password or private-key authentication.".into()),
        }
        .map_err(error)?;
        if !result.success() {
            return Err("The SSH target rejected the credential.".into());
        }
        Ok(session)
    })
    .await
    .map_err(|_| "SSH connection timed out.".to_string())?
}

async fn authenticate_local(session: &mut client::Handle<Pin>, username: &str, home: Option<&Path>) -> Result<()> {
    let algorithm = session.best_supported_rsa_hash().await.map_err(error)?.flatten();
    #[cfg(unix)]
    let agent = AgentClient::connect_env();
    #[cfg(windows)]
    let agent = AgentClient::connect_named_pipe(r"\\.\pipe\openssh-ssh-agent");
    let mut usable_key = false;
    if let Ok(Ok(mut agent)) = tokio::time::timeout(Duration::from_secs(1), agent).await {
        if let Ok(Ok(identities)) = tokio::time::timeout(Duration::from_secs(1), agent.request_identities()).await {
            for identity in identities {
                usable_key = true;
                if session
                    .authenticate_publickey_with(username, identity.public_key().into_owned(), algorithm, &mut agent)
                    .await
                    .is_ok_and(|result| result.success())
                {
                    return Ok(());
                }
            }
        }
    }
    if let Some(home) = home {
        for name in ["id_ed25519", "id_ecdsa", "id_rsa"] {
            let Ok(data) = tokio::fs::read_to_string(home.join(".ssh").join(name)).await else { continue };
            let Ok(private) = keys::decode_secret_key(&data, None) else { continue };
            usable_key = true;
            if session
                .authenticate_publickey(username, keys::PrivateKeyWithHashAlg::new(Arc::new(private), algorithm))
                .await
                .map_err(error)?
                .success()
            {
                return Ok(());
            }
        }
    }
    Err(if usable_key {
        "The SSH target rejected the local SSH keys."
    } else {
        "No usable local SSH key was found. Load a key into your SSH agent or paste a private key."
    }
    .into())
}

pub struct Connection {
    pub session: client::Handle<Pin>,
    pub sftp: SftpSession,
}

#[derive(Default)]
pub struct Pool(Mutex<HashMap<String, Arc<Connection>>>);

impl Pool {
    /// The pooled connection, reopened when the server dropped it.
    pub async fn get(&self, profile: &Profile) -> Result<Arc<Connection>> {
        let key = profile.key();
        let mut pool = self.0.lock().await;
        if let Some(existing) = pool.get(&key) {
            if !existing.session.is_closed() {
                return Ok(existing.clone());
            }
        }
        pool.retain(|other, _| !other.starts_with(&format!("{}\0", profile.id)));
        let session = connect(profile).await?;
        let channel = session.channel_open_session().await.map_err(error)?;
        channel.request_subsystem(true, "sftp").await.map_err(error)?;
        let sftp = SftpSession::new(channel.into_stream()).await.map_err(error)?;
        sftp.set_timeout(60);
        let connection = Arc::new(Connection { session, sftp });
        pool.insert(key, connection.clone());
        Ok(connection)
    }

    pub async fn drop_profile(&self, id: &str) {
        self.0.lock().await.retain(|other, _| !other.starts_with(&format!("{id}\0")));
    }
}

#[derive(Serialize, Default)]
pub struct Output {
    pub code: i32,
    pub stdout: String,
    pub stderr: String,
}

pub async fn exec(session: &client::Handle<Pin>, command: String, input: Option<&str>) -> Result<Output> {
    let mut channel = session.channel_open_session().await.map_err(error)?;
    channel.exec(true, command).await.map_err(error)?;
    if let Some(input) = input {
        channel.data(input.as_bytes()).await.map_err(error)?;
    }
    channel.eof().await.map_err(error)?;
    let (mut stdout, mut stderr, mut code) = (Vec::new(), Vec::new(), -1);
    while let Some(message) = channel.wait().await {
        match message {
            ChannelMsg::Data { data } => stdout.extend_from_slice(&data),
            ChannelMsg::ExtendedData { data, .. } => stderr.extend_from_slice(&data),
            ChannelMsg::ExitStatus { exit_status } => code = exit_status as i32,
            _ => {}
        }
        if stdout.len() + stderr.len() > MAX_OUTPUT {
            channel.close().await.ok();
            return Err("Command output exceeded 16 MiB.".into());
        }
    }
    Ok(Output {
        code,
        stdout: String::from_utf8_lossy(&stdout).into_owned(),
        stderr: String::from_utf8_lossy(&stderr).into_owned(),
    })
}

/// POSIX single-quote one shell argument.
pub fn quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

/// An absolute POSIX path without empty, `.` or `..` segments.
pub fn safe_path(value: &str) -> bool {
    value.starts_with('/')
        && value.len() <= 4096
        && !value.contains(['\0', '\n', '\r'])
        && (value == "/" || value[1..].split('/').all(|part| !matches!(part, "" | "." | "..")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_and_quoting() {
        assert!(safe_path("/srv/my app/a.rs"));
        assert!(!safe_path("/srv/../etc"));
        assert!(!safe_path("/a//b"));
        assert!(!safe_path("relative"));
        assert_eq!(quote("/srv/a'b"), "'/srv/a'\\''b'");
    }
}
