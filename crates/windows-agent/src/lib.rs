mod journal;
pub mod launcher;

use anyhow::{bail, ensure, Context, Result};
use futures_util::{SinkExt, StreamExt};
use journal::Journal;
use launcher::Launcher;
use link_protocol::{
    now_ms, Action, AgentMode, AgentResult, FromAgent, FromServer, DEFAULT_PORT, HEARTBEAT_SECS,
    OFFLINE_SECS, VERSION,
};
use rusqlite::Connection;
use std::{
    env,
    fs::{self, File},
    io::{self, Write},
    path::PathBuf,
    time::{Duration, Instant},
};
use tokio::{net::TcpStream, time::timeout};
use tokio_tungstenite::{
    connect_async_tls_with_config,
    tungstenite::{client::IntoClientRequest, http::header::AUTHORIZATION, Message},
    Connector, MaybeTlsStream, WebSocketStream,
};

type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;
const IO_TIMEOUT: Duration = Duration::from_secs(5);

async fn send(socket: &mut Socket, frame: FromAgent) -> Result<()> {
    timeout(
        IO_TIMEOUT,
        socket.send(Message::Text(serde_json::to_string(&frame)?.into())),
    )
    .await??;
    Ok(())
}

async fn session(
    url: &str,
    tls: Option<Connector>,
    token: &str,
    journal: &Journal,
    launcher: &mut impl Launcher,
) -> Result<()> {
    let mut request = url.into_client_request()?;
    request
        .headers_mut()
        .insert(AUTHORIZATION, format!("Bearer {token}").parse()?);
    let (mut socket, _) = timeout(
        IO_TIMEOUT,
        connect_async_tls_with_config(request, None, false, tls),
    )
    .await??;
    send(
        &mut socket,
        FromAgent::Hello {
            version: VERSION,
            mode: AgentMode::Simulator,
        },
    )
    .await?;
    for (command_id, result) in journal.pending()? {
        send(
            &mut socket,
            FromAgent::Finished {
                command_id,
                result,
                occupancy: None,
            },
        )
        .await?;
    }
    let mut offered = None;
    let mut heartbeat = tokio::time::interval(Duration::from_secs(HEARTBEAT_SECS));
    heartbeat.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let mut last_reply = Instant::now();
    loop {
        tokio::select! {
            _ = heartbeat.tick() => {
                ensure!(last_reply.elapsed() < Duration::from_secs(OFFLINE_SECS), "server heartbeat timeout");
                send(&mut socket, FromAgent::Heartbeat).await?;
            }
            message = socket.next() => {
                let data = match message.transpose()? {
                    Some(Message::Text(data)) => data,
                    Some(Message::Ping(_) | Message::Pong(_)) => continue,
                    _ => bail!("server disconnected"),
                };
                last_reply = Instant::now();
                match serde_json::from_str(&data)? {
                    FromServer::HeartbeatAck | FromServer::PolicyChanged { .. } => {}
                    #[cfg(debug_assertions)]
                    FromServer::GameUpdateTrial { .. } | FromServer::GameUpdateTrialDecision { .. } => bail!("unsupported simulator action"),
                    FromServer::Offer { command_id, action: Action::LauncherOpen, exit_instance: None, software: None, management: None } => {
                        offered = Some((command_id.clone(), Instant::now()));
                        send(&mut socket, FromAgent::Received { command_id }).await?;
                    }
                    FromServer::Offer { .. } | FromServer::ManagementRenewal { .. } | FromServer::GameDownload { .. } | FromServer::GameInstallDecision { .. } => bail!("unsupported simulator action"),
                    FromServer::Start { command_id, start_by_ms, remaining_ms } => {
                        let (expected,offered_at)=offered.take().context("missing offer")?;
                        ensure!(expected == command_id, "unexpected start permission");
                        // The grant is issued after Received, so this includes at least the return trip.
                        let in_time = || now_ms() < start_by_ms && offered_at.elapsed() < Duration::from_millis(remaining_ms);
                        let outcome = match journal.begin(&command_id)? {
                            Some(recorded) => recorded,
                            None => {
                                let outcome = if in_time() {
                                    // Record the result even if reporting "started" loses the connection.
                                    let started = send(&mut socket, FromAgent::Started { command_id: command_id.clone() }).await;
                                    match started {
                                        Ok(()) if in_time() => launcher.ensure_visible(),
                                        Ok(()) => AgentResult::StartDeadlineElapsed,
                                        Err(_) => AgentResult::Interrupted,
                                    }
                                } else { AgentResult::StartDeadlineElapsed };
                                journal.finish(&command_id, outcome)?;
                                // Only a new journal entry counts as a local observation, even on reconnect.
                                let _ = writeln!(io::stdout(), "Simulator recorded {}", serde_json::json!({
                                    "command_id": command_id, "result": outcome
                                }));
                                outcome
                            }
                        };
                        send(&mut socket, FromAgent::Finished { command_id, result: outcome, occupancy: None }).await?;
                    }
                    FromServer::ResultAck { command_id } => {
                        journal.acknowledge(&command_id)?;
                        let _ = writeln!(io::stdout(), "Server acknowledged {command_id:?}");
                    }
                }
            }
        }
    }
}

/// The host supplies the simulated window. Both hosts use the same device session and journal.
pub async fn run_simulator(mut launcher: impl Launcher) -> Result<()> {
    let token = env::var("LINK_AGENT_TOKEN").context("set LINK_AGENT_TOKEN")?;
    let url = match env::var("LINK_ORIGIN") {
        Ok(origin) => {
            let uri: tokio_tungstenite::tungstenite::http::Uri = origin.parse()?;
            ensure!(
                uri.scheme_str() == Some("https")
                    && uri.host().is_some()
                    && !origin.contains(['@', '#', '?'])
                    && uri.path() == "/",
                "expected HTTPS server origin"
            );
            format!("wss://{}/v1/agent", uri.authority().unwrap())
        }
        Err(env::VarError::NotPresent) => {
            let port = env::var("LINK_PORT").map_or(Ok(DEFAULT_PORT), |s| s.parse())?;
            format!("ws://127.0.0.1:{port}/v1/agent")
        }
        Err(e) => return Err(e.into()),
    };
    let tls = if let Some(path) = env::var_os("LINK_AGENT_CA") {
        use rustls::pki_types::{pem::PemObject, CertificateDer};
        let mut roots = rustls::RootCertStore::empty();
        roots.add(CertificateDer::from_pem_file(path)?)?;
        // Use the same ring provider as tokio-tungstenite for private test CAs.
        #[allow(deprecated)]
        let config = rustls::ClientConfig::builder_with_provider(
            rustls::crypto::ring::default_provider().into(),
        )
        .with_safe_default_protocol_versions()?
        .with_root_certificates(roots)
        .with_no_client_auth();
        Some(Connector::Rustls(config.into()))
    } else {
        None
    };
    let db_path =
        PathBuf::from(env::var_os("LINK_AGENT_DB").unwrap_or_else(|| "state/agent.sqlite3".into()));
    if let Some(parent) = db_path.parent().filter(|p| !p.as_os_str().is_empty()) {
        fs::create_dir_all(parent)?;
    }
    let lock = File::options()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(db_path.with_added_extension("lock"))?;
    lock.try_lock()
        .context("another agent is using this journal")?;
    let journal = Journal::open(Connection::open(db_path)?)?;
    let mut backoff = 1;
    loop {
        let connected_at = Instant::now();
        if let Err(err) = session(&url, tls.clone(), &token, &journal, &mut launcher).await {
            if matches!(err.downcast_ref::<tokio_tungstenite::tungstenite::Error>(),
                Some(tokio_tungstenite::tungstenite::Error::Http(response)) if response.status()==401)
            {
                bail!("agent credential rejected, check registration");
            }
            // WebSocket errors may carry headers. Only the class of failure is needed here.
            eprintln!(
                "Agent connection ended ({})",
                if err.is::<rusqlite::Error>() {
                    "journal"
                } else {
                    "connection"
                }
            );
        }
        if connected_at.elapsed() >= Duration::from_secs(HEARTBEAT_SECS) {
            backoff = 1;
        }
        tokio::time::sleep(Duration::from_secs(backoff)).await;
        backoff = (backoff * 2).min(20);
    }
}
