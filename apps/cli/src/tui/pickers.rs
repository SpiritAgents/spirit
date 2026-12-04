use super::image_paths::list_local_image_files;
use super::*;
use crate::host_protocol::{
    ProviderInspectedInstance, ProviderModelIntent, ProviderModelsUpdateRequest,
};
use crate::model_registry::ModelRef;
use crate::view::ModelPickerItemView;

pub(crate) fn model_picker_items_from_instances(
    instances: &[ProviderInspectedInstance],
) -> Vec<ModelPickerItemView> {
    let mut items = Vec::new();
    for instance in instances {
        let provider_label = instance
            .label
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or_else(|| {
                instance
                    .contribution
                    .as_ref()
                    .map(|c| c.display_name.as_str())
            })
            .unwrap_or(instance.id.as_str())
            .to_string();

        for model in &instance.models {
            let display_title = model
                .profile
                .as_ref()
                .and_then(|p| p.display_name.as_deref())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(model.name.as_str())
                .to_string();
            let supported_efforts = model
                .profile
                .as_ref()
                .and_then(|p| p.effort.as_ref())
                .map(|e| e.values.clone())
                .unwrap_or_default();
            let thinking_switchable = model
                .profile
                .as_ref()
                .and_then(|p| p.thinking.as_ref())
                .is_some_and(|t| t.switchable);
            let thinking_default_on = model
                .profile
                .as_ref()
                .and_then(|p| p.thinking.as_ref())
                .is_some_and(|t| t.always || t.default_state.as_deref().unwrap_or("on") == "on");
            let supported_service_tiers = model
                .profile
                .as_ref()
                .and_then(|p| p.service_tiers.as_ref())
                .map(|tiers| tiers.iter().map(|t| t.id.clone()).collect())
                .unwrap_or_default();
            let supported_modes = model
                .profile
                .as_ref()
                .and_then(|p| p.modes.clone())
                .unwrap_or_default();

            items.push(ModelPickerItemView {
                provider_id: instance.id.clone(),
                provider_label: provider_label.clone(),
                name: model.name.clone(),
                display_title,
                instance_status: instance.status.clone(),
                unavailable_reason: instance.unavailable_reason.clone(),
                profile_source: model.profile_source.clone(),
                delisted: model.delisted,
                effort: model.selection.effort.clone(),
                supported_efforts,
                thinking_enabled: model.selection.thinking_enabled,
                thinking_switchable,
                thinking_default_on,
                service_tier: model.selection.service_tier.clone(),
                supported_service_tiers,
                mode: model.selection.mode.clone(),
                supported_modes,
                knobs_error: model.knobs_error.clone(),
            });
        }
    }
    items
}

pub(crate) fn next_optional_cycle_value(
    current: Option<&str>,
    supported: &[String],
) -> Option<String> {
    if supported.is_empty() {
        return None;
    }
    match current {
        None => Some(supported[0].clone()),
        Some(cur) => match supported.iter().position(|candidate| candidate == cur) {
            Some(idx) if idx + 1 < supported.len() => Some(supported[idx + 1].clone()),
            _ => None,
        },
    }
}

pub(crate) const APPROVAL_LEVEL_OPTIONS: [&str; 3] =
    ["default", "auto-approval", "bypass-approval"];
pub(crate) const TUI_MODE_OPTIONS: [&str; 2] = [
    crate::ports::TUI_MODE_INLINE,
    crate::ports::TUI_MODE_FULLSCREEN,
];

pub(crate) fn tui_mode_picker_index(current: &str) -> usize {
    if crate::ports::normalize_tui_mode(current) == crate::ports::TUI_MODE_FULLSCREEN {
        1
    } else {
        0
    }
}

pub(crate) fn approval_level_picker_index(current: &str) -> usize {
    match crate::ports::normalize_approval_level(current).as_str() {
        "bypass-approval" => 2,
        "auto-approval" => 1,
        _ => 0,
    }
}

pub(crate) fn mode_picker_index(current: MainInputMode) -> usize {
    MainInputMode::ALL
        .iter()
        .position(|mode| *mode == current)
        .unwrap_or(0)
}

impl TuiShell {
    pub fn cancel_model_picker(&mut self) {
        self.model_picker_active = false;
    }

    pub fn cancel_language_picker(&mut self) {
        self.language_picker_active = false;
    }

    pub fn cancel_approval_picker(&mut self) {
        self.approval_picker_active = false;
    }

    pub fn cancel_tui_picker(&mut self) {
        self.tui_picker_active = false;
    }

    pub fn cancel_mode_picker(&mut self) {
        self.mode_picker_active = false;
    }

    pub fn select_next_model(&mut self) {
        let total = self.model_picker_items.len();
        if total == 0 {
            return;
        }
        self.model_picker_index = (self.model_picker_index + 1) % total;
    }

    pub fn select_next_language(&mut self) {
        let locales = locale::supported_ui_locales();
        if locales.is_empty() {
            return;
        }
        self.language_picker_index = (self.language_picker_index + 1) % locales.len();
    }

    pub fn select_next_approval_level(&mut self) {
        self.approval_picker_index =
            (self.approval_picker_index + 1) % APPROVAL_LEVEL_OPTIONS.len();
    }

    pub fn select_next_tui_mode(&mut self) {
        self.tui_picker_index = (self.tui_picker_index + 1) % TUI_MODE_OPTIONS.len();
    }

    pub fn select_next_mode(&mut self) {
        self.mode_picker_index = (self.mode_picker_index + 1) % MainInputMode::ALL.len();
    }

    pub fn select_prev_model(&mut self) {
        let total = self.model_picker_items.len();
        if total == 0 {
            return;
        }
        if self.model_picker_index == 0 {
            self.model_picker_index = total - 1;
        } else {
            self.model_picker_index -= 1;
        }
    }

    pub fn select_prev_language(&mut self) {
        let locales = locale::supported_ui_locales();
        if locales.is_empty() {
            return;
        }
        if self.language_picker_index == 0 {
            self.language_picker_index = locales.len() - 1;
        } else {
            self.language_picker_index -= 1;
        }
    }

    pub fn select_prev_approval_level(&mut self) {
        if self.approval_picker_index == 0 {
            self.approval_picker_index = APPROVAL_LEVEL_OPTIONS.len() - 1;
        } else {
            self.approval_picker_index -= 1;
        }
    }

    pub fn select_prev_tui_mode(&mut self) {
        if self.tui_picker_index == 0 {
            self.tui_picker_index = TUI_MODE_OPTIONS.len() - 1;
        } else {
            self.tui_picker_index -= 1;
        }
    }

    pub fn select_prev_mode(&mut self) {
        if self.mode_picker_index == 0 {
            self.mode_picker_index = MainInputMode::ALL.len() - 1;
        } else {
            self.mode_picker_index -= 1;
        }
    }

    pub fn cycle_selected_model_effort(&mut self, forward: bool) {
        let Some(item) = self
            .model_picker_items
            .get(self.model_picker_index)
            .cloned()
        else {
            return;
        };
        if item.supported_efforts.is_empty() {
            return;
        }
        let mut options = vec!["default".to_string()];
        for token in &item.supported_efforts {
            if token != "default" && !options.contains(token) {
                options.push(token.clone());
            }
        }
        let current = item.effort.as_deref().unwrap_or("default");
        let cur_idx = options.iter().position(|v| v == current).unwrap_or(0);
        let next_idx = if forward {
            (cur_idx + 1) % options.len()
        } else if cur_idx == 0 {
            options.len() - 1
        } else {
            cur_idx - 1
        };
        let next_effort = options[next_idx].clone();
        self.update_model_picker_item_knob(&item, "effort", |intent| {
            intent.effort = (next_effort != "default").then(|| next_effort.clone());
            next_effort.clone()
        });
    }

    pub fn toggle_selected_model_thinking(&mut self) {
        let Some(item) = self
            .model_picker_items
            .get(self.model_picker_index)
            .cloned()
        else {
            return;
        };
        if !item.thinking_switchable {
            return;
        }
        let next = !item.thinking_enabled.unwrap_or(item.thinking_default_on);
        self.update_model_picker_item_knob(&item, "thinking", |intent| {
            intent.thinking_enabled = Some(next);
            if next { "on" } else { "off" }.to_string()
        });
    }

    pub fn cycle_selected_model_service_tier(&mut self) {
        let Some(item) = self
            .model_picker_items
            .get(self.model_picker_index)
            .cloned()
        else {
            return;
        };
        if item.supported_service_tiers.is_empty() {
            return;
        }
        let next =
            next_optional_cycle_value(item.service_tier.as_deref(), &item.supported_service_tiers);
        let display = next.clone().unwrap_or_else(|| "default".to_string());
        self.update_model_picker_item_knob(&item, "serviceTier", |intent| {
            intent.service_tier = next;
            display
        });
    }

    pub fn cycle_selected_model_mode(&mut self) {
        let Some(item) = self
            .model_picker_items
            .get(self.model_picker_index)
            .cloned()
        else {
            return;
        };
        if item.supported_modes.is_empty() {
            return;
        }
        let next = next_optional_cycle_value(item.mode.as_deref(), &item.supported_modes);
        let display = next.clone().unwrap_or_else(|| "default".to_string());
        self.update_model_picker_item_knob(&item, "mode", |intent| {
            intent.mode = next;
            display
        });
    }

    fn update_model_picker_item_knob<F>(
        &mut self,
        item: &ModelPickerItemView,
        knob_name: &str,
        mutate: F,
    ) where
        F: FnOnce(&mut ProviderModelIntent) -> String,
    {
        let existing_profile = self
            .runtime
            .config()
            .find_provider_entry(&item.provider_id)
            .and_then(|p| {
                crate::model_registry::AppConfig::find_model_entry_in_provider(p, &item.name)
            })
            .and_then(|m| m.profile.clone());

        let mut intent = ProviderModelIntent {
            name: item.name.clone(),
            effort: item.effort.clone(),
            thinking_enabled: item.thinking_enabled,
            service_tier: item.service_tier.clone(),
            mode: item.mode.clone(),
            profile: existing_profile,
        };
        let display_value = mutate(&mut intent);

        let request = ProviderModelsUpdateRequest {
            instance_id: item.provider_id.clone(),
            model: intent,
        };
        match self.runtime.provider_models_update(&request) {
            Ok(_) => {
                if let Ok(updated) = self.runtime.reload_config_from_daemon() {
                    self.runtime.replace_config(updated);
                    self.apply_runtime_events();
                }
                if let Ok(resp) = self.runtime.provider_list_instances(None) {
                    self.model_picker_items = model_picker_items_from_instances(&resp.instances);
                }
                self.push_agent_message(
                    t!(
                        "tui.model_picker.knob_updated",
                        knob = knob_name,
                        model = item.name,
                        value = display_value
                    )
                    .into_owned(),
                );
            }
            Err(err) => {
                self.push_agent_message(t!("tui.model_picker.knob_failed", err = err).into_owned());
            }
        }
    }

    pub fn confirm_model_picker(&mut self) {
        let Some(item) = self
            .model_picker_items
            .get(self.model_picker_index)
            .cloned()
        else {
            self.model_picker_active = false;
            return;
        };
        if item.instance_status == "unavailable" {
            let reason = item.unavailable_reason.as_deref().unwrap_or("unavailable");
            self.push_agent_message(
                t!(
                    "tui.model_picker.unavailable_selected",
                    provider = item.provider_id,
                    reason = reason
                )
                .into_owned(),
            );
            self.model_picker_active = false;
            return;
        }
        let selected = ModelRef {
            provider_id: item.provider_id.clone(),
            name: item.name.clone(),
        };

        let mut config = self.runtime.config().clone();
        config.active_model = selected.clone();
        if let Err(err) = self.config_store.save(&config) {
            self.messages.push(ThreadMessage {
                role: MessageRole::Agent,
                content: t!("tui.model_picker.switch_saved_fail", err = err).into_owned(),
                tool_block: None,
            });
        } else {
            let refreshed = self.runtime.reload_config_from_daemon().unwrap_or(config);
            self.runtime.replace_config(refreshed);
            self.apply_runtime_events();
            self.messages.push(ThreadMessage {
                role: MessageRole::Agent,
                content: t!("tui.model_picker.switch_success", model = selected.name).into_owned(),
                tool_block: None,
            });
        }
        self.model_picker_active = false;
    }

    pub fn confirm_language_picker(&mut self) {
        let locales = locale::supported_ui_locales();
        let Some(selected) = locales.get(self.language_picker_index).copied() else {
            self.language_picker_active = false;
            return;
        };

        self.switch_ui_locale(selected);
        self.language_picker_active = false;
    }

    pub fn confirm_approval_picker(&mut self) {
        let Some(selected) = APPROVAL_LEVEL_OPTIONS
            .get(self.approval_picker_index)
            .copied()
        else {
            self.approval_picker_active = false;
            return;
        };

        match self.runtime.set_approval_level(selected) {
            Ok(()) => self.push_agent_message(
                t!(
                    "tui.approval.changed",
                    level = crate::ui::approval_level_label(selected)
                )
                .into_owned(),
            ),
            Err(err) => self.push_agent_message(t!("tui.approval.failed", err = err).into_owned()),
        }
        self.approval_picker_active = false;
    }

    pub fn confirm_tui_picker(&mut self) {
        let Some(selected) = TUI_MODE_OPTIONS.get(self.tui_picker_index).copied() else {
            self.tui_picker_active = false;
            return;
        };

        self.persist_tui_mode(selected);
        self.tui_picker_active = false;
    }

    pub fn confirm_mode_picker(&mut self) {
        let Some(selected) = MainInputMode::ALL.get(self.mode_picker_index).copied() else {
            self.mode_picker_active = false;
            return;
        };

        self.switch_input_mode_with_feedback(selected);
        self.mode_picker_active = false;
    }

    pub fn cancel_thread_picker(&mut self) {
        self.thread_picker_active = false;
    }

    pub fn open_subagent_picker(&mut self) {
        self.subagent.picker_active = true;
        self.subagent.picker_index = 0;
    }

    pub fn cancel_subagent_picker(&mut self) {
        self.subagent.picker_active = false;
    }

    pub fn select_next_subagent(&mut self) {
        let total = self.runtime.subagent_sessions().len();
        if total == 0 {
            return;
        }
        self.subagent.picker_index = (self.subagent.picker_index + 1) % total;
    }

    pub fn select_prev_subagent(&mut self) {
        let total = self.runtime.subagent_sessions().len();
        if total == 0 {
            return;
        }
        if self.subagent.picker_index == 0 {
            self.subagent.picker_index = total - 1;
        } else {
            self.subagent.picker_index -= 1;
        }
    }

    pub fn confirm_subagent_picker(&mut self) {
        let Some(summary) = self
            .runtime
            .subagent_sessions()
            .get(self.subagent.picker_index)
            .cloned()
        else {
            self.subagent.picker_active = false;
            return;
        };

        self.subagent.picker_active = false;
        self.open_subagent_view(&summary.session_id);
    }

    pub fn select_next_thread(&mut self) {
        if self.thread_picker_sessions.is_empty() {
            return;
        }
        self.thread_picker_index =
            (self.thread_picker_index + 1) % self.thread_picker_sessions.len();
    }

    pub fn select_prev_thread(&mut self) {
        if self.thread_picker_sessions.is_empty() {
            return;
        }
        if self.thread_picker_index == 0 {
            self.thread_picker_index = self.thread_picker_sessions.len() - 1;
        } else {
            self.thread_picker_index -= 1;
        }
    }

    pub fn confirm_thread_picker(&mut self) {
        let Some(selected) = self
            .thread_picker_sessions
            .get(self.thread_picker_index)
            .cloned()
        else {
            self.thread_picker_active = false;
            return;
        };
        self.thread_picker_active = false;
        self.load_stored_session(&selected.session_id);
    }

    pub fn cancel_image_picker(&mut self) {
        self.image_picker_active = false;
    }

    pub fn add_pending_image_with_feedback(&mut self, path: std::path::PathBuf) {
        if !path.exists() {
            super::logging::log_event(&format!(
                "[clipboard] image file does not exist: {}",
                path.display()
            ));
            return;
        }
        let path_str = path.to_string_lossy().to_string();
        self.runtime.add_pending_image(path_str.clone());
        self.messages.push(super::ThreadMessage {
            role: super::MessageRole::Agent,
            content: super::t!(
                "tui.image_picker.added",
                count = self.runtime.session().pending_image_paths().len(),
                path = path_str
            )
            .into_owned(),
            tool_block: None,
        });
    }

    pub fn select_next_image(&mut self) {
        if self.image_picker_files.is_empty() {
            return;
        }
        self.image_picker_index = (self.image_picker_index + 1) % self.image_picker_files.len();
    }

    pub fn select_prev_image(&mut self) {
        if self.image_picker_files.is_empty() {
            return;
        }
        if self.image_picker_index == 0 {
            self.image_picker_index = self.image_picker_files.len() - 1;
        } else {
            self.image_picker_index -= 1;
        }
    }

    pub fn confirm_image_picker(&mut self) {
        let Some(selected) = self
            .image_picker_files
            .get(self.image_picker_index)
            .cloned()
        else {
            self.image_picker_active = false;
            return;
        };

        self.image_picker_active = false;
        self.runtime.add_pending_image(selected.clone());
        self.messages.push(ThreadMessage {
            role: MessageRole::Agent,
            content: t!(
                "tui.image_picker.added",
                count = self.runtime.session().pending_image_paths().len(),
                path = selected
            )
            .into_owned(),
            tool_block: None,
        });
    }

    pub(super) fn reset_primary_picker_overlay(&mut self) {
        self.cancel_pending_provider_auth();
        self.exit_rewind_picker_mode();
        self.exit_fork_picker_mode();
        self.model_picker_active = false;
        self.language_picker_active = false;
        self.approval_picker_active = false;
        self.tui_picker_active = false;
        self.mode_picker_active = false;
        self.thread_picker_active = false;
        self.image_picker_active = false;
        self.forms.active = None;
        self.set_input(String::new());
        self.refresh_suggestions();
    }

    pub(super) fn open_model_picker(&mut self) {
        let items = match self.runtime.provider_list_instances(None) {
            Ok(resp) => model_picker_items_from_instances(&resp.instances),
            Err(err) => {
                self.push_agent_message(err.to_string());
                return;
            }
        };
        if items.is_empty() {
            self.messages.push(ThreadMessage {
                role: MessageRole::Agent,
                content: t!("tui.model_picker.empty").into_owned(),
                tool_block: None,
            });
            return;
        }

        self.model_picker_index = items
            .iter()
            .position(|item| {
                item.provider_id == self.runtime.config().active_model.provider_id
                    && item.name == self.runtime.config().active_model.name
            })
            .unwrap_or(0);
        self.model_picker_items = items;
        self.reset_primary_picker_overlay();
        self.model_picker_active = true;
    }

    pub(super) fn open_language_picker(&mut self) {
        let current = locale::normalize_ui_locale(rust_i18n::locale().as_ref());
        self.language_picker_index = locale::supported_ui_locales()
            .iter()
            .position(|candidate| *candidate == current)
            .unwrap_or(0);
        self.reset_primary_picker_overlay();
        self.language_picker_active = true;
    }

    pub(super) fn open_approval_picker(&mut self) {
        self.approval_picker_index = approval_level_picker_index(self.runtime.approval_level());
        self.reset_primary_picker_overlay();
        self.approval_picker_active = true;
    }

    pub(super) fn open_tui_picker(&mut self) {
        self.tui_picker_index = tui_mode_picker_index(self.current_tui_mode());
        self.reset_primary_picker_overlay();
        self.tui_picker_active = true;
    }

    pub(super) fn open_mode_picker(&mut self) {
        self.mode_picker_index = mode_picker_index(self.input_mode());
        self.reset_primary_picker_overlay();
        self.mode_picker_active = true;
    }

    pub(super) fn persist_tui_mode(&mut self, mode: &str) {
        let Some(normalized) = crate::ports::parse_tui_mode_strict(mode) else {
            self.push_agent_message(t!("tui.tui.usage").into_owned());
            return;
        };
        let mut config = self.runtime.config().clone();
        config.tui = normalized.clone();
        if let Err(err) = self.config_store.save(&config) {
            self.push_agent_message(t!("tui.tui.save_failed", err = err).into_owned());
            return;
        }
        self.runtime.store_config(config);
        if self.current_tui_mode() != normalized {
            self.pending_tui_mode = Some(normalized.clone());
        }
        self.push_agent_message(
            t!(
                "tui.tui.changed",
                mode = crate::ui::tui_mode_label(&normalized)
            )
            .into_owned(),
        );
    }

    pub(super) fn open_thread_picker(&mut self) {
        match self.chat_repository.list() {
            Ok(files) => {
                if files.is_empty() {
                    self.messages.push(ThreadMessage {
                        role: MessageRole::Agent,
                        content: t!("tui.session_picker.empty").into_owned(),
                        tool_block: None,
                    });
                    return;
                }
                self.thread_picker_sessions = files;
                self.thread_picker_index = 0;
                self.reset_primary_picker_overlay();
                self.thread_picker_active = true;
            }
            Err(err) => {
                self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!("tui.session_picker.read_failed", err = err).into_owned(),
                    tool_block: None,
                });
            }
        }
    }

    pub(super) fn open_image_picker(&mut self) {
        match list_local_image_files() {
            Ok(files) => {
                if files.is_empty() {
                    self.messages.push(ThreadMessage {
                        role: MessageRole::Agent,
                        content: t!("tui.image_picker.empty").into_owned(),
                        tool_block: None,
                    });
                    return;
                }
                self.image_picker_files = files;
                self.image_picker_index = 0;
                self.reset_primary_picker_overlay();
                self.image_picker_active = true;
            }
            Err(err) => {
                self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!("tui.image_picker.read_failed", err = err).into_owned(),
                    tool_block: None,
                });
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{model_picker_items_from_instances, next_optional_cycle_value};
    use crate::host_protocol::{
        ModelThinkingProfile, ProviderInspectedInstance, ProviderInspectedModel,
        ProviderModelIntent, ResolvedModelProfile,
    };

    #[test]
    fn model_picker_tracks_thinking_default_on_from_profile_default_state() {
        let instance = ProviderInspectedInstance {
            id: "sample".to_string(),
            extension_id: "built-in/sample".to_string(),
            provider: "sample".to_string(),
            label: Some("Sample".to_string()),
            enabled: true,
            status: "ready".to_string(),
            unavailable_reason: None,
            unavailable_detail: None,
            contribution: None,
            config_errors: Vec::new(),
            models: vec![
                ProviderInspectedModel {
                    name: "default-off-model".to_string(),
                    selection: ProviderModelIntent {
                        name: "default-off-model".to_string(),
                        ..ProviderModelIntent::default()
                    },
                    profile: Some(ResolvedModelProfile {
                        name: "default-off-model".to_string(),
                        thinking: Some(ModelThinkingProfile {
                            switchable: true,
                            default_state: Some("off".to_string()),
                            blocked_efforts: Vec::new(),
                            always: false,
                        }),
                        ..ResolvedModelProfile::default()
                    }),
                    profile_source: "catalog".to_string(),
                    delisted: false,
                    knobs_error: None,
                    knobs_error_field: None,
                },
                ProviderInspectedModel {
                    name: "default-on-model".to_string(),
                    selection: ProviderModelIntent {
                        name: "default-on-model".to_string(),
                        ..ProviderModelIntent::default()
                    },
                    profile: Some(ResolvedModelProfile {
                        name: "default-on-model".to_string(),
                        thinking: Some(ModelThinkingProfile {
                            switchable: true,
                            default_state: Some("on".to_string()),
                            blocked_efforts: Vec::new(),
                            always: false,
                        }),
                        ..ResolvedModelProfile::default()
                    }),
                    profile_source: "catalog".to_string(),
                    delisted: false,
                    knobs_error: None,
                    knobs_error_field: None,
                },
            ],
        };

        let items = model_picker_items_from_instances(&[instance]);
        assert_eq!(items.len(), 2);
        assert!(items[0].thinking_switchable);
        assert!(!items[0].thinking_default_on);
        assert!(
            !items[0]
                .thinking_enabled
                .unwrap_or(items[0].thinking_default_on)
        );
        assert!(items[1].thinking_switchable);
        assert!(items[1].thinking_default_on);
        assert!(
            items[1]
                .thinking_enabled
                .unwrap_or(items[1].thinking_default_on)
        );
    }

    #[test]
    fn next_optional_cycle_value_includes_unset_step_for_single_and_multi_values() {
        let single = vec!["fast".to_string()];
        assert_eq!(
            next_optional_cycle_value(None, &single),
            Some("fast".to_string())
        );
        assert_eq!(next_optional_cycle_value(Some("fast"), &single), None);

        let multi = vec![
            "default".to_string(),
            "flex".to_string(),
            "priority".to_string(),
        ];
        assert_eq!(
            next_optional_cycle_value(None, &multi),
            Some("default".to_string())
        );
        assert_eq!(
            next_optional_cycle_value(Some("default"), &multi),
            Some("flex".to_string())
        );
        assert_eq!(
            next_optional_cycle_value(Some("flex"), &multi),
            Some("priority".to_string())
        );
        assert_eq!(next_optional_cycle_value(Some("priority"), &multi), None);
        assert_eq!(next_optional_cycle_value(Some("stale"), &multi), None);
    }

    #[test]
    fn mode_picker_index_maps_all_agent_modes() {
        use super::mode_picker_index;
        use crate::view::MainInputMode;

        assert_eq!(mode_picker_index(MainInputMode::Agent), 0);
        assert_eq!(mode_picker_index(MainInputMode::Plan), 1);
        assert_eq!(mode_picker_index(MainInputMode::Ask), 2);
        assert_eq!(mode_picker_index(MainInputMode::Debug), 3);
    }
}
