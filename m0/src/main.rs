//! `cargo run` starts M0 on 0.0.0.0:3000. `PORT` and `BIND` override the listener.
//!
//! Binding every interface is deliberate: a room whose QR code only resolves to `127.0.0.1`
//! cannot be joined from a phone. Set `BIND=127.0.0.1` to keep it on this machine.

use commonwave_m0::server::{app, local_ipv4, AppState};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let port = std::env::var("PORT")
        .ok()
        .and_then(|value| value.parse::<u16>().ok())
        .unwrap_or(3000);
    let host = std::env::var("BIND").unwrap_or_else(|_| "0.0.0.0".to_owned());

    let listener = tokio::net::TcpListener::bind((host.as_str(), port)).await?;
    let bound = listener.local_addr()?;

    println!("listentogether listening on {bound}");
    println!("  local   http://127.0.0.1:{port}");
    for address in local_ipv4() {
        println!("  network http://{address}:{port}   <- phones on the same Wi-Fi");
    }
    if bound.ip().is_loopback() {
        println!("  (loopback only: set BIND=0.0.0.0 to let other devices join)");
    }

    let mut state = AppState::new();
    if let Ok(token) = std::env::var("COMMONWAVE_ADMIN_TOKEN") {
        if token.trim().is_empty() {
            println!("  admin history disabled (COMMONWAVE_ADMIN_TOKEN is empty)");
        } else {
            println!("  admin history at /api/rooms/{{code}}/history (token protected)");
            state = state.with_admin_token(token);
        }
    } else {
        println!("  admin history disabled (set COMMONWAVE_ADMIN_TOKEN to enable)");
    }

    if let Ok(raw) = std::env::var("COMMONWAVE_ALLOWED_ORIGINS") {
        state = state.with_origins(commonwave_m0::guard::parse_origins(&raw));
    }
    let trust_proxy =
        commonwave_m0::server::is_truthy(std::env::var("COMMONWAVE_TRUST_PROXY").ok().as_deref());
    if trust_proxy {
        println!("  client IPs read from the proxy header (COMMONWAVE_TRUST_PROXY)");
    }
    state = state.with_trust_proxy(trust_proxy);

    // Render's free plan sleeps after 15 min without inbound traffic. Render sets
    // RENDER_EXTERNAL_URL; pinging it every 10 min goes through Render's edge and keeps us awake.
    if let Ok(base) =
        std::env::var("COMMONWAVE_KEEPALIVE_URL").or_else(|_| std::env::var("RENDER_EXTERNAL_URL"))
    {
        let url = format!("{}/health", base.trim_end_matches('/'));
        println!("  keep-alive: {url} every 10 min");
        tokio::spawn(keep_alive(url));
    }

    let service = app(state).into_make_service_with_connect_info::<std::net::SocketAddr>();
    // LAN HTTPS for phone testing: build with `--features tls` and point these at a cert/key.
    #[cfg(feature = "tls")]
    if let (Ok(cert), Ok(key)) = (
        std::env::var("COMMONWAVE_TLS_CERT"),
        std::env::var("COMMONWAVE_TLS_KEY"),
    ) {
        let config = axum_server::tls_rustls::RustlsConfig::from_pem_file(cert, key).await?;
        println!("  https enabled: use https:// in the addresses above");
        axum_server::from_tcp_rustls(listener.into_std()?, config)
            .serve(service)
            .await?;
        return Ok(());
    }
    axum::serve(listener, service).await?;
    Ok(())
}

async fn keep_alive(url: String) {
    let mut tick = tokio::time::interval(std::time::Duration::from_secs(600));
    let mut reported = false;
    loop {
        tick.tick().await;
        let target = url.clone();
        let ok = tokio::task::spawn_blocking(move || {
            ureq::get(&target)
                .timeout(std::time::Duration::from_secs(20))
                .call()
                .is_ok()
        })
        .await
        .unwrap_or(false);
        if !ok {
            eprintln!("keep-alive ping to {url} failed; will retry in 10 min");
        } else if !reported {
            println!("  keep-alive ping ok");
            reported = true;
        }
    }
}
