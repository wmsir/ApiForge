use std::sync::OnceLock;
use std::time::Duration;

use reqwest::redirect::Policy;
use reqwest::Client;

use crate::error::ApiForgeError;

const POOL_MAX_IDLE_PER_HOST: usize = 32;
const POOL_IDLE_TIMEOUT: Duration = Duration::from_secs(60);

static CLIENT_FOLLOW_REDIRECTS: OnceLock<Client> = OnceLock::new();
static CLIENT_NO_REDIRECTS: OnceLock<Client> = OnceLock::new();
static CLIENT_INSECURE_FOLLOW: OnceLock<Client> = OnceLock::new();
static CLIENT_INSECURE_NO_REDIRECT: OnceLock<Client> = OnceLock::new();
static CLIENT_NO_PROXY: OnceLock<Client> = OnceLock::new();

pub fn clamped_timeout(timeout_ms: u64) -> Duration {
    Duration::from_millis(timeout_ms.clamp(500, 300_000))
}

fn create_client_inner(
    timeout: Option<Duration>,
    follow_redirects: bool,
    no_proxy: bool,
    verify_tls: bool,
) -> Result<Client, ApiForgeError> {
    let policy = if follow_redirects { Policy::limited(10) } else { Policy::none() };
    let mut builder = Client::builder()
        .redirect(policy)
        .pool_max_idle_per_host(POOL_MAX_IDLE_PER_HOST)
        .pool_idle_timeout(POOL_IDLE_TIMEOUT)
        .user_agent(concat!("ApiForge/", env!("CARGO_PKG_VERSION")));
    if !verify_tls {
        builder = builder.danger_accept_invalid_certs(true);
    }
    if let Some(t) = timeout {
        builder = builder.timeout(t);
    }
    if no_proxy {
        builder = builder.no_proxy();
    }
    builder
        .build()
        .map_err(|e| ApiForgeError::Http(format!("failed to create HTTP client: {e}")))
}

fn get_or_init_client(
    slot: &'static OnceLock<Client>,
    follow_redirects: bool,
    no_proxy: bool,
    verify_tls: bool,
) -> Result<&'static Client, ApiForgeError> {
    if let Some(client) = slot.get() {
        return Ok(client);
    }
    let _ = slot.set(create_client_inner(None, follow_redirects, no_proxy, verify_tls)?);
    slot.get()
        .ok_or_else(|| ApiForgeError::Http("shared HTTP client unavailable".into()))
}

pub fn shared_client_with_tls(
    follow_redirects: bool,
    verify_tls: bool,
) -> Result<&'static Client, ApiForgeError> {
    let slot = match (follow_redirects, verify_tls) {
        (true, true) => &CLIENT_FOLLOW_REDIRECTS,
        (false, true) => &CLIENT_NO_REDIRECTS,
        (true, false) => &CLIENT_INSECURE_FOLLOW,
        (false, false) => &CLIENT_INSECURE_NO_REDIRECT,
    };
    get_or_init_client(slot, follow_redirects, false, verify_tls)
}

pub fn shared_client(follow_redirects: bool) -> Result<&'static Client, ApiForgeError> {
    shared_client_with_tls(follow_redirects, true)
}

pub fn shared_no_proxy_client() -> Result<&'static Client, ApiForgeError> {
    get_or_init_client(&CLIENT_NO_PROXY, true, true, true)
}

pub fn build_client(timeout_ms: u64, follow_redirects: bool) -> Result<Client, ApiForgeError> {
    create_client_inner(Some(clamped_timeout(timeout_ms)), follow_redirects, false, true)
}
