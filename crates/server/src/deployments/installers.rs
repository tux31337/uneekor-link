use super::*;
use axum::{
    body::Body,
    extract::{OriginalUri, Request},
    response::Html,
};
use futures_util::{stream, StreamExt};
use std::io::{Read, Seek};
use tokio::io::AsyncWriteExt;

#[derive(Deserialize, Serialize, Clone)]
#[serde(deny_unknown_fields)]
pub(crate) struct Package {
    pub build: Build,
    pub audience: String,
    notes: String,
    signature: String,
}

fn invalid() -> ApiError {
    ApiError::new(StatusCode::BAD_REQUEST, "invalid_package")
}

impl Catalog {
    pub(super) fn verify_package(&self, p: &Package) -> anyhow::Result<()> {
        self.verify(&p.build)?;
        ensure!(
            matches!(p.audience.as_str(), "dev" | "qa" | "user")
                && p.build.id.ends_with(&format!("-{}", p.audience))
                && !p.notes.trim().is_empty()
                && p.notes.len() <= 2048
                && !p.notes.contains('\0'),
            "invalid package"
        );
        let message = format!(
            "UneekorLinkSetup/v1\n{}\n{}\n{}",
            p.build.signature, p.audience, p.notes
        );
        self.key
            .verify(message.as_bytes(), &decode::<64>(&p.signature)?)
            .map_err(|_| anyhow::anyhow!("invalid installer signature"))
    }

    fn path(&self, b: &Build) -> PathBuf {
        if self.web {
            self.root.join("packages").join(format!("{}.exe", b.sha256))
        } else {
            self.root.join(format!("{}.exe", b.id))
        }
    }

    pub(super) fn open_verified(&self, b: &Build) -> anyhow::Result<File> {
        let mut file = File::open(self.path(b))?;
        ensure!(file.metadata()?.len() == b.size, "release size changed");
        let mut hash = Sha256::new();
        std::io::copy(&mut file, &mut hash)?;
        ensure!(
            format!("{:X}", hash.finalize()) == b.sha256,
            "release digest changed"
        );
        file.rewind()?;
        Ok(file)
    }

    // Hash before sending headers, then stream through the same handle with bounded backpressure.
    pub(super) async fn send(self: Arc<Self>, b: Build) -> ApiResult<Response> {
        let permit = self
            .transfers
            .clone()
            .try_acquire_owned()
            .map_err(|_| ApiError::busy())?;
        let size = b.size.to_string();
        let name = format!("attachment; filename=\"UneekorLinkAgent-{}.exe\"", b.id);
        let mut file = tokio::task::spawn_blocking(move || self.open_verified(&b))
            .await
            .map_err(|_| ApiError::internal())??;
        let (tx, rx) = mpsc::channel(2);
        tokio::task::spawn_blocking(move || {
            let _permit = permit;
            loop {
                let mut buf = vec![0u8; 65536];
                match file.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        buf.truncate(n);
                        if tx.blocking_send(Ok(buf)).is_err() {
                            break;
                        }
                    }
                    Err(e) => {
                        let _ = tx.blocking_send(Err(e));
                        break;
                    }
                }
            }
        });
        let body = Body::from_stream(stream::unfold(rx, |mut rx| async move {
            rx.recv().await.map(|buf| (buf, rx))
        }));
        Ok((
            [
                (header::CONTENT_TYPE, "application/octet-stream"),
                (header::CONTENT_LENGTH, &size),
                (header::CONTENT_DISPOSITION, &name),
                (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
                (header::CACHE_CONTROL, "no-store"),
            ],
            body,
        )
            .into_response())
    }
}

pub(super) async fn register(
    State(app): State<App>,
    Extension(catalog): Extension<Arc<Catalog>>,
    actor: Option<Extension<Operator>>,
    req: Request,
) -> ApiResult<Json<Value>> {
    let actor = actor
        .filter(|a| a.role == "web")
        .ok_or_else(|| ApiError::new(StatusCode::FORBIDDEN, "deployment_denied"))?;
    let _permit = catalog.upload.try_acquire().map_err(|_| ApiError::busy())?;
    tokio::time::timeout(
        Duration::from_secs(300),
        receive(&catalog, app, actor.0, req),
    )
    .await
    .map_err(|_| ApiError::new(StatusCode::REQUEST_TIMEOUT, "upload_timeout"))?
}

async fn receive(
    catalog: &Catalog,
    app: App,
    actor: Operator,
    req: Request,
) -> ApiResult<Json<Value>> {
    let dir = catalog.root.join("packages");
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(anyhow::Error::from)?;
    let temp = dir.join("upload.part");
    let mut body = req.into_body().into_data_stream();
    // A UTF-8 JSON line followed by the exact signed Windows executable.
    let mut line = Vec::new();
    let (package, first) = loop {
        let bytes = body
            .next()
            .await
            .ok_or_else(invalid)?
            .map_err(|_| invalid())?;
        let n = bytes
            .iter()
            .position(|&b| b == b'\n')
            .unwrap_or(bytes.len());
        if line.len() + n > 16384 {
            return Err(invalid());
        }
        line.extend_from_slice(&bytes[..n]);
        if n < bytes.len() {
            let p: Package = serde_json::from_slice(&line).map_err(|_| invalid())?;
            if catalog.verify_package(&p).is_err() || p.build.expires <= now_ms() {
                // A proxy still writing a large rejected body can otherwise
                // turn the 400 into a connection reset. Never buffer it.
                let mut remaining = 268435456usize;
                while let Some(block) = body.next().await {
                    remaining = remaining
                        .checked_sub(block.map_err(|_| invalid())?.len())
                        .ok_or_else(invalid)?;
                }
                return Err(invalid());
            }
            break (p, bytes.slice(n + 1..));
        }
    };
    let mut output = tokio::fs::File::create(&temp)
        .await
        .map_err(anyhow::Error::from)?;
    let mut hash = Sha256::new();
    let mut count = 0;
    let mut chunk = Some(first);
    while let Some(bytes) = chunk {
        count += bytes.len() as u64;
        if count > package.build.size {
            return Err(invalid());
        }
        hash.update(&bytes);
        output
            .write_all(&bytes)
            .await
            .map_err(anyhow::Error::from)?;
        chunk = body.next().await.transpose().map_err(|_| invalid())?;
    }
    if count != package.build.size || format!("{:X}", hash.finalize()) != package.build.sha256 {
        return Err(invalid());
    }
    output.flush().await.map_err(anyhow::Error::from)?;
    output.sync_all().await.map_err(anyhow::Error::from)?;
    drop(output);
    let incoming = package.clone();
    app.with_hub(move |hub| {
        let existing = hub.store.packages()?;
        let duplicate = existing.iter().find(|p| {
            p.build.id.eq_ignore_ascii_case(&incoming.build.id)
                || p.build.sha256 == incoming.build.sha256
        });
        if match duplicate {
            Some(p) => p.signature != incoming.signature,
            None => existing.len() >= 64,
        } {
            return Err(ApiError::new(StatusCode::CONFLICT, "deployment_changed"));
        }
        Ok(())
    })
    .await?;
    let path = catalog.path(&package.build);
    tokio::fs::rename(&temp, path)
        .await
        .map_err(anyhow::Error::from)?;
    app.with_hub(move |hub| {
        hub.store.register_package(&actor.name, &package)?;
        Ok(Json(json!({"id":package.build.id})))
    })
    .await
}

pub(super) async fn admin_download(
    State(app): State<App>,
    Extension(catalog): Extension<Arc<Catalog>>,
    Path(id): Path<String>,
) -> ApiResult<Response> {
    let source = catalog.clone();
    let build = app
        .with_hub(move |hub| source.current(&hub.store, &id))
        .await?;
    catalog.send(build).await
}

pub(super) fn routes(limits: &Arc<limits::Limits>) -> Router<App> {
    Router::new()
        .route("/download/", limits.route(Group::Read, get(page)))
        .route("/download/dev/", limits.route(Group::Read, get(page)))
        .route(
            "/download/latest.exe",
            limits.route(Group::Installer, get(latest)),
        )
        .route(
            "/download/dev/latest.exe",
            limits.route(Group::Installer, get(latest)),
        )
}

async fn published(app: App, dev: bool) -> ApiResult<Option<Package>> {
    app.with_hub(move |hub| {
        let (_, release) = hub
            .store
            .latest(if dev { "download-dev" } else { "download-user" })?;
        Ok(hub.store.packages()?.into_iter().find(|p| {
            Some(&p.build.id) == release.as_ref()
                && p.build.expires > now_ms()
                && p.audience == if dev { "dev" } else { "user" }
        }))
    })
    .await
}

async fn latest(
    State(app): State<App>,
    Extension(catalog): Extension<Arc<Catalog>>,
    OriginalUri(uri): OriginalUri,
) -> ApiResult<Response> {
    let p = published(app, uri.path().contains("/dev/"))
        .await?
        .ok_or_else(ApiError::not_found)?;
    catalog.send(p.build).await
}

async fn page(State(app): State<App>, OriginalUri(uri): OriginalUri) -> ApiResult<Response> {
    let dev = uri.path().contains("/dev/");
    let package = published(app, dev).await?;
    let release = if let Some(p) = package {
        let b = p.build;
        let notes = p
            .notes
            .replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;");
        format!(
            r#"<h2>최신 버전 {}</h2><p class="notes">{notes}</p><a href="latest.exe" download>Windows용 다운로드 ↓</a>
        <small>EXE · {:.1} MB · SHA-256</small><code>{}</code>"#,
            b.id,
            b.size as f64 / 1048576.,
            b.sha256
        )
    } else {
        "<p>현재 받을 수 있는 설치 파일이 없습니다. 배포 담당자에게 문의하세요.</p>".into()
    };
    let page = include_str!("download.html")
        .replace(
            "{{audience}}",
            if dev {
                "개발용 · DEV · 회사 코드 서명 미보증"
            } else {
                "일반 사용자용 · QA"
            },
        )
        .replace("{{release}}", &release);
    Ok(([(header::CACHE_CONTROL,"no-store"),(header::CONTENT_SECURITY_POLICY,"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'"),
        (header::REFERRER_POLICY,"no-referrer")],Html(page)).into_response())
}
