use crate::daemon::client::AUTH_POLL_TIMEOUT;
use anyhow::{Result, anyhow};
use serde_json::json;
use std::{
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};

use crate::host_protocol::{
    CliExtensionEntry, CliMarketplaceActionResult, CliMarketplaceCatalogResponse,
    CliMarketplaceSource,
};

use super::{DaemonRuntime, RpcScope};

impl DaemonRuntime {
    pub fn list_extensions(&mut self) -> Result<Vec<CliExtensionEntry>> {
        let params = crate::daemon::params::compact_json(json!({
            "locale": self.current_locale(),
        }));
        let value = self.call_rpc(RpcScope::Direct, "host.listExtensions", params)?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn import_extension_archive(
        &mut self,
        archive_bytes: &[u8],
        file_name: Option<&str>,
    ) -> Result<CliExtensionEntry> {
        use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64_STANDARD};
        let value = self.call_rpc(
            RpcScope::Direct,
            "host.importExtension",
            crate::daemon::params::compact_json(json!({
                "archiveBase64": BASE64_STANDARD.encode(archive_bytes),
                "fileName": file_name,
            })),
        )?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn delete_extension(&mut self, id: &str) -> Result<()> {
        self.call_rpc(
            RpcScope::Direct,
            "host.deleteExtension",
            json!({ "id": id }),
        )?;
        Ok(())
    }

    pub fn set_extension_enabled(&mut self, id: &str, enabled: bool) -> Result<()> {
        self.call_rpc(
            RpcScope::Direct,
            "host.setExtensionEnabled",
            json!({ "id": id, "enabled": enabled }),
        )?;
        Ok(())
    }

    pub fn list_marketplace_sources(&mut self) -> Result<Vec<CliMarketplaceSource>> {
        let params = crate::daemon::params::compact_json(json!({
            "locale": self.current_locale(),
        }));
        let value = self.call_rpc(RpcScope::Direct, "host.listMarketplaceSources", params)?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn add_marketplace_source(
        &mut self,
        locator: &str,
        git_ref: Option<&str>,
    ) -> Result<CliMarketplaceSource> {
        let value = self.call_rpc(
            RpcScope::Direct,
            "host.addMarketplaceSource",
            json!({ "locator": locator, "ref": git_ref }),
        )?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn remove_marketplace_source(&mut self, name: &str) -> Result<CliMarketplaceSource> {
        let value = self.call_rpc(
            RpcScope::Direct,
            "host.removeMarketplaceSource",
            json!({ "name": name }),
        )?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn list_marketplace_catalog(
        &mut self,
        source_id: &str,
    ) -> Result<CliMarketplaceCatalogResponse> {
        let params = crate::daemon::params::compact_json(json!({
            "sourceId": source_id,
            "locale": self.current_locale(),
        }));
        let value = self.call_rpc(RpcScope::Direct, "host.listMarketplaceCatalog", params)?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn install_marketplace_extension(
        &mut self,
        name: &str,
        marketplace: Option<&str>,
    ) -> Result<CliMarketplaceActionResult> {
        let params = crate::daemon::params::compact_json(json!({
            "name": name,
            "marketplace": marketplace,
            "locale": self.current_locale(),
        }));
        let value = self.call_rpc(RpcScope::Direct, "host.installMarketplaceExtension", params)?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn update_extension(&mut self, id: &str) -> Result<CliMarketplaceActionResult> {
        let params = crate::daemon::params::compact_json(json!({
            "id": id,
            "locale": self.current_locale(),
        }));
        let value = self.call_rpc(RpcScope::Direct, "host.updateExtension", params)?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn provider_list_catalog(
        &mut self,
        locale: Option<&str>,
    ) -> Result<crate::host_protocol::ProviderListCatalogResponse> {
        let effective_locale = locale.map(str::to_string).or_else(|| self.current_locale());
        let params = crate::daemon::params::compact_json(json!({ "locale": effective_locale }));
        let value = self.call_rpc(RpcScope::Direct, "provider.listCatalog", params)?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn provider_list_instances(
        &mut self,
        locale: Option<&str>,
    ) -> Result<crate::host_protocol::ProviderListInstancesResponse> {
        let effective_locale = locale.map(str::to_string).or_else(|| self.current_locale());
        let params = crate::daemon::params::compact_json(json!({ "locale": effective_locale }));
        let value = self.call_rpc(RpcScope::Direct, "provider.listInstances", params)?;
        let mut response: crate::host_protocol::ProviderListInstancesResponse =
            serde_json::from_value(value)?;
        if let Some((selection, _)) = &self.thread_model
            && let Some(options) = &selection.options
            && let Some(instance) = response
                .instances
                .iter_mut()
                .find(|instance| instance.id == selection.model.provider_id)
            && let Some(model) = instance
                .models
                .iter_mut()
                .find(|model| model.name == selection.model.name)
        {
            let prefs = model.preferences.get_or_insert_with(Default::default);
            if let Some(effort) = &options.effort {
                prefs.effort = Some(effort.clone());
            }
            if let Some(thinking) = options.thinking_enabled {
                prefs.thinking_enabled = Some(thinking);
            }
            if let Some(tier) = &options.service_tier {
                prefs.service_tier = Some(tier.clone());
            }
            if let Some(mode) = &options.mode {
                prefs.mode = Some(mode.clone());
            }
        }
        Ok(response)
    }

    /// Lists provider instances after warming any enabled, ready, credentialed
    /// instance whose catalog has not finished loading yet. Per-instance refresh
    /// failures are ignored so healthy instances remain inspectable.
    pub fn provider_list_instances_warmed(
        &mut self,
        locale: Option<&str>,
    ) -> Result<crate::host_protocol::ProviderListInstancesResponse> {
        let listed = self.provider_list_instances(locale)?;
        let to_refresh: Vec<String> = listed
            .instances
            .iter()
            .filter(|inst| {
                inst.enabled
                    && inst.status == "ready"
                    && inst.credentials_configured
                    && inst
                        .catalog
                        .as_ref()
                        .is_some_and(|c| matches!(c.state.as_str(), "unloaded" | "loading"))
            })
            .map(|inst| inst.id.clone())
            .collect();
        if to_refresh.is_empty() {
            return Ok(listed);
        }
        for instance_id in to_refresh {
            let _ = self.provider_models_refresh(&instance_id, false);
        }
        self.provider_list_instances(locale)
    }

    pub fn provider_connect(
        &mut self,
        request: &crate::host_protocol::ProviderConnectRequest,
    ) -> Result<crate::host_protocol::ProviderConnectResponse> {
        let value = self.call_rpc(
            RpcScope::Direct,
            "provider.connect",
            serde_json::to_value(request)?,
        )?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn provider_update_instance(
        &mut self,
        request: &crate::host_protocol::ProviderUpdateInstanceRequest,
    ) -> Result<crate::host_protocol::ProviderUpdateInstanceResponse> {
        let value = self.call_rpc(
            RpcScope::Direct,
            "provider.updateInstance",
            serde_json::to_value(request)?,
        )?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn provider_models_list(
        &mut self,
        instance_id: &str,
    ) -> Result<crate::host_protocol::ProviderModelsListResponse> {
        let value = self.call_rpc(
            RpcScope::Direct,
            "provider.models.list",
            json!({ "instanceId": instance_id }),
        )?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn provider_models_refresh(
        &mut self,
        instance_id: &str,
        force: bool,
    ) -> Result<crate::host_protocol::ProviderModelsRefreshResponse> {
        let value = self.call_rpc(
            RpcScope::Direct,
            "provider.models.refresh",
            json!({ "instanceId": instance_id, "force": force }),
        )?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn provider_manual_models_add(
        &mut self,
        request: &crate::host_protocol::ProviderManualModelsAddRequest,
    ) -> Result<crate::host_protocol::ProviderManualModelsAddResponse> {
        let value = self.call_rpc(
            RpcScope::Direct,
            "provider.manualModels.add",
            serde_json::to_value(request)?,
        )?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn provider_manual_models_remove(
        &mut self,
        instance_id: &str,
        model_name: &str,
    ) -> Result<crate::host_protocol::ProviderManualModelsRemoveResponse> {
        let value = self.call_rpc(
            RpcScope::Direct,
            "provider.manualModels.remove",
            json!({ "instanceId": instance_id, "modelName": model_name }),
        )?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn provider_models_update_preferences(
        &mut self,
        request: &crate::host_protocol::ProviderModelsUpdatePreferencesRequest,
    ) -> Result<crate::host_protocol::ProviderModelsUpdatePreferencesResponse> {
        let value = self.call_rpc(
            RpcScope::Direct,
            "provider.models.updatePreferences",
            serde_json::to_value(request)?,
        )?;
        if let Some((selection, _)) = &self.thread_model
            && selection.model.provider_id == request.instance_id
            && selection.model.name == request.model_name
        {
            self.session_transport_sync_pending = true;
        }
        Ok(serde_json::from_value(value)?)
    }

    pub fn provider_auth_begin(
        &mut self,
        request: &crate::host_protocol::ProviderAuthBeginRequest,
    ) -> Result<crate::host_protocol::ProviderAuthBeginResponse> {
        let value = self.call_rpc(
            RpcScope::Direct,
            "provider.auth.begin",
            serde_json::to_value(request)?,
        )?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn provider_auth_poll(
        &mut self,
        request: &crate::host_protocol::ProviderAuthPollRequest,
        interrupted: &AtomicBool,
    ) -> Result<crate::host_protocol::ProviderAuthPollResponse> {
        // Browser sign-in can outlast a normal RPC. Keep this socket usable to
        // cancel the session immediately on Ctrl+C, even with a poll in flight.
        let id = self
            .client
            .send_request("provider.auth.poll", serde_json::to_value(request)?)
            .inspect_err(|err| self.daemon_failed = err.is_transport())?;
        let deadline = Instant::now() + AUTH_POLL_TIMEOUT;
        loop {
            if let Some(result) = self.client.try_take_response(id) {
                return Ok(serde_json::from_value(result?)?);
            }
            if interrupted.load(Ordering::Relaxed) {
                self.client.discard_response(id);
                return Err(anyhow!("{}", rust_i18n::t!("tui.model_add.auth_cancelled")));
            }
            if Instant::now() >= deadline {
                self.client.discard_response(id);
                return Err(anyhow!(
                    "provider.auth.poll timed out after {}s",
                    AUTH_POLL_TIMEOUT.as_secs()
                ));
            }
            if let Some(notification) = self
                .client
                .next_notification(Duration::from_millis(100))
                .inspect_err(|err| self.daemon_failed = err.is_transport())?
            {
                self.handle_notification(notification);
            }
        }
    }

    pub fn provider_auth_cancel(
        &mut self,
        session_id: &str,
    ) -> Result<crate::host_protocol::ProviderAuthCancelResponse> {
        let value = self.call_rpc(
            RpcScope::Direct,
            "provider.auth.cancel",
            json!({ "sessionId": session_id }),
        )?;
        Ok(serde_json::from_value(value)?)
    }
}
