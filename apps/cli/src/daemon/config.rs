use anyhow::{Result, anyhow};
use serde_json::{Value, json};
use std::{
    path::{Path, PathBuf},
    sync::{
        Mutex, OnceLock,
        atomic::{AtomicU64, Ordering},
    },
    time::Duration,
};

use crate::model_registry::{AppConfig, ModelRef};

use super::{
    client::{DaemonClient, RpcFailure, validate_product_build},
    resolve::{connect_daemon, resolve_server_data_dir},
};

#[derive(Clone, Debug, PartialEq, Eq)]
struct PooledClientKey {
    data_dir: PathBuf,
    workspace_root: PathBuf,
}

struct PooledConfigClient {
    key: PooledClientKey,
    client: DaemonClient,
}

static CONFIG_RPC_POOL: OnceLock<Mutex<Option<PooledConfigClient>>> = OnceLock::new();
static NEXT_CONFIG_CLIENT_SEQ: AtomicU64 = AtomicU64::new(1);

pub(super) fn primary_runtime_client_id() -> String {
    format!("cli-{}", std::process::id())
}

pub(super) fn next_config_client_id() -> String {
    let seq = NEXT_CONFIG_CLIENT_SEQ.fetch_add(1, Ordering::Relaxed);
    format!("cli-config-{}-{seq}", std::process::id())
}

pub(super) fn initialize_client_id(
    client: &mut DaemonClient,
    workspace_root: &Path,
    client_id: &str,
) -> Result<()> {
    client
        .call(
            "server.initialize",
            json!({
                "clientKind": "cli",
                "clientId": client_id,
                "workspaceRoot": workspace_root.to_string_lossy(),
            }),
        )
        .map(|_| ())
        .map_err(Into::into)
}

fn config_rpc_pool() -> &'static Mutex<Option<PooledConfigClient>> {
    CONFIG_RPC_POOL.get_or_init(|| Mutex::new(None))
}

fn current_pool_key(workspace_root: &Path) -> PooledClientKey {
    PooledClientKey {
        data_dir: resolve_server_data_dir(),
        workspace_root: workspace_root.to_path_buf(),
    }
}

/// Returns true only for read-only management RPCs that are safe to retry on a
/// fresh WebSocket connection after a mid-flight transport error.
pub(crate) fn is_idempotent_config_rpc(method: &str) -> bool {
    method.starts_with("host.list")
        || matches!(
            method,
            "host.getConfig"
                | "host.validateConfig"
                | "host.loadCliMetadata"
                | "host.gitStatus"
                | "host.gitWorktrees"
                | "session.listStored"
                | "session.loadStored"
                | "session.exportStored"
                | "provider.listCatalog"
                | "provider.listInstances"
                | "provider.models.list"
                | "remote.getState"
        )
}

/// Connects directly to the daemon (skipping redundant pre-connect TCP probes)
/// and completes the `server.connected` + `server.health` + `server.initialize` handshake.
pub(super) fn connect_initialized_client_with_id(
    workspace_root: &Path,
    client_id: &str,
) -> Result<DaemonClient> {
    let (instance, mut client) = connect_daemon(workspace_root)?;
    let hello = client
        .next_notification(Duration::from_secs(5))?
        .ok_or_else(|| anyhow!("daemon handshake timed out: server.connected not received"))?;
    if hello.get("method").and_then(Value::as_str) != Some("server.connected") {
        client.close();
        return Err(anyhow!(
            "daemon handshake failed: first frame was not server.connected"
        ));
    }
    let health = client
        .call("server.health", json!({}))
        .inspect_err(|_| client.close())?;
    validate_product_build(&health).inspect_err(|_| client.close())?;
    let health_instance_id = health
        .get("instanceId")
        .and_then(Value::as_str)
        .unwrap_or("");
    if health_instance_id != instance.instance_id {
        client.close();
        return Err(anyhow!(
            "daemon health instanceId does not match registry: expected {}, got {}",
            instance.instance_id,
            health_instance_id
        ));
    }
    initialize_client_id(&mut client, workspace_root, client_id).inspect_err(|_| client.close())?;
    Ok(client)
}

pub(super) fn connect_initialized_client(workspace_root: &Path) -> Result<DaemonClient> {
    connect_initialized_client_with_id(workspace_root, &primary_runtime_client_id())
}

/// Transfers ownership of an already-bootstrapped healthy config-RPC client for
/// `workspace_root` to `DaemonRuntime`, avoiding a duplicate WebSocket connection
/// and leaked background I/O threads on TUI/headless startup.
pub(super) fn take_pooled_config_client(workspace_root: &Path) -> Option<DaemonClient> {
    let key = current_pool_key(workspace_root);
    let mut guard = config_rpc_pool()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let matches = guard.as_ref().is_some_and(|existing| existing.key == key);
    if !matches {
        return None;
    }
    let mut pooled = guard.take()?;
    if pooled.client.is_healthy() {
        Some(pooled.client)
    } else {
        pooled.client.close();
        None
    }
}

/// Returns a healthy host-only client (no attached session) to the config-RPC pool
/// when the slot is empty so subsequent bootstrap RPCs reuse the same socket.
pub(super) fn return_pooled_config_client(workspace_root: &Path, mut client: DaemonClient) {
    if !client.is_healthy() {
        client.close();
        return;
    }
    let key = current_pool_key(workspace_root);
    let mut guard = config_rpc_pool()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if guard.is_none() {
        *guard = Some(PooledConfigClient { key, client });
    } else {
        client.close();
    }
}

/// Drops any cached config-RPC client after a daemon transport disconnect.
pub(super) fn discard_pooled_config_client() {
    let mut guard = config_rpc_pool()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(mut stale) = guard.take() {
        stale.client.close();
    }
}

/// Calls a management RPC without creating a session, reusing a persistent
/// per-workspace WebSocket connection across calls. Already-closed sockets are
/// discarded before sending, and mid-flight transport errors retry only known
/// idempotent read RPCs.
pub(crate) fn call_config_rpc(workspace_root: &Path, method: &str, params: Value) -> Result<Value> {
    let key = current_pool_key(workspace_root);
    let mut guard = config_rpc_pool()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());

    if let Some(existing) = guard.as_ref()
        && (existing.key != key || !existing.client.is_healthy())
        && let Some(mut stale) = guard.take()
    {
        stale.client.close();
    }

    if let Some(existing) = guard.as_mut() {
        match existing.client.call(method, params.clone()) {
            Ok(value) => return Ok(value),
            Err(failure @ RpcFailure::Domain(_)) => {
                // Domain or JSON-RPC application error: socket is healthy.
                return Err(failure.into());
            }
            Err(failure @ RpcFailure::Transport(_)) => {
                // Transport dropped mid-flight; discard stale socket and only retry
                // known idempotent read RPCs so mutating RPCs are never double-run.
                if let Some(mut stale) = guard.take() {
                    stale.client.close();
                }
                if !is_idempotent_config_rpc(method) {
                    return Err(failure.into());
                }
            }
        }
    }

    let mut client = connect_initialized_client_with_id(workspace_root, &next_config_client_id())?;
    let result = client.call(method, params);
    match result {
        Ok(value) => {
            *guard = Some(PooledConfigClient { key, client });
            Ok(value)
        }
        Err(failure) => {
            if failure.is_domain() {
                *guard = Some(PooledConfigClient { key, client });
            } else {
                client.close();
            }
            Err(failure.into())
        }
    }
}

fn resolved_entry_signature(config: &AppConfig, model_ref: Option<&ModelRef>) -> Option<Value> {
    let model_ref = model_ref?;
    if model_ref.is_empty() {
        return None;
    }
    let provider = config.find_provider_entry(&model_ref.provider_id)?;
    let manual_model = AppConfig::find_manual_model_in_provider(provider, &model_ref.name);
    let preferences = AppConfig::find_model_preferences_in_provider(provider, &model_ref.name);
    Some(json!({
        "id": provider.id,
        "extensionId": provider.extension_id,
        "provider": provider.provider,
        "enabled": provider.enabled,
        "config": provider.config,
        "credentials": provider.credentials,
        "manualModel": manual_model,
        "preferences": preferences,
    }))
}

pub(crate) fn transport_config_will_change(stored_config: &AppConfig, config: &AppConfig) -> bool {
    if stored_config.active_model != config.active_model {
        return true;
    }
    if resolved_entry_signature(stored_config, Some(&stored_config.active_model))
        != resolved_entry_signature(config, Some(&config.active_model))
    {
        return true;
    }

    if stored_config.image_generation_model != config.image_generation_model {
        return true;
    }
    if resolved_entry_signature(stored_config, stored_config.image_generation_model.as_ref())
        != resolved_entry_signature(config, config.image_generation_model.as_ref())
    {
        return true;
    }

    if stored_config.video_generation_model != config.video_generation_model {
        return true;
    }
    if resolved_entry_signature(stored_config, stored_config.video_generation_model.as_ref())
        != resolved_entry_signature(config, config.video_generation_model.as_ref())
    {
        return true;
    }

    if stored_config.secondary_language_model != config.secondary_language_model {
        return true;
    }
    resolved_entry_signature(
        stored_config,
        stored_config.secondary_language_model.as_ref(),
    ) != resolved_entry_signature(config, config.secondary_language_model.as_ref())
}

#[cfg(test)]
mod tests {
    use super::{is_idempotent_config_rpc, transport_config_will_change};
    use crate::model_registry::{
        AppConfig, ManualModelEntry, ModelPreferences, ModelRef, ProviderEntry,
    };
    use serde_json::{Map, json};

    fn base_config() -> AppConfig {
        AppConfig {
            providers: vec![ProviderEntry {
                id: "acme".to_string(),
                extension_id: Some("built-in/acme".to_string()),
                provider: Some("acme".to_string()),
                config: Some(Map::new()),
                manual_models: vec![ManualModelEntry {
                    name: "acme-manual".to_string(),
                    ..ManualModelEntry::default()
                }],
                ..ProviderEntry::default()
            }],
            active_model: ModelRef {
                provider_id: "acme".to_string(),
                name: "acme-catalog-1".to_string(),
            },
            ..AppConfig::default()
        }
    }

    #[test]
    fn transport_config_will_change_ignores_non_transport_edits() {
        let stored = base_config();
        let mut next = stored.clone();
        next.ui_locale = Some("zh-Hans-CN".to_string());
        next.tui = crate::ports::TuiMode::Fullscreen;
        next.extra.insert("theme".to_string(), json!("dark"));

        assert!(!transport_config_will_change(&stored, &next));
    }

    #[test]
    fn transport_config_will_change_detects_catalog_and_manual_model_changes() {
        let stored = base_config();

        let mut next = stored.clone();
        next.active_model = ModelRef {
            provider_id: "acme".to_string(),
            name: "acme-catalog-2".to_string(),
        };
        assert!(transport_config_will_change(&stored, &next));

        // Even when the active model is catalog-only (absent from manual_models),
        // preference and provider config edits must still trigger transport sync.
        let mut next = stored.clone();
        next.providers
            .iter_mut()
            .find(|provider| provider.id == "acme")
            .expect("provider")
            .model_preferences
            .insert(
                "acme-catalog-1".to_string(),
                ModelPreferences {
                    effort: Some("low".to_string()),
                    ..ModelPreferences::default()
                },
            );
        assert!(transport_config_will_change(&stored, &next));

        let mut next = stored.clone();
        next.providers
            .iter_mut()
            .find(|provider| provider.id == "acme")
            .expect("provider")
            .config = Some(Map::from_iter([("storedState".to_string(), json!(true))]));
        assert!(transport_config_will_change(&stored, &next));

        assert!(!transport_config_will_change(&stored, &stored.clone()));
    }

    #[test]
    fn idempotent_config_rpc_allows_reads_and_blocks_mutations() {
        for method in [
            "host.getConfig",
            "host.validateConfig",
            "host.loadCliMetadata",
            "host.listAutomations",
            "host.listWorkspaceTasks",
            "host.listExtensions",
            "host.gitStatus",
            "host.gitWorktrees",
            "session.listStored",
            "session.loadStored",
            "session.exportStored",
            "provider.listCatalog",
            "provider.listInstances",
            "provider.models.list",
            "remote.getState",
        ] {
            assert!(
                is_idempotent_config_rpc(method),
                "expected read-only RPC {method} to be retryable"
            );
        }

        for method in [
            "host.replaceConfig",
            "host.toggleAutomation",
            "host.runAutomation",
            "host.runWorkspaceTask",
            "host.writeSkillState",
            "provider.auth.poll",
            "provider.connect",
            "session.importStored",
        ] {
            assert!(
                !is_idempotent_config_rpc(method),
                "expected mutating RPC {method} not to be retried blindly"
            );
        }
    }

    #[test]
    fn pooled_config_client_hands_off_healthy_socket_and_rejects_closed() {
        use super::{
            discard_pooled_config_client, return_pooled_config_client, take_pooled_config_client,
        };
        use crate::daemon::{
            client::DaemonClient,
            ws::test_support::{accept_ws_handshake, read_client_frame},
        };
        use std::{net::TcpListener, path::PathBuf, thread};

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            accept_ws_handshake(&mut socket).unwrap();
            let _ = read_client_frame(&mut socket);
        });

        let workspace = PathBuf::from(format!("/spirit-pool-test-{}", std::process::id()));
        discard_pooled_config_client();
        let client = DaemonClient::connect("127.0.0.1", port, "tok").unwrap();
        return_pooled_config_client(&workspace, client);

        // Wrong workspace must not steal the pooled client.
        assert!(take_pooled_config_client(std::path::Path::new("/other-workspace")).is_none());

        // Matching workspace takes ownership of the healthy client (pool becomes empty).
        let mut taken = take_pooled_config_client(&workspace).expect("healthy pooled client");
        assert!(take_pooled_config_client(&workspace).is_none());

        // Closed clients must never be returned to the pool.
        taken.close();
        return_pooled_config_client(&workspace, taken);
        assert!(take_pooled_config_client(&workspace).is_none());
        server.join().unwrap();
    }

    #[test]
    fn config_client_ids_are_distinct_from_primary_runtime_client_id() {
        use super::{next_config_client_id, primary_runtime_client_id};

        let primary = primary_runtime_client_id();
        let c1 = next_config_client_id();
        let c2 = next_config_client_id();
        assert_ne!(c1, primary);
        assert_ne!(c2, primary);
        assert_ne!(c1, c2);
        assert!(c1.starts_with("cli-config-"));
    }
}
