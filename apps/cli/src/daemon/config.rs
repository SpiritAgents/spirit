use anyhow::{Result, anyhow};
use serde_json::{Value, json};
use std::{path::Path, time::Duration};

use crate::model_registry::{AppConfig, ModelRef};

use super::{
    client::{DaemonClient, validate_product_build},
    resolve::{ensure_daemon, is_loopback_host},
};

/// Calls a management RPC without creating a session. Used during bootstrap,
/// before a full DaemonRuntime exists.
pub(crate) fn call_config_rpc(workspace_root: &Path, method: &str, params: Value) -> Result<Value> {
    let (instance, token) = ensure_daemon(workspace_root)?;
    if !is_loopback_host(&instance.host) {
        return Err(anyhow!("daemon host must be loopback: {}", instance.host));
    }
    let mut client = DaemonClient::connect(&instance.host, instance.port, &token)?;
    let hello = client
        .next_notification(Duration::from_secs(5))?
        .ok_or_else(|| anyhow!("daemon handshake timed out: server.connected not received"))?;
    if hello.get("method").and_then(Value::as_str) != Some("server.connected") {
        return Err(anyhow!(
            "daemon handshake failed: first frame was not server.connected"
        ));
    }
    validate_product_build(&client.call("server.health", json!({}))?)?;
    client.call(
        "server.initialize",
        json!({
            "clientKind": "cli",
            "clientId": format!("cli-config-{}", std::process::id()),
            "workspaceRoot": workspace_root.to_string_lossy(),
        }),
    )?;
    let result = client.call(method, params);
    client.close();
    result
}

/// Best-effort local browser open for `open-url` headless authorization steps.
pub(crate) fn open_url_in_os(url: &str) -> Result<()> {
    let trimmed = url.trim();
    if !(trimmed.starts_with("https://") || trimmed.starts_with("http://")) {
        return Err(anyhow!("unsupported authorization URL scheme"));
    }

    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("cmd")
            .args(["/C", "start", "", trimmed])
            .spawn()?;
        return Ok(());
    }

    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open").arg(trimmed).spawn()?;
        return Ok(());
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(trimmed)
            .spawn()?;
        return Ok(());
    }

    #[allow(unreachable_code)]
    Err(anyhow!("opening URLs is not supported on this platform"))
}

fn resolved_entry_signature(config: &AppConfig, model_ref: Option<&ModelRef>) -> Option<Value> {
    let model_ref = model_ref?;
    if model_ref.is_empty() {
        return None;
    }
    let provider = config.find_provider_entry(&model_ref.provider_id)?;
    let model = AppConfig::find_model_entry_in_provider(provider, &model_ref.name)?;
    Some(json!({
        "id": provider.id,
        "extensionId": provider.extension_id,
        "provider": provider.provider,
        "enabled": provider.enabled,
        "config": provider.config,
        "credentials": provider.credentials,
        "model": model,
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
    use super::transport_config_will_change;
    use crate::model_registry::{AppConfig, ModelEntry, ModelRef, ProviderEntry};
    use serde_json::{Map, json};

    fn base_config() -> AppConfig {
        AppConfig {
            providers: vec![ProviderEntry {
                id: "acme".to_string(),
                extension_id: Some("built-in/acme".to_string()),
                provider: Some("acme".to_string()),
                config: Some(Map::new()),
                models: ["acme-1", "acme-2"]
                    .iter()
                    .map(|name| ModelEntry {
                        name: (*name).to_string(),
                        ..ModelEntry::default()
                    })
                    .collect(),
                ..ProviderEntry::default()
            }],
            active_model: ModelRef {
                provider_id: "acme".to_string(),
                name: "acme-1".to_string(),
            },
            ..AppConfig::default()
        }
    }

    #[test]
    fn transport_config_will_change_ignores_non_transport_edits() {
        let stored = base_config();
        let mut next = stored.clone();
        next.ui_locale = Some("zh-Hans-CN".to_string());
        next.tui = "fullscreen".to_string();
        next.extra.insert("theme".to_string(), json!("dark"));

        assert!(!transport_config_will_change(&stored, &next));
    }

    #[test]
    fn transport_config_will_change_detects_profile_changes() {
        let stored = base_config();

        let mut next = stored.clone();
        next.active_model = ModelRef {
            provider_id: "acme".to_string(),
            name: "acme-2".to_string(),
        };
        assert!(transport_config_will_change(&stored, &next));

        let mut next = stored.clone();
        next.providers
            .iter_mut()
            .find(|provider| provider.id == "acme")
            .expect("provider")
            .models[0]
            .effort = Some("low".to_string());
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
}
