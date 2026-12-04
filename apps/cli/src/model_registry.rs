use crate::mcp::spirit_data_dir;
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

pub fn model_refs_equal(a: &ModelRef, b: &ModelRef) -> bool {
    a.provider_id == b.provider_id && a.name == b.name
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

/// Slim, forward-compatible user-intent model entry stored under `providers[].models[]`.
/// Objective model capabilities live in the Daemon model profile archive and are read via
/// `provider.listInstances`, never mirrored here.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct ModelEntry {
    pub name: String,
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

/// Slim, forward-compatible read-only shell of a provider instance in `config.json`.
/// All mutations to `providers[]` MUST go through Daemon `provider.*` RPCs — never via
/// `host.replaceConfig`.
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
    #[serde(default)]
    pub models: Vec<ModelEntry>,
    #[serde(flatten, default, skip_serializing_if = "Map::is_empty")]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct AgentsAttributionToggleConfig {
    #[serde(default)]
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct AgentsAttributionConfig {
    #[serde(default)]
    pub commit: AgentsAttributionToggleConfig,
    #[serde(default)]
    pub pr: AgentsAttributionToggleConfig,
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
    #[serde(
        rename = "codeCompletion",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub code_completion: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attribution: Option<AgentsAttributionConfig>,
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

/// CLI-side parsing of the Attribution switches.
///
/// Both are false (off) when the fields are missing. The CLI has no Desktop OOBE;
/// defaulting to on would inject attribution into commits / PRs without the user's
/// knowledge, so it must be explicitly opted in via config.json.
pub fn resolve_cli_attribution(config: &AppConfig) -> (bool, bool) {
    let Some(attribution) = config.agents.attribution.as_ref() else {
        return (false, false);
    };
    (attribution.commit.enabled, attribution.pr.enabled)
}

/// CLI-side parsing of the Web Fetch toggle (`agents.webFetch.enabled`).
///
/// True (on) when missing; only an explicit `"enabled": false` hides `web_fetch`.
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
    #[serde(
        rename = "imageGenerationModel",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub image_generation_model: Option<ModelRef>,
    #[serde(
        rename = "videoGenerationModel",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub video_generation_model: Option<ModelRef>,
    #[serde(
        rename = "secondaryLanguageModel",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub secondary_language_model: Option<ModelRef>,
    #[serde(rename = "uiLocale", default, skip_serializing_if = "Option::is_none")]
    pub ui_locale: Option<String>,
    #[serde(default = "default_tui_mode")]
    pub tui: String,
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

fn default_tui_mode() -> String {
    crate::ports::TUI_MODE_INLINE.to_string()
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            schema_version: SPIRIT_CONFIG_SCHEMA_VERSION,
            providers: vec![],
            active_model: ModelRef::empty(),
            image_generation_model: None,
            video_generation_model: None,
            secondary_language_model: None,
            ui_locale: None,
            tui: default_tui_mode(),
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

    pub fn find_provider_entry_mut(&mut self, provider_id: &str) -> Option<&mut ProviderEntry> {
        let normalized = provider_id.trim();
        if normalized.is_empty() {
            return None;
        }
        self.providers
            .iter_mut()
            .find(|entry| entry.id == normalized)
    }

    pub fn find_model_entry_in_provider<'a>(
        provider: &'a ProviderEntry,
        name: &str,
    ) -> Option<&'a ModelEntry> {
        let normalized = name.trim();
        if normalized.is_empty() {
            return None;
        }
        provider
            .models
            .iter()
            .find(|model| model.name == normalized)
    }

    pub fn list_all_model_refs(&self) -> Vec<ModelRef> {
        let mut refs = Vec::new();
        for provider in &self.providers {
            for model in &provider.models {
                refs.push(ModelRef {
                    provider_id: provider.id.clone(),
                    name: model.name.clone(),
                });
            }
        }
        refs
    }

    pub fn first_model_ref(&self) -> ModelRef {
        for provider in &self.providers {
            if let Some(model) = provider.models.first() {
                return ModelRef {
                    provider_id: provider.id.clone(),
                    name: model.name.clone(),
                };
            }
        }
        ModelRef::empty()
    }

    pub fn find_model_refs_by_name(&self, name: &str) -> Vec<ModelRef> {
        let normalized = name.trim();
        if normalized.is_empty() {
            return Vec::new();
        }
        let mut refs = Vec::new();
        for provider in &self.providers {
            for model in &provider.models {
                if model.name == normalized {
                    refs.push(ModelRef {
                        provider_id: provider.id.clone(),
                        name: model.name.clone(),
                    });
                }
            }
        }
        refs
    }

    pub fn has_model_name(&self, name: &str) -> bool {
        !self.find_model_refs_by_name(name).is_empty()
    }

    pub fn parse_model_ref_selector(&self, selector: &str) -> Result<ModelRef, String> {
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
            if !self.model_ref_exists(&model_ref) {
                return Err(format!("model not found: {}", trimmed));
            }
            return Ok(model_ref);
        }
        let matches = self.find_model_refs_by_name(trimmed);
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

    pub fn find_model_ref_by_name(&self, name: &str) -> Option<ModelRef> {
        let matches = self.find_model_refs_by_name(name);
        if matches.len() == 1 {
            Some(matches[0].clone())
        } else {
            None
        }
    }

    pub fn has_model_in_provider(&self, provider_id: &str, name: &str) -> bool {
        let Some(provider) = self.find_provider_entry(provider_id) else {
            return false;
        };
        Self::find_model_entry_in_provider(provider, name).is_some()
    }

    pub fn model_ref_exists(&self, model_ref: &ModelRef) -> bool {
        if model_ref.is_empty() {
            return false;
        }
        self.has_model_in_provider(&model_ref.provider_id, &model_ref.name)
    }

    pub fn has_sendable_active_model(&self) -> bool {
        self.model_ref_exists(&self.active_model)
    }
}

pub fn make_test_app_config_with_models(
    provider_id: &str,
    model_names: &[&str],
    active_name: &str,
) -> AppConfig {
    AppConfig {
        providers: vec![ProviderEntry {
            id: provider_id.to_string(),
            extension_id: Some(format!("built-in/{provider_id}")),
            provider: Some(provider_id.to_string()),
            config: Some(Map::new()),
            models: model_names
                .iter()
                .map(|name| ModelEntry {
                    name: (*name).to_string(),
                    ..ModelEntry::default()
                })
                .collect(),
            ..ProviderEntry::default()
        }],
        active_model: ModelRef {
            provider_id: provider_id.to_string(),
            name: active_name.to_string(),
        },
        ..AppConfig::default()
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
                    "models": [
                        {
                            "name": "m1",
                            "effort": "high",
                            "thinkingEnabled": true,
                            "serviceTier": "priority",
                            "mode": "pro",
                            "futureKnob": 42
                        }
                    ]
                }
            ],
            "activeModel": { "providerId": "alpha", "name": "m1" },
            "unknownTopLevel": { "nested": 1 }
        });

        let cfg: AppConfig = serde_json::from_value(raw).expect("parse AppConfig");
        assert_eq!(cfg.providers.len(), 1);
        assert_eq!(
            cfg.providers[0].extra.get("futureField"),
            Some(&json!("keep-me"))
        );
        assert_eq!(
            cfg.providers[0].models[0].extra.get("futureKnob"),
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
    fn parse_model_ref_selector_supports_instance_id_prefix_and_detects_ambiguity() {
        let cfg = AppConfig {
            providers: vec![
                ProviderEntry {
                    id: "alpha".to_string(),
                    models: vec![ModelEntry {
                        name: "shared".to_string(),
                        ..ModelEntry::default()
                    }],
                    ..ProviderEntry::default()
                },
                ProviderEntry {
                    id: "alpha-2".to_string(),
                    models: vec![ModelEntry {
                        name: "shared".to_string(),
                        ..ModelEntry::default()
                    }],
                    ..ProviderEntry::default()
                },
            ],
            ..AppConfig::default()
        };

        let exact = cfg
            .parse_model_ref_selector("alpha-2::shared")
            .expect("qualified selector resolves");
        assert_eq!(
            exact,
            ModelRef {
                provider_id: "alpha-2".to_string(),
                name: "shared".to_string(),
            }
        );

        let err = cfg
            .parse_model_ref_selector("shared")
            .expect_err("unqualified duplicate is ambiguous");
        assert!(err.contains("providerId::name"), "unexpected error: {err}");
    }
}
