use anyhow::{Result, anyhow};
use serde_json::json;
use std::path::PathBuf;

use crate::{
    host_protocol::{BridgeWorkspaceFileReferenceSuggestions, CliHostMetadataSnapshot},
    host_runtime::RuntimeEvent,
    model_registry::AppConfig,
    ports::WorkspaceBinding,
    session::SessionModel,
    skills::ActiveSkillPayload,
    view::ThreadMessage,
};

use super::{DaemonRuntime, RpcScope};
use crate::daemon::{client::RpcFailure, config::transport_config_will_change};

impl DaemonRuntime {
    pub fn save_config_to_daemon(&mut self, config: &AppConfig) -> Result<()> {
        let payload = config.serialize_non_provider_config()?;
        self.call_host_rpc("host.replaceConfig", json!({ "config": payload }))?;
        Ok(())
    }

    pub fn config(&self) -> &AppConfig {
        self.thread_model
            .as_ref()
            .map_or(&self.config, |(_, view)| view)
    }

    pub(crate) fn active_model_effort(&self) -> Option<&str> {
        let selected = self
            .thread_model
            .as_ref()
            .and_then(|(selection, _)| selection.options.as_ref())
            .and_then(|options| options.effort.as_deref());
        selected.or_else(|| {
            let config = self.config();
            let model = &config.active_model;
            let provider = config.find_provider_entry(&model.provider_id)?;
            AppConfig::find_model_preferences_in_provider(provider, &model.name)?
                .effort
                .as_deref()
        })
    }

    pub(super) fn apply_runtime_snapshot(
        &mut self,
        mut snapshot: crate::host_protocol::BridgeRuntimeSnapshot,
    ) {
        if self.thread_model.as_ref().map(|(selection, _)| selection)
            != snapshot.thread_model.as_ref()
        {
            self.thread_model = snapshot.thread_model.take().map(|selection| {
                let mut view = self.config.clone();
                view.active_model = selection.model.clone();
                (selection, view)
            });
        }
        self.sync.apply_snapshot(snapshot);
    }

    pub fn select_model(&mut self, model: crate::model_registry::ModelRef) -> Result<AppConfig> {
        // Explicitly choosing the global default must also release a local thread override.
        let thread = self.thread_model.take();
        let pending = self.session_transport_sync_pending;
        self.session_transport_sync_pending |= thread.is_some();
        let result = self.update_config_in_daemon(|config| config.active_model = model);
        if result.is_err() {
            self.thread_model = thread;
            self.session_transport_sync_pending = pending;
        }
        result
    }

    pub fn session(&self) -> &SessionModel {
        &self.sync.session
    }

    fn apply_validated_config(&mut self, config: AppConfig, transport_changed: bool) {
        let mut changed = transport_changed;
        let mut params = None;
        if let Some((selection, view)) = &mut self.thread_model {
            let mut next = config.clone();
            next.active_model = selection.model.clone();
            changed = transport_config_will_change(view, &next);
            *view = next;
            params = Some(json!({
                "modelRef": selection.model,
                "preserveThreadModel": !self.session_transport_sync_pending,
            }));
        }
        self.config = config;
        if let Err(err) = self.apply_web_tool_exposure_to_daemon() {
            self.handle_daemon_error(err);
        }
        if !changed && !self.session_transport_sync_pending {
            return;
        }
        // The daemon re-resolves the transport from the persisted config.json.
        match self.call_daemon("session.replaceConfig", params) {
            Ok(_) => self.session_transport_sync_pending = false,
            Err(err) => {
                self.session_transport_sync_pending = true;
                self.handle_daemon_error(err);
            }
        }
    }

    pub fn replace_config(&mut self, config: AppConfig) {
        let transport_changed = transport_config_will_change(&self.config, &config);
        if transport_changed
            && let Err(err) =
                self.call_daemon("host.validateConfig", Some(json!({ "config": &config })))
        {
            self.sync
                .events
                .push_back(RuntimeEvent::PushMessage(ThreadMessage::new(
                    crate::view::MessageRole::Agent,
                    err.to_string(),
                )));
            return;
        }
        self.apply_validated_config(config, transport_changed);
    }

    /// Reloads the canonical config from the daemon, applies a non-provider mutation,
    /// validates transport edits before persisting via `host.replaceConfig`, reloads
    /// the persisted config, and updates the live session.
    pub fn update_config_in_daemon(
        &mut self,
        mutate: impl FnOnce(&mut AppConfig),
    ) -> Result<AppConfig> {
        let canonical = self.reload_config_from_daemon()?;
        let mut candidate = canonical.clone();
        mutate(&mut candidate);
        if transport_config_will_change(&canonical, &candidate) {
            self.call_daemon("host.validateConfig", Some(json!({ "config": &candidate })))?;
        }
        self.save_config_to_daemon(&candidate)?;
        let refreshed = self.reload_config_from_daemon()?;
        let transport_changed = transport_config_will_change(&self.config, &refreshed);
        self.apply_validated_config(refreshed.clone(), transport_changed);
        Ok(refreshed)
    }

    /// Reloads the canonical config from the daemon after a `provider.*` RPC mutation
    /// and updates the live session without silently falling back to a stale local clone.
    pub fn sync_config_from_daemon(&mut self) -> Result<AppConfig> {
        let refreshed = self.reload_config_from_daemon()?;
        let transport_changed = transport_config_will_change(&self.config, &refreshed);
        self.apply_validated_config(refreshed.clone(), transport_changed);
        Ok(refreshed)
    }

    pub(crate) fn apply_llm_client_version_from_build(&mut self) -> Result<()> {
        if self.daemon_failed {
            return Err(anyhow!("daemon is already in a failed state."));
        }
        self.set_llm_client_version(env!("CARGO_PKG_VERSION"))
    }

    pub(crate) fn apply_web_tool_exposure_to_daemon(&mut self) -> Result<()> {
        let web_fetch_enabled = crate::model_registry::resolve_cli_web_fetch_enabled(&self.config);
        self.call_daemon(
            "session.setWebToolExposure",
            Some(json!({
                "webFetchEnabled": web_fetch_enabled,
            })),
        )?;
        Ok(())
    }

    pub(crate) fn current_locale(&self) -> Option<String> {
        Some(crate::locale::normalize_ui_locale(
            rust_i18n::locale().as_ref(),
        ))
    }

    pub fn reload_config_from_daemon(&mut self) -> Result<AppConfig> {
        let value = self.call_rpc(RpcScope::Direct, "host.getConfig", json!({}))?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn set_llm_client_version(&mut self, client_version: &str) -> Result<()> {
        if self.daemon_failed {
            return Err(
                RpcFailure::Transport(anyhow!("daemon is already in a failed state.")).into(),
            );
        }
        self.call_raw_checked(
            "server.setLlmClientVersion",
            json!({ "clientVersion": client_version }),
        )?;
        Ok(())
    }

    pub fn activate_skill(&mut self, skill: ActiveSkillPayload) -> Result<()> {
        self.call_daemon("session.activateSkill", Some(json!({ "skill": skill })))?;
        Ok(())
    }

    pub fn resolve_active_skill(
        &mut self,
        skill: &crate::skills::SkillEntry,
    ) -> Result<ActiveSkillPayload> {
        let value = self.call_rpc(
            RpcScope::Host,
            "host.resolveActiveSkill",
            json!({
                "skill": {
                    "id": skill.source.id,
                    "name": skill.source.name,
                    "path": skill.source.path,
                },
            }),
        )?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn load_cli_host_metadata(&mut self) -> Result<CliHostMetadataSnapshot> {
        let value = self.call_rpc(
            RpcScope::Host,
            "host.loadCliMetadata",
            json!({
                "workspaceBinding": self.session_workspace_binding.as_str(),
            }),
        )?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn list_workspace_file_reference_suggestions(
        &mut self,
        input: &str,
        cursor_chars: usize,
    ) -> Result<(Vec<String>, bool)> {
        let value = self.call_rpc(
            RpcScope::Host,
            "host.listWorkspaceFileReferenceSuggestions",
            json!({
                "input": input,
                "cursorChars": cursor_chars,
            }),
        )?;
        if value.is_null() {
            return Ok((Vec::new(), true));
        }
        let suggestions: BridgeWorkspaceFileReferenceSuggestions = serde_json::from_value(value)?;
        Ok((
            suggestions.suggestions,
            suggestions.index_ready.unwrap_or(true),
        ))
    }

    pub fn prime_workspace_file_reference_index(&mut self) -> Result<()> {
        self.call_rpc(
            RpcScope::Host,
            "host.primeWorkspaceFileReferenceIndex",
            json!({}),
        )?;
        Ok(())
    }

    pub fn write_rule_state(
        &mut self,
        enabled_overrides: std::collections::BTreeMap<String, bool>,
    ) -> Result<PathBuf> {
        let value = self.call_rpc(
            RpcScope::Host,
            "host.writeRuleState",
            json!({
                "enabledOverrides": enabled_overrides,
            }),
        )?;
        let path = value
            .as_str()
            .ok_or_else(|| anyhow!("host.writeRuleState returned an invalid value"))?;
        Ok(PathBuf::from(path))
    }

    pub fn write_skill_state(
        &mut self,
        enabled_overrides: std::collections::BTreeMap<String, bool>,
    ) -> Result<PathBuf> {
        let value = self.call_rpc(
            RpcScope::Host,
            "host.writeSkillState",
            json!({
                "enabledOverrides": enabled_overrides,
            }),
        )?;
        let path = value
            .as_str()
            .ok_or_else(|| anyhow!("host.writeSkillState returned an invalid value"))?;
        Ok(PathBuf::from(path))
    }

    pub fn reload_host_metadata(&mut self) -> Result<()> {
        self.call_daemon("session.reloadHostMetadata", None)?;
        self.sync_snapshot_remote()?;
        Ok(())
    }

    pub fn validate_hooks(
        &mut self,
        workspace_root: Option<&str>,
    ) -> Result<crate::hooks_types::HooksValidationReport> {
        let params = match workspace_root {
            Some(root) => json!({ "workspaceRoot": root }),
            None => json!({}),
        };
        let value = self.call_rpc(RpcScope::Host, "host.validateHooks", params)?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn list_hook_entries(
        &mut self,
        workspace_root: Option<&str>,
    ) -> Result<Vec<crate::hooks_types::HookListItem>> {
        let params = match workspace_root {
            Some(root) => json!({ "workspaceRoot": root }),
            None => json!({}),
        };
        let value = self.call_rpc(RpcScope::Host, "host.listHookEntries", params)?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn save_hook_entry(
        &mut self,
        workspace_binding: Option<WorkspaceBinding>,
        request: &crate::hooks_types::SaveHookEntryRequest,
    ) -> Result<()> {
        let mut params = json!({
            "request": request,
        });
        if let Some(obj) = params.as_object_mut()
            && let Some(binding) = workspace_binding
        {
            obj.insert("workspaceBinding".to_string(), json!(binding));
        }
        self.call_rpc(RpcScope::Host, "host.saveHookEntry", params)?;
        Ok(())
    }

    pub fn check_permission(
        &mut self,
        domain: &str,
        value: &str,
        workspace_root: Option<&str>,
    ) -> Result<crate::permissions_types::PermissionCheckResult> {
        let mut params = json!({
            "domain": domain,
            "value": value,
        });
        if let Some(root) = workspace_root {
            params["workspaceRoot"] = json!(root);
        }
        let response = self.call_rpc(RpcScope::Host, "host.checkPermission", params)?;
        Ok(serde_json::from_value(response)?)
    }
}
