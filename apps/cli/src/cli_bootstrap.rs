use anyhow::{Result, anyhow};
use rust_i18n::t;

use crate::{
    adapters::DaemonConfigStore,
    daemon::DaemonRuntime,
    host_protocol::ProviderInspectedInstance,
    locale::{self, available_ui_locales_csv, parse_ui_locale},
    model_registry::{
        AppConfig, ModelRef, find_model_refs_by_name_in_instances, list_model_refs_from_instances,
        model_ref_exists_in_instances, parse_model_ref_selector_from_instances,
    },
    ports::{ApprovalLevel, ConfigStore, TuiMode},
    runtime_handle::RuntimeHandle,
};

#[derive(Clone, Debug, Default)]
pub struct GlobalCliOptions {
    pub model: Option<String>,
    pub approval: Option<ApprovalLevel>,
    pub language: Option<String>,
    /// Process-only TUI layout override (`inline` / `fullscreen`); not written to config.
    pub tui: Option<TuiMode>,
}

pub fn list_model_ids_from_instances(instances: &[ProviderInspectedInstance]) -> Vec<String> {
    list_model_refs_from_instances(instances)
        .into_iter()
        .map(|model| model.name)
        .collect()
}

pub fn available_models_csv_from_instances(instances: &[ProviderInspectedInstance]) -> String {
    list_model_ids_from_instances(instances).join(", ")
}

pub fn model_not_found_message_from_instances(
    name: &str,
    instances: &[ProviderInspectedInstance],
) -> String {
    t!(
        "cli.model.not_found",
        name = name,
        available = available_models_csv_from_instances(instances)
    )
    .into_owned()
}

pub fn resolve_model_ref_selector_from_instances(
    selector: &str,
    instances: &[ProviderInspectedInstance],
) -> Result<ModelRef> {
    let trimmed = selector.trim();
    if trimmed.is_empty() {
        return Err(anyhow!("{}", t!("cli.model.selector_empty")));
    }

    match parse_model_ref_selector_from_instances(instances, trimmed) {
        Ok(model_ref) => Ok(model_ref),
        Err(err) => {
            let selector_failed = || {
                anyhow!(
                    "{}",
                    t!(
                        "cli.model.selector_failed",
                        err = err.clone(),
                        available = available_models_csv_from_instances(instances)
                    )
                )
            };

            // Invalid syntax (e.g. "::name", "provider::") must not be reported as "not found".
            if let Some((provider_id, name)) = trimmed.split_once("::") {
                if provider_id.trim().is_empty() || name.trim().is_empty() {
                    return Err(selector_failed());
                }
                let model_ref = ModelRef {
                    provider_id: provider_id.trim().to_string(),
                    name: name.trim().to_string(),
                };
                if !model_ref_exists_in_instances(instances, &model_ref) {
                    return Err(anyhow!(
                        "{}",
                        model_not_found_message_from_instances(trimmed, instances)
                    ));
                }
                return Err(selector_failed());
            }

            if find_model_refs_by_name_in_instances(instances, trimmed).is_empty() {
                return Err(anyhow!(
                    "{}",
                    model_not_found_message_from_instances(trimmed, instances)
                ));
            }
            // Ambiguous name or other selector errors.
            Err(selector_failed())
        }
    }
}

/// Load config, apply `--language` (persist), then `--model` (persist). Locale is set before
/// any further CLI output. Does not touch approval (needs a live runtime).
pub fn bootstrap_config(options: &GlobalCliOptions) -> Result<AppConfig> {
    let config_store = DaemonConfigStore;
    let mut config = config_store.load()?;

    // Apply locale from env/config first so unknown --language errors are localized.
    locale::apply_ui_locale(&config);

    if let Some(raw) = options.language.as_deref() {
        let Some(normalized) = parse_ui_locale(raw) else {
            return Err(anyhow!(
                "{}",
                t!(
                    "cli.language.unsupported",
                    code = raw,
                    available = available_ui_locales_csv()
                )
            ));
        };
        config.ui_locale = Some(normalized.clone());
        config_store.save(&config)?;
        rust_i18n::set_locale(&normalized);
    }

    if let Some(model) = options.model.as_deref() {
        apply_active_model(model, &mut config, &config_store)?;
    }

    Ok(config)
}

pub fn apply_active_model_with_instances(
    selector: &str,
    instances: &[ProviderInspectedInstance],
    config: &mut AppConfig,
    config_store: &dyn ConfigStore,
) -> Result<()> {
    let model_ref = resolve_model_ref_selector_from_instances(selector, instances)?;
    config.active_model = model_ref;
    config_store.save(config)?;
    Ok(())
}

pub fn apply_active_model(
    selector: &str,
    config: &mut AppConfig,
    config_store: &dyn ConfigStore,
) -> Result<()> {
    let trimmed = selector.trim();
    if trimmed.is_empty() {
        return Err(anyhow!("{}", t!("cli.model.selector_empty")));
    }
    let workspace_root = std::env::current_dir()?;
    let mut runtime = DaemonRuntime::new_host_only(workspace_root)?;
    let listed = runtime.provider_list_instances_warmed(None)?;
    apply_active_model_with_instances(trimmed, &listed.instances, config, config_store)
}

pub fn apply_approval_level(runtime: &mut RuntimeHandle, level: ApprovalLevel) -> Result<()> {
    runtime.set_approval_level(level)
}

pub fn resolve_session_tui_mode(options: &GlobalCliOptions, config: &AppConfig) -> TuiMode {
    options.tui.unwrap_or(config.tui)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::host_protocol::ProviderInspectedModel;
    use crate::model_registry::ProviderEntry;

    fn instances_with_models(names: &[&str]) -> Vec<ProviderInspectedInstance> {
        vec![ProviderInspectedInstance {
            id: "g".to_string(),
            extension_id: "built-in/g".to_string(),
            provider: "g".to_string(),
            label: None,
            enabled: true,
            status: "ready".to_string(),
            unavailable_reason: None,
            unavailable_detail: None,
            contribution: None,
            credentials_configured: true,
            config_errors: Vec::new(),
            models: names
                .iter()
                .map(|name| ProviderInspectedModel {
                    name: (*name).to_string(),
                    in_catalog: true,
                    is_manual: false,
                    preferences: None,
                    manual_profile: None,
                    profile: None,
                    profile_source: "catalog".to_string(),
                    knobs_error: None,
                    knobs_error_field: None,
                })
                .collect(),
            catalog: None,
        }]
    }

    fn config_with_provider() -> AppConfig {
        AppConfig {
            active_model: ModelRef {
                provider_id: "g".to_string(),
                name: "alpha".to_string(),
            },
            providers: vec![ProviderEntry {
                id: "g".to_string(),
                extension_id: Some("built-in/g".to_string()),
                provider: Some("g".to_string()),
                ..ProviderEntry::default()
            }],
            ..AppConfig::default()
        }
    }

    struct NoopConfigStore;

    impl ConfigStore for NoopConfigStore {
        fn load(&self) -> Result<AppConfig> {
            unreachable!("load unused in apply_active_model tests")
        }

        fn save(&self, _config: &AppConfig) -> Result<()> {
            Ok(())
        }
    }

    #[test]
    fn apply_active_model_keeps_invalid_selector_distinct_from_not_found() {
        rust_i18n::set_locale("en-US");
        let instances = instances_with_models(&["alpha", "beta"]);
        let mut config = config_with_provider();
        let err =
            apply_active_model_with_instances("::name", &instances, &mut config, &NoopConfigStore)
                .unwrap_err()
                .to_string();
        assert!(
            err.contains("invalid model id"),
            "expected invalid selector error, got: {err}"
        );
        assert!(
            !err.contains("Model not found"),
            "invalid syntax must not be reported as not found: {err}"
        );

        // Catalog models resolve via inspected instances even when local manual_models is empty.
        apply_active_model_with_instances("beta", &instances, &mut config, &NoopConfigStore)
            .expect("catalog model switches cleanly");
        assert_eq!(
            config.active_model,
            ModelRef {
                provider_id: "g".to_string(),
                name: "beta".to_string(),
            }
        );
    }
}
