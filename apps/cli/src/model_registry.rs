use crate::{
    host_protocol::{ProviderInspectedInstance, ProviderInspectedModel},
    mcp::spirit_data_dir,
    ports::{TuiMode, deserialize_tui_mode_or_default},
};
use anyhow::{Result, anyhow};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::{
    collections::{BTreeMap, HashMap},
    path::PathBuf,
};

pub const SPIRIT_CONFIG_SCHEMA_VERSION: u64 = 1;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ModelRef {
    #[serde(rename = "providerId", default)]
    pub provider_id: String,
    #[serde(default)]
    pub name: String,
}

impl ModelRef {
    pub fn empty() -> Self {
        Self {
            provider_id: String::new(),
            name: String::new(),
        }
    }

    pub fn is_empty(&self) -> bool {
        self.provider_id.trim().is_empty() || self.name.trim().is_empty()
    }
}

pub fn model_ref_key(model_ref: &ModelRef) -> String {
    format!("{}::{}", model_ref.provider_id, model_ref.name)
}

/// External keyring reference inside a `credentials` slot channel.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct KeyringReference {
    pub service: String,
    pub account: String,
}

/// One `credentials` slot declaration; resolution order is `value` -> `env` -> `keyring`, then
/// the internal keyring account `provider::{instanceId}::{slot}`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct CredentialSlot {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub env: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub keyring: Option<KeyringReference>,
    #[serde(flatten, default, skip_serializing_if = "Map::is_empty")]
    pub extra: Map<String, Value>,
}

/// User-declared manual model entry persisted under `providers[].manualModels[]`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct ManualModelEntry {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile: Option<Value>,
    #[serde(flatten, default, skip_serializing_if = "Map::is_empty")]
    pub extra: Map<String, Value>,
}

/// Per-model user preferences persisted under `providers[].modelPreferences[modelName]`.
/// Objective model capabilities live in the Daemon model catalog and are read via
/// `provider.listInstances`, never mirrored here.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct ModelPreferences {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    #[serde(
        rename = "thinkingEnabled",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub thinking_enabled: Option<bool>,
    #[serde(
        rename = "serviceTier",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub service_tier: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile: Option<Value>,
    #[serde(flatten, default, skip_serializing_if = "Map::is_empty")]
    pub extra: Map<String, Value>,
}

/// Read-only view of `config.json` provider instances. Route provider changes through
/// `provider.*` RPCs so `host.replaceConfig` cannot overwrite them.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct ProviderEntry {
    pub id: String,
    #[serde(
        rename = "extensionId",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub extension_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub enabled: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub config: Option<Map<String, Value>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub credentials: Option<BTreeMap<String, CredentialSlot>>,
    #[serde(
        default,
        rename = "manualModels",
        skip_serializing_if = "Vec::is_empty"
    )]
    pub manual_models: Vec<ManualModelEntry>,
    #[serde(
        default,
        rename = "modelPreferences",
        skip_serializing_if = "BTreeMap::is_empty"
    )]
    pub model_preferences: BTreeMap<String, ModelPreferences>,
    #[serde(flatten, default, skip_serializing_if = "Map::is_empty")]
    pub extra: Map<String, Value>,
}

/// Opt-out toggle for a built-in web tool: only an explicit `"enabled": false`
/// hides the tool; a missing key keeps the default (on).
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct AgentsWebToolToggleConfig {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub enabled: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct AgentsConfig {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lsp: Option<Value>,
    #[serde(rename = "webFetch", default, skip_serializing_if = "Option::is_none")]
    pub web_fetch: Option<AgentsWebToolToggleConfig>,
    #[serde(flatten, default, skip_serializing_if = "Map::is_empty")]
    pub extra: Map<String, Value>,
}

/// Action a single permission rule applies when its pattern matches; values are
/// the lowercase strings stored in config.json.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PermissionRuleAction {
    Allow,
    Ask,
    Deny,
}

/// Three-state permission allowlist stored in config.json under `permission`.
/// The CLI only round-trips the shape; rule evaluation stays daemon-side.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct PermissionConfig {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shell: Option<HashMap<String, PermissionRuleAction>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub read_file: Option<HashMap<String, PermissionRuleAction>>,
}

/// Only an explicit `agents.webFetch.enabled = false` hides `web_fetch`.
pub fn resolve_cli_web_fetch_enabled(config: &AppConfig) -> bool {
    config
        .agents
        .web_fetch
        .as_ref()
        .and_then(|toggle| toggle.enabled)
        != Some(false)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppConfig {
    #[serde(rename = "schemaVersion", default = "default_schema_version")]
    pub schema_version: u64,
    #[serde(rename = "providers", default)]
    pub providers: Vec<ProviderEntry>,
    #[serde(
        rename = "activeModel",
        default = "ModelRef::empty",
        skip_serializing_if = "ModelRef::is_empty"
    )]
    pub active_model: ModelRef,
    #[serde(rename = "uiLocale", default, skip_serializing_if = "Option::is_none")]
    pub ui_locale: Option<String>,
    #[serde(default, deserialize_with = "deserialize_tui_mode_or_default")]
    pub tui: TuiMode,
    #[serde(default)]
    pub agents: AgentsConfig,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permission: Option<PermissionConfig>,
    #[serde(flatten, default, skip_serializing_if = "Map::is_empty")]
    pub extra: Map<String, Value>,
}

fn default_schema_version() -> u64 {
    SPIRIT_CONFIG_SCHEMA_VERSION
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            schema_version: SPIRIT_CONFIG_SCHEMA_VERSION,
            providers: vec![],
            active_model: ModelRef::empty(),
            ui_locale: None,
            tui: TuiMode::default(),
            agents: AgentsConfig::default(),
            permission: None,
            extra: Map::new(),
        }
    }
}

impl AppConfig {
    pub fn active_model_name(&self) -> &str {
        self.active_model.name.as_str()
    }

    pub fn active_model_context_length(&self) -> Option<u64> {
        let provider = self.find_provider_entry(&self.active_model.provider_id)?;
        let model_name = self.active_model.name.as_str();
        let pref_ctx = Self::find_model_preferences_in_provider(provider, model_name)
            .and_then(|prefs| prefs.profile.as_ref())
            .and_then(|profile| profile.get("contextLength"))
            .and_then(Value::as_u64)
            .filter(|&value| value > 0);
        if pref_ctx.is_some() {
            return pref_ctx;
        }
        Self::find_manual_model_in_provider(provider, model_name)
            .and_then(|manual| manual.profile.as_ref())
            .and_then(|profile| profile.get("contextLength"))
            .and_then(Value::as_u64)
            .filter(|&value| value > 0)
    }

    /// Serializes non-provider config fields for `host.replaceConfig`, stripping `providers`
    /// so the CLI never overwrites or mutates `providers[]` outside `provider.*` RPCs.
    pub fn serialize_non_provider_config(&self) -> Result<Value> {
        let mut value = serde_json::to_value(self)?;
        let Some(object) = value.as_object_mut() else {
            return Err(anyhow!("AppConfig did not serialize to a JSON object"));
        };
        object.remove("providers");
        Ok(value)
    }

    pub fn find_provider_entry(&self, provider_id: &str) -> Option<&ProviderEntry> {
        let normalized = provider_id.trim();
        if normalized.is_empty() {
            return None;
        }
        self.providers.iter().find(|entry| entry.id == normalized)
    }

    pub fn provider_exists(&self, provider_id: &str) -> bool {
        self.find_provider_entry(provider_id).is_some()
    }

    pub fn find_manual_model_in_provider<'a>(
        provider: &'a ProviderEntry,
        name: &str,
    ) -> Option<&'a ManualModelEntry> {
        let normalized = name.trim();
        if normalized.is_empty() {
            return None;
        }
        provider
            .manual_models
            .iter()
            .find(|model| model.name == normalized)
    }

    pub fn find_model_preferences_in_provider<'a>(
        provider: &'a ProviderEntry,
        name: &str,
    ) -> Option<&'a ModelPreferences> {
        let normalized = name.trim();
        if normalized.is_empty() {
            return None;
        }
        provider.model_preferences.get(normalized)
    }

    /// Coarse local check when Daemon inspected instances are unavailable: confirms a
    /// non-empty active model reference points to an existing provider instance.
    /// Callers with Daemon access should verify real availability with
    /// [`model_ref_is_sendable_in_instances`].
    pub fn has_sendable_active_model(&self) -> bool {
        !self.active_model.is_empty() && self.provider_exists(&self.active_model.provider_id)
    }
}

pub(crate) fn model_display_title(model: &ProviderInspectedModel) -> &str {
    model
        .profile
        .as_ref()
        .and_then(|profile| profile.display_name.as_deref())
        .map(str::trim)
        .filter(|title| !title.is_empty())
        .unwrap_or(&model.name)
}

pub(crate) fn models_in_display_order(
    models: &[ProviderInspectedModel],
) -> impl Iterator<Item = &ProviderInspectedModel> {
    let mut rows: Vec<_> = models
        .iter()
        .map(|model| (model_display_title(model).to_lowercase(), model))
        .collect();
    // Match JavaScript's UTF-16 string comparison in modelsInDisplayOrder.
    rows.sort_by(|(a, left), (b, right)| {
        a.encode_utf16()
            .cmp(b.encode_utf16())
            .then_with(|| left.name.encode_utf16().cmp(right.name.encode_utf16()))
    });
    rows.into_iter().map(|(_, model)| model)
}

pub fn list_model_refs_from_instances(instances: &[ProviderInspectedInstance]) -> Vec<ModelRef> {
    let mut refs = Vec::new();
    for instance in instances {
        for model in models_in_display_order(&instance.models) {
            refs.push(ModelRef {
                provider_id: instance.id.clone(),
                name: model.name.clone(),
            });
        }
    }
    refs
}

pub fn find_model_refs_by_name_in_instances(
    instances: &[ProviderInspectedInstance],
    name: &str,
) -> Vec<ModelRef> {
    let normalized = name.trim();
    if normalized.is_empty() {
        return Vec::new();
    }
    let mut refs = Vec::new();
    for instance in instances {
        for model in &instance.models {
            if model.name == normalized {
                refs.push(ModelRef {
                    provider_id: instance.id.clone(),
                    name: model.name.clone(),
                });
            }
        }
    }
    refs
}

pub fn find_inspected_model<'a>(
    instances: &'a [ProviderInspectedInstance],
    model_ref: &ModelRef,
) -> Option<(&'a ProviderInspectedInstance, &'a ProviderInspectedModel)> {
    if model_ref.is_empty() {
        return None;
    }
    let provider_id = model_ref.provider_id.trim();
    let name = model_ref.name.trim();
    let instance = instances.iter().find(|inst| inst.id == provider_id)?;
    let model = instance.models.iter().find(|model| model.name == name)?;
    Some((instance, model))
}

pub fn model_ref_exists_in_instances(
    instances: &[ProviderInspectedInstance],
    model_ref: &ModelRef,
) -> bool {
    find_inspected_model(instances, model_ref).is_some()
}

pub fn supports_conversation_model(
    instance: &ProviderInspectedInstance,
    model: &ProviderInspectedModel,
) -> bool {
    let provider = instance.contribution.as_ref();
    let language_models = provider.is_none_or(|provider| provider.supports_language_models());
    let Some(profile) = &model.profile else {
        return model.is_manual && language_models;
    };
    profile.capabilities.iter().any(|id| {
        (language_models && id == "languageModel")
            || provider.is_some_and(|provider| {
                provider
                    .model_capabilities
                    .iter()
                    .any(|capability| capability.id == *id)
            })
    })
}

pub fn model_ref_is_sendable_in_instances(
    instances: &[ProviderInspectedInstance],
    model_ref: &ModelRef,
) -> bool {
    if model_ref.is_empty() {
        return false;
    }
    let provider_id = model_ref.provider_id.trim();
    let name = model_ref.name.trim();
    let Some(instance) = instances.iter().find(|inst| inst.id == provider_id) else {
        return false;
    };
    if !instance.enabled
        || instance.status == "unavailable"
        || !instance.credentials_configured
        || !instance.config_errors.is_empty()
    {
        return false;
    }
    if let Some(model) = instance.models.iter().find(|model| model.name == name) {
        return supports_conversation_model(instance, model);
    }
    // Let the daemon perform a blocking catalog refresh on send when the instance
    // is ready and configured but its model catalog has not finished loading yet.
    instance
        .catalog
        .as_ref()
        .is_some_and(|catalog| matches!(catalog.state.as_str(), "unloaded" | "loading"))
}

pub fn parse_model_ref_selector_from_instances(
    instances: &[ProviderInspectedInstance],
    selector: &str,
) -> Result<ModelRef, String> {
    let trimmed = selector.trim();
    if trimmed.is_empty() {
        return Err("model id cannot be empty".to_string());
    }
    if let Some((provider_id, name)) = trimmed.split_once("::") {
        let provider_id = provider_id.trim();
        let name = name.trim();
        if provider_id.is_empty() || name.is_empty() {
            return Err(format!("invalid model id: {}", trimmed));
        }
        let model_ref = ModelRef {
            provider_id: provider_id.to_string(),
            name: name.to_string(),
        };
        if !model_ref_exists_in_instances(instances, &model_ref) {
            return Err(format!("model not found: {}", trimmed));
        }
        return Ok(model_ref);
    }
    let matches = find_model_refs_by_name_in_instances(instances, trimmed);
    match matches.len() {
        0 => Err(format!("model not found: {}", trimmed)),
        1 => Ok(matches[0].clone()),
        _ => {
            let examples = matches
                .iter()
                .take(3)
                .map(model_ref_key)
                .collect::<Vec<_>>()
                .join(", ");
            Err(format!(
                "ambiguous model name; use providerId::name, e.g. {}",
                examples
            ))
        }
    }
}

pub fn config_file_path() -> PathBuf {
    spirit_data_dir().join("config.json")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn app_config_round_trips_unknown_fields_and_strips_providers_on_replace() {
        let raw = json!({
            "schemaVersion": 1,
            "providers": [
                {
                    "id": "alpha",
                    "extensionId": "built-in/alpha",
                    "provider": "alpha",
                    "config": { "customFlag": true, "endpoint": "https://alpha.invalid/v1" },
                    "futureField": "keep-me",
                    "manualModels": [
                        {
                            "name": "m1",
                            "profile": { "contextLength": 128000 },
                            "futureManualField": true
                        }
                    ],
                    "modelPreferences": {
                        "m1": {
                            "effort": "high",
                            "thinkingEnabled": true,
                            "serviceTier": "priority",
                            "mode": "pro",
                            "futureKnob": 42
                        }
                    }
                }
            ],
            "activeModel": { "providerId": "alpha", "name": "m1" },
            "unknownTopLevel": { "nested": 1 }
        });

        let cfg: AppConfig = serde_json::from_value(raw).expect("parse AppConfig");
        assert_eq!(cfg.providers.len(), 1);
        assert!(cfg.has_sendable_active_model());
        assert_eq!(
            cfg.providers[0].extra.get("futureField"),
            Some(&json!("keep-me"))
        );
        assert_eq!(
            cfg.providers[0].manual_models[0]
                .extra
                .get("futureManualField"),
            Some(&json!(true))
        );
        assert_eq!(
            cfg.providers[0]
                .model_preferences
                .get("m1")
                .and_then(|prefs| prefs.extra.get("futureKnob")),
            Some(&json!(42))
        );
        assert_eq!(
            cfg.extra.get("unknownTopLevel"),
            Some(&json!({ "nested": 1 }))
        );

        let patch = cfg
            .serialize_non_provider_config()
            .expect("serialize non-provider config");
        assert!(patch.get("providers").is_none());
        assert_eq!(patch["activeModel"]["providerId"], "alpha");
        assert_eq!(patch["activeModel"]["name"], "m1");
        assert_eq!(patch["unknownTopLevel"]["nested"], 1);
    }

    #[test]
    fn parse_model_ref_selector_from_instances_supports_prefix_and_detects_ambiguity() {
        let make_instance = |id: &str, model_name: &str, status: &str| ProviderInspectedInstance {
            id: id.to_string(),
            extension_id: format!("built-in/{id}"),
            provider: id.to_string(),
            label: None,
            enabled: status != "unavailable",
            status: status.to_string(),
            unavailable_reason: (status == "unavailable").then(|| "instance-disabled".to_string()),
            unavailable_detail: None,
            contribution: None,
            credentials_configured: true,
            config_errors: Vec::new(),
            models: vec![ProviderInspectedModel {
                name: model_name.to_string(),
                in_catalog: true,
                is_manual: false,
                preferences: None,
                manual_profile: None,
                profile: Some(crate::host_protocol::ResolvedModelProfile {
                    name: model_name.to_string(),
                    capabilities: vec!["languageModel".into()],
                    ..Default::default()
                }),
                profile_source: "catalog".to_string(),
                knobs_error: None,
                knobs_error_field: None,
            }],
            catalog: None,
        };
        let instances = vec![
            make_instance("alpha", "shared", "ready"),
            make_instance("alpha-2", "shared", "ready"),
            make_instance("offline", "offline-model", "unavailable"),
        ];

        let exact = parse_model_ref_selector_from_instances(&instances, "alpha-2::shared")
            .expect("qualified selector resolves");
        assert_eq!(
            exact,
            ModelRef {
                provider_id: "alpha-2".to_string(),
                name: "shared".to_string(),
            }
        );
        assert!(model_ref_is_sendable_in_instances(&instances, &exact));

        let offline = parse_model_ref_selector_from_instances(&instances, "offline-model")
            .expect("unique bare name resolves");
        assert!(model_ref_exists_in_instances(&instances, &offline));
        assert!(!model_ref_is_sendable_in_instances(&instances, &offline));

        let err = parse_model_ref_selector_from_instances(&instances, "shared")
            .expect_err("unqualified duplicate is ambiguous");
        assert!(err.contains("providerId::name"), "unexpected error: {err}");
    }

    #[test]
    fn model_ref_is_sendable_in_instances_allows_unloaded_or_loading_catalogs_and_rejects_ready_empty()
     {
        use crate::host_protocol::ProviderCatalogStatus;

        let make_instance = |id: &str,
                             enabled: bool,
                             status: &str,
                             credentials_configured: bool,
                             catalog_state: Option<&str>,
                             models: Vec<&str>| {
            ProviderInspectedInstance {
                id: id.to_string(),
                extension_id: format!("built-in/{id}"),
                provider: id.to_string(),
                label: None,
                enabled,
                status: status.to_string(),
                unavailable_reason: None,
                unavailable_detail: None,
                contribution: None,
                credentials_configured,
                config_errors: Vec::new(),
                models: models
                    .into_iter()
                    .map(|name| ProviderInspectedModel {
                        name: name.to_string(),
                        in_catalog: false,
                        is_manual: true,
                        preferences: None,
                        manual_profile: None,
                        profile: None,
                        profile_source: "unknown".to_string(),
                        knobs_error: None,
                        knobs_error_field: None,
                    })
                    .collect(),
                catalog: catalog_state.map(|state| ProviderCatalogStatus {
                    state: state.to_string(),
                    refreshing: state == "loading",
                    fetched_at_unix_ms: None,
                    stale: None,
                }),
            }
        };

        let instances = vec![
            make_instance("unloaded", true, "ready", true, Some("unloaded"), vec![]),
            make_instance("loading", true, "ready", true, Some("loading"), vec![]),
            make_instance("ready-empty", true, "ready", true, Some("ready"), vec![]),
            make_instance("no-creds", true, "ready", false, Some("unloaded"), vec![]),
            make_instance("disabled", false, "ready", true, Some("unloaded"), vec![]),
            make_instance(
                "unavailable",
                true,
                "unavailable",
                true,
                Some("unloaded"),
                vec![],
            ),
            make_instance(
                "manual-only",
                true,
                "ready",
                true,
                None,
                vec!["custom-model"],
            ),
        ];

        let model_ref = |provider_id: &str, name: &str| ModelRef {
            provider_id: provider_id.to_string(),
            name: name.to_string(),
        };

        assert!(model_ref_is_sendable_in_instances(
            &instances,
            &model_ref("unloaded", "m1")
        ));
        assert!(model_ref_is_sendable_in_instances(
            &instances,
            &model_ref("loading", "m1")
        ));
        assert!(!model_ref_is_sendable_in_instances(
            &instances,
            &model_ref("ready-empty", "m1")
        ));
        assert!(!model_ref_is_sendable_in_instances(
            &instances,
            &model_ref("no-creds", "m1")
        ));
        assert!(!model_ref_is_sendable_in_instances(
            &instances,
            &model_ref("disabled", "m1")
        ));
        assert!(!model_ref_is_sendable_in_instances(
            &instances,
            &model_ref("unavailable", "m1")
        ));
        assert!(model_ref_is_sendable_in_instances(
            &instances,
            &model_ref("manual-only", "custom-model")
        ));
        assert!(!model_ref_is_sendable_in_instances(
            &instances,
            &model_ref("manual-only", "missing-model")
        ));
        assert!(!model_ref_is_sendable_in_instances(
            &instances,
            &ModelRef::empty()
        ));
    }
}
