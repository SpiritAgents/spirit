use super::image_paths::{
    is_supported_image_path, parse_image_path_and_prompt, trim_wrapped_quotes,
};
use super::mcp_actions::{PromptTail, classify_prompt_tail, non_empty_opt};
use super::*;

pub(crate) fn parse_optional_knob_clear_or_value(raw: &str) -> Option<String> {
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
            ["list"] => match self.runtime.provider_list_instances(None) {
                Ok(resp) => {
                    let list = resp
                        .instances
                        .iter()
                        .flat_map(|instance| {
                            let unavailable = instance.status == "unavailable";
                            instance.models.iter().map(move |model| {
                                let mut flags = Vec::new();
                                if unavailable {
                                    flags.push(
                                        t!("tui.model_picker.status.unavailable").into_owned(),
                                    );
                                }
                                if model.delisted {
                                    flags.push(t!("tui.model_picker.status.delisted").into_owned());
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
                    self.messages.push(ThreadMessage {
                        role: MessageRole::Agent,
                        content: t!(
                            "tui.model.list",
                            current = self.runtime.config().active_model_name(),
                            list = list
                        )
                        .into_owned(),
                        tool_block: None,
                    });
                }
                Err(err) => self.push_agent_message(err.to_string()),
            },
            ["use"] => {
                self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!("tui.model.use_usage").into_owned(),
                    tool_block: None,
                });
            }
            ["use", model] => {
                let mut config = self.runtime.config().clone();
                let model_ref = match config.parse_model_ref_selector(model) {
                    Ok(model_ref) => model_ref,
                    Err(message) => {
                        self.messages.push(ThreadMessage {
                            role: MessageRole::Agent,
                            content: message,
                            tool_block: None,
                        });
                        return;
                    }
                };
                if !config.model_ref_exists(&model_ref) {
                    self.messages.push(ThreadMessage {
                        role: MessageRole::Agent,
                        content: t!("tui.model.not_found", model = model).into_owned(),
                        tool_block: None,
                    });
                    return;
                }
                config.active_model = model_ref;
                match self.runtime.save_config_to_daemon(&config) {
                    Ok(()) => {
                        let refreshed = self.runtime.reload_config_from_daemon().unwrap_or(config);
                        self.runtime.replace_config(refreshed);
                        self.apply_runtime_events();
                        self.messages.push(ThreadMessage {
                            role: MessageRole::Agent,
                            content: t!("tui.model_picker.switch_success", model = model)
                                .into_owned(),
                            tool_block: None,
                        });
                    }
                    Err(err) => {
                        self.messages.push(ThreadMessage {
                            role: MessageRole::Agent,
                            content: err.to_string(),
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
                self.update_active_model_knob("effort", |intent| {
                    intent.effort = (normalized != "default").then(|| normalized.to_string());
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
                self.update_active_model_knob("thinking", |intent| {
                    intent.thinking_enabled = Some(enabled);
                    if enabled { "on" } else { "off" }.to_string()
                });
            }
            ["tier", tier_id] => {
                let next = parse_optional_knob_clear_or_value(tier_id);
                let display = next.clone().unwrap_or_else(|| "default".to_string());
                self.update_active_model_knob("serviceTier", |intent| {
                    intent.service_tier = next;
                    display
                });
            }
            ["mode", mode_id] => {
                let next = parse_optional_knob_clear_or_value(mode_id);
                let display = next.clone().unwrap_or_else(|| "default".to_string());
                self.update_active_model_knob("mode", |intent| {
                    intent.mode = next;
                    display
                });
            }
            ["remove"] => {
                self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!("tui.model.remove_usage").into_owned(),
                    tool_block: None,
                });
            }
            ["remove", model] => {
                let config = self.runtime.config().clone();
                let model_ref = match config.parse_model_ref_selector(model) {
                    Ok(model_ref) => model_ref,
                    Err(message) => {
                        self.messages.push(ThreadMessage {
                            role: MessageRole::Agent,
                            content: message,
                            tool_block: None,
                        });
                        return;
                    }
                };
                if !config.model_ref_exists(&model_ref) {
                    self.messages.push(ThreadMessage {
                        role: MessageRole::Agent,
                        content: t!("tui.model.not_found", model = model).into_owned(),
                        tool_block: None,
                    });
                    return;
                }
                match self
                    .runtime
                    .provider_models_remove(&model_ref.provider_id, &model_ref.name)
                {
                    Ok(_) => {
                        if let Ok(updated) = self.runtime.reload_config_from_daemon() {
                            self.runtime.replace_config(updated);
                            self.apply_runtime_events();
                        }
                        self.messages.push(ThreadMessage {
                            role: MessageRole::Agent,
                            content: t!("tui.model.removed", model = model).into_owned(),
                            tool_block: None,
                        });
                    }
                    Err(err) => {
                        self.messages.push(ThreadMessage {
                            role: MessageRole::Agent,
                            content: err.to_string(),
                            tool_block: None,
                        });
                    }
                }
            }
            _ => {
                self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!("tui.model.usage").into_owned(),
                    tool_block: None,
                });
            }
        }
    }

    fn update_active_model_knob<F>(&mut self, knob_name: &str, mutate: F)
    where
        F: FnOnce(&mut crate::host_protocol::ProviderModelIntent) -> String,
    {
        let active = self.runtime.config().active_model.clone();
        if active.is_empty() {
            self.push_agent_message(t!("tui.send.no_active_model").into_owned());
            return;
        }
        let Some(existing) = self
            .runtime
            .config()
            .find_provider_entry(&active.provider_id)
            .and_then(|p| {
                crate::model_registry::AppConfig::find_model_entry_in_provider(p, &active.name)
            })
            .cloned()
        else {
            self.push_agent_message(t!("tui.model.not_found", model = active.name).into_owned());
            return;
        };

        let mut intent = crate::host_protocol::ProviderModelIntent {
            name: existing.name.clone(),
            effort: existing.effort,
            thinking_enabled: existing.thinking_enabled,
            service_tier: existing.service_tier,
            mode: existing.mode,
            profile: existing.profile,
        };
        let display_value = mutate(&mut intent);
        let request = crate::host_protocol::ProviderModelsUpdateRequest {
            instance_id: active.provider_id,
            model: intent,
        };
        match self.runtime.provider_models_update(&request) {
            Ok(_) => {
                if let Ok(updated) = self.runtime.reload_config_from_daemon() {
                    self.runtime.replace_config(updated);
                    self.apply_runtime_events();
                }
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

    pub(crate) fn handle_sessions_slash(&mut self, message: &str) {
        let tail = message
            .strip_prefix("/session")
            .map(str::trim)
            .unwrap_or("");
        if tail.is_empty() || tail == "load" {
            self.open_thread_picker();
            return;
        }
        if let Some(reference) = tail.strip_prefix("load ") {
            self.load_session_by_reference(reference.trim());
            return;
        }
        self.messages.push(ThreadMessage {
            role: MessageRole::Agent,
            content: t!("tui.session.usage").into_owned(),
            tool_block: None,
        });
    }

    pub(crate) fn handle_rewind_slash(&mut self, message: &str) {
        self.discard_last_matching_user_command(message);
        let tail = message.strip_prefix("/rewind").map(str::trim).unwrap_or("");
        if tail.is_empty() {
            self.open_rewind_picker();
            return;
        }
        self.handle_rewind_with_args(tail);
    }

    fn handle_rewind_with_args(&mut self, rest: &str) {
        let Some((index_text, replacement_text)) = split_first_token(rest) else {
            self.push_agent_message(t!("tui.session.rewind.usage").into_owned());
            return;
        };

        let Ok(target_ordinal) = index_text.parse::<usize>() else {
            self.push_agent_message(
                t!("tui.session.rewind.invalid_ordinal", value = index_text).into_owned(),
            );
            return;
        };
        if target_ordinal == 0 {
            self.push_agent_message(t!("tui.session.rewind.ordinal_from_one").into_owned());
            return;
        }

        let targets = self.rewind_targets();
        let Some((message_id, _preview)) = targets
            .get(target_ordinal - 1)
            .map(|(_, message_id, preview)| (*message_id, preview.clone()))
        else {
            self.push_agent_message(
                t!("tui.session.rewind.not_found", ordinal = target_ordinal).into_owned(),
            );
            return;
        };

        let result = if replacement_text.trim().is_empty() {
            self.rewind_to_message(message_id)
        } else {
            self.rewind_message_and_submit(message_id, replacement_text)
        };
        if let Err(err) = result {
            self.push_agent_message(t!("tui.session.rewind.failed", err = err).into_owned());
        }
    }

    pub fn open_rewind_picker(&mut self) {
        if self.runtime.is_busy() {
            self.push_agent_message(t!("tui.busy.pending_reply").into_owned());
            return;
        }
        let targets = self.rewind_targets();
        if targets.is_empty() {
            self.push_agent_message(t!("tui.session.rewind.empty").into_owned());
            return;
        }
        self.reset_primary_picker_overlay();
        self.clear_conversation_selection();
        self.enter_rewind_picker_mode(targets.len().saturating_sub(1));
        self.scroll_history_to_bottom();
    }

    pub fn cancel_rewind_picker(&mut self) {
        self.exit_rewind_picker_mode();
        self.scroll_history_to_bottom();
    }

    pub fn select_next_rewind_target(&mut self) {
        let targets = self.rewind_targets();
        let Some((prev, next)) = self.overlay.step_rewind(targets.len(), true) else {
            return;
        };
        let current_message_id = targets[prev].1;
        let next_message_id = targets[next].1;
        self.conversation
            .anchor_rewind_message_to_current_row(current_message_id, next_message_id);
    }

    pub fn select_prev_rewind_target(&mut self) {
        let targets = self.rewind_targets();
        let Some((prev, next)) = self.overlay.step_rewind(targets.len(), false) else {
            return;
        };
        let current_message_id = targets[prev].1;
        let next_message_id = targets[next].1;
        self.conversation
            .anchor_rewind_message_to_current_row(current_message_id, next_message_id);
    }

    pub fn confirm_rewind_picker(&mut self) {
        let Some(selected_index) = self.overlay.rewind_index() else {
            self.cancel_rewind_picker();
            return;
        };
        let Some((message_id, _preview)) = self
            .rewind_targets()
            .get(selected_index)
            .map(|(_, message_id, preview)| (*message_id, preview.clone()))
        else {
            self.cancel_rewind_picker();
            return;
        };

        self.cancel_rewind_picker();
        if let Err(err) = self.rewind_to_message(message_id) {
            self.push_agent_message(t!("tui.session.rewind.failed", err = err).into_owned());
        }
    }

    pub fn is_rewind_picker_active(&self) -> bool {
        self.overlay.is_rewind()
    }

    pub(super) fn rewind_targets(&self) -> Vec<(usize, usize, String)> {
        let rewindable =
            super::rewindable_user_rows(&self.messages, &self.persisted_rows(), |message_id| {
                self.runtime.can_rewind_message(message_id)
            });
        rewindable
            .into_iter()
            .enumerate()
            .map(|(ordinal, (view_index, _))| {
                let content = &self.messages[view_index].content;
                (
                    ordinal + 1,
                    // The picker addresses rows of the view by position.
                    view_index + 1,
                    if content.trim().is_empty() {
                        t!("ui.rewind.empty_message").into_owned()
                    } else {
                        truncate_rewind_preview(content)
                    },
                )
            })
            .collect()
    }

    pub(crate) fn handle_fork_slash(&mut self, message: &str) {
        self.discard_last_matching_user_command(message);
        let tail = message.strip_prefix("/fork").map(str::trim).unwrap_or("");
        if !tail.is_empty() {
            self.push_agent_message(t!("tui.session.fork.usage").into_owned());
            return;
        }
        self.open_fork_picker();
    }

    pub fn open_fork_picker(&mut self) {
        if self.runtime.is_busy() {
            self.push_agent_message(t!("tui.busy.pending_reply").into_owned());
            return;
        }
        let targets = self.fork_targets();
        if targets.is_empty() {
            self.push_agent_message(t!("tui.session.fork.empty").into_owned());
            return;
        }
        self.reset_primary_picker_overlay();
        self.clear_conversation_selection();
        self.enter_fork_picker_mode(targets.len().saturating_sub(1));
        self.scroll_history_to_bottom();
    }

    pub fn cancel_fork_picker(&mut self) {
        self.exit_fork_picker_mode();
        self.scroll_history_to_bottom();
    }

    pub fn select_next_fork_target(&mut self) {
        let targets = self.fork_targets();
        let Some((prev, next)) = self.overlay.step_fork(targets.len(), true) else {
            return;
        };
        let current_message_id = targets[prev].1;
        let next_message_id = targets[next].1;
        self.conversation
            .anchor_rewind_message_to_current_row(current_message_id, next_message_id);
    }

    pub fn select_prev_fork_target(&mut self) {
        let targets = self.fork_targets();
        let Some((prev, next)) = self.overlay.step_fork(targets.len(), false) else {
            return;
        };
        let current_message_id = targets[prev].1;
        let next_message_id = targets[next].1;
        self.conversation
            .anchor_rewind_message_to_current_row(current_message_id, next_message_id);
    }

    pub fn confirm_fork_picker(&mut self) {
        let Some(selected_index) = self.overlay.fork_index() else {
            self.cancel_fork_picker();
            return;
        };
        let Some((message_id, _preview)) = self
            .fork_targets()
            .get(selected_index)
            .map(|(_, message_id, preview)| (*message_id, preview.clone()))
        else {
            self.cancel_fork_picker();
            return;
        };

        self.cancel_fork_picker();
        if let Err(err) = self.fork_to_message(message_id) {
            self.push_agent_message(t!("tui.session.fork.failed", err = err).into_owned());
        }
    }

    pub fn is_fork_picker_active(&self) -> bool {
        self.overlay.is_fork()
    }

    pub(super) fn fork_targets(&self) -> Vec<(usize, usize, String)> {
        let mut targets = Vec::new();
        for (index, message) in self.messages.iter().enumerate() {
            let message_id = index + 1;
            if message.role != MessageRole::Agent {
                continue;
            }
            if self.pending_assistant_msg_index == Some(index) {
                continue;
            }
            let preview = if !message.content.trim().is_empty() {
                truncate_rewind_preview(&message.content)
            } else if let Some(tool) = message.tool_block.as_ref() {
                truncate_rewind_preview(&tool.headline)
            } else {
                t!("ui.fork.empty_message").into_owned()
            };
            targets.push((targets.len() + 1, message_id, preview));
        }
        targets
    }

    fn discard_last_matching_user_command(&mut self, command: &str) {
        let should_pop = self.messages.last().is_some_and(|message| {
            message.role == MessageRole::User
                && message.tool_block.is_none()
                && message.content.trim() == command.trim()
        });
        if should_pop {
            self.messages.pop();
        }
    }

    pub(crate) fn handle_subagents_slash(&mut self, message: &str) {
        let tail = message
            .strip_prefix("/subagent")
            .map(str::trim)
            .unwrap_or("");

        if tail.is_empty() || tail == "list" {
            self.open_subagent_picker();
            return;
        }

        if tail == "close" {
            self.close_subagent_view();
            return;
        }

        if let Some(session_id) = tail.strip_prefix("open ") {
            self.open_subagent_view(session_id.trim());
            return;
        }

        self.messages.push(ThreadMessage {
            role: MessageRole::Agent,
            content: t!("tui.subagents.usage").into_owned(),
            tool_block: None,
        });
    }

    pub(crate) fn handle_image_slash(&mut self, message: &str) {
        let tail = message.strip_prefix("/image").map(str::trim).unwrap_or("");

        if tail == "clear" {
            let cleared = self.runtime.clear_pending_images();
            self.messages.push(ThreadMessage {
                role: MessageRole::Agent,
                content: t!("tui.image_queue.cleared", count = cleared).into_owned(),
                tool_block: None,
            });
            return;
        }

        if tail.is_empty() {
            self.messages.push(ThreadMessage {
                role: MessageRole::Agent,
                content: t!("tui.image.usage").into_owned(),
                tool_block: None,
            });
            return;
        }

        if tail == "pick" {
            self.open_image_picker();
            return;
        }

        let (raw_path, prompt) = parse_image_path_and_prompt(tail);
        if raw_path.is_empty() {
            self.messages.push(ThreadMessage {
                role: MessageRole::Agent,
                content: t!("tui.image.path_usage").into_owned(),
                tool_block: None,
            });
            return;
        }
        if !is_supported_image_path(raw_path) {
            self.messages.push(ThreadMessage {
                role: MessageRole::Agent,
                content: t!("tui.image.unsupported_type").into_owned(),
                tool_block: None,
            });
            return;
        }
        if !Path::new(raw_path).exists() {
            self.messages.push(ThreadMessage {
                role: MessageRole::Agent,
                content: t!("tui.image.not_found", path = raw_path).into_owned(),
                tool_block: None,
            });
            return;
        }

        if !prompt.is_empty() {
            if self.runtime.is_busy() {
                self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!("tui.busy.pending_reply").into_owned(),
                    tool_block: None,
                });
                return;
            }
            self.scroll_history_to_bottom();
            self.messages.push(ThreadMessage {
                role: MessageRole::User,
                content: t!("tui.user.attached_image", prompt = prompt, path = raw_path)
                    .into_owned(),
                tool_block: None,
            });
            let _ =
                self.submit_runtime_user_turn(prompt.to_string(), Some(vec![raw_path.to_string()]));
            return;
        }

        self.runtime.add_pending_image(raw_path.to_string());
        self.messages.push(ThreadMessage {
            role: MessageRole::Agent,
            content: t!(
                "tui.image_queue.added_auto_attach",
                count = self.runtime.session().pending_image_paths().len()
            )
            .into_owned(),
            tool_block: None,
        });
    }

    pub(crate) fn handle_log_slash(&mut self, args: &[&str]) {
        match args {
            [] => match self.open_cli_log_file() {
                Ok(path) => {
                    self.messages.push(ThreadMessage {
                        role: MessageRole::Agent,
                        content: t!("tui.log.opened", path = path.display()).into_owned(),
                        tool_block: None,
                    });
                }
                Err(err) => {
                    self.messages.push(ThreadMessage {
                        role: MessageRole::Agent,
                        content: t!("tui.log.open_failed", err = err).into_owned(),
                        tool_block: None,
                    });
                }
            },
            ["export"] => match self.export_cli_log_to_temp() {
                Ok(path) => {
                    self.messages.push(ThreadMessage {
                        role: MessageRole::Agent,
                        content: t!("tui.log.exported", path = path.display()).into_owned(),
                        tool_block: None,
                    });
                }
                Err(err) => {
                    self.messages.push(ThreadMessage {
                        role: MessageRole::Agent,
                        content: t!("tui.log.export_failed", err = err).into_owned(),
                        tool_block: None,
                    });
                }
            },
            ["session", "export"] => match self.export_llm_history_json_to_temp() {
                Ok(path) => {
                    self.messages.push(ThreadMessage {
                        role: MessageRole::Agent,
                        content: t!("tui.log.session_exported", path = path.display()).into_owned(),
                        tool_block: None,
                    });
                }
                Err(err) => {
                    self.messages.push(ThreadMessage {
                        role: MessageRole::Agent,
                        content: t!("tui.log.session_export_failed", err = err).into_owned(),
                        tool_block: None,
                    });
                }
            },
            _ => {
                self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!("tui.log.usage").into_owned(),
                    tool_block: None,
                });
            }
        }
    }

    pub(crate) fn handle_approval_slash(&mut self, args: &[&str]) {
        match args {
            [] => self.open_approval_picker(),
            [raw] => match ApprovalLevel::parse_strict(raw) {
                Some(level) => match self.runtime.set_approval_level(level) {
                    Ok(()) => self.push_agent_message(
                        t!(
                            "tui.approval.changed",
                            level = crate::ui::approval_level_label(level)
                        )
                        .into_owned(),
                    ),
                    Err(err) => {
                        self.push_agent_message(t!("tui.approval.failed", err = err).into_owned())
                    }
                },
                None => self.push_agent_message(t!("tui.approval.usage").into_owned()),
            },
            _ => self.push_agent_message(t!("tui.approval.usage").into_owned()),
        }
    }

    pub(crate) fn handle_tui_slash(&mut self, args: &[&str]) {
        match args {
            [] => self.open_tui_picker(),
            [raw] => match TuiMode::parse_strict(raw) {
                Some(mode) => self.persist_tui_mode(mode),
                None => self.push_agent_message(t!("tui.tui.usage").into_owned()),
            },
            _ => self.push_agent_message(t!("tui.tui.usage").into_owned()),
        }
    }

    pub(crate) fn switch_input_mode_with_feedback(&mut self, mode: MainInputMode) {
        self.set_input_mode(mode);
        self.push_agent_message(
            t!("tui.mode.changed", mode = crate::ui::input_mode_label(mode)).into_owned(),
        );
    }

    pub(crate) fn handle_mode_slash(&mut self, args: &[&str]) {
        match args {
            [] => self.open_mode_picker(),
            [raw] => match MainInputMode::parse(raw) {
                Some(mode) => self.switch_input_mode_with_feedback(mode),
                None => self.push_agent_message(t!("tui.mode.usage").into_owned()),
            },
            _ => self.push_agent_message(t!("tui.mode.usage").into_owned()),
        }
    }

    pub(crate) fn handle_direct_mode_slash(&mut self, mode: MainInputMode, args: &[&str]) {
        if args.is_empty() {
            self.switch_input_mode_with_feedback(mode);
        } else {
            self.push_agent_message(t!("tui.mode.usage").into_owned());
        }
    }

    pub(crate) fn handle_remote_slash(&mut self, args: &[&str]) {
        if args.first() == Some(&"pair") {
            let name = args.get(1).map(|value| (*value).to_string());
            if let Err(err) = self.start_remote_pair(name) {
                self.push_agent_message(err.to_string());
            }
            return;
        }

        let result = (|| -> Result<serde_json::Value> {
            let action = args.first().copied().unwrap_or("status");
            let method = match action {
                "enable" => "remote.enable",
                "disable" => "remote.disable",
                "status" | "list" => "remote.getState",
                "config" => "remote.configure",
                "rename" => "remote.renameDevice",
                "revoke" => "remote.revokeDevice",
                _ => {
                    return Err(anyhow!(
                        "usage: /remote enable|disable|status|config|pair|list|rename|revoke"
                    ));
                }
            };
            let params = match action {
                "enable" | "config" => Self::remote_config_params(&args[1..]),
                "rename" => serde_json::json!({
                    "deviceId": args.get(1).copied().unwrap_or(""),
                    "name": args.get(2..).unwrap_or(&[]).join(" "),
                }),
                "revoke" => serde_json::json!({ "deviceId": args.get(1).copied().unwrap_or("") }),
                _ => serde_json::json!({}),
            };
            if action == "enable" {
                if params.as_object().is_some_and(|values| !values.is_empty()) {
                    self.runtime
                        .call_remote_control("remote.configure", params)?;
                }
                self.runtime.enable_remote_control()
            } else {
                self.runtime.call_remote_control(method, params)
            }
        })();
        match result {
            Ok(state) => self.push_agent_message(Self::remote_state_text(&state)),
            Err(err) => self.push_agent_message(err.to_string()),
        }
    }

    fn start_remote_pair(&mut self, name: Option<String>) -> Result<()> {
        let state = self
            .runtime
            .call_remote_control("remote.getState", serde_json::json!({}))?;
        let origin = format!(
            "http://{}:{}",
            state["host"].as_str().unwrap_or("127.0.0.1"),
            state["port"].as_u64().unwrap_or(7788)
        );
        if state["enabled"].as_bool() == Some(true) {
            self.runtime.ensure_remote_host()?;
        }
        let mut params = serde_json::json!({
            "ownerClientId": format!("cli-{}", std::process::id()),
            "origin": origin,
            "output": "terminal",
        });
        if let Some(name) = name {
            params["name"] = serde_json::json!(name);
        }
        let enrollment = self.runtime.call_remote_control("remote.pair", params)?;
        self.forms.active = Some(crate::shell::bottom_form::new_remote_pair_form(&enrollment));
        Ok(())
    }

    fn remote_config_params(args: &[&str]) -> serde_json::Value {
        let mut params = serde_json::json!({});
        match args {
            ["host", value] => params["host"] = serde_json::json!(value),
            ["port", value] => {
                params["port"] = serde_json::json!(value.parse::<u16>().unwrap_or(0))
            }
            [host] => params["host"] = serde_json::json!(host),
            [host, port] => {
                params["host"] = serde_json::json!(host);
                params["port"] = serde_json::json!(port.parse::<u16>().unwrap_or(0));
            }
            _ => {}
        }
        params
    }

    fn remote_state_text(state: &serde_json::Value) -> String {
        let mut lines = vec![format!(
            "Remote Control: {} ({}:{})",
            if state["enabled"].as_bool() == Some(true) {
                "enabled"
            } else {
                "disabled"
            },
            state["host"].as_str().unwrap_or("127.0.0.1"),
            state["port"].as_u64().unwrap_or(7788),
        )];
        let devices = state["devices"].as_array().cloned().unwrap_or_default();
        lines.push(format!("Devices: {}", devices.len()));
        for device in devices {
            lines.push(format!(
                "- {} | {} | created {} | last {} | IP {} | UA {}",
                device["id"].as_str().unwrap_or("unknown"),
                device["name"].as_str().unwrap_or("Unnamed Device"),
                device["createdAt"].as_str().unwrap_or("unknown"),
                device["lastConnectedAt"].as_str().unwrap_or("never"),
                device["lastIp"].as_str().unwrap_or("unknown"),
                device["lastUserAgent"].as_str().unwrap_or("unknown"),
            ));
        }
        lines.join("\n")
    }

    pub(crate) fn handle_language_slash(&mut self, args: &[&str]) {
        match args {
            [] => self.open_language_picker(),
            [locale_code] => {
                let Some(normalized) = locale::parse_ui_locale(locale_code) else {
                    self.messages.push(ThreadMessage {
                        role: MessageRole::Agent,
                        content: t!(
                            "tui.language.unsupported",
                            locale = *locale_code,
                            available = locale::supported_ui_locales().join(", ")
                        )
                        .into_owned(),
                        tool_block: None,
                    });
                    return;
                };
                self.switch_ui_locale(&normalized);
            }
            _ => self.push_agent_message(
                t!(
                    "tui.language.usage",
                    available = locale::available_ui_locales_csv()
                )
                .into_owned(),
            ),
        }
    }

    pub(crate) fn handle_rules_slash(&mut self, args: &[&str]) {
        if !args.is_empty() {
            self.push_agent_message(t!("tui.rules.usage").into_owned());
            return;
        }

        if let Err(err) = self.refresh_rules_from_disk() {
            self.messages.push(ThreadMessage {
                role: MessageRole::Agent,
                content: t!("tui.rules.read_failed", err = err).into_owned(),
                tool_block: None,
            });
            return;
        }

        self.open_rules_form();
        self.messages.push(ThreadMessage {
            role: MessageRole::Agent,
            content: t!("tui.rules.opened").into_owned(),
            tool_block: None,
        });
    }

    pub(crate) fn handle_skills_slash(&mut self, args: &[&str]) {
        if !args.is_empty() {
            self.push_agent_message(t!("tui.skills.usage").into_owned());
            return;
        }

        if let Err(err) = self.refresh_skills_from_disk() {
            self.messages.push(ThreadMessage {
                role: MessageRole::Agent,
                content: t!("tui.skills.read_failed", err = err).into_owned(),
                tool_block: None,
            });
            return;
        }

        self.open_skills_form();
        self.messages.push(ThreadMessage {
            role: MessageRole::Agent,
            content: t!("tui.skills.opened").into_owned(),
            tool_block: None,
        });
    }

    pub(crate) fn handle_extensions_slash(&mut self, message: &str) {
        let tail = message
            .strip_prefix("/extension")
            .map(str::trim)
            .unwrap_or("");
        if tail.is_empty() {
            if let Err(err) = self.refresh_extensions_from_disk() {
                self.push_agent_message(t!("tui.extensions.read_failed", err = err).into_owned());
                return;
            }

            self.open_extensions_form();
            self.push_agent_message(t!("tui.extensions.opened").into_owned());
            return;
        }

        let Some(subcommand) = tail.split_whitespace().next() else {
            self.push_agent_message(t!("tui.extensions.usage").into_owned());
            return;
        };

        match subcommand {
            // Two-level marketplace TUI (list → detail) over the configured sources.
            "marketplace" => {
                let query = tail
                    .strip_prefix("marketplace")
                    .map(str::trim)
                    .unwrap_or("");
                self.open_marketplace_view(if query.is_empty() { None } else { Some(query) });
            }
            "list" if tail == "list" => match self.refresh_extensions_from_disk() {
                Ok(()) => {
                    self.push_agent_message(format_extension_list_message(self.extension_entries()))
                }
                Err(err) => self
                    .push_agent_message(t!("tui.extensions.read_failed", err = err).into_owned()),
            },
            "import" => {
                let raw_path = tail.strip_prefix("import").map(str::trim).unwrap_or("");
                let archive_path = trim_wrapped_quotes(raw_path);
                if archive_path.is_empty() {
                    self.push_agent_message(t!("tui.extensions.usage").into_owned());
                    return;
                }

                let archive_bytes = match fs::read(archive_path) {
                    Ok(bytes) => bytes,
                    Err(err) => {
                        self.push_agent_message(
                            t!("tui.extensions.import_read_failed", err = err).into_owned(),
                        );
                        return;
                    }
                };

                let file_name = Path::new(archive_path)
                    .file_name()
                    .and_then(|value| value.to_str())
                    .map(|value| value.to_string());

                match self
                    .runtime
                    .import_extension_archive(&archive_bytes, file_name.as_deref())
                {
                    Ok(extension) => {
                        if let Err(err) = self.refresh_extensions_from_disk() {
                            self.push_agent_message(
                                t!("tui.extensions.refresh_failed", err = err).into_owned(),
                            );
                            return;
                        }

                        logging::log_event(&format!(
                            "[extensions] import ok id={} version={}",
                            extension.id, extension.version
                        ));
                        self.push_agent_message(format!(
                            "{}\nid: {}\nversion: {}",
                            t!("tui.extensions.imported", name = extension.display_name),
                            extension.id,
                            extension.version,
                        ));
                    }
                    Err(err) => {
                        logging::log_event(&format!("[extensions] import failed: {}", err));
                        self.push_agent_message(
                            t!("tui.extensions.import_failed", err = err).into_owned(),
                        );
                    }
                }
            }
            "remove" => {
                let id = tail.strip_prefix("remove").map(str::trim).unwrap_or("");
                if id.is_empty() {
                    self.push_agent_message(t!("tui.extensions.usage").into_owned());
                    return;
                }

                match self.runtime.delete_extension(id) {
                    Ok(()) => {
                        if let Err(err) = self.refresh_extensions_from_disk() {
                            self.push_agent_message(
                                t!("tui.extensions.refresh_failed", err = err).into_owned(),
                            );
                            return;
                        }

                        self.push_agent_message(t!("tui.extensions.removed", id = id).into_owned());
                    }
                    Err(err) => {
                        self.push_agent_message(
                            t!("tui.extensions.remove_failed", err = err).into_owned(),
                        );
                    }
                }
            }
            _ => self.push_agent_message(t!("tui.extensions.usage").into_owned()),
        }
    }

    pub(crate) fn handle_start_implementing_slash(&mut self) {
        if self.runtime.is_busy() || self.runtime.has_pending_tool_approval() {
            self.messages.push(ThreadMessage {
                role: MessageRole::Agent,
                content: t!("tui.busy.pending_reply").into_owned(),
                tool_block: None,
            });
            return;
        }

        self.set_input_mode(MainInputMode::Agent);
        // The turn's user message is the `/start-implementing` row the input
        // handler appended before dispatching here.
        let rewind = self.rewind_target_for_last_message();
        if let Err(err) = self.submit_runtime_action(|runtime| runtime.start_implementing(rewind)) {
            self.push_agent_message(err.to_string());
        }
    }

    pub(crate) fn handle_continue_slash(&mut self) {
        if !self.can_continue_last_turn() {
            self.push_agent_message(t!("tui.continue.unavailable").into_owned());
            return;
        }

        if self.runtime.is_busy() {
            self.messages.push(ThreadMessage {
                role: MessageRole::Agent,
                content: t!("tui.busy.pending_reply").into_owned(),
                tool_block: None,
            });
            return;
        }

        match self.runtime.continue_assistant_completion() {
            Ok(()) => {
                self.last_turn_can_continue = false;
                self.apply_runtime_events();
            }
            Err(err) => {
                self.push_agent_message(t!("tui.continue.failed", err = err).into_owned());
            }
        }
    }

    pub(crate) fn handle_loop_slash(&mut self, args: &[&str]) {
        let current = self.runtime.loop_enabled();
        let next = match args {
            [] => Some(!current),
            ["on"] => Some(true),
            ["off"] => Some(false),
            ["status"] => {
                self.push_agent_message(if current {
                    t!("tui.loop.status_on").into_owned()
                } else {
                    t!("tui.loop.status_off").into_owned()
                });
                None
            }
            _ => {
                self.push_agent_message(t!("tui.loop.usage").into_owned());
                None
            }
        };

        let Some(enabled) = next else {
            return;
        };

        match self.runtime.set_loop_enabled(enabled) {
            Ok(()) => {
                self.push_agent_message(if enabled {
                    t!("tui.loop.enabled").into_owned()
                } else {
                    t!("tui.loop.disabled").into_owned()
                });
            }
            Err(err) => {
                self.push_agent_message(t!("tui.loop.failed", err = err).into_owned());
            }
        }
    }

    pub(crate) fn handle_skill_alias_slash(&mut self, message: &str) -> bool {
        let Some((command, user_message)) = split_first_token(message) else {
            return false;
        };
        let Some(skill_name) = slash::resolve_skill_slash_command(self, command) else {
            return false;
        };

        self.activate_skill_slash(&skill_name, user_message);
        true
    }

    fn activate_skill_slash(&mut self, skill_name: &str, user_message: &str) {
        let Some(skill) = self.find_enabled_skill_entry(skill_name) else {
            self.push_agent_message(
                t!("tui.skills.activate_missing", name = skill_name).into_owned(),
            );
            return;
        };

        if self.runtime.is_busy() {
            self.messages.push(ThreadMessage {
                role: MessageRole::Agent,
                content: t!("tui.busy.pending_reply").into_owned(),
                tool_block: None,
            });
            return;
        }

        let payload = match self.runtime.resolve_active_skill(&skill.clone()) {
            Ok(payload) => payload,
            Err(err) => {
                self.push_agent_message(t!("tui.skills.activate_failed", err = err).into_owned());
                return;
            }
        };
        if let Err(err) = self.runtime.activate_skill(payload) {
            self.push_agent_message(t!("tui.skills.activate_failed", err = err).into_owned());
            return;
        }

        let user_turn = skills::build_activate_skill_user_turn(skill_name, user_message);
        let _ = self.submit_runtime_user_turn(user_turn, None);
    }

    pub(crate) fn handle_mcp_slash(&mut self, message: &str) {
        let tail = message.strip_prefix("/mcp").map(str::trim).unwrap_or("");

        if tail.is_empty() || tail == "list" {
            self.push_mcp_overview();
            return;
        }

        if tail == "add" {
            self.open_mcp_add_form();
            self.messages.push(ThreadMessage {
                role: MessageRole::Agent,
                content: t!("tui.mcp.add_form_opened").into_owned(),
                tool_block: None,
            });
            return;
        }

        if tail == "inspect" || tail.starts_with("inspect ") {
            let server = if tail == "inspect" {
                match self.resolve_default_mcp_server("inspect") {
                    Some(server) => server,
                    None => return,
                }
            } else {
                tail.strip_prefix("inspect ")
                    .unwrap_or_default()
                    .trim()
                    .to_string()
            };

            match self.runtime.inspect_mcp_server(&server) {
                Ok(inspection) => {
                    self.messages.push(ThreadMessage {
                        role: MessageRole::Agent,
                        content: format!(
                            "server: {}\ndisplay: {}\nprotocol: {}\npeer: {} {}\ncapabilities: tools={} resources={} prompts={}\ncounts: tools={} resources={} prompts={}",
                            inspection.name,
                            inspection.display_name,
                            inspection.protocol_version,
                            inspection.server_name,
                            inspection.server_version,
                            inspection.supports_tools,
                            inspection.supports_resources,
                            inspection.supports_prompts,
                            inspection.tools_count,
                            inspection.resources_count,
                            inspection.prompts_count,
                        ),
                        tool_block: None,
                    });
                }
                Err(err) => self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!("tui.mcp.inspect_failed", err = err).into_owned(),
                    tool_block: None,
                }),
            }
            return;
        }

        if tail == "tools" || tail.starts_with("tools ") {
            let server = if tail == "tools" {
                match self.resolve_default_mcp_server("tools") {
                    Some(server) => server,
                    None => return,
                }
            } else {
                tail.strip_prefix("tools ")
                    .unwrap_or_default()
                    .trim()
                    .to_string()
            };

            match self.runtime.list_mcp_tools(&server) {
                Ok(tools) if tools.is_empty() => self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!("tui.mcp.tools_empty", server = server).into_owned(),
                    tool_block: None,
                }),
                Ok(tools) => {
                    let lines = tools
                        .into_iter()
                        .map(|tool| {
                            let desc = tool
                                .description
                                .unwrap_or_else(|| t!("tui.mcp.no_description").into_owned());
                            format!("- {}: {}", tool.name, desc)
                        })
                        .collect::<Vec<_>>()
                        .join("\n");
                    self.messages.push(ThreadMessage {
                        role: MessageRole::Agent,
                        content: format!("MCP tools:\n{}", lines),
                        tool_block: None,
                    });
                }
                Err(err) => self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!("tui.mcp.tools_read_failed", err = err).into_owned(),
                    tool_block: None,
                }),
            }
            return;
        }

        if tail == "resources" || tail.starts_with("resources ") {
            let server = if tail == "resources" {
                match self.resolve_default_mcp_server("resources") {
                    Some(server) => server,
                    None => return,
                }
            } else {
                tail.strip_prefix("resources ")
                    .unwrap_or_default()
                    .trim()
                    .to_string()
            };

            match self.runtime.list_mcp_resources(&server) {
                Ok(resources) if resources.is_empty() => self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!("tui.mcp.resources_empty", server = server).into_owned(),
                    tool_block: None,
                }),
                Ok(resources) => {
                    let lines = resources
                        .into_iter()
                        .map(|resource| format!("- {} ({})", resource.uri, resource.name))
                        .collect::<Vec<_>>()
                        .join("\n");
                    self.messages.push(ThreadMessage {
                        role: MessageRole::Agent,
                        content: format!("MCP resources:\n{}", lines),
                        tool_block: None,
                    });
                }
                Err(err) => self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!("tui.mcp.resources_read_failed", err = err).into_owned(),
                    tool_block: None,
                }),
            }
            return;
        }

        if tail == "prompts" || tail.starts_with("prompts ") {
            let server = if tail == "prompts" {
                match self.resolve_default_mcp_server("prompts") {
                    Some(server) => server,
                    None => return,
                }
            } else {
                tail.strip_prefix("prompts ")
                    .unwrap_or_default()
                    .trim()
                    .to_string()
            };

            match self.runtime.list_mcp_prompts(&server) {
                Ok(prompts) if prompts.is_empty() => self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!("tui.mcp.prompts_empty", server = server).into_owned(),
                    tool_block: None,
                }),
                Ok(prompts) => {
                    let lines = prompts
                        .into_iter()
                        .map(|prompt| {
                            let desc = prompt
                                .description
                                .unwrap_or_else(|| t!("tui.mcp.no_description").into_owned());
                            format!("- {}: {}", prompt.name, desc)
                        })
                        .collect::<Vec<_>>()
                        .join("\n");
                    self.messages.push(ThreadMessage {
                        role: MessageRole::Agent,
                        content: format!("MCP prompts:\n{}", lines),
                        tool_block: None,
                    });
                }
                Err(err) => self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!("tui.mcp.prompts_read_failed", err = err).into_owned(),
                    tool_block: None,
                }),
            }
            return;
        }

        if let Some(rest) = tail.strip_prefix("prompt ") {
            let tail = rest.trim();
            let (server, rest) = match split_first_token(tail) {
                Some((candidate_server, remainder))
                    if self.server_exists(candidate_server) && !remainder.is_empty() =>
                {
                    (candidate_server.to_string(), remainder)
                }
                _ => {
                    let server = match self.resolve_default_mcp_server("prompt") {
                        Some(server) => server,
                        None => return,
                    };
                    (server, tail)
                }
            };

            let Some((prompt_name, prompt_tail)) = split_first_token(rest) else {
                self.push_mcp_usage();
                return;
            };
            match self.resolve_mcp_prompt_definition(&server, prompt_name) {
                Ok(prompt_definition) => {
                    match classify_prompt_tail(&prompt_definition, prompt_tail) {
                        PromptTail::ArgsJson(args_json) => {
                            self.apply_mcp_prompt_command(
                                &server,
                                prompt_name,
                                Some(args_json),
                                None,
                            );
                        }
                        PromptTail::UserMessage(user_message)
                            if prompt_definition.arguments.is_empty() =>
                        {
                            self.apply_mcp_prompt_command(
                                &server,
                                prompt_name,
                                None,
                                Some(user_message),
                            );
                        }
                        PromptTail::Empty if prompt_definition.arguments.is_empty() => {
                            self.apply_mcp_prompt_command(&server, prompt_name, None, None);
                        }
                        PromptTail::Empty => {
                            self.open_mcp_prompt_form(&server, &prompt_definition, None);
                            self.messages.push(ThreadMessage {
                                role: MessageRole::Agent,
                                content: t!(
                                    "tui.bottom_form.prompt_opened",
                                    server = server,
                                    prompt = prompt_name
                                )
                                .into_owned(),
                                tool_block: None,
                            });
                        }
                        PromptTail::UserMessage(user_message) => {
                            self.open_mcp_prompt_form(
                                &server,
                                &prompt_definition,
                                Some(user_message),
                            );
                            self.messages.push(ThreadMessage {
                                role: MessageRole::Agent,
                                content: t!(
                                    "tui.bottom_form.prompt_opened",
                                    server = server,
                                    prompt = prompt_name
                                )
                                .into_owned(),
                                tool_block: None,
                            });
                        }
                    }
                }
                Err(err) => self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!("tui.mcp.prompt_args_read_failed", err = err).into_owned(),
                    tool_block: None,
                }),
            }
            return;
        }

        if let Some(rest) = tail.strip_prefix("tool call ") {
            let Some((server, rest)) = split_first_token(rest) else {
                self.push_mcp_usage();
                return;
            };
            let Some((tool, args_json)) = split_first_token(rest) else {
                self.push_mcp_usage();
                return;
            };
            match self
                .runtime
                .execute_mcp_tool(server, tool, non_empty_opt(args_json))
            {
                Ok(()) => {
                    let _ = self.apply_runtime_events();
                }
                Err(err) => self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!("tui.mcp.tool_call_failed", err = err).into_owned(),
                    tool_block: None,
                }),
            }
            return;
        }

        if let Some(rest) = tail.strip_prefix("resource attach ") {
            let Some((server, rest)) = split_first_token(rest) else {
                self.push_mcp_usage();
                return;
            };
            let uri = rest.trim();
            if uri.is_empty() {
                self.push_mcp_usage();
                return;
            }
            match self.runtime.attach_mcp_resource(server, uri) {
                Ok(label) => self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!(
                        "tui.mcp.resource_attached",
                        count = self.runtime.session().pending_mcp_resources().len(),
                        label = label
                    )
                    .into_owned(),
                    tool_block: None,
                }),
                Err(err) => self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!("tui.mcp.resource_attach_failed", err = err).into_owned(),
                    tool_block: None,
                }),
            }
            return;
        }

        if tail == "resource clear" {
            let cleared = self.runtime.clear_pending_mcp_resources();
            self.messages.push(ThreadMessage {
                role: MessageRole::Agent,
                content: t!("tui.mcp.resource_queue_cleared", count = cleared).into_owned(),
                tool_block: None,
            });
            return;
        }

        self.push_mcp_usage();
    }

    pub(crate) fn handle_hooks_slash(&mut self, message: &str) {
        let tail = message.strip_prefix("/hook").map(str::trim).unwrap_or("");

        if tail.is_empty() || tail == "list" {
            self.push_hooks_overview();
            return;
        }

        if tail == "add" {
            self.open_hook_add_form();
            return;
        }

        self.push_hooks_usage();
    }

    pub(crate) fn handle_prompt_alias_slash(&mut self, message: &str) -> bool {
        let Some((command, rest)) = split_first_token(message) else {
            return false;
        };

        let Some(resolved) = slash::resolve_prompt_slash_command(self, command) else {
            return false;
        };

        let server = resolved.server;
        let prompt = resolved.prompt;

        match classify_prompt_tail(&prompt, rest) {
            PromptTail::ArgsJson(args_json) => {
                self.apply_mcp_prompt_command(&server, &prompt.name, Some(args_json), None);
            }
            PromptTail::UserMessage(user_message) if prompt.arguments.is_empty() => {
                self.apply_mcp_prompt_command(&server, &prompt.name, None, Some(user_message));
            }
            PromptTail::Empty if prompt.arguments.is_empty() => {
                self.apply_mcp_prompt_command(&server, &prompt.name, None, None);
            }
            PromptTail::Empty => {
                self.open_mcp_prompt_form(&server, &prompt, None);
                self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!(
                        "tui.bottom_form.prompt_opened",
                        server = server,
                        prompt = prompt.name
                    )
                    .into_owned(),
                    tool_block: None,
                });
            }
            PromptTail::UserMessage(user_message) => {
                self.open_mcp_prompt_form(&server, &prompt, Some(user_message));
                self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!(
                        "tui.bottom_form.prompt_opened",
                        server = server,
                        prompt = prompt.name
                    )
                    .into_owned(),
                    tool_block: None,
                });
            }
        }
        true
    }

    pub(crate) fn handle_automation_slash(&mut self, args: &[&str]) {
        match args {
            [] | ["list"] => match self
                .runtime
                .call_host_rpc("host.listAutomations", serde_json::json!({}))
            {
                Ok(raw) => match serde_json::from_value(raw) {
                    Ok(parsed) => {
                        self.push_agent_message(crate::parity_cli::format_automations_list(&parsed))
                    }
                    Err(err) => self.push_agent_message(err.to_string()),
                },
                Err(err) => self.push_agent_message(err.to_string()),
            },
            ["run", rest @ ..] if !rest.is_empty() => {
                let selector = rest.join(" ");
                match self
                    .runtime
                    .call_host_rpc("host.runAutomation", serde_json::json!({ "id": selector }))
                {
                    Ok(raw) => match serde_json::from_value(raw) {
                        Ok(parsed) => self.push_agent_message(
                            crate::parity_cli::format_automation_run_started(&parsed),
                        ),
                        Err(err) => self.push_agent_message(err.to_string()),
                    },
                    Err(err) => self.push_agent_message(err.to_string()),
                }
            }
            ["toggle", rest @ ..] if !rest.is_empty() => {
                let (selector_parts, explicit_enabled) = match rest.last().copied() {
                    Some("on") | Some("enable") if rest.len() >= 2 => {
                        (&rest[..rest.len() - 1], Some(true))
                    }
                    Some("off") | Some("disable") if rest.len() >= 2 => {
                        (&rest[..rest.len() - 1], Some(false))
                    }
                    _ => (rest, None),
                };
                let mut params = serde_json::json!({ "id": selector_parts.join(" ") });
                if let Some(flag) = explicit_enabled {
                    params["enabled"] = serde_json::Value::Bool(flag);
                }
                match self.runtime.call_host_rpc("host.toggleAutomation", params) {
                    Ok(raw) => match serde_json::from_value(raw) {
                        Ok(parsed) => self.push_agent_message(
                            crate::parity_cli::format_automation_toggled(&parsed),
                        ),
                        Err(err) => self.push_agent_message(err.to_string()),
                    },
                    Err(err) => self.push_agent_message(err.to_string()),
                }
            }
            _ => self.push_agent_message(t!("cli.automation.usage").into_owned()),
        }
    }

    pub(crate) fn handle_task_slash(&mut self, args: &[&str]) {
        match args {
            [] | ["list"] => match self
                .runtime
                .call_host_rpc("host.listWorkspaceTasks", serde_json::json!({}))
            {
                Ok(raw) => match serde_json::from_value(raw) {
                    Ok(parsed) => {
                        self.push_agent_message(crate::parity_cli::format_tasks_list(&parsed))
                    }
                    Err(err) => self.push_agent_message(err.to_string()),
                },
                Err(err) => self.push_agent_message(err.to_string()),
            },
            ["run", rest @ ..] if !rest.is_empty() => {
                let task = rest.join(" ");
                match self
                    .runtime
                    .call_host_rpc("host.runWorkspaceTask", serde_json::json!({ "task": task }))
                {
                    Ok(raw) => match serde_json::from_value(raw) {
                        Ok(parsed) => self
                            .push_agent_message(crate::parity_cli::format_task_run_result(&parsed)),
                        Err(err) => self.push_agent_message(err.to_string()),
                    },
                    Err(err) => self.push_agent_message(err.to_string()),
                }
            }
            _ => self.push_agent_message(t!("cli.task.usage").into_owned()),
        }
    }

    pub(crate) fn handle_git_slash(&mut self, args: &[&str]) {
        match args {
            [] | ["status"] => match self
                .runtime
                .call_host_rpc("host.gitStatus", serde_json::json!({}))
            {
                Ok(raw) => match serde_json::from_value(raw) {
                    Ok(parsed) => {
                        self.push_agent_message(crate::parity_cli::format_git_status(&parsed))
                    }
                    Err(err) => self.push_agent_message(err.to_string()),
                },
                Err(err) => self.push_agent_message(err.to_string()),
            },
            ["worktrees"] => match self
                .runtime
                .call_host_rpc("host.gitWorktrees", serde_json::json!({}))
            {
                Ok(raw) => match serde_json::from_value(raw) {
                    Ok(parsed) => {
                        self.push_agent_message(crate::parity_cli::format_git_worktrees(&parsed))
                    }
                    Err(err) => self.push_agent_message(err.to_string()),
                },
                Err(err) => self.push_agent_message(err.to_string()),
            },
            _ => self.push_agent_message(t!("cli.git.usage").into_owned()),
        }
    }
}

fn split_first_token(input: &str) -> Option<(&str, &str)> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return None;
    }

    for (idx, ch) in trimmed.char_indices() {
        if ch.is_whitespace() {
            let first = &trimmed[..idx];
            let rest = trimmed[idx..].trim();
            return Some((first, rest));
        }
    }

    Some((trimmed, ""))
}

fn truncate_rewind_preview(input: &str) -> String {
    let single_line = input.lines().next().unwrap_or("").trim();
    let chars = single_line.chars().collect::<Vec<_>>();
    if chars.len() <= 48 {
        return single_line.to_string();
    }

    let mut out = chars.into_iter().take(48).collect::<String>();
    out.push('…');
    out
}

fn format_extension_list_message(entries: &[CliExtensionEntry]) -> String {
    if entries.is_empty() {
        return t!("tui.extensions.list_empty").into_owned();
    }

    let mut lines = vec![t!("tui.extensions.list_header").into_owned()];
    for entry in entries {
        lines.push(format!("- {}", entry.display_name));
        lines.push(format!("  id: {}", entry.id));
        lines.push(format!("  version: {}", entry.version));
        if let Some(description) = entry
            .description
            .as_ref()
            .filter(|value| !value.trim().is_empty())
        {
            lines.push(format!("  description: {}", description));
        }
        if let Some(author) = entry
            .author
            .as_ref()
            .map(|value| value.name.trim())
            .filter(|value| !value.is_empty())
        {
            lines.push(format!("  author: {}", author));
        }
        if let Some(email) = entry
            .author
            .as_ref()
            .and_then(|value| value.email.as_deref())
            .map(str::trim)
            .filter(|value| !value.is_empty())
        {
            lines.push(format!("  email: {}", email));
        }
        if let Some(main) = entry.main.as_ref().filter(|value| !value.trim().is_empty()) {
            lines.push(format!("  main: {}", main));
        }
        if let Some(file_name) = entry
            .archive_file_name
            .as_ref()
            .filter(|value| !value.trim().is_empty())
        {
            lines.push(format!("  source: {}", file_name));
        }
    }

    lines.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::daemon::{
        client::DaemonClient,
        ws::test_support::{
            SERVER_OPCODE_CLOSE, SERVER_OPCODE_TEXT, accept_ws_handshake, read_client_frame,
            write_server_frame,
        },
    };
    use serde_json::{Value, json};
    use std::net::TcpListener;
    use std::thread;

    fn spawn_mock_rpc_shell<F>(handler: F) -> (TuiShell, thread::JoinHandle<Vec<(String, Value)>>)
    where
        F: Fn(&str, &Value) -> Value + Send + 'static,
    {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            accept_ws_handshake(&mut socket).unwrap();
            let mut calls = Vec::new();
            loop {
                let Ok(frame) = read_client_frame(&mut socket) else {
                    break;
                };
                if frame.opcode == SERVER_OPCODE_CLOSE {
                    break;
                }
                let req: Value = serde_json::from_slice(&frame.payload).unwrap();
                let id = req["id"].as_u64().unwrap();
                let method = req["method"].as_str().unwrap_or("").to_string();
                let params = req["params"].clone();
                calls.push((method.clone(), params.clone()));
                let result = handler(&method, &params);
                let resp = json!({ "jsonrpc": "2.0", "id": id, "result": result }).to_string();
                write_server_frame(&mut socket, SERVER_OPCODE_TEXT, resp.as_bytes(), true).unwrap();
            }
            calls
        });
        let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
        (TuiShell::test_over_client(client, "sess-cmd-test"), server)
    }

    #[test]
    fn parse_optional_knob_clear_or_value_handles_defaults_and_custom_values() {
        assert_eq!(parse_optional_knob_clear_or_value(""), None);
        assert_eq!(parse_optional_knob_clear_or_value("   "), None);
        assert_eq!(parse_optional_knob_clear_or_value("default"), None);
        assert_eq!(parse_optional_knob_clear_or_value("DEFAULT"), None);
        assert_eq!(parse_optional_knob_clear_or_value("off"), None);
        assert_eq!(parse_optional_knob_clear_or_value("OFF"), None);
        assert_eq!(
            parse_optional_knob_clear_or_value("  flex "),
            Some("flex".to_string())
        );
    }

    #[test]
    fn split_first_token_extracts_head_and_trimmed_tail() {
        assert_eq!(split_first_token(""), None);
        assert_eq!(split_first_token("   \t  "), None);
        assert_eq!(split_first_token("list"), Some(("list", "")));
        assert_eq!(
            split_first_token("  run   daily digest  "),
            Some(("run", "daily digest"))
        );
    }

    #[test]
    fn truncate_rewind_preview_takes_first_line_and_appends_unicode_ellipsis() {
        assert_eq!(
            truncate_rewind_preview("first line\nsecond line"),
            "first line"
        );
        let exact = "a".repeat(48);
        assert_eq!(truncate_rewind_preview(&exact), exact);
        let long = "b".repeat(60);
        let truncated = truncate_rewind_preview(&long);
        assert_eq!(truncated.chars().count(), 49);
        assert!(truncated.ends_with('…'));
    }

    #[test]
    fn format_extension_list_message_renders_empty_and_populated_entries() {
        rust_i18n::set_locale("en-US");
        let empty = format_extension_list_message(&[]);
        assert!(!empty.is_empty());

        let entry: CliExtensionEntry = serde_json::from_value(json!({
            "id": "ext/demo",
            "displayName": "Demo Extension",
            "version": "1.2.0",
            "enabled": true,
            "description": "Adds demo helpers",
            "author": {
                "name": "Spirit",
                "email": "dev@spirit.local"
            },
            "main": "dist/index.mjs",
            "supportedHosts": ["cli"],
            "archiveFileName": "demo.zip",
            "installedAtUnixMs": 1
        }))
        .unwrap();
        let populated = format_extension_list_message(&[entry]);
        assert!(populated.contains("- Demo Extension"));
        assert!(populated.contains("id: ext/demo"));
        assert!(populated.contains("version: 1.2.0"));
        assert!(populated.contains("author: Spirit"));
        assert!(populated.contains("email: dev@spirit.local"));
        assert!(populated.contains("source: demo.zip"));
    }

    #[test]
    fn handle_automation_slash_dispatches_list_run_toggle_and_usage() {
        rust_i18n::set_locale("en-US");
        let (mut shell, server) = spawn_mock_rpc_shell(|method, params| match method {
            "host.listAutomations" => json!({
                "items": [{
                    "id": "auto_1",
                    "title": "Morning Sync",
                    "scheduleLabel": "Daily 08:00",
                    "enabled": true
                }]
            }),
            "host.toggleAutomation" => json!({
                "id": params["id"],
                "title": "Morning Sync",
                "enabled": params["enabled"].as_bool().unwrap_or(false)
            }),
            "host.runAutomation" => json!({
                "automationId": "auto_1",
                "title": "Morning Sync",
                "runId": "run_9",
                "sessionId": "sess_9",
                "status": "running"
            }),
            other => panic!("unexpected RPC: {other}"),
        });

        shell.handle_automation_slash(&[]);
        assert!(
            shell
                .messages
                .last()
                .unwrap()
                .content
                .contains("Morning Sync")
        );

        shell.handle_automation_slash(&["toggle", "Morning", "Sync", "off"]);
        assert!(shell.messages.last().unwrap().content.contains("Disabled"));

        shell.handle_automation_slash(&["run", "auto_1"]);
        assert!(shell.messages.last().unwrap().content.contains("run_9"));

        shell.handle_automation_slash(&["bogus"]);
        assert!(
            shell
                .messages
                .last()
                .unwrap()
                .content
                .contains("/automation")
        );

        drop(shell);
        let calls = server.join().unwrap();
        assert_eq!(calls.len(), 3);
        assert_eq!(calls[0].0, "host.listAutomations");
        assert_eq!(calls[1].0, "host.toggleAutomation");
        assert_eq!(calls[1].1["id"], "Morning Sync");
        assert_eq!(calls[1].1["enabled"], false);
        assert_eq!(calls[2].0, "host.runAutomation");
        assert_eq!(calls[2].1["id"], "auto_1");
    }

    #[test]
    fn handle_task_slash_dispatches_list_run_and_usage() {
        rust_i18n::set_locale("en-US");
        let (mut shell, server) = spawn_mock_rpc_shell(|method, params| match method {
            "host.listWorkspaceTasks" => json!({
                "trustStatus": "allow",
                "items": [{
                    "key": "ws:test",
                    "label": "Test Suite",
                    "type": "shell",
                    "commandPreview": "cargo test",
                    "sourceFile": ".spirit/tasks.json",
                    "isBackground": false
                }]
            }),
            "host.runWorkspaceTask" => json!({
                "key": "ws:test",
                "label": params["task"],
                "exitCode": 0,
                "stdout": "all green\n",
                "stderr": "",
                "timedOut": false,
                "durationMs": 42
            }),
            other => panic!("unexpected RPC: {other}"),
        });

        shell.handle_task_slash(&["list"]);
        assert!(
            shell
                .messages
                .last()
                .unwrap()
                .content
                .contains("Test Suite")
        );

        shell.handle_task_slash(&["run", "Test", "Suite"]);
        let run_msg = &shell.messages.last().unwrap().content;
        assert!(run_msg.contains("Test Suite"));
        assert!(run_msg.contains("all green"));

        shell.handle_task_slash(&["unknown"]);
        assert!(shell.messages.last().unwrap().content.contains("/task"));

        drop(shell);
        let calls = server.join().unwrap();
        assert_eq!(calls.len(), 2);
        assert_eq!(calls[0].0, "host.listWorkspaceTasks");
        assert_eq!(calls[1].0, "host.runWorkspaceTask");
        assert_eq!(calls[1].1["task"], "Test Suite");
    }

    #[test]
    fn handle_git_slash_dispatches_status_worktrees_and_usage() {
        rust_i18n::set_locale("en-US");
        let (mut shell, server) = spawn_mock_rpc_shell(|method, _params| match method {
            "host.gitStatus" => json!({
                "isRepository": true,
                "branch": "perf/cli",
                "aheadCount": 1,
                "behindCount": 0,
                "hasChanges": true,
                "needsPush": true,
                "isWorktree": false,
                "changes": [{
                    "path": "src/untracked.rs",
                    "code": "??"
                }]
            }),
            "host.gitWorktrees" => json!({
                "isRepository": true,
                "primaryRepoRoot": "/repo",
                "currentWorkspaceRoot": "/repo",
                "worktrees": [{
                    "path": "/repo",
                    "branch": "perf/cli"
                }]
            }),
            other => panic!("unexpected RPC: {other}"),
        });

        shell.handle_git_slash(&[]);
        let status_msg = &shell.messages.last().unwrap().content;
        assert!(status_msg.contains("Branch: perf/cli"));
        assert!(status_msg.contains("  ?? src/untracked.rs"));

        shell.handle_git_slash(&["worktrees"]);
        assert!(
            shell
                .messages
                .last()
                .unwrap()
                .content
                .contains("* /repo  [perf/cli] (main)")
        );

        shell.handle_git_slash(&["invalid"]);
        assert!(shell.messages.last().unwrap().content.contains("/git"));

        drop(shell);
        let calls = server.join().unwrap();
        assert_eq!(calls.len(), 2);
        assert_eq!(calls[0].0, "host.gitStatus");
        assert_eq!(calls[1].0, "host.gitWorktrees");
    }

    #[test]
    fn rewind_and_fork_overlays_remain_mutually_exclusive_and_restore_aux_details() {
        let (mut shell, server) = spawn_mock_rpc_shell(|_, _| json!({}));
        shell
            .messages
            .push(ThreadMessage::new(MessageRole::User, "first".to_string()));
        shell.messages.push(ThreadMessage::new(
            MessageRole::Agent,
            "reply 1".to_string(),
        ));
        shell
            .messages
            .push(ThreadMessage::new(MessageRole::User, "second".to_string()));
        shell.messages.push(ThreadMessage::new(
            MessageRole::Agent,
            "reply 2".to_string(),
        ));
        assert!(shell.show_aux_details);

        // Entering rewind picker collapses aux details and remembers prior true state.
        shell.enter_rewind_picker_mode(0);
        assert!(shell.is_rewind_picker_active());
        assert!(!shell.is_fork_picker_active());
        assert!(!shell.show_aux_details);

        // Switching directly to fork picker atomically exits rewind and restores aux details.
        shell.open_fork_picker();
        assert!(!shell.is_rewind_picker_active());
        assert!(shell.is_fork_picker_active());
        assert!(shell.show_aux_details);

        shell.select_prev_fork_target();
        shell.cancel_fork_picker();
        assert!(!shell.has_active_overlay());

        drop(shell);
        assert!(server.join().unwrap().is_empty());
    }
}
