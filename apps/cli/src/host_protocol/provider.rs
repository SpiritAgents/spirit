//! Typed protocol DTOs for Daemon `provider.*` JSON-RPC methods.
//!
//! Mirrors `packages/api/src/provider-types.ts`, `packages/provider/src/connect-form.ts`,
//! and `packages/provider/src/profile.ts` without any vendor knowledge.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::BTreeMap;

use crate::model_registry::{CredentialSlot, ModelRef};

/// Canonical unified effort tokens (`packages/provider/src/profile.ts`).
pub const EFFORT_TOKENS: [&str; 8] = [
    "default", "none", "minimal", "low", "medium", "high", "xhigh", "max",
];

pub fn normalize_effort_token(raw: &str) -> Option<&'static str> {
    let trimmed = raw.trim().to_ascii_lowercase();
    EFFORT_TOKENS
        .iter()
        .copied()
        .find(|token| *token == trimmed.as_str())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ConnectFormFieldKind {
    String,
    Secret,
    Select,
    Boolean,
    Number,
    Url,
    Text,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ConnectFormFieldTarget {
    Config,
    Credential,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectFormSelectOption {
    pub value: String,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectFormVisibleWhen {
    pub field: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub equals: Option<Value>,
    #[serde(rename = "in", default, skip_serializing_if = "Option::is_none")]
    pub in_values: Option<Vec<Value>>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectFormField {
    pub key: String,
    pub kind: ConnectFormFieldKind,
    pub target: ConnectFormFieldTarget,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub placeholder: Option<String>,
    #[serde(default)]
    pub required: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default: Option<Value>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub options: Vec<ConnectFormSelectOption>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub help_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub visible_when: Option<ConnectFormVisibleWhen>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub env_hint: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectFormDefinition {
    #[serde(default)]
    pub fields: Vec<ConnectFormField>,
}

/// Evaluates `visibleWhen` against the current form values map.
/// Mirrors `isConnectFormFieldVisible` in `packages/provider/src/connect-form.ts`.
pub fn is_connect_form_field_visible(
    field: &ConnectFormField,
    values: &Map<String, Value>,
) -> bool {
    let Some(rule) = field.visible_when.as_ref() else {
        return true;
    };
    let actual = values.get(&rule.field);
    if let Some(expected) = rule.equals.as_ref() {
        return actual == Some(expected);
    }
    if let Some(allowed) = rule.in_values.as_ref() {
        return actual.is_some_and(|val| allowed.iter().any(|candidate| candidate == val));
    }
    true
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderModelsSupport {
    #[serde(default)]
    pub catalog: bool,
    #[serde(default)]
    pub manual: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderCredentialSlotDeclaration {
    pub key: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub env_hint: Option<String>,
    #[serde(default)]
    pub required: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderContributionSummary {
    pub extension_id: String,
    pub provider_id: String,
    pub display_name: String,
    pub default_display_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon_data_url: Option<String>,
    #[serde(default)]
    pub icon_monochrome: bool,
    #[serde(default)]
    pub featured: bool,
    #[serde(default)]
    pub capabilities: Vec<String>,
    #[serde(default)]
    pub models: ProviderModelsSupport,
    #[serde(default)]
    pub credential_slots: Vec<ProviderCredentialSlotDeclaration>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub config_schema: Option<Value>,
    #[serde(default)]
    pub connect_form: ConnectFormDefinition,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub authorization: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub setup_view: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub catalog_ttl_ms: Option<u64>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderListCatalogResponse {
    #[serde(default)]
    pub items: Vec<ProviderContributionSummary>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelEffortProfile {
    #[serde(default)]
    pub values: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelThinkingProfile {
    #[serde(default)]
    pub switchable: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_state: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub blocked_efforts: Vec<String>,
    #[serde(default)]
    pub always: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelServiceTierProfile {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_input_tokens: Option<u64>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedModelProfile {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub display_name: Option<String>,
    #[serde(default)]
    pub capabilities: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context_length: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output_limit: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<ModelEffortProfile>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thinking: Option<ModelThinkingProfile>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub service_tiers: Option<Vec<ModelServiceTierProfile>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub modes: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub apply_patch: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pricing: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub delisted: Option<bool>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderModelIntent {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thinking_enabled: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub service_tier: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile: Option<Value>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderInspectedModel {
    pub name: String,
    pub selection: ProviderModelIntent,
    #[serde(default)]
    pub profile: Option<ResolvedModelProfile>,
    #[serde(default = "default_profile_source")]
    pub profile_source: String,
    #[serde(default)]
    pub delisted: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub knobs_error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub knobs_error_field: Option<String>,
}

fn default_profile_source() -> String {
    "unknown".to_string()
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderInspectedInstance {
    pub id: String,
    pub extension_id: String,
    pub provider: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default = "default_ready_status")]
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unavailable_reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unavailable_detail: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub contribution: Option<ProviderContributionSummary>,
    #[serde(default)]
    pub config_errors: Vec<String>,
    #[serde(default)]
    pub models: Vec<ProviderInspectedModel>,
}

fn default_true() -> bool {
    true
}

fn default_ready_status() -> String {
    "ready".to_string()
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderListInstancesResponse {
    #[serde(default)]
    pub instances: Vec<ProviderInspectedInstance>,
    #[serde(default)]
    pub legacy_config: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_model: Option<ModelRef>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub secondary_language_model: Option<ModelRef>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image_generation_model: Option<ModelRef>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub video_generation_model: Option<ModelRef>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderInstanceSummary {
    pub id: String,
    pub extension_id: String,
    pub provider: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub enabled: Option<bool>,
    #[serde(default)]
    pub config: Map<String, Value>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub credential_slots: Vec<String>,
    #[serde(default)]
    pub models: Vec<ProviderModelIntent>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum SetActiveModelOption {
    Bool(bool),
    Ref(ModelRef),
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderConnectRequest {
    pub extension_id: String,
    pub provider_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub instance_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub requested_slug: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub enabled: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub config: Option<Map<String, Value>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub credentials: Option<BTreeMap<String, String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub credential_channels: Option<BTreeMap<String, CredentialSlot>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub models: Option<Vec<ProviderModelIntent>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub set_active_model: Option<SetActiveModelOption>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skip_test_connection: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prime_catalog: Option<bool>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderConnectResponse {
    pub instance: ProviderInstanceSummary,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_model: Option<ModelRef>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub secondary_language_model: Option<ModelRef>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image_generation_model: Option<ModelRef>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub video_generation_model: Option<ModelRef>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderUpdateInstanceRequest {
    pub instance_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub enabled: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub config: Option<Map<String, Value>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub credentials: Option<BTreeMap<String, Option<String>>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub credential_channels: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub models: Option<Vec<ProviderModelIntent>>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderUpdateInstanceResponse {
    pub instance: ProviderInstanceSummary,
    #[serde(default)]
    pub cleared_roles: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderDisconnectRequest {
    pub instance_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub extra_credential_slots: Option<Vec<String>>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderDisconnectResponse {
    pub removed: ProviderInstanceSummary,
    #[serde(default)]
    pub cleared_roles: Vec<String>,
    #[serde(default)]
    pub deleted_credential_slots: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderTestConnectionResponse {
    pub ok: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderModelsListResponse {
    pub instance_id: String,
    #[serde(default)]
    pub models: Vec<ProviderInspectedModel>,
    #[serde(default)]
    pub catalog_models: Vec<ResolvedModelProfile>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fetched_at_unix_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stale: Option<bool>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderModelsRefreshResponse {
    pub instance_id: String,
    #[serde(default)]
    pub models: Vec<ResolvedModelProfile>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fetched_at_unix_ms: Option<u64>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderModelsAddRequest {
    pub instance_id: String,
    pub models: Vec<ProviderModelIntent>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub set_active_model: Option<SetActiveModelOption>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderModelsAddResponse {
    pub instance: ProviderInstanceSummary,
    #[serde(default)]
    pub added: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderModelsRemoveResponse {
    pub instance: ProviderInstanceSummary,
    pub removed: bool,
    #[serde(default)]
    pub cleared_roles: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderModelsUpdateRequest {
    pub instance_id: String,
    pub model: ProviderModelIntent,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderModelsUpdateResponse {
    pub instance: ProviderInstanceSummary,
    pub model: ProviderModelIntent,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "kebab-case")]
pub enum ProviderAuthorizationStep {
    #[serde(rename_all = "camelCase")]
    OpenUrl {
        url: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        requires_loopback: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        message: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    DeviceCode {
        verification_url: String,
        user_code: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        expires_in_seconds: Option<u64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        message: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    Completed {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        account_label: Option<String>,
        #[serde(default)]
        credential_slots: Vec<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        config_patch: Option<Map<String, Value>>,
    },
    #[serde(rename_all = "camelCase")]
    Failed {
        message: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        code: Option<String>,
    },
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderAuthBeginRequest {
    pub extension_id: String,
    pub provider_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub instance_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub requested_slug: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub config: Option<Map<String, Value>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub loopback_available: Option<bool>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderAuthBeginResponse {
    pub session_id: String,
    pub instance_id: String,
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub step: Option<ProviderAuthorizationStep>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub config_patch: Option<Map<String, Value>>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderAuthPollRequest {
    pub session_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub advance: Option<bool>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderAuthPollResponse {
    pub session_id: String,
    pub extension_id: String,
    pub provider_id: String,
    pub instance_id: String,
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub step: Option<ProviderAuthorizationStep>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub config_patch: Option<Map<String, Value>>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderAuthCancelResponse {
    pub ok: bool,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn visible_when_evaluates_equals_and_in_rules() {
        let equals_field = ConnectFormField {
            key: "workspaceId".to_string(),
            kind: ConnectFormFieldKind::String,
            target: ConnectFormFieldTarget::Config,
            label: "Workspace".to_string(),
            description: None,
            placeholder: None,
            required: true,
            default: None,
            options: Vec::new(),
            help_url: None,
            visible_when: Some(ConnectFormVisibleWhen {
                field: "region".to_string(),
                equals: Some(json!("eu")),
                in_values: None,
            }),
            env_hint: None,
        };
        let in_field = ConnectFormField {
            key: "gateway".to_string(),
            kind: ConnectFormFieldKind::String,
            target: ConnectFormFieldTarget::Config,
            label: "Gateway".to_string(),
            description: None,
            placeholder: None,
            required: false,
            default: None,
            options: Vec::new(),
            help_url: None,
            visible_when: Some(ConnectFormVisibleWhen {
                field: "mode".to_string(),
                equals: None,
                in_values: Some(vec![json!("proxy"), json!("custom")]),
            }),
            env_hint: None,
        };

        let mut values = Map::new();
        values.insert("region".to_string(), json!("us"));
        values.insert("mode".to_string(), json!("direct"));
        assert!(!is_connect_form_field_visible(&equals_field, &values));
        assert!(!is_connect_form_field_visible(&in_field, &values));

        values.insert("region".to_string(), json!("eu"));
        values.insert("mode".to_string(), json!("proxy"));
        assert!(is_connect_form_field_visible(&equals_field, &values));
        assert!(is_connect_form_field_visible(&in_field, &values));
    }

    #[test]
    fn provider_connect_request_serializes_camel_case_wire_shape() {
        let mut config = Map::new();
        config.insert("endpoint".to_string(), json!("https://example.invalid/v1"));
        let mut credentials = BTreeMap::new();
        credentials.insert("apiKey".to_string(), "secret-token".to_string());
        let req = ProviderConnectRequest {
            extension_id: "built-in/sample".to_string(),
            provider_id: "sample".to_string(),
            config: Some(config),
            credentials: Some(credentials),
            models: Some(vec![ProviderModelIntent {
                name: "model-a".to_string(),
                effort: Some("high".to_string()),
                ..ProviderModelIntent::default()
            }]),
            set_active_model: Some(SetActiveModelOption::Bool(true)),
            prime_catalog: Some(true),
            ..ProviderConnectRequest::default()
        };
        let serialized = serde_json::to_value(&req).expect("serialize");
        assert_eq!(serialized["extensionId"], "built-in/sample");
        assert_eq!(serialized["providerId"], "sample");
        assert_eq!(serialized["setActiveModel"], true);
        assert_eq!(serialized["primeCatalog"], true);
        assert_eq!(serialized["models"][0]["effort"], "high");
        assert!(serialized.get("instanceId").is_none());
    }

    #[test]
    fn authorization_step_deserializes_all_variants() {
        let open: ProviderAuthorizationStep = serde_json::from_value(json!({
            "type": "open-url",
            "url": "https://auth.example.invalid/start",
            "requiresLoopback": true,
            "message": "Continue in browser"
        }))
        .expect("open-url");
        assert!(matches!(
            open,
            ProviderAuthorizationStep::OpenUrl {
                requires_loopback: Some(true),
                ..
            }
        ));

        let device: ProviderAuthorizationStep = serde_json::from_value(json!({
            "type": "device-code",
            "verificationUrl": "https://auth.example.invalid/device",
            "userCode": "ABCD-1234",
            "expiresInSeconds": 300
        }))
        .expect("device-code");
        assert!(matches!(
            device,
            ProviderAuthorizationStep::DeviceCode {
                user_code,
                ..
            } if user_code == "ABCD-1234"
        ));

        let done: ProviderAuthorizationStep = serde_json::from_value(json!({
            "type": "completed",
            "accountLabel": "user@example.invalid",
            "credentialSlots": ["oauthToken"]
        }))
        .expect("completed");
        assert!(matches!(
            done,
            ProviderAuthorizationStep::Completed {
                credential_slots,
                ..
            } if credential_slots == vec!["oauthToken".to_string()]
        ));
    }
}
