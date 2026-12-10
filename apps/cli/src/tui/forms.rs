use super::*;
use crate::host_protocol::{
    ProviderAuthBeginRequest, ProviderAuthorizationStep, ProviderConnectRequest,
    ProviderModelIntent, ProviderModelsAddRequest, ResolvedModelProfile, SetActiveModelOption,
};
use crate::view::BottomFormView;
use std::path::Path;
use std::sync::mpsc;

pub(crate) fn pick_bulk_active_model_name(
    catalog_models: &[ResolvedModelProfile],
) -> Option<String> {
    catalog_models
        .iter()
        .find(|model| model.capabilities.iter().any(|cap| cap == "languageModel"))
        .or_else(|| catalog_models.first())
        .map(|model| model.name.clone())
}

#[derive(Debug, PartialEq)]
pub(crate) enum CatalogConnectOutcome {
    BulkAdd(Vec<ResolvedModelProfile>),
    PromptManual,
    Empty,
    Error(String),
}

pub(crate) fn classify_catalog_connect_result(
    result: Result<Vec<ResolvedModelProfile>, String>,
    supports_manual: bool,
) -> CatalogConnectOutcome {
    match result {
        Ok(models) if !models.is_empty() => CatalogConnectOutcome::BulkAdd(models),
        Ok(_) | Err(_) if supports_manual => CatalogConnectOutcome::PromptManual,
        Ok(_) => CatalogConnectOutcome::Empty,
        Err(err) => CatalogConnectOutcome::Error(err),
    }
}

pub(crate) fn build_manual_model_intent(
    name: &str,
    context_length: Option<u64>,
) -> ProviderModelIntent {
    let profile = context_length.map(|ctx| {
        serde_json::json!({
            "capabilities": ["languageModel"],
            "contextLength": ctx,
        })
    });
    ProviderModelIntent {
        name: name.to_string(),
        profile,
        ..ProviderModelIntent::default()
    }
}

fn workspace_hooks_scope_available(workspace_root: &Path, workspace_binding: &str) -> bool {
    if workspace_binding == "none" {
        return false;
    }
    workspace_root
        .join(crate::product::WORKSPACE_DATA_FOLDER_NAME)
        .is_dir()
        || workspace_root.join(".git").exists()
}

pub(crate) struct PendingProviderAuthState {
    pub(crate) session_id: String,
    pub(crate) parsed: bottom_form::ParsedModelAddForm,
    pub(crate) rx: mpsc::Receiver<Result<crate::host_protocol::ProviderAuthPollResponse, String>>,
}

#[derive(Default)]
pub(crate) struct BottomFormUiState {
    pub(crate) active: Option<BottomFormView>,
    /// Previous bottom form temporarily hidden while a workspace trust prompt is active.
    pub(crate) suspended: Option<BottomFormView>,
    pub(crate) pending_provider_auth: Option<PendingProviderAuthState>,
}

impl BottomFormUiState {
    pub(crate) fn take_pending_provider_auth_session_id(&mut self) -> Option<String> {
        if let Some(pending) = self.pending_provider_auth.take() {
            return Some(pending.session_id);
        }
        if let Some(BottomFormView {
            kind: BottomFormKind::ProviderAuth { session_id, .. },
            ..
        }) = self.active.as_ref()
        {
            return Some(session_id.clone());
        }
        None
    }
}

impl TuiShell {
    pub fn is_bottom_form_active(&self) -> bool {
        self.forms.active.is_some()
    }

    pub fn bottom_form_preserves_newline(&self) -> bool {
        self.forms.active.as_ref().is_some_and(|form| {
            matches!(form.kind, BottomFormKind::McpPrompt { .. })
                || bottom_form::model_add_selected_field_preserves_newline(form)
        })
    }

    pub fn sync_active_bottom_form_scroll(&mut self, scroll_offset: usize) {
        if let Some(form) = self.forms.active.as_mut() {
            form.scroll_offset = scroll_offset;
        }
    }

    pub fn scroll_active_bottom_form_up(&mut self, lines: usize) -> bool {
        let Some(form) = self.forms.active.as_mut() else {
            return false;
        };
        if matches!(form.kind, BottomFormKind::AskQuestions { .. }) {
            ask_questions::select_prev_row(form);
            return true;
        }
        if matches!(form.kind, BottomFormKind::WorkspaceCapabilityTrust { .. }) {
            workspace_trust_form::select_prev_row(form);
            return true;
        }
        if matches!(form.kind, BottomFormKind::Rules) {
            form.scroll_offset = form.scroll_offset.saturating_sub(lines);
            return true;
        }

        bottom_form::select_prev_field(form);
        true
    }

    pub fn scroll_active_bottom_form_down(&mut self, lines: usize) -> bool {
        let Some(form) = self.forms.active.as_mut() else {
            return false;
        };
        if matches!(form.kind, BottomFormKind::AskQuestions { .. }) {
            ask_questions::select_next_row(form);
            return true;
        }
        if matches!(form.kind, BottomFormKind::WorkspaceCapabilityTrust { .. }) {
            workspace_trust_form::select_next_row(form);
            return true;
        }
        if matches!(form.kind, BottomFormKind::Rules) {
            form.scroll_offset = form.scroll_offset.saturating_add(lines);
            return true;
        }

        bottom_form::select_next_field(form);
        true
    }

    pub fn cancel_bottom_form(&mut self) {
        self.forms.active = None;
    }

    pub fn dismiss_bottom_form(&mut self) {
        let Some(kind) = self.forms.active.as_ref().map(|form| form.kind.clone()) else {
            return;
        };

        match kind {
            BottomFormKind::AskQuestions { .. } => {
                self.complete_ask_questions_form(ask_questions::dismiss_result());
            }
            BottomFormKind::WorkspaceCapabilityTrust { .. } => {
                self.complete_workspace_trust_form(
                    crate::host_protocol::WorkspaceCapabilityTrustDecision::Deny,
                );
            }
            BottomFormKind::McpAdd
            | BottomFormKind::ModelAdd { .. }
            | BottomFormKind::ModelAddManual { .. }
            | BottomFormKind::HookAdd
            | BottomFormKind::McpPrompt { .. } => self.cancel_bottom_form(),
            BottomFormKind::ProviderAuth { .. } => self.dismiss_provider_auth_form(),
            BottomFormKind::Extensions => self.save_extensions_bottom_form(),
            BottomFormKind::Rules => self.save_rules_bottom_form(),
            BottomFormKind::Skills => self.save_skills_bottom_form(),
            BottomFormKind::RemotePair { .. } => self.dismiss_remote_pair_form(),
        }
    }

    pub fn select_next_bottom_form_field(&mut self) {
        let Some(form) = self.forms.active.as_mut() else {
            return;
        };
        if matches!(form.kind, BottomFormKind::AskQuestions { .. }) {
            ask_questions::select_next_row(form);
            return;
        }
        if matches!(form.kind, BottomFormKind::WorkspaceCapabilityTrust { .. }) {
            workspace_trust_form::select_next_row(form);
            return;
        }
        bottom_form::select_next_field(form);
    }

    pub fn select_prev_bottom_form_field(&mut self) {
        let Some(form) = self.forms.active.as_mut() else {
            return;
        };
        if matches!(form.kind, BottomFormKind::AskQuestions { .. }) {
            ask_questions::select_prev_row(form);
            return;
        }
        if matches!(form.kind, BottomFormKind::WorkspaceCapabilityTrust { .. }) {
            workspace_trust_form::select_prev_row(form);
            return;
        }
        bottom_form::select_prev_field(form);
    }

    pub fn bottom_form_move_left(&mut self) {
        let Some(form) = self.forms.active.as_mut() else {
            return;
        };
        if matches!(form.kind, BottomFormKind::AskQuestions { .. }) {
            ask_questions::move_left(form);
            return;
        }
        if matches!(form.kind, BottomFormKind::WorkspaceCapabilityTrust { .. }) {
            return;
        }
        bottom_form::move_left(form);
    }

    pub fn bottom_form_move_right(&mut self) {
        let Some(form) = self.forms.active.as_mut() else {
            return;
        };
        if matches!(form.kind, BottomFormKind::AskQuestions { .. }) {
            ask_questions::move_right(form);
            return;
        }
        if matches!(form.kind, BottomFormKind::WorkspaceCapabilityTrust { .. }) {
            return;
        }
        bottom_form::move_right(form);
    }

    pub fn bottom_form_move_home(&mut self) {
        let Some(form) = self.forms.active.as_mut() else {
            return;
        };
        if matches!(form.kind, BottomFormKind::AskQuestions { .. }) {
            ask_questions::move_home(form);
            return;
        }
        if matches!(form.kind, BottomFormKind::WorkspaceCapabilityTrust { .. }) {
            return;
        }
        bottom_form::move_home(form);
    }

    pub fn bottom_form_move_end(&mut self) {
        let Some(form) = self.forms.active.as_mut() else {
            return;
        };
        if matches!(form.kind, BottomFormKind::AskQuestions { .. }) {
            ask_questions::move_end(form);
            return;
        }
        if matches!(form.kind, BottomFormKind::WorkspaceCapabilityTrust { .. }) {
            return;
        }
        bottom_form::move_end(form);
    }

    pub fn bottom_form_insert_char(&mut self, ch: char) {
        let Some(form) = self.forms.active.as_mut() else {
            return;
        };
        if matches!(form.kind, BottomFormKind::AskQuestions { .. }) {
            ask_questions::insert_char(form, ch);
            return;
        }
        if matches!(form.kind, BottomFormKind::WorkspaceCapabilityTrust { .. }) {
            match ch {
                'k' => workspace_trust_form::select_prev_row(form),
                'j' => workspace_trust_form::select_next_row(form),
                _ => {}
            }
            return;
        }
        bottom_form::insert_char(form, ch);
    }

    pub fn bottom_form_insert_text(&mut self, text: &str) {
        let Some(form) = self.forms.active.as_mut() else {
            return;
        };
        if matches!(form.kind, BottomFormKind::AskQuestions { .. }) {
            ask_questions::insert_text(form, text);
            return;
        }
        if matches!(form.kind, BottomFormKind::WorkspaceCapabilityTrust { .. }) {
            for ch in text.chars() {
                match ch {
                    'k' => workspace_trust_form::select_prev_row(form),
                    'j' => workspace_trust_form::select_next_row(form),
                    _ => {}
                }
            }
            return;
        }
        bottom_form::insert_text(form, text);
    }

    pub fn bottom_form_backspace(&mut self) {
        let Some(form) = self.forms.active.as_mut() else {
            return;
        };
        if matches!(form.kind, BottomFormKind::AskQuestions { .. }) {
            ask_questions::backspace(form);
            return;
        }
        if matches!(form.kind, BottomFormKind::WorkspaceCapabilityTrust { .. }) {
            return;
        }
        bottom_form::backspace(form);
    }

    pub fn bottom_form_delete(&mut self) {
        let Some(form) = self.forms.active.as_mut() else {
            return;
        };
        if matches!(form.kind, BottomFormKind::AskQuestions { .. }) {
            ask_questions::delete(form);
            return;
        }
        if matches!(form.kind, BottomFormKind::WorkspaceCapabilityTrust { .. }) {
            return;
        }
        bottom_form::delete(form);
    }

    pub fn paste_bottom_form_from_clipboard(&mut self) -> Result<(), String> {
        let text = arboard::Clipboard::new()
            .map_err(|e| e.to_string())?
            .get_text()
            .map_err(|e| e.to_string())?;
        self.bottom_form_insert_text(&text);
        Ok(())
    }

    pub fn activate_bottom_form(&mut self) {
        let Some(kind) = self.forms.active.as_ref().map(|form| form.kind.clone()) else {
            return;
        };

        match kind {
            BottomFormKind::AskQuestions { .. } => {
                if let Some(form) = self.forms.active.as_mut() {
                    match ask_questions::activate(form) {
                        Ok(ask_questions::AskQuestionsActivateOutcome::None) => {}
                        Ok(ask_questions::AskQuestionsActivateOutcome::Submit(result)) => {
                            self.complete_ask_questions_form(result);
                        }
                        Err(err) => {
                            self.messages.push(ThreadMessage {
                                role: MessageRole::Agent,
                                content: err,
                                tool_block: None,
                            });
                        }
                    }
                }
            }
            BottomFormKind::WorkspaceCapabilityTrust { .. } => {
                if let Some(decision) = self
                    .forms
                    .active
                    .as_ref()
                    .map(workspace_trust_form::decision_for_selected_row)
                {
                    self.complete_workspace_trust_form(decision);
                }
            }
            BottomFormKind::McpAdd | BottomFormKind::ModelAddManual { .. } => {
                self.save_bottom_form()
            }
            BottomFormKind::ModelAdd { .. } => {
                let should_toggle = self
                    .forms
                    .active
                    .as_ref()
                    .is_some_and(bottom_form::model_add_form_enter_toggles_checkbox);
                if should_toggle {
                    if let Some(form) = self.forms.active.as_mut() {
                        bottom_form::activate(form);
                    }
                } else {
                    self.save_bottom_form();
                }
            }
            BottomFormKind::ProviderAuth { .. } => {}
            BottomFormKind::HookAdd => {
                let should_toggle = self
                    .forms
                    .active
                    .as_ref()
                    .is_some_and(bottom_form::hook_add_form_enter_toggles_checkbox);
                if should_toggle {
                    if let Some(form) = self.forms.active.as_mut() {
                        bottom_form::activate(form);
                    }
                } else {
                    self.save_bottom_form();
                }
            }
            BottomFormKind::McpPrompt { .. } => self.apply_prompt_bottom_form(),
            BottomFormKind::Rules => {
                if let Some(form) = self.forms.active.as_mut() {
                    bottom_form::activate(form);
                }
            }
            BottomFormKind::Skills => {
                if let Some(form) = self.forms.active.as_mut() {
                    bottom_form::activate(form);
                }
            }
            BottomFormKind::Extensions => {
                if let Some(form) = self.forms.active.as_mut() {
                    bottom_form::activate(form);
                }
            }
            BottomFormKind::RemotePair { .. } => self.save_remote_pair_form(),
        }
    }

    pub fn sync_remote_control_confirmation(&mut self) -> bool {
        let Some(request) = self.runtime.take_remote_control_confirmation() else {
            return false;
        };
        let Some(form) = self.forms.active.as_mut() else {
            return false;
        };
        let matches_pairing = matches!(
            &form.kind,
            crate::view::BottomFormKind::RemotePair { pairing_id, .. }
                if pairing_id == request["id"].as_str().unwrap_or("")
        );
        if matches_pairing {
            crate::shell::bottom_form::remote_pair_form_apply_request(form, &request);
            return true;
        }
        false
    }

    fn save_remote_pair_form(&mut self) {
        let Some(form) = self.forms.active.as_ref() else {
            return;
        };
        let BottomFormKind::RemotePair {
            pairing_id,
            awaiting_approval,
        } = &form.kind
        else {
            return;
        };
        let selected = form.fields.last().and_then(|field| match &field.editor {
            crate::view::BottomFormFieldEditorView::Choice { selected, .. } => Some(*selected),
            _ => None,
        });
        let owner = format!("cli-{}", std::process::id());
        if !awaiting_approval {
            match self.runtime.call_remote_control(
                "remote.cancelPairing",
                serde_json::json!({ "pairingId": pairing_id, "ownerClientId": owner }),
            ) {
                Ok(_) => self.forms.active = None,
                Err(err) => self.push_agent_message(err.to_string()),
            }
            return;
        }
        if selected == Some(1) {
            match self.runtime.call_remote_control(
                "remote.approvePairing",
                serde_json::json!({ "pairingId": pairing_id, "ownerClientId": owner }),
            ) {
                Ok(_) => self.forms.active = None,
                Err(err) => self.push_agent_message(err.to_string()),
            }
        } else {
            match self.runtime.call_remote_control(
                "remote.rejectPairing",
                serde_json::json!({
                    "pairingId": pairing_id,
                    "ownerClientId": owner,
                    "output": "terminal",
                }),
            ) {
                Ok(enrollment) => {
                    self.forms.active =
                        Some(crate::shell::bottom_form::new_remote_pair_form(&enrollment));
                }
                Err(err) => self.push_agent_message(err.to_string()),
            }
        }
    }

    fn dismiss_remote_pair_form(&mut self) {
        let Some(form) = self.forms.active.as_ref() else {
            return;
        };
        let BottomFormKind::RemotePair { pairing_id, .. } = &form.kind else {
            return;
        };
        let owner = format!("cli-{}", std::process::id());
        let result = self.runtime.call_remote_control(
            "remote.cancelPairing",
            serde_json::json!({ "pairingId": pairing_id, "ownerClientId": owner }),
        );
        if let Err(err) = result {
            self.push_agent_message(err.to_string());
        }
        self.forms.active = None;
    }

    pub fn save_bottom_form(&mut self) {
        let Some(form) = self.forms.active.as_ref() else {
            return;
        };

        if matches!(form.kind, BottomFormKind::HookAdd) {
            match bottom_form::to_hook_save_request(form) {
                Ok(request) => match self
                    .runtime
                    .save_hook_entry(Some(self.workspace_binding.as_str()), &request)
                {
                    Ok(()) => {
                        self.messages.push(ThreadMessage {
                            role: MessageRole::Agent,
                            content: t!("tui.hooks.add_saved").into_owned(),
                            tool_block: None,
                        });
                        self.forms.active = None;
                    }
                    Err(err) => {
                        self.messages.push(ThreadMessage {
                            role: MessageRole::Agent,
                            content: t!("tui.hooks.add_failed", err = err).into_owned(),
                            tool_block: None,
                        });
                    }
                },
                Err(err) => {
                    self.messages.push(ThreadMessage {
                        role: MessageRole::Agent,
                        content: t!("tui.hooks.add_failed", err = err).into_owned(),
                        tool_block: None,
                    });
                }
            }
            return;
        }

        if matches!(form.kind, BottomFormKind::ModelAddManual { .. }) {
            let parsed = match bottom_form::parse_manual_model_add(form) {
                Ok(v) => v,
                Err(err) => {
                    self.messages.push(ThreadMessage {
                        role: MessageRole::Agent,
                        content: t!("tui.model_add.validation_failed", err = err).into_owned(),
                        tool_block: None,
                    });
                    return;
                }
            };
            self.forms.active = None;
            self.finish_manual_model_add(parsed);
            return;
        }

        if matches!(form.kind, BottomFormKind::ModelAdd { .. }) {
            let parsed = match bottom_form::parse_model_add_connection(form) {
                Ok(v) => v,
                Err(err) => {
                    self.messages.push(ThreadMessage {
                        role: MessageRole::Agent,
                        content: t!("tui.model_add.validation_failed", err = err).into_owned(),
                        tool_block: None,
                    });
                    return;
                }
            };
            self.forms.active = None;

            if parsed.has_authorization && parsed.credentials.is_empty() {
                self.begin_provider_authorization(parsed);
            } else {
                self.finish_provider_connect(parsed, None, None);
            }
            return;
        }

        match bottom_form::to_config(form) {
            Ok((server_name, scope, config)) => {
                match self.runtime.add_mcp_server(scope, &server_name, config) {
                    Ok(path) => {
                        self.messages.push(ThreadMessage {
                            role: MessageRole::Agent,
                            content: t!(
                                "tui.bottom_form.added",
                                server = server_name,
                                path = path.display()
                            )
                            .into_owned(),
                            tool_block: None,
                        });
                        self.forms.active = None;
                        self.sync_mcp_status();
                    }
                    Err(err) => {
                        self.messages.push(ThreadMessage {
                            role: MessageRole::Agent,
                            content: t!("tui.bottom_form.add_failed", err = err).into_owned(),
                            tool_block: None,
                        });
                    }
                }
            }
            Err(err) => {
                self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!("tui.bottom_form.add_failed", err = err).into_owned(),
                    tool_block: None,
                });
            }
        }
    }

    fn save_rules_bottom_form(&mut self) {
        let Some(form) = self.forms.active.as_ref() else {
            return;
        };

        let mut enabled_overrides = BTreeMap::new();
        for (rule_id, enabled) in bottom_form::rules_form_overrides(form) {
            enabled_overrides.insert(rule_id, enabled);
        }

        match self.runtime.write_rule_state(enabled_overrides) {
            Ok(path) => match self.refresh_rules_from_disk() {
                Ok(()) => {
                    self.messages.push(ThreadMessage {
                        role: MessageRole::Agent,
                        content: t!("tui.rules.saved", path = path.display()).into_owned(),
                        tool_block: None,
                    });
                    self.forms.active = None;
                }
                Err(err) => {
                    self.messages.push(ThreadMessage {
                        role: MessageRole::Agent,
                        content: t!("tui.rules.refresh_failed", err = err).into_owned(),
                        tool_block: None,
                    });
                }
            },
            Err(err) => {
                self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!("tui.rules.save_failed", err = err).into_owned(),
                    tool_block: None,
                });
            }
        }
    }

    fn save_extensions_bottom_form(&mut self) {
        let Some(form) = self.forms.active.as_ref() else {
            return;
        };

        let changed: Vec<(String, bool)> = bottom_form::extensions_form_toggles(form)
            .into_iter()
            .filter(|(id, checked)| {
                self.extension_entries()
                    .iter()
                    .find(|entry| entry.id == *id)
                    .map(|entry| entry.enabled != *checked)
                    .unwrap_or(false)
            })
            .collect();

        for (id, enabled) in changed {
            if let Err(err) = self.runtime.set_extension_enabled(&id, enabled) {
                self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!("tui.extensions.save_failed", err = err).into_owned(),
                    tool_block: None,
                });
                return;
            }
        }

        match self.refresh_extensions_from_disk() {
            Ok(()) => {
                self.forms.active = None;
            }
            Err(err) => {
                self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!("tui.extensions.refresh_failed", err = err).into_owned(),
                    tool_block: None,
                });
            }
        }
    }

    fn save_skills_bottom_form(&mut self) {
        let Some(form) = self.forms.active.as_ref() else {
            return;
        };

        let mut enabled_overrides = BTreeMap::new();
        for (skill_id, enabled) in bottom_form::skills_form_overrides(form) {
            enabled_overrides.insert(skill_id, enabled);
        }

        match self.runtime.write_skill_state(enabled_overrides) {
            Ok(path) => match self.refresh_skills_from_disk() {
                Ok(()) => {
                    self.messages.push(ThreadMessage {
                        role: MessageRole::Agent,
                        content: t!("tui.skills.saved", path = path.display()).into_owned(),
                        tool_block: None,
                    });
                    self.forms.active = None;
                }
                Err(err) => {
                    self.messages.push(ThreadMessage {
                        role: MessageRole::Agent,
                        content: t!("tui.skills.refresh_failed", err = err).into_owned(),
                        tool_block: None,
                    });
                }
            },
            Err(err) => {
                self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!("tui.skills.save_failed", err = err).into_owned(),
                    tool_block: None,
                });
            }
        }
    }

    fn spawn_provider_auth_poll(
        workspace_root: std::path::PathBuf,
        session_id: String,
    ) -> mpsc::Receiver<Result<crate::host_protocol::ProviderAuthPollResponse, String>> {
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            let result = crate::daemon::config::call_config_rpc(
                &workspace_root,
                "provider.auth.poll",
                serde_json::json!({ "sessionId": session_id, "advance": true }),
            )
            .and_then(|value| Ok(serde_json::from_value(value)?))
            .map_err(|err| err.to_string());
            let _ = tx.send(result);
        });
        rx
    }

    fn handle_provider_auth_step_side_effects(&self, step: &ProviderAuthorizationStep) {
        if let ProviderAuthorizationStep::OpenUrl { url, .. } = step {
            let _ = crate::daemon::config::open_url_in_os(url);
        }
    }

    fn begin_provider_authorization(&mut self, parsed: bottom_form::ParsedModelAddForm) {
        let request = ProviderAuthBeginRequest {
            extension_id: parsed.extension_id.clone(),
            provider_id: parsed.provider_id.clone(),
            config: (!parsed.config.is_empty()).then(|| parsed.config.clone()),
            loopback_available: Some(true),
            ..ProviderAuthBeginRequest::default()
        };
        let begun = match self.runtime.provider_auth_begin(&request) {
            Ok(resp) => resp,
            Err(err) => {
                self.push_agent_message(t!("tui.model_add.auth_failed", err = err).into_owned());
                return;
            }
        };

        if let Some(step) = begun.step.as_ref() {
            self.handle_provider_auth_step_side_effects(step);
        }

        match begun.status.as_str() {
            "completed" => {
                self.finish_provider_connect(parsed, Some(begun.instance_id), begun.config_patch);
            }
            "failed" => {
                let reason = match begun.step {
                    Some(ProviderAuthorizationStep::Failed { message, .. }) => message,
                    _ => "authorization failed".to_string(),
                };
                self.push_agent_message(t!("tui.model_add.auth_failed", err = reason).into_owned());
            }
            "cancelled" => {
                self.push_agent_message(t!("tui.model_add.auth_cancelled").into_owned());
            }
            _ => {
                self.forms.active = Some(bottom_form::new_provider_auth_form(
                    begun.session_id.clone(),
                    parsed.display_name.clone(),
                    begun.step.as_ref(),
                ));
                let rx = Self::spawn_provider_auth_poll(
                    self.app_paths.workspace_root(),
                    begun.session_id.clone(),
                );
                self.forms.pending_provider_auth = Some(PendingProviderAuthState {
                    session_id: begun.session_id,
                    parsed,
                    rx,
                });
            }
        }
    }

    pub(crate) fn has_pending_provider_auth(&self) -> bool {
        self.forms.pending_provider_auth.is_some()
    }

    pub(crate) fn poll_pending_provider_auth(&mut self) -> bool {
        let result = match self.forms.pending_provider_auth.as_ref() {
            Some(pending) => match pending.rx.try_recv() {
                Ok(res) => res,
                Err(mpsc::TryRecvError::Empty) => return false,
                Err(mpsc::TryRecvError::Disconnected) => {
                    Err("authorization poll ended unexpectedly".to_string())
                }
            },
            None => return false,
        };

        let Some(mut pending) = self.forms.pending_provider_auth.take() else {
            return false;
        };

        match result {
            Ok(polled) => {
                if let Some(step) = polled.step.as_ref() {
                    self.handle_provider_auth_step_side_effects(step);
                }
                match polled.status.as_str() {
                    "completed" => {
                        self.forms.active = None;
                        self.finish_provider_connect(
                            pending.parsed,
                            Some(polled.instance_id),
                            polled.config_patch,
                        );
                    }
                    "failed" => {
                        self.forms.active = None;
                        let reason = match polled.step {
                            Some(ProviderAuthorizationStep::Failed { message, .. }) => message,
                            _ => "authorization failed".to_string(),
                        };
                        self.push_agent_message(
                            t!("tui.model_add.auth_failed", err = reason).into_owned(),
                        );
                    }
                    "cancelled" => {
                        self.forms.active = None;
                        self.push_agent_message(t!("tui.model_add.auth_cancelled").into_owned());
                    }
                    _ => {
                        if let (Some(form), Some(step)) =
                            (self.forms.active.as_mut(), polled.step.as_ref())
                        {
                            bottom_form::provider_auth_form_apply_step(form, step);
                        }
                        pending.rx = Self::spawn_provider_auth_poll(
                            self.app_paths.workspace_root(),
                            pending.session_id.clone(),
                        );
                        self.forms.pending_provider_auth = Some(pending);
                    }
                }
            }
            Err(err) => {
                self.forms.active = None;
                self.push_agent_message(t!("tui.model_add.auth_failed", err = err).into_owned());
            }
        }
        true
    }

    pub(crate) fn cancel_pending_provider_auth(&mut self) {
        if let Some(session_id) = self.forms.take_pending_provider_auth_session_id() {
            let _ = self.runtime.provider_auth_cancel(&session_id);
        }
    }

    fn dismiss_provider_auth_form(&mut self) {
        self.cancel_pending_provider_auth();
        self.forms.active = None;
        self.push_agent_message(t!("tui.model_add.auth_cancelled").into_owned());
    }

    fn finish_provider_connect(
        &mut self,
        mut parsed: bottom_form::ParsedModelAddForm,
        auth_instance_id: Option<String>,
        config_patch: Option<serde_json::Map<String, serde_json::Value>>,
    ) {
        if let Some(patch) = config_patch {
            parsed.config.extend(patch);
        }

        let manual_models = parsed
            .model_name
            .as_deref()
            .map(|name| vec![build_manual_model_intent(name, parsed.context_length)]);

        let connect_req = ProviderConnectRequest {
            extension_id: parsed.extension_id.clone(),
            provider_id: parsed.provider_id.clone(),
            instance_id: auth_instance_id,
            config: Some(parsed.config.clone()),
            credentials: (!parsed.credentials.is_empty()).then(|| parsed.credentials.clone()),
            models: manual_models,
            set_active_model: (!parsed.bulk).then_some(SetActiveModelOption::Bool(true)),
            prime_catalog: Some(false),
            ..ProviderConnectRequest::default()
        };

        let connected = match self.runtime.provider_connect(&connect_req) {
            Ok(resp) => resp,
            Err(err) => {
                self.push_agent_message(t!("tui.model_add.connect_failed", err = err).into_owned());
                return;
            }
        };

        if parsed.bulk {
            let catalog_result = self
                .runtime
                .provider_models_list(&connected.instance.id)
                .and_then(|listed| {
                    if !listed.catalog_models.is_empty() {
                        Ok(listed.catalog_models)
                    } else {
                        self.runtime
                            .provider_models_refresh(&connected.instance.id, true)
                            .map(|refreshed| refreshed.models)
                    }
                })
                .map_err(|err| err.to_string());
            let catalog_models =
                match classify_catalog_connect_result(catalog_result, parsed.supports_manual) {
                    CatalogConnectOutcome::BulkAdd(models) => models,
                    CatalogConnectOutcome::PromptManual => {
                        if let Ok(updated) = self.runtime.reload_config_from_daemon() {
                            self.runtime.replace_config(updated);
                            self.apply_runtime_events();
                        }
                        self.forms.active = Some(bottom_form::new_manual_model_add_form(
                            connected.instance.id,
                            &parsed.display_name,
                        ));
                        return;
                    }
                    CatalogConnectOutcome::Empty => {
                        self.push_agent_message(t!("tui.model_add.list_empty").into_owned());
                        return;
                    }
                    CatalogConnectOutcome::Error(err) => {
                        self.push_agent_message(
                            t!("tui.model_add.fetch_failed", err = err).into_owned(),
                        );
                        return;
                    }
                };
            let intents = catalog_models
                .iter()
                .map(|m| ProviderModelIntent {
                    name: m.name.clone(),
                    ..ProviderModelIntent::default()
                })
                .collect::<Vec<_>>();
            let active_name = pick_bulk_active_model_name(&catalog_models)
                .unwrap_or_else(|| intents[0].name.clone());
            let add_resp = match self.runtime.provider_models_add(&ProviderModelsAddRequest {
                instance_id: connected.instance.id.clone(),
                models: intents,
                set_active_model: Some(SetActiveModelOption::Ref(
                    crate::model_registry::ModelRef {
                        provider_id: connected.instance.id.clone(),
                        name: active_name.clone(),
                    },
                )),
            }) {
                Ok(resp) => resp,
                Err(err) => {
                    self.push_agent_message(
                        t!("tui.model_add.connect_failed", err = err).into_owned(),
                    );
                    return;
                }
            };
            if let Ok(updated) = self.runtime.reload_config_from_daemon() {
                self.runtime.replace_config(updated);
                self.apply_runtime_events();
            }
            if add_resp.added.is_empty() {
                self.push_agent_message(t!("tui.model_add.all_duplicates").into_owned());
            } else {
                self.push_agent_message(
                    t!(
                        "tui.model_add.bulk_saved",
                        count = add_resp.added.len(),
                        name = active_name.as_str()
                    )
                    .into_owned(),
                );
            }
        } else {
            let name = parsed.model_name.as_deref().unwrap_or("");
            let mut updated = self
                .runtime
                .reload_config_from_daemon()
                .unwrap_or_else(|_| self.runtime.config().clone());
            if !name.is_empty() {
                let target = crate::model_registry::ModelRef {
                    provider_id: connected.instance.id.clone(),
                    name: name.to_string(),
                };
                if updated.active_model != target {
                    updated.active_model = target;
                    if let Err(err) = self.runtime.save_config_to_daemon(&updated) {
                        self.push_agent_message(
                            t!("tui.model_picker.switch_saved_fail", err = err).into_owned(),
                        );
                        return;
                    }
                    updated = self.runtime.reload_config_from_daemon().unwrap_or(updated);
                }
            }
            self.runtime.replace_config(updated);
            self.apply_runtime_events();
            self.push_agent_message(t!("tui.model_add.saved", name = name).into_owned());
        }
    }

    fn finish_manual_model_add(&mut self, parsed: bottom_form::ParsedManualModelAdd) {
        let intent = build_manual_model_intent(&parsed.model_name, parsed.context_length);
        let add_resp = match self.runtime.provider_models_add(&ProviderModelsAddRequest {
            instance_id: parsed.instance_id.clone(),
            models: vec![intent],
            set_active_model: Some(SetActiveModelOption::Ref(crate::model_registry::ModelRef {
                provider_id: parsed.instance_id.clone(),
                name: parsed.model_name.clone(),
            })),
        }) {
            Ok(resp) => resp,
            Err(err) => {
                self.push_agent_message(t!("tui.model_add.connect_failed", err = err).into_owned());
                return;
            }
        };
        if let Ok(updated) = self.runtime.reload_config_from_daemon() {
            self.runtime.replace_config(updated);
            self.apply_runtime_events();
        }
        if add_resp.added.is_empty() {
            self.push_agent_message(t!("tui.model_add.all_duplicates").into_owned());
        } else {
            self.push_agent_message(
                t!("tui.model_add.saved", name = parsed.model_name.as_str()).into_owned(),
            );
        }
    }

    pub(super) fn open_hook_add_form(&mut self) {
        self.cancel_pending_provider_auth();
        let workspace_root = self.app_paths.workspace_root();
        let workspace_scope_available =
            workspace_hooks_scope_available(&workspace_root, self.workspace_binding.as_str());
        self.forms.active = Some(bottom_form::new_hook_add_form(workspace_scope_available));
        self.model_picker_active = false;
        self.language_picker_active = false;
        self.approval_picker_active = false;
        self.tui_picker_active = false;
        self.mode_picker_active = false;
        self.thread_picker_active = false;
        self.image_picker_active = false;
        self.set_input(String::new());
        self.refresh_suggestions();
        self.messages.push(ThreadMessage {
            role: MessageRole::Agent,
            content: t!("tui.hooks.add_opened").into_owned(),
            tool_block: None,
        });
    }

    pub(super) fn open_mcp_add_form(&mut self) {
        self.cancel_pending_provider_auth();
        self.forms.active = Some(bottom_form::new_mcp_add_form());
        self.model_picker_active = false;
        self.language_picker_active = false;
        self.approval_picker_active = false;
        self.tui_picker_active = false;
        self.mode_picker_active = false;
        self.thread_picker_active = false;
        self.image_picker_active = false;
        self.set_input(String::new());
        self.refresh_suggestions();
    }

    pub(super) fn open_model_add_form(&mut self) -> bool {
        let catalog = match self.runtime.provider_list_catalog(None) {
            Ok(resp) => resp.items,
            Err(err) => {
                self.push_agent_message(t!("tui.model_add.catalog_failed", err = err).into_owned());
                return false;
            }
        };
        if catalog.is_empty() {
            self.push_agent_message(t!("form.model.no_providers").into_owned());
            return false;
        }
        self.cancel_pending_provider_auth();
        self.forms.active = Some(bottom_form::new_model_add_form(catalog));
        self.model_picker_active = false;
        self.language_picker_active = false;
        self.approval_picker_active = false;
        self.tui_picker_active = false;
        self.mode_picker_active = false;
        self.thread_picker_active = false;
        self.image_picker_active = false;
        self.set_input(String::new());
        self.refresh_suggestions();
        true
    }

    pub(super) fn open_ask_questions_form(
        &mut self,
        request_id: Option<String>,
        tool_call_id: String,
        tool_name: String,
        questions: crate::ask_questions::AskQuestionsRequest,
    ) {
        self.forms.active = Some(ask_questions::new_form(
            request_id,
            tool_call_id,
            tool_name,
            questions,
        ));
        self.model_picker_active = false;
        self.language_picker_active = false;
        self.approval_picker_active = false;
        self.tui_picker_active = false;
        self.mode_picker_active = false;
        self.thread_picker_active = false;
        self.image_picker_active = false;
        self.set_input(String::new());
        self.refresh_suggestions();
        self.scroll_history_to_bottom();
    }

    fn complete_ask_questions_form(&mut self, result: AskQuestionsResult) {
        let Some(form) = self.forms.active.take() else {
            return;
        };
        let BottomFormKind::AskQuestions {
            request_id,
            tool_call_id,
            tool_name,
            request,
            ..
        } = form.kind
        else {
            self.forms.active = Some(form);
            return;
        };

        if !self
            .runtime
            .respond_to_pending_questions(request_id.as_deref(), &result)
        {
            self.apply_runtime_events();
            return;
        }
        let request_value = ToolUiRequest::new(
            "ask_questions",
            serde_json::json!({
                "title": request.title,
                "questionCount": request.questions.len(),
            }),
        );
        let output = serde_json::to_string_pretty(&result)
            .unwrap_or_else(|_| "{\"status\":\"skipped\"}".to_string());
        crate::host_runtime::upsert_tool_message(
            &mut self.messages,
            ThreadMessage::with_tool_block(
                MessageRole::Agent,
                format_tool_ui_message(&request_value, &tool_name, &output),
                build_tool_result_block(
                    &request_value,
                    &tool_name,
                    Some(tool_call_id.as_str()),
                    &output,
                ),
            ),
            true,
        );
        self.scroll_history_to_bottom();
        self.apply_runtime_events();
    }

    pub(super) fn open_mcp_prompt_form(
        &mut self,
        server: &str,
        prompt: &McpDiscoveredPrompt,
        initial_user_message: Option<&str>,
    ) {
        self.forms.active = Some(bottom_form::new_mcp_prompt_form(
            server,
            prompt,
            initial_user_message,
        ));
        self.model_picker_active = false;
        self.language_picker_active = false;
        self.approval_picker_active = false;
        self.tui_picker_active = false;
        self.mode_picker_active = false;
        self.thread_picker_active = false;
        self.image_picker_active = false;
        self.set_input(String::new());
        self.refresh_suggestions();
    }

    pub fn open_rules_form(&mut self) {
        self.forms.active = Some(bottom_form::new_rules_form(&self.rule_entries));
        self.model_picker_active = false;
        self.language_picker_active = false;
        self.approval_picker_active = false;
        self.tui_picker_active = false;
        self.mode_picker_active = false;
        self.thread_picker_active = false;
        self.image_picker_active = false;
        self.set_input(String::new());
        self.refresh_suggestions();
    }

    pub fn open_skills_form(&mut self) {
        self.forms.active = Some(bottom_form::new_skills_form(&self.skill_entries));
        self.model_picker_active = false;
        self.language_picker_active = false;
        self.approval_picker_active = false;
        self.tui_picker_active = false;
        self.mode_picker_active = false;
        self.thread_picker_active = false;
        self.image_picker_active = false;
        self.set_input(String::new());
        self.refresh_suggestions();
    }

    pub fn open_extensions_form(&mut self) {
        self.forms.active = Some(bottom_form::new_extensions_form(&self.extension_entries));
        self.model_picker_active = false;
        self.language_picker_active = false;
        self.approval_picker_active = false;
        self.tui_picker_active = false;
        self.mode_picker_active = false;
        self.thread_picker_active = false;
        self.image_picker_active = false;
        self.set_input(String::new());
        self.refresh_suggestions();
    }

    fn apply_prompt_bottom_form(&mut self) {
        let Some(form) = self.forms.active.as_ref() else {
            return;
        };
        let BottomFormKind::McpPrompt { server, prompt, .. } = &form.kind else {
            return;
        };
        let server = server.clone();
        let prompt = prompt.clone();

        match (
            bottom_form::to_prompt_args_json(form),
            bottom_form::prompt_user_message(form),
        ) {
            (Ok(args_json), Ok(user_message)) => {
                if self.apply_mcp_prompt_command(
                    &server,
                    &prompt,
                    args_json.as_deref(),
                    user_message.as_deref(),
                ) {
                    self.forms.active = None;
                }
            }
            (Err(err), _) | (_, Err(err)) => {
                self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!("tui.mcp.prompt_apply_failed", err = err).into_owned(),
                    tool_block: None,
                });
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_profile(name: &str) -> ResolvedModelProfile {
        serde_json::from_value(serde_json::json!({
            "name": name,
            "capabilities": ["languageModel"],
        }))
        .expect("valid ResolvedModelProfile fixture")
    }

    #[test]
    fn classify_catalog_connect_result_handles_hybrid_and_catalog_only_providers() {
        let models = vec![sample_profile("model-a")];
        assert_eq!(
            classify_catalog_connect_result(Ok(models.clone()), true),
            CatalogConnectOutcome::BulkAdd(models.clone())
        );
        assert_eq!(
            classify_catalog_connect_result(Ok(models.clone()), false),
            CatalogConnectOutcome::BulkAdd(models)
        );

        // Hybrid provider (supports_manual = true) falls back to manual model entry on empty or error.
        assert_eq!(
            classify_catalog_connect_result(Ok(Vec::new()), true),
            CatalogConnectOutcome::PromptManual
        );
        assert_eq!(
            classify_catalog_connect_result(Err("listing unsupported".to_string()), true),
            CatalogConnectOutcome::PromptManual
        );

        // Catalog-only provider (supports_manual = false) reports empty or error directly.
        assert_eq!(
            classify_catalog_connect_result(Ok(Vec::new()), false),
            CatalogConnectOutcome::Empty
        );
        assert_eq!(
            classify_catalog_connect_result(Err("network failed".to_string()), false),
            CatalogConnectOutcome::Error("network failed".to_string())
        );
    }

    #[test]
    fn build_manual_model_intent_includes_context_length_only_when_specified() {
        let plain = build_manual_model_intent("custom-model", None);
        assert_eq!(plain.name, "custom-model");
        assert!(plain.profile.is_none());

        let with_ctx = build_manual_model_intent("custom-model", Some(65536));
        assert_eq!(with_ctx.name, "custom-model");
        assert_eq!(
            with_ctx.profile,
            Some(serde_json::json!({
                "capabilities": ["languageModel"],
                "contextLength": 65536,
            }))
        );
    }
}
