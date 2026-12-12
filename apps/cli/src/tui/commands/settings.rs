use super::super::*;

impl TuiShell {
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
        let command = match crate::remote::parse_remote_slash_args(args) {
            Ok(command) => command,
            Err(err) => {
                self.push_agent_message(err.to_string());
                return;
            }
        };

        if let crate::RemoteCommand::Pair { name, .. } = command {
            if let Err(err) = self.start_remote_pair(name) {
                self.push_agent_message(err.to_string());
            }
            return;
        }

        let result = (|| -> Result<serde_json::Value> {
            match command {
                crate::RemoteCommand::Enable { host, port } => {
                    let params = crate::remote::remote_configure_params(host.as_deref(), port);
                    if params.as_object().is_some_and(|values| !values.is_empty()) {
                        self.runtime
                            .call_remote_control("remote.configure", params)?;
                    }
                    self.runtime.enable_remote_control()
                }
                crate::RemoteCommand::Disable => self
                    .runtime
                    .call_remote_control("remote.disable", serde_json::json!({})),
                crate::RemoteCommand::Status | crate::RemoteCommand::List => self
                    .runtime
                    .call_remote_control("remote.getState", serde_json::json!({})),
                crate::RemoteCommand::Config { host, port } => {
                    let params = crate::remote::remote_configure_params(host.as_deref(), port);
                    if params.as_object().is_some_and(|values| !values.is_empty()) {
                        self.runtime
                            .call_remote_control("remote.configure", params)?;
                    }
                    self.runtime
                        .call_remote_control("remote.getState", serde_json::json!({}))
                }
                crate::RemoteCommand::Rename { device_id, name } => {
                    self.runtime.call_remote_control(
                        "remote.renameDevice",
                        serde_json::json!({ "deviceId": device_id, "name": name }),
                    )
                }
                crate::RemoteCommand::Revoke { device_id } => self.runtime.call_remote_control(
                    "remote.revokeDevice",
                    serde_json::json!({ "deviceId": device_id }),
                ),
                crate::RemoteCommand::Pair { .. } => unreachable!("handled above"),
            }
        })();
        match result {
            Ok(state) => self.push_agent_message(crate::remote::format_remote_state(&state)),
            Err(err) => self.push_agent_message(err.to_string()),
        }
    }

    fn start_remote_pair(&mut self, name: Option<String>) -> Result<()> {
        let state = self
            .runtime
            .call_remote_control("remote.getState", serde_json::json!({}))?;
        let origin = format!(
            "http://{}:{}",
            state["host"]
                .as_str()
                .unwrap_or(crate::remote::DEFAULT_REMOTE_HOST),
            state["port"]
                .as_u64()
                .unwrap_or(u64::from(crate::remote::DEFAULT_REMOTE_PORT))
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
}
