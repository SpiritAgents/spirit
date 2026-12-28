use super::super::*;
use crate::model_registry::{
    find_inspected_model, model_ref_is_sendable_in_instances, model_ref_key,
    models_in_display_order, parse_model_ref_selector_from_instances,
};

pub(super) fn parse_optional_knob_clear_or_value(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.eq_ignore_ascii_case("default")
        || trimmed.eq_ignore_ascii_case("off")
    {
        None
    } else {
        Some(trimmed.to_string())
    }
}

impl TuiShell {
    pub(crate) fn handle_model_slash(&mut self, args: &[&str]) {
        match args {
            [] => self.open_model_picker(),
            ["list"] => match self.runtime.provider_list_instances_warmed(None) {
                Ok(resp) => {
                    let list = resp
                        .instances
                        .iter()
                        .flat_map(|instance| {
                            let unavailable = instance.status == "unavailable";
                            models_in_display_order(&instance.models).map(move |model| {
                                let mut flags = Vec::new();
                                if unavailable {
                                    flags.push(
                                        t!("tui.model_picker.status.unavailable").into_owned(),
                                    );
                                }
                                if model.profile_source == "unknown" {
                                    flags.push(t!("tui.model_picker.status.unknown").into_owned());
                                }
                                if flags.is_empty() {
                                    format!("{}::{}", instance.id, model.name)
                                } else {
                                    format!("{}::{} {}", instance.id, model.name, flags.join(" "))
                                }
                            })
                        })
                        .collect::<Vec<_>>()
                        .join(", ");
                    let active = self.runtime.config().active_model.clone();
                    self.messages.push(ThreadMessage {
                        role: MessageRole::Agent,
                        content: t!(
                            "tui.model.list",
                            current = self.runtime.config().active_model_name(),
                            list = list
                        )
                        .into_owned(),
                        sender: None,
                        tool_block: None,
                    });
                    if !active.is_empty()
                        && !model_ref_is_sendable_in_instances(&resp.instances, &active)
                    {
                        self.push_agent_message(
                            t!(
                                "tui.model_picker.active_unavailable",
                                model = model_ref_key(&active)
                            )
                            .into_owned(),
                        );
                    }
                }
                Err(err) => self.push_agent_message(err.to_string()),
            },
            ["use"] => {
                self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!("tui.model.use_usage").into_owned(),
                    sender: None,
                    tool_block: None,
                });
            }
            ["use", model] => {
                let listed = match self.runtime.provider_list_instances_warmed(None) {
                    Ok(resp) => resp,
                    Err(err) => {
                        self.push_agent_message(err.to_string());
                        return;
                    }
                };
                let model_ref =
                    match parse_model_ref_selector_from_instances(&listed.instances, model) {
                        Ok(model_ref) => model_ref,
                        Err(message) => {
                            self.messages.push(ThreadMessage {
                                role: MessageRole::Agent,
                                content: message,
                                sender: None,
                                tool_block: None,
                            });
                            return;
                        }
                    };
                if let Some((instance, _)) = find_inspected_model(&listed.instances, &model_ref)
                    && !model_ref_is_sendable_in_instances(&listed.instances, &model_ref)
                {
                    let reason = instance
                        .unavailable_reason
                        .as_deref()
                        .unwrap_or("unavailable");
                    self.push_agent_message(
                        t!(
                            "tui.model_picker.unavailable_selected",
                            provider = instance.id,
                            reason = reason
                        )
                        .into_owned(),
                    );
                    return;
                }
                match self.runtime.select_model(model_ref) {
                    Ok(_) => {
                        self.apply_runtime_events();
                        self.messages.push(ThreadMessage {
                            role: MessageRole::Agent,
                            content: t!("tui.model_picker.switch_success", model = model)
                                .into_owned(),
                            sender: None,
                            tool_block: None,
                        });
                    }
                    Err(err) => {
                        self.messages.push(ThreadMessage {
                            role: MessageRole::Agent,
                            content: err.to_string(),
                            sender: None,
                            tool_block: None,
                        });
                    }
                }
            }
            ["add"] => {
                if self.open_model_add_form() {
                    self.messages.push(ThreadMessage {
                        role: MessageRole::Agent,
                        content: t!("tui.model_add.opened").into_owned(),
                        sender: None,
                        tool_block: None,
                    });
                }
            }
            ["effort", token] => {
                let Some(normalized) = crate::host_protocol::normalize_effort_token(token) else {
                    self.push_agent_message(
                        t!(
                            "cli.model.error.effort_invalid",
                            expected = crate::host_protocol::EFFORT_TOKENS.join(", "),
                            received = *token
                        )
                        .into_owned(),
                    );
                    return;
                };
                self.update_active_model_knob("effort", |patch| {
                    patch.effort = crate::host_protocol::PatchField::from_option(
                        (normalized != "default").then(|| normalized.to_string()),
                    );
                    normalized.to_string()
                });
            }
            ["thinking", raw] => {
                let enabled = match raw.to_ascii_lowercase().as_str() {
                    "on" | "true" | "1" => true,
                    "off" | "false" | "0" => false,
                    _ => {
                        self.push_agent_message(t!("tui.model.usage").into_owned());
                        return;
                    }
                };
                self.update_active_model_knob("thinking", |patch| {
                    patch.thinking_enabled = crate::host_protocol::PatchField::Set(enabled);
                    if enabled { "on" } else { "off" }.to_string()
                });
            }
            ["tier", tier_id] => {
                let next = parse_optional_knob_clear_or_value(tier_id);
                let display = next.clone().unwrap_or_else(|| "default".to_string());
                self.update_active_model_knob("serviceTier", |patch| {
                    patch.service_tier = crate::host_protocol::PatchField::from_option(next);
                    display
                });
            }
            ["mode", mode_id] => {
                let next = parse_optional_knob_clear_or_value(mode_id);
                let display = next.clone().unwrap_or_else(|| "default".to_string());
                self.update_active_model_knob("mode", |patch| {
                    patch.mode = crate::host_protocol::PatchField::from_option(next);
                    display
                });
            }
            ["remove"] => {
                self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!("tui.model.remove_usage").into_owned(),
                    sender: None,
                    tool_block: None,
                });
            }
            ["remove", model] => {
                let listed = match self.runtime.provider_list_instances(None) {
                    Ok(resp) => resp,
                    Err(err) => {
                        self.push_agent_message(err.to_string());
                        return;
                    }
                };
                let model_ref =
                    match parse_model_ref_selector_from_instances(&listed.instances, model) {
                        Ok(model_ref) => model_ref,
                        Err(message) => {
                            self.messages.push(ThreadMessage {
                                role: MessageRole::Agent,
                                content: message,
                                sender: None,
                                tool_block: None,
                            });
                            return;
                        }
                    };
                if let Some((_, inspected)) = find_inspected_model(&listed.instances, &model_ref)
                    && !inspected.is_manual
                    && inspected.in_catalog
                {
                    self.push_agent_message(t!("tui.model.catalog_remove_disallowed").into_owned());
                    return;
                }
                match self
                    .runtime
                    .provider_manual_models_remove(&model_ref.provider_id, &model_ref.name)
                {
                    Ok(resp) => {
                        self.sync_runtime_config_from_daemon();
                        let content = if resp.removed {
                            t!("tui.model.removed", model = model).into_owned()
                        } else {
                            t!("tui.model.not_found", model = model).into_owned()
                        };
                        self.messages.push(ThreadMessage {
                            role: MessageRole::Agent,
                            content,
                            sender: None,
                            tool_block: None,
                        });
                    }
                    Err(err) => {
                        self.messages.push(ThreadMessage {
                            role: MessageRole::Agent,
                            content: err.to_string(),
                            sender: None,
                            tool_block: None,
                        });
                    }
                }
            }
            _ => {
                self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!("tui.model.usage").into_owned(),
                    sender: None,
                    tool_block: None,
                });
            }
        }
    }

    fn update_active_model_knob<F>(&mut self, knob_name: &str, mutate: F)
    where
        F: FnOnce(&mut crate::host_protocol::ProviderModelPreferencesPatch) -> String,
    {
        let active = self.runtime.config().active_model.clone();
        if active.is_empty() {
            self.push_agent_message(t!("tui.send.no_active_model").into_owned());
            return;
        }
        let listed = match self.runtime.provider_list_instances_warmed(None) {
            Ok(resp) => resp,
            Err(err) => {
                self.push_agent_message(t!("tui.model_picker.knob_failed", err = err).into_owned());
                return;
            }
        };
        if find_inspected_model(&listed.instances, &active).is_none() {
            self.push_agent_message(
                t!(
                    "tui.model_picker.active_unavailable",
                    model = model_ref_key(&active)
                )
                .into_owned(),
            );
            return;
        }

        let mut patch = crate::host_protocol::ProviderModelPreferencesPatch::default();
        let display_value = mutate(&mut patch);
        let request = crate::host_protocol::ProviderModelsUpdatePreferencesRequest {
            instance_id: active.provider_id,
            model_name: active.name.clone(),
            patch,
        };
        match self.runtime.provider_models_update_preferences(&request) {
            Ok(_) => {
                self.sync_runtime_config_from_daemon();
                self.push_agent_message(
                    t!(
                        "tui.model_picker.knob_updated",
                        knob = knob_name,
                        model = active.name,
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
}
