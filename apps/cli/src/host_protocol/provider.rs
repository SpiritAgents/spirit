//! `provider.*` payloads follow `packages/api/src/provider-types.ts` and
//! `packages/provider/src/{connect-form,profile}.ts`.

use serde::{Deserialize, Deserializer, Serialize, Serializer};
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
pub struct ModelCapabilityPresentation {
    pub id: String,
    pub display_name: String,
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
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub model_capabilities: Vec<ModelCapabilityPresentation>,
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

impl ProviderContributionSummary {
    pub fn supports_language_models(&self) -> bool {
        self.capabilities
            .iter()
            .any(|id| matches!(id.as_str(), "chat" | "harness"))
    }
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
    pub display_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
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
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderCatalogStatus {
    pub state: String,
    #[serde(default)]
    pub refreshing: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fetched_at_unix_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stale: Option<bool>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderManualModelEntry {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile: Option<Value>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderModelPreferences {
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

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderChangedNotification {
    pub reason: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub instance_id: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderInspectedModel {
    pub name: String,
    #[serde(default)]
    pub in_catalog: bool,
    #[serde(default)]
    pub is_manual: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preferences: Option<ProviderModelPreferences>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub manual_profile: Option<Value>,
    #[serde(default)]
    pub profile: Option<ResolvedModelProfile>,
    #[serde(default = "default_profile_source")]
    pub profile_source: String,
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
    pub credentials_configured: bool,
    #[serde(default)]
    pub config_errors: Vec<String>,
    #[serde(default)]
    pub models: Vec<ProviderInspectedModel>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub catalog: Option<ProviderCatalogStatus>,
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_model: Option<ModelRef>,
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
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub manual_models: Vec<ProviderManualModelEntry>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub model_preferences: BTreeMap<String, ProviderModelPreferences>,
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
    pub manual_models: Option<Vec<ProviderManualModelEntry>>,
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
    pub manual_models: Option<Vec<ProviderManualModelEntry>>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderUpdateInstanceResponse {
    pub instance: ProviderInstanceSummary,
    pub active_model_cleared: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderModelsListResponse {
    pub instance_id: String,
    #[serde(default)]
    pub models: Vec<ProviderInspectedModel>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub catalog: Option<ProviderCatalogStatus>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderModelsRefreshResponse {
    pub instance_id: String,
    #[serde(default)]
    pub models: Vec<ProviderInspectedModel>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub catalog: Option<ProviderCatalogStatus>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderManualModelsAddRequest {
    pub instance_id: String,
    pub models: Vec<ProviderManualModelEntry>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub set_active_model: Option<SetActiveModelOption>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderManualModelsAddResponse {
    pub instance: ProviderInstanceSummary,
    #[serde(default)]
    pub added: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderManualModelsRemoveResponse {
    pub instance: ProviderInstanceSummary,
    pub removed: bool,
    pub active_model_cleared: bool,
}

/// Tri-state field patch for JSON merge/patch RPCs:
/// - `Omit`: field absent on the wire; preserve persisted value
/// - `Clear`: serialized as JSON `null`; clear persisted value
/// - `Set(T)`: serialized as JSON value; replace persisted value
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub enum PatchField<T> {
    #[default]
    Omit,
    Clear,
    Set(T),
}

impl<T> PatchField<T> {
    pub fn is_omit(&self) -> bool {
        matches!(self, Self::Omit)
    }

    pub fn from_option(value: Option<T>) -> Self {
        match value {
            Some(v) => Self::Set(v),
            None => Self::Clear,
        }
    }
}

impl<T: Serialize> Serialize for PatchField<T> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match self {
            Self::Omit | Self::Clear => serializer.serialize_none(),
            Self::Set(value) => value.serialize(serializer),
        }
    }
}

impl<'de, T: Deserialize<'de>> Deserialize<'de> for PatchField<T> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        match Option::<T>::deserialize(deserializer)? {
            Some(value) => Ok(Self::Set(value)),
            None => Ok(Self::Clear),
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderModelPreferencesPatch {
    #[serde(default, skip_serializing_if = "PatchField::is_omit")]
    pub effort: PatchField<String>,
    #[serde(default, skip_serializing_if = "PatchField::is_omit")]
    pub thinking_enabled: PatchField<bool>,
    #[serde(default, skip_serializing_if = "PatchField::is_omit")]
    pub service_tier: PatchField<String>,
    #[serde(default, skip_serializing_if = "PatchField::is_omit")]
    pub mode: PatchField<String>,
    #[serde(default, skip_serializing_if = "PatchField::is_omit")]
    pub profile: PatchField<Value>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderModelsUpdatePreferencesRequest {
    pub instance_id: String,
    pub model_name: String,
    pub patch: ProviderModelPreferencesPatch,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderModelsUpdatePreferencesResponse {
    pub instance: ProviderInstanceSummary,
    pub model_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preferences: Option<ProviderModelPreferences>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "kebab-case")]
pub enum ProviderAuthorizationStep {
    #[serde(rename_all = "camelCase")]
    InstallRequired {
        request_id: String,
        name: String,
        command: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
    Installing {
        name: String,
    },
    Waiting {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        message: Option<String>,
    },
    AuthorizationCode {
        url: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        message: Option<String>,
    },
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

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderAuthPollRequest {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub confirm_install: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub authorization_code: Option<String>,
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
    fn provider_model_preferences_patch_distinguishes_omit_clear_and_set() {
        let patch = ProviderModelPreferencesPatch {
            effort: PatchField::Set("high".to_string()),
            service_tier: PatchField::Clear,
            ..ProviderModelPreferencesPatch::default()
        };
        let encoded = serde_json::to_value(&patch).expect("serialize patch");
        assert_eq!(
            encoded,
            json!({
                "effort": "high",
                "serviceTier": null
            })
        );

        let decoded: ProviderModelPreferencesPatch =
            serde_json::from_value(encoded).expect("deserialize patch");
        assert_eq!(decoded.effort, PatchField::Set("high".to_string()));
        assert_eq!(decoded.service_tier, PatchField::Clear);
        assert_eq!(decoded.thinking_enabled, PatchField::Omit);
        assert_eq!(decoded.mode, PatchField::Omit);
        assert_eq!(decoded.profile, PatchField::Omit);
    }
}
