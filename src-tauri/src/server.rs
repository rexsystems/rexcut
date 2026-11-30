//! Loopback HTTP server that streams local media to the webview.
//!
//! A plain HTTP server with Range support behaves the same in WebView2,
//! WKWebView and WebKitGTK, which is not true of custom URI schemes for
//! `<video>` playback. Only registered files are served, and every URL
//! carries a random per-session token.

use std::collections::HashMap;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use axum::Router;
use axum::body::Body;
use axum::extract::{Path as UrlPath, State};
use axum::http::{Request, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use parking_lot::RwLock;
use tower::ServiceExt;
use tower_http::cors::CorsLayer;
use tower_http::services::ServeFile;

pub struct MediaServer {
    addr: SocketAddr,
    token: String,
    files: RwLock<HashMap<String, PathBuf>>,
}

impl MediaServer {
    pub async fn start() -> anyhow::Result<Arc<Self>> {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let addr = listener.local_addr()?;
        let seed = format!("{:?}{}{:?}", std::time::SystemTime::now(), std::process::id(), addr);
        let token = blake3::hash(seed.as_bytes()).to_hex()[..32].to_string();

        let server = Arc::new(Self { addr, token, files: RwLock::new(HashMap::new()) });
        let app = Router::new()
            .route("/m/{token}/{key}", get(serve))
            .layer(CorsLayer::permissive())
            .with_state(server.clone());
        tokio::spawn(async move {
            if let Err(e) = axum::serve(listener, app).await {
                eprintln!("media server stopped: {e}");
            }
        });
        Ok(server)
    }

    /// Makes `path` reachable and returns its URL. Registering twice is cheap and returns the same URL.
    pub fn register(&self, path: &Path) -> String {
        let ext = path.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
        let key = format!("{}.{ext}", &blake3::hash(path.to_string_lossy().as_bytes()).to_hex()[..20]);
        self.files.write().insert(key.clone(), path.to_path_buf());
        format!("http://{}/m/{}/{key}", self.addr, self.token)
    }
}

async fn serve(
    State(s): State<Arc<MediaServer>>,
    UrlPath((token, key)): UrlPath<(String, String)>,
    req: Request<Body>,
) -> Response {
    if token != s.token {
        return StatusCode::FORBIDDEN.into_response();
    }
    let Some(path) = s.files.read().get(&key).cloned() else {
        return StatusCode::NOT_FOUND.into_response();
    };
    match ServeFile::new(path).oneshot(req).await {
        Ok(res) => res.map(Body::new).into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}
