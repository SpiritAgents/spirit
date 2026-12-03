//! TUI bottom-form helpers.

use std::collections::BTreeMap;

use rust_i18n::t;
use serde_json::{Map, Value};

use crate::{
    host_protocol::CliExtensionEntry,
    mcp::{McpCapabilityToggles, McpScope, McpServerConfig, McpTransportConfig},
    mcp_types::McpDiscoveredPrompt,
    rules::{RuleEntry, RuleScope},
    skills::{SkillEntry, SkillScope},
    view::{
        BottomFormFieldEditorView, BottomFormFieldView, BottomFormKind, BottomFormView,
        McpPromptArgumentBinding,
    },
};

const MCP_ADD_FIELD_NAME: usize = 0;
const MCP_ADD_FIELD_SCOPE: usize = 1;
#[cfg(test)]
const MCP_ADD_FIELD_TYPE: usize = 2;
const MCP_ADD_FIELD_TRANSPORT: usize = 3;
const MCP_ADD_FIELD_ENDPOINT: usize = 4;
const MCP_ADD_FIELD_METADATA: usize = 5;

const HOOK_ADD_FIELD_SCOPE: usize = 0;
#[cfg(test)]
const HOOK_ADD_FIELD_TYPE: usize = 1;
const HOOK_ADD_FIELD_EVENT: usize = 2;
const HOOK_ADD_FIELD_COMMAND: usize = 3;
const HOOK_ADD_FIELD_TIMEOUT: usize = 4;
const HOOK_ADD_FIELD_MATCHER: usize = 5;
const HOOK_ADD_FIELD_FAIL_CLOSED: usize = 6;

const HOOK_EVENTS: &[&str] = &[
    "sessionStart",
    "sessionEnd",
    "submitPrompt",
    "preToolUse",
    "postToolUse",
    "subagentStart",
    "subagentEnd",
];

const DEFAULT_HOOK_COMMAND: &str = "hooks/log-hook.sh";
const DEFAULT_HOOK_TIMEOUT: &str = "30";
const HOOK_EVENT_PRE_TOOL_USE_INDEX: usize = 3;

const MCP_DEFAULT_TIMEOUT_MS: u64 = 20_000;

pub(crate) fn new_mcp_add_form() -> BottomFormView {
    let mut form = BottomFormView {
        kind: BottomFormKind::McpAdd,
        title: t!("form.mcp.title").into_owned(),
        fields: vec![
            BottomFormFieldView {
                label: t!("form.mcp.field.name.label").into_owned(),
                help: String::new(),
                editor: BottomFormFieldEditorView::Text {
                    value: String::new(),
                    placeholder: t!("form.mcp.field.name.placeholder").into_owned(),
                    cursor: 0,
                    mask: false,
                    disabled: false,
                },
            },
            BottomFormFieldView {
                label: t!("form.instruction.field.scope.label").into_owned(),
                help: String::new(),
                editor: BottomFormFieldEditorView::Choice {
                    options: vec![
                        t!("form.instruction.field.scope.workspace").into_owned(),
                        t!("form.instruction.field.scope.user").into_owned(),
                    ],
                    selected: 0,
                },
            },
            BottomFormFieldView {
                label: t!("form.instruction.field.type.label").into_owned(),
                help: String::new(),
                editor: BottomFormFieldEditorView::Choice {
                    options: vec![t!("form.instruction.field.type.spirit").into_owned()],
                    selected: 0,
                },
            },
            BottomFormFieldView {
                label: t!("form.mcp.field.transport.label").into_owned(),
                help: String::new(),
                editor: BottomFormFieldEditorView::Choice {
                    options: vec![
                        t!("form.mcp.field.transport.stdio").into_owned(),
                        t!("form.mcp.field.transport.http").into_owned(),
                    ],
                    selected: 0,
                },
            },
            BottomFormFieldView {
                label: String::new(),
                help: String::new(),
                editor: BottomFormFieldEditorView::Text {
                    value: String::new(),
                    placeholder: String::new(),
                    cursor: 0,
                    mask: false,
                    disabled: false,
                },
            },
            BottomFormFieldView {
                label: String::new(),
                help: String::new(),
                editor: BottomFormFieldEditorView::Text {
                    value: String::new(),
                    placeholder: String::new(),
                    cursor: 0,
                    mask: false,
                    disabled: false,
                },
            },
        ],
        selected_field: MCP_ADD_FIELD_NAME,
        scroll_offset: 0,
        footer_hint: t!("form.mcp.footer_hint").into_owned(),
    };
    sync_mcp_add_form_fields(&mut form);
    form
}

pub(crate) fn new_remote_pair_form(enrollment: &Value) -> BottomFormView {
    let pairing_id = enrollment["pairingId"].as_str().unwrap_or("").to_string();
    let qr = enrollment["qrCodeTerminal"]
        .as_str()
        .unwrap_or("")
        .to_string();
    let url = enrollment["url"].as_str().unwrap_or("").to_string();
    BottomFormView {
        kind: BottomFormKind::RemotePair {
            pairing_id,
            awaiting_approval: false,
        },
        title: t!("form.remote.title").into_owned(),
        fields: vec![
            BottomFormFieldView {
                label: String::new(),
                help: String::new(),
                editor: BottomFormFieldEditorView::Section { text: qr },
            },
            BottomFormFieldView {
                label: t!("form.remote.url").into_owned(),
                help: String::new(),
                editor: BottomFormFieldEditorView::Text {
                    value: url,
                    placeholder: String::new(),
                    cursor: 0,
                    mask: false,
                    disabled: true,
                },
            },
            BottomFormFieldView {
                label: String::new(),
                help: String::new(),
                editor: BottomFormFieldEditorView::Section {
                    text: t!("form.remote.waiting").into_owned(),
                },
            },
            BottomFormFieldView {
                label: t!("form.remote.action").into_owned(),
                help: String::new(),
                editor: BottomFormFieldEditorView::Choice {
                    options: vec![t!("form.remote.cancel").into_owned()],
                    selected: 0,
                },
            },
        ],
        selected_field: 3,
        scroll_offset: 0,
        footer_hint: t!("form.remote.footer").into_owned(),
    }
}

pub(crate) fn remote_pair_form_apply_request(form: &mut BottomFormView, request: &Value) {
    let BottomFormKind::RemotePair {
        awaiting_approval, ..
    } = &mut form.kind
    else {
        return;
    };
    *awaiting_approval = true;
    let user_agent = request["userAgent"].as_str().unwrap_or("unknown");
    let ip = request["ip"].as_str().unwrap_or("unknown");
    if form.fields.len() >= 3 {
        form.fields[2].editor = BottomFormFieldEditorView::Section {
            text: t!("form.remote.request", ua = user_agent, ip = ip).into_owned(),
        };
    }
    if form.fields.len() >= 4 {
        form.fields[3].editor = BottomFormFieldEditorView::Choice {
            options: vec![
                t!("form.remote.deny").into_owned(),
                t!("form.remote.allow").into_owned(),
            ],
            selected: 0,
        };
    }
}

pub(crate) fn new_hook_add_form(workspace_scope_available: bool) -> BottomFormView {
    let scope_options = if workspace_scope_available {
        vec![
            t!("form.instruction.field.scope.workspace").into_owned(),
            t!("form.instruction.field.scope.user").into_owned(),
        ]
    } else {
        vec![t!("form.instruction.field.scope.user").into_owned()]
    };

    BottomFormView {
        kind: BottomFormKind::HookAdd,
        title: t!("form.hooks.title").into_owned(),
        fields: vec![
            BottomFormFieldView {
                label: t!("form.instruction.field.scope.label").into_owned(),
                help: String::new(),
                editor: BottomFormFieldEditorView::Choice {
                    options: scope_options,
                    selected: 0,
                },
            },
            BottomFormFieldView {
                label: t!("form.instruction.field.type.label").into_owned(),
                help: String::new(),
                editor: BottomFormFieldEditorView::Choice {
                    options: vec![t!("form.instruction.field.type.spirit").into_owned()],
                    selected: 0,
                },
            },
            BottomFormFieldView {
                label: t!("form.hooks.field.event.label").into_owned(),
                help: String::new(),
                editor: BottomFormFieldEditorView::Choice {
                    options: HOOK_EVENTS
                        .iter()
                        .map(|event| (*event).to_string())
                        .collect(),
                    selected: HOOK_EVENT_PRE_TOOL_USE_INDEX,
                },
            },
            BottomFormFieldView {
                label: t!("form.hooks.field.command.label").into_owned(),
                help: String::new(),
                editor: BottomFormFieldEditorView::Text {
                    value: DEFAULT_HOOK_COMMAND.to_string(),
                    placeholder: t!("form.hooks.field.command.placeholder").into_owned(),
                    cursor: DEFAULT_HOOK_COMMAND.chars().count(),
                    mask: false,
                    disabled: false,
                },
            },
            BottomFormFieldView {
                label: t!("form.hooks.field.timeout.label").into_owned(),
                help: String::new(),
                editor: BottomFormFieldEditorView::Text {
                    value: DEFAULT_HOOK_TIMEOUT.to_string(),
                    placeholder: t!("form.hooks.field.timeout.placeholder").into_owned(),
                    cursor: DEFAULT_HOOK_TIMEOUT.chars().count(),
                    mask: false,
                    disabled: false,
                },
            },
            BottomFormFieldView {
                label: t!("form.hooks.field.matcher.label").into_owned(),
                help: String::new(),
                editor: BottomFormFieldEditorView::Text {
                    value: String::new(),
                    placeholder: t!("form.hooks.field.matcher.placeholder").into_owned(),
                    cursor: 0,
                    mask: false,
                    disabled: false,
                },
            },
            BottomFormFieldView {
                label: t!("form.hooks.field.fail_closed.label").into_owned(),
                help: String::new(),
                editor: BottomFormFieldEditorView::Checkbox {
                    id: "failClosed".to_string(),
                    checked: false,
                    disabled: false,
                    path: None,
                },
            },
        ],
        selected_field: HOOK_ADD_FIELD_COMMAND,
        scroll_offset: 0,
        footer_hint: t!("form.hooks.footer_hint").into_owned(),
    }
}

pub(crate) use super::connect_form::{
    ParsedModelAddForm, model_add_form_enter_toggles_checkbox,
    model_add_selected_field_preserves_newline, new_model_add_form, new_provider_auth_form,
    parse_model_add_connection, provider_auth_form_apply_step, sync_model_add_form_fields,
    sync_model_add_text_edit,
};

pub(crate) fn new_rules_form(entries: &[RuleEntry]) -> BottomFormView {
    let mut fields = Vec::new();
    push_rules_section(
        &mut fields,
        t!("form.rules.section.workspace").as_ref(),
        RuleScope::Workspace,
        entries,
    );
    push_rules_section(
        &mut fields,
        t!("form.rules.section.user").as_ref(),
        RuleScope::User,
        entries,
    );

    let mut form = BottomFormView {
        kind: BottomFormKind::Rules,
        title: t!("form.rules.title").into_owned(),
        fields,
        selected_field: 0,
        scroll_offset: 0,
        footer_hint: t!("form.rules.footer_hint").into_owned(),
    };
    ensure_selectable_field(&mut form);
    form
}

pub(crate) fn new_skills_form(entries: &[SkillEntry]) -> BottomFormView {
    let mut fields = Vec::new();
    push_skills_section(
        &mut fields,
        t!("form.skills.section.workspace").as_ref(),
        SkillScope::Workspace,
        entries,
    );
    push_skills_section(
        &mut fields,
        t!("form.skills.section.user").as_ref(),
        SkillScope::User,
        entries,
    );

    let mut form = BottomFormView {
        kind: BottomFormKind::Skills,
        title: t!("form.skills.title").into_owned(),
        fields,
        selected_field: 0,
        scroll_offset: 0,
        footer_hint: t!("form.skills.footer_hint").into_owned(),
    };
    ensure_selectable_field(&mut form);
    form
}

pub(crate) fn new_extensions_form(entries: &[CliExtensionEntry]) -> BottomFormView {
    let mut fields = Vec::new();
    push_extensions_section(
        &mut fields,
        t!("form.extensions.section.installed").as_ref(),
        entries,
    );

    let mut form = BottomFormView {
        kind: BottomFormKind::Extensions,
        title: t!("form.extensions.title").into_owned(),
        fields,
        selected_field: 0,
        scroll_offset: 0,
        footer_hint: t!("form.extensions.footer_hint").into_owned(),
    };
    ensure_selectable_field(&mut form);
    form
}

pub(crate) fn new_mcp_prompt_form(
    server: &str,
    prompt: &McpDiscoveredPrompt,
    initial_user_message: Option<&str>,
) -> BottomFormView {
    let arguments = prompt
        .arguments
        .iter()
        .map(|argument| McpPromptArgumentBinding {
            name: argument.name.clone(),
            required: argument.required,
        })
        .collect::<Vec<_>>();
    let mut fields = prompt
        .arguments
        .iter()
        .map(|argument| {
            let label_suffix = if argument.required {
                t!("form.prompt.field.required_suffix").into_owned()
            } else {
                t!("form.prompt.field.optional_suffix").into_owned()
            };
            let mut help_lines = Vec::new();
            if let Some(title) = argument
                .title
                .as_ref()
                .filter(|title| *title != &argument.name)
            {
                help_lines.push(title.clone());
            }
            if let Some(description) = argument
                .description
                .as_ref()
                .filter(|value| !value.is_empty())
            {
                help_lines.push(description.clone());
            }

            BottomFormFieldView {
                label: format!("{}{}", argument.name, label_suffix),
                help: help_lines.join("\n"),
                editor: BottomFormFieldEditorView::Text {
                    value: String::new(),
                    placeholder: if argument.required {
                        t!("form.prompt.field.required.placeholder").into_owned()
                    } else {
                        t!("form.prompt.field.optional.placeholder").into_owned()
                    },
                    cursor: 0,
                    mask: false,
                    disabled: false,
                },
            }
        })
        .collect::<Vec<_>>();

    fields.push(BottomFormFieldView {
        label: t!("form.prompt.field.user_message.label").into_owned(),
        help: t!("form.prompt.field.user_message.help").into_owned(),
        editor: BottomFormFieldEditorView::Text {
            value: initial_user_message.unwrap_or_default().to_string(),
            placeholder: t!("form.prompt.field.user_message.placeholder").into_owned(),
            cursor: initial_user_message.unwrap_or_default().chars().count(),
            mask: false,
            disabled: false,
        },
    });

    let mut form = BottomFormView {
        kind: BottomFormKind::McpPrompt {
            server: server.to_string(),
            prompt: prompt.name.clone(),
            arguments,
        },
        title: format!("{} · {} / {}", t!("form.prompt.title"), server, prompt.name),
        fields,
        selected_field: 0,
        scroll_offset: 0,
        footer_hint: t!("form.prompt.footer_hint").into_owned(),
    };
    ensure_selectable_field(&mut form);
    form
}

pub(crate) fn select_next_field(form: &mut BottomFormView) {
    if form.fields.is_empty() || !has_selectable_field(form) {
        return;
    }
    let start = form.selected_field.min(form.fields.len().saturating_sub(1));
    let mut next = start;
    loop {
        next = (next + 1) % form.fields.len();
        if is_field_selectable(&form.fields[next]) {
            form.selected_field = next;
            return;
        }
        if next == start {
            return;
        }
    }
}

pub(crate) fn select_prev_field(form: &mut BottomFormView) {
    if form.fields.is_empty() || !has_selectable_field(form) {
        return;
    }
    let start = form.selected_field.min(form.fields.len().saturating_sub(1));
    let mut next = start;
    loop {
        next = if next == 0 {
            form.fields.len() - 1
        } else {
            next - 1
        };
        if is_field_selectable(&form.fields[next]) {
            form.selected_field = next;
            return;
        }
        if next == start {
            return;
        }
    }
}

pub(crate) fn move_left(form: &mut BottomFormView) {
    let selected = form.selected_field.min(form.fields.len().saturating_sub(1));
    let Some(field) = form.fields.get_mut(selected) else {
        return;
    };

    match &mut field.editor {
        BottomFormFieldEditorView::Section { .. } => {}
        BottomFormFieldEditorView::Text {
            value,
            cursor,
            disabled,
            ..
        } => {
            if *disabled {
                return;
            }
            *cursor = (*cursor).min(value.chars().count());
            if *cursor > 0 {
                *cursor -= 1;
            }
        }
        BottomFormFieldEditorView::Choice { options, selected } => {
            if options.is_empty() {
                return;
            }
            if *selected == 0 {
                *selected = options.len() - 1;
            } else {
                *selected -= 1;
            }
            sync_mcp_add_form_fields(form);
            sync_model_add_form_fields(form);
        }
        BottomFormFieldEditorView::Checkbox {
            checked, disabled, ..
        } => {
            if !*disabled
                && matches!(
                    form.kind,
                    BottomFormKind::HookAdd | BottomFormKind::ModelAdd { .. }
                )
            {
                *checked = !*checked;
                sync_model_add_form_fields(form);
            }
        }
        BottomFormFieldEditorView::AskQuestion { .. } => {}
    }
}

pub(crate) fn move_right(form: &mut BottomFormView) {
    let selected = form.selected_field.min(form.fields.len().saturating_sub(1));
    let Some(field) = form.fields.get_mut(selected) else {
        return;
    };

    match &mut field.editor {
        BottomFormFieldEditorView::Section { .. } => {}
        BottomFormFieldEditorView::Text {
            value,
            cursor,
            disabled,
            ..
        } => {
            if *disabled {
                return;
            }
            *cursor = (*cursor + 1).min(value.chars().count());
        }
        BottomFormFieldEditorView::Choice { options, selected } => {
            if options.is_empty() {
                return;
            }
            *selected = (*selected + 1) % options.len();
            sync_mcp_add_form_fields(form);
            sync_model_add_form_fields(form);
        }
        BottomFormFieldEditorView::Checkbox {
            checked, disabled, ..
        } => {
            if !*disabled
                && matches!(
                    form.kind,
                    BottomFormKind::HookAdd | BottomFormKind::ModelAdd { .. }
                )
            {
                *checked = !*checked;
                sync_model_add_form_fields(form);
            }
        }
        BottomFormFieldEditorView::AskQuestion { .. } => {}
    }
}

pub(crate) fn activate(form: &mut BottomFormView) {
    let selected = form.selected_field.min(form.fields.len().saturating_sub(1));
    let Some(field) = form.fields.get_mut(selected) else {
        return;
    };

    if let BottomFormFieldEditorView::Checkbox {
        checked, disabled, ..
    } = &mut field.editor
        && !*disabled
    {
        *checked = !*checked;
        sync_model_add_form_fields(form);
    }
}

pub(crate) fn hook_add_form_enter_toggles_checkbox(form: &BottomFormView) -> bool {
    if !matches!(form.kind, BottomFormKind::HookAdd) {
        return false;
    }

    let selected = form.selected_field.min(form.fields.len().saturating_sub(1));
    matches!(
        form.fields.get(selected).map(|field| &field.editor),
        Some(BottomFormFieldEditorView::Checkbox { disabled, .. }) if !*disabled
    )
}

pub(crate) fn move_home(form: &mut BottomFormView) {
    let Some(BottomFormFieldEditorView::Text {
        cursor, disabled, ..
    }) = selected_editor_mut(form)
    else {
        return;
    };
    if *disabled {
        return;
    }
    *cursor = 0;
}

pub(crate) fn move_end(form: &mut BottomFormView) {
    let Some(BottomFormFieldEditorView::Text {
        value,
        cursor,
        disabled,
        ..
    }) = selected_editor_mut(form)
    else {
        return;
    };
    if *disabled {
        return;
    }
    *cursor = value.chars().count();
}

pub(crate) fn insert_char(form: &mut BottomFormView, ch: char) {
    let Some(BottomFormFieldEditorView::Text {
        value,
        cursor,
        disabled,
        ..
    }) = selected_editor_mut(form)
    else {
        return;
    };
    if *disabled {
        return;
    }
    let idx = char_cursor_to_byte_index(value, *cursor);
    value.insert(idx, ch);
    *cursor += 1;
    sync_model_add_text_edit(form);
}

pub(crate) fn insert_text(form: &mut BottomFormView, text: &str) {
    let normalized = normalize_inserted_text(form, text);
    if normalized.is_empty() {
        return;
    }

    let Some(BottomFormFieldEditorView::Text {
        value,
        cursor,
        disabled,
        ..
    }) = selected_editor_mut(form)
    else {
        return;
    };
    if *disabled {
        return;
    }
    let idx = char_cursor_to_byte_index(value, *cursor);
    value.insert_str(idx, normalized.as_str());
    *cursor += normalized.chars().count();
    sync_model_add_text_edit(form);
}

pub(crate) fn backspace(form: &mut BottomFormView) {
    let Some(BottomFormFieldEditorView::Text {
        value,
        cursor,
        disabled,
        ..
    }) = selected_editor_mut(form)
    else {
        return;
    };
    if *disabled {
        return;
    }
    if *cursor == 0 {
        return;
    }
    let end = char_cursor_to_byte_index(value, *cursor);
    let start = char_cursor_to_byte_index(value, cursor.saturating_sub(1));
    value.replace_range(start..end, "");
    *cursor -= 1;
    sync_model_add_text_edit(form);
}

pub(crate) fn delete(form: &mut BottomFormView) {
    let Some(BottomFormFieldEditorView::Text {
        value,
        cursor,
        disabled,
        ..
    }) = selected_editor_mut(form)
    else {
        return;
    };
    if *disabled {
        return;
    }
    if *cursor >= value.chars().count() {
        return;
    }
    let start = char_cursor_to_byte_index(value, *cursor);
    let end = char_cursor_to_byte_index(value, cursor.saturating_add(1));
    value.replace_range(start..end, "");
    sync_model_add_text_edit(form);
}

pub(crate) fn to_config(
    form: &BottomFormView,
) -> std::result::Result<(String, McpScope, McpServerConfig), String> {
    let server_name = bottom_form_text_value(form, MCP_ADD_FIELD_NAME)
        .trim()
        .to_string();
    if server_name.is_empty() {
        return Err(t!("form.mcp.validation.server_name_empty").into_owned());
    }
    if server_name.chars().any(char::is_whitespace) {
        return Err(t!("form.mcp.validation.server_name_whitespace").into_owned());
    }

    let scope = selected_mcp_scope(form).unwrap_or(McpScope::Workspace);

    let endpoint = bottom_form_text_value(form, MCP_ADD_FIELD_ENDPOINT)
        .trim()
        .to_string();
    if endpoint.is_empty() {
        let label = form
            .fields
            .get(MCP_ADD_FIELD_ENDPOINT)
            .map(|field| field.label.clone())
            .unwrap_or_else(|| t!("form.mcp.field.endpoint.fallback_label").into_owned());
        return Err(t!("form.mcp.validation.field_required", label = label).into_owned());
    }

    let metadata_text = bottom_form_text_value(form, MCP_ADD_FIELD_METADATA);
    let transport = match selected_transport_kind(form).unwrap_or(McpAddTransportKind::Stdio) {
        McpAddTransportKind::Stdio => {
            let tokens = split_command_line(&endpoint)?;
            let Some((command, args)) = tokens.split_first() else {
                return Err(t!("form.mcp.validation.command_empty").into_owned());
            };
            McpTransportConfig::Stdio {
                command: command.clone(),
                args: args.to_vec(),
                env: parse_metadata_map(metadata_text, MetadataFieldKind::Env)?,
                cwd: None,
                timeout_ms: Some(MCP_DEFAULT_TIMEOUT_MS),
            }
        }
        McpAddTransportKind::Http => McpTransportConfig::Http {
            url: endpoint,
            headers: parse_metadata_map(metadata_text, MetadataFieldKind::Header)?,
            timeout_ms: Some(MCP_DEFAULT_TIMEOUT_MS),
        },
    };

    Ok((
        server_name.clone(),
        scope,
        McpServerConfig {
            display_name: Some(server_name),
            enabled: true,
            capabilities: McpCapabilityToggles::default(),
            transport,
        },
    ))
}

fn selected_hook_scope(form: &BottomFormView) -> Option<&'static str> {
    match form
        .fields
        .get(HOOK_ADD_FIELD_SCOPE)
        .map(|field| &field.editor)
    {
        Some(BottomFormFieldEditorView::Choice { options, selected }) => {
            let option = options.get((*selected).min(options.len().saturating_sub(1)))?;
            // Options are built from the localized scope labels, so compare against the
            // current locale's "user" label instead of hardcoding any single language.
            if option.as_str() == t!("form.instruction.field.scope.user").as_ref() {
                Some("user")
            } else {
                Some("workspace")
            }
        }
        _ => None,
    }
}

fn selected_hook_event(form: &BottomFormView) -> Option<String> {
    match form
        .fields
        .get(HOOK_ADD_FIELD_EVENT)
        .map(|field| &field.editor)
    {
        Some(BottomFormFieldEditorView::Choice { options, selected }) => options
            .get((*selected).min(options.len().saturating_sub(1)))
            .cloned(),
        _ => None,
    }
}

fn hook_fail_closed_checked(form: &BottomFormView) -> bool {
    match form
        .fields
        .get(HOOK_ADD_FIELD_FAIL_CLOSED)
        .map(|field| &field.editor)
    {
        Some(BottomFormFieldEditorView::Checkbox { checked, .. }) => *checked,
        _ => false,
    }
}

fn parse_hook_timeout_field(raw: &str) -> std::result::Result<Option<u64>, String> {
    let raw = raw.trim();
    if raw.is_empty() {
        return Ok(None);
    }
    let parsed = raw
        .parse::<u64>()
        .map_err(|_| t!("form.hooks.validation.timeout_invalid").into_owned())?;
    if parsed == 0 {
        return Err(t!("form.hooks.validation.timeout_invalid").into_owned());
    }
    Ok(Some(parsed))
}

pub(crate) fn to_hook_save_request(
    form: &BottomFormView,
) -> std::result::Result<crate::hooks_types::SaveHookEntryRequest, String> {
    if !matches!(form.kind, BottomFormKind::HookAdd) {
        return Err(t!("form.hooks.validation.invalid_form_kind").into_owned());
    }

    let scope = selected_hook_scope(form)
        .ok_or_else(|| t!("form.hooks.validation.scope_required").into_owned())?
        .to_string();
    let event = selected_hook_event(form)
        .ok_or_else(|| t!("form.hooks.validation.event_required").into_owned())?;

    let command = bottom_form_text_value(form, HOOK_ADD_FIELD_COMMAND)
        .trim()
        .to_string();
    if command.is_empty() {
        return Err(t!("form.hooks.validation.command_required").into_owned());
    }

    let timeout = parse_hook_timeout_field(bottom_form_text_value(form, HOOK_ADD_FIELD_TIMEOUT))?;
    let matcher_raw = bottom_form_text_value(form, HOOK_ADD_FIELD_MATCHER).trim();
    let matcher = if matcher_raw.is_empty() {
        None
    } else {
        Some(matcher_raw.to_string())
    };
    let fail_closed = hook_fail_closed_checked(form);

    Ok(crate::hooks_types::SaveHookEntryRequest {
        scope,
        event,
        command,
        timeout,
        fail_closed: if fail_closed { Some(true) } else { None },
        matcher,
    })
}

pub(crate) fn to_prompt_args_json(
    form: &BottomFormView,
) -> std::result::Result<Option<String>, String> {
    let BottomFormKind::McpPrompt { arguments, .. } = &form.kind else {
        return Err(t!("form.prompt.validation.invalid_form_kind").into_owned());
    };

    let mut args = Map::new();
    for (index, argument) in arguments.iter().enumerate() {
        let value = bottom_form_text_value(form, index);
        if value.trim().is_empty() {
            if argument.required {
                let label = form
                    .fields
                    .get(index)
                    .map(|field| field.label.clone())
                    .unwrap_or_else(|| argument.name.clone());
                return Err(t!("form.prompt.validation.required", label = label).into_owned());
            }
            continue;
        }

        args.insert(argument.name.clone(), Value::String(value.to_string()));
    }

    if args.is_empty() {
        Ok(None)
    } else {
        Ok(Some(Value::Object(args).to_string()))
    }
}

pub(crate) fn prompt_user_message(
    form: &BottomFormView,
) -> std::result::Result<Option<String>, String> {
    let BottomFormKind::McpPrompt { arguments, .. } = &form.kind else {
        return Err(t!("form.prompt.validation.invalid_form_kind").into_owned());
    };

    let value = bottom_form_text_value(form, arguments.len())
        .trim()
        .to_string();
    if value.is_empty() {
        Ok(None)
    } else {
        Ok(Some(value))
    }
}

pub(crate) fn rules_form_overrides(form: &BottomFormView) -> Vec<(String, bool)> {
    form.fields
        .iter()
        .filter_map(|field| match &field.editor {
            BottomFormFieldEditorView::Checkbox {
                id,
                checked,
                disabled,
                ..
            } if !disabled => Some((id.clone(), *checked)),
            _ => None,
        })
        .collect()
}

pub(crate) fn skills_form_overrides(form: &BottomFormView) -> Vec<(String, bool)> {
    rules_form_overrides(form)
}

pub(crate) fn extensions_form_toggles(form: &BottomFormView) -> Vec<(String, bool)> {
    rules_form_overrides(form)
}

fn sync_mcp_add_form_fields(form: &mut BottomFormView) {
    if !matches!(form.kind, BottomFormKind::McpAdd) {
        return;
    }
    let transport = selected_transport_kind(form).unwrap_or(McpAddTransportKind::Stdio);

    if let Some(field) = form.fields.get_mut(MCP_ADD_FIELD_ENDPOINT) {
        match transport {
            McpAddTransportKind::Stdio => {
                field.label = t!("form.mcp.field.endpoint.command.label").into_owned();
                field.help = String::new();
                if let BottomFormFieldEditorView::Text { placeholder, .. } = &mut field.editor {
                    *placeholder = t!("form.mcp.field.endpoint.command.placeholder").into_owned();
                }
            }
            McpAddTransportKind::Http => {
                field.label = t!("form.mcp.field.endpoint.url.label").into_owned();
                field.help = String::new();
                if let BottomFormFieldEditorView::Text { placeholder, .. } = &mut field.editor {
                    *placeholder = t!("form.mcp.field.endpoint.url.placeholder").into_owned();
                }
            }
        }
    }

    if let Some(field) = form.fields.get_mut(MCP_ADD_FIELD_METADATA) {
        match transport {
            McpAddTransportKind::Stdio => {
                field.label = t!("form.mcp.field.metadata.env.label").into_owned();
                field.help = String::new();
                if let BottomFormFieldEditorView::Text { placeholder, .. } = &mut field.editor {
                    *placeholder = t!("form.mcp.field.metadata.env.placeholder").into_owned();
                }
            }
            McpAddTransportKind::Http => {
                field.label = t!("form.mcp.field.metadata.headers.label").into_owned();
                field.help = String::new();
                if let BottomFormFieldEditorView::Text { placeholder, .. } = &mut field.editor {
                    *placeholder = t!("form.mcp.field.metadata.headers.placeholder").into_owned();
                }
            }
        }
    }

    ensure_selectable_field(form);
}

fn push_rules_section(
    fields: &mut Vec<BottomFormFieldView>,
    title: &str,
    scope: RuleScope,
    entries: &[RuleEntry],
) {
    fields.push(BottomFormFieldView {
        label: String::new(),
        help: String::new(),
        editor: BottomFormFieldEditorView::Section {
            text: title.to_string(),
        },
    });

    for entry in entries.iter().filter(|entry| entry.source.scope == scope) {
        fields.push(BottomFormFieldView {
            label: entry.source.short_label.clone(),
            help: String::new(),
            editor: BottomFormFieldEditorView::Checkbox {
                id: entry.source.id.clone(),
                checked: entry.enabled,
                disabled: !entry.exists,
                path: Some(entry.source.path.display().to_string()),
            },
        });
    }
}

fn push_skills_section(
    fields: &mut Vec<BottomFormFieldView>,
    title: &str,
    scope: SkillScope,
    entries: &[SkillEntry],
) {
    fields.push(BottomFormFieldView {
        label: String::new(),
        help: String::new(),
        editor: BottomFormFieldEditorView::Section {
            text: title.to_string(),
        },
    });

    for entry in entries.iter().filter(|entry| entry.source.scope == scope) {
        fields.push(BottomFormFieldView {
            label: entry.source.name.clone(),
            help: entry.source.description.clone(),
            editor: BottomFormFieldEditorView::Checkbox {
                id: entry.source.id.clone(),
                checked: entry.enabled,
                disabled: false,
                path: Some(entry.source.path.display().to_string()),
            },
        });
    }
}

fn push_extensions_section(
    fields: &mut Vec<BottomFormFieldView>,
    title: &str,
    entries: &[CliExtensionEntry],
) {
    fields.push(BottomFormFieldView {
        label: String::new(),
        help: String::new(),
        editor: BottomFormFieldEditorView::Section {
            text: title.to_string(),
        },
    });

    if entries.is_empty() {
        fields.push(BottomFormFieldView {
            label: t!("form.extensions.empty").into_owned(),
            help: t!("form.extensions.empty_help").into_owned(),
            editor: BottomFormFieldEditorView::Checkbox {
                id: "__empty__".to_string(),
                checked: false,
                disabled: true,
                path: None,
            },
        });
        return;
    }

    for entry in entries {
        fields.push(BottomFormFieldView {
            label: format!("{} v{}", entry.display_name, entry.version),
            help: extension_help_text(entry),
            editor: BottomFormFieldEditorView::Checkbox {
                id: entry.id.clone(),
                checked: entry.enabled,
                disabled: false,
                path: Some(entry.id.clone()),
            },
        });
    }
}

fn extension_help_text(entry: &CliExtensionEntry) -> String {
    let mut lines = Vec::new();
    if let Some(description) = entry
        .description
        .as_ref()
        .filter(|value| !value.trim().is_empty())
    {
        lines.push(description.clone());
    }
    if let Some(author) = entry
        .author
        .as_ref()
        .map(|value| value.name.trim())
        .filter(|value| !value.is_empty())
    {
        lines.push(format!("author: {}", author));
    }
    if let Some(email) = entry
        .author
        .as_ref()
        .and_then(|value| value.email.as_deref())
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        lines.push(format!("email: {}", email));
    }
    if let Some(main) = entry.main.as_ref().filter(|value| !value.trim().is_empty()) {
        lines.push(format!("main: {}", main));
    }
    if let Some(file_name) = entry
        .archive_file_name
        .as_ref()
        .filter(|value| !value.trim().is_empty())
    {
        lines.push(format!("source: {}", file_name));
    }
    if let Some(contributions) = entry.instruction_contributions.as_ref() {
        if let Some(mcp) = contributions.mcp.as_ref() {
            let summary = mcp
                .iter()
                .map(|server| format!("{} ({})", server.name, server.transport))
                .collect::<Vec<_>>()
                .join(", ");
            lines.push(format!(
                "mcp: {}",
                if summary.is_empty() { "—" } else { &summary }
            ));
        }
        if let Some(hooks) = contributions.hooks.as_ref() {
            lines.push(format!(
                "hooks: {}",
                if hooks.is_empty() {
                    "—".to_string()
                } else {
                    hooks.join(", ")
                }
            ));
        }
        if let Some(skills) = contributions.skills.as_ref() {
            lines.push(format!(
                "skills: {}",
                if skills.is_empty() {
                    "—".to_string()
                } else {
                    skills
                        .iter()
                        .map(|skill| skill.name.as_str())
                        .collect::<Vec<_>>()
                        .join(", ")
                }
            ));
        }
        if contributions.rules.is_some() {
            lines.push("rules: yes".to_string());
        }
    }
    lines.join("\n")
}

fn is_field_selectable(field: &BottomFormFieldView) -> bool {
    match &field.editor {
        BottomFormFieldEditorView::Section { .. } => false,
        BottomFormFieldEditorView::Checkbox { disabled, .. } => !*disabled,
        BottomFormFieldEditorView::Text { disabled, .. } => !*disabled,
        BottomFormFieldEditorView::Choice { .. }
        | BottomFormFieldEditorView::AskQuestion { .. } => true,
    }
}

fn has_selectable_field(form: &BottomFormView) -> bool {
    form.fields.iter().any(is_field_selectable)
}

fn ensure_selectable_field(form: &mut BottomFormView) {
    if form.fields.is_empty() {
        form.selected_field = 0;
        return;
    }

    let selected = form.selected_field.min(form.fields.len().saturating_sub(1));
    if form.fields.get(selected).is_some_and(is_field_selectable) {
        form.selected_field = selected;
        return;
    }

    form.selected_field = form
        .fields
        .iter()
        .position(is_field_selectable)
        .unwrap_or(0);
}

fn selected_editor_mut(form: &mut BottomFormView) -> Option<&mut BottomFormFieldEditorView> {
    let selected = form.selected_field.min(form.fields.len().saturating_sub(1));
    form.fields.get_mut(selected).map(|field| &mut field.editor)
}

fn normalize_inserted_text(form: &BottomFormView, text: &str) -> String {
    match form.kind {
        BottomFormKind::McpPrompt { .. } => text.replace("\r\n", "\n").replace('\r', "\n"),
        BottomFormKind::ModelAdd { .. } if model_add_selected_field_preserves_newline(form) => {
            text.replace("\r\n", "\n").replace('\r', "\n")
        }
        BottomFormKind::McpAdd
        | BottomFormKind::HookAdd
        | BottomFormKind::AskQuestions { .. }
        | BottomFormKind::WorkspaceCapabilityTrust { .. }
        | BottomFormKind::ModelAdd { .. }
        | BottomFormKind::ProviderAuth { .. }
        | BottomFormKind::Rules
        | BottomFormKind::Skills
        | BottomFormKind::Extensions
        | BottomFormKind::RemotePair { .. } => text.replace("\r\n", " ").replace(['\r', '\n'], " "),
    }
}

fn bottom_form_text_value(form: &BottomFormView, index: usize) -> &str {
    match form.fields.get(index).map(|field| &field.editor) {
        Some(BottomFormFieldEditorView::Text { value, .. }) => value.as_str(),
        _ => "",
    }
}

fn selected_mcp_scope(form: &BottomFormView) -> Option<McpScope> {
    match form
        .fields
        .get(MCP_ADD_FIELD_SCOPE)
        .map(|field| &field.editor)
    {
        Some(BottomFormFieldEditorView::Choice { options, selected }) => options
            .get((*selected).min(options.len().saturating_sub(1)))
            .map(|value| {
                // Options are built from the localized scope labels, so compare against the
                // current locale's "user" label instead of hardcoding any single language.
                if value.as_str() == t!("form.instruction.field.scope.user").as_ref() {
                    McpScope::User
                } else {
                    McpScope::Workspace
                }
            }),
        _ => None,
    }
}

fn selected_transport_kind(form: &BottomFormView) -> Option<McpAddTransportKind> {
    match form
        .fields
        .get(MCP_ADD_FIELD_TRANSPORT)
        .map(|field| &field.editor)
    {
        Some(BottomFormFieldEditorView::Choice { options, selected }) => options
            .get((*selected).min(options.len().saturating_sub(1)))
            .map(|value| {
                if value.eq_ignore_ascii_case("http") {
                    McpAddTransportKind::Http
                } else {
                    McpAddTransportKind::Stdio
                }
            }),
        _ => None,
    }
}

fn parse_metadata_map(
    input: &str,
    kind: MetadataFieldKind,
) -> std::result::Result<BTreeMap<String, String>, String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Ok(BTreeMap::new());
    }

    let mut result = BTreeMap::new();
    for item in trimmed.split(';') {
        let pair = item.trim();
        if pair.is_empty() {
            continue;
        }

        let parsed = match kind {
            MetadataFieldKind::Env => pair.split_once('='),
            MetadataFieldKind::Header => pair.split_once(':').or_else(|| pair.split_once('=')),
        };

        let Some((key, value)) = parsed else {
            return Err(match kind {
                MetadataFieldKind::Env => t!("form.mcp.validation.env_format").into_owned(),
                MetadataFieldKind::Header => t!("form.mcp.validation.header_format").into_owned(),
            });
        };

        let key = key.trim();
        if key.is_empty() {
            return Err(match kind {
                MetadataFieldKind::Env => t!("form.mcp.validation.env_empty_key").into_owned(),
                MetadataFieldKind::Header => {
                    t!("form.mcp.validation.header_empty_key").into_owned()
                }
            });
        }
        result.insert(key.to_string(), value.trim().to_string());
    }
    Ok(result)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum MetadataFieldKind {
    Env,
    Header,
}

fn split_command_line(input: &str) -> std::result::Result<Vec<String>, String> {
    let mut tokens = Vec::new();
    let mut current = String::new();
    let mut chars = input.chars().peekable();
    let mut quote: Option<char> = None;

    while let Some(ch) = chars.next() {
        match quote {
            Some(active_quote) if ch == active_quote => {
                quote = None;
            }
            Some(_) => {
                current.push(ch);
            }
            None if ch == '\'' || ch == '"' => {
                quote = Some(ch);
            }
            None if ch.is_whitespace() => {
                if !current.is_empty() {
                    tokens.push(std::mem::take(&mut current));
                }
                while chars.next_if(|c| c.is_whitespace()).is_some() {}
            }
            None => {
                current.push(ch);
            }
        }
    }

    if quote.is_some() {
        return Err(t!("form.mcp.validation.command_unclosed_quote").into_owned());
    }
    if !current.is_empty() {
        tokens.push(current);
    }
    if tokens.is_empty() {
        return Err(t!("form.mcp.validation.command_empty").into_owned());
    }
    Ok(tokens)
}

fn char_cursor_to_byte_index(value: &str, cursor: usize) -> usize {
    if cursor == 0 {
        return 0;
    }
    value
        .char_indices()
        .nth(cursor)
        .map(|(idx, _)| idx)
        .unwrap_or(value.len())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum McpAddTransportKind {
    Stdio,
    Http,
}

#[cfg(test)]
mod tests {
    #[test]
    fn remote_pair_form_switches_from_waiting_to_approval_choices() {
        let enrollment = serde_json::json!({
            "pairingId": "pending-test",
            "qrCodeTerminal": "fake-qr",
            "url": "http://127.0.0.1:7788/?token=fake-token",
        });
        let mut form = super::new_remote_pair_form(&enrollment);
        assert!(matches!(
            form.kind,
            crate::view::BottomFormKind::RemotePair {
                awaiting_approval: false,
                ..
            }
        ));
        super::remote_pair_form_apply_request(
            &mut form,
            &serde_json::json!({ "userAgent": "Example Agent", "ip": "127.0.0.1" }),
        );
        assert!(matches!(
            form.kind,
            crate::view::BottomFormKind::RemotePair {
                awaiting_approval: true,
                ..
            }
        ));
        let last = form.fields.last().expect("action field");
        let crate::view::BottomFormFieldEditorView::Choice { options, .. } = &last.editor else {
            panic!("expected choice field");
        };
        assert_eq!(options.len(), 2);
    }

    use super::{
        HOOK_ADD_FIELD_COMMAND, HOOK_ADD_FIELD_FAIL_CLOSED, HOOK_ADD_FIELD_SCOPE,
        HOOK_ADD_FIELD_TIMEOUT, HOOK_ADD_FIELD_TYPE, MCP_ADD_FIELD_ENDPOINT,
        MCP_ADD_FIELD_METADATA, MCP_ADD_FIELD_SCOPE, MCP_ADD_FIELD_TYPE, MetadataFieldKind,
        activate, hook_add_form_enter_toggles_checkbox, insert_text, move_right,
        new_extensions_form, new_hook_add_form, new_mcp_add_form, new_mcp_prompt_form,
        new_rules_form, new_skills_form, parse_metadata_map, prompt_user_message,
        rules_form_overrides, select_next_field, skills_form_overrides, to_hook_save_request,
        to_prompt_args_json,
    };
    use rust_i18n::t;
    use std::path::PathBuf;

    use crate::{
        host_protocol::{
            CliExtensionEntry, CliExtensionInstructionContributions,
            CliExtensionMcpContributionSummary, CliExtensionRuleContributionSummary,
            CliExtensionSkillContributionSummary,
        },
        mcp_types::{McpDiscoveredPrompt, McpDiscoveredPromptArgument},
        rules::{RuleEntry, RulePreview, RuleScope, RuleSource},
        skills::{SkillEntry, SkillPreview, SkillRootKind, SkillScope, SkillSource},
        view::BottomFormFieldEditorView,
    };

    #[test]
    fn parse_header_metadata_supports_colon_syntax() {
        let parsed = parse_metadata_map(
            "Authorization: Bearer ${env:GITHUB_TOKEN}; X-Client: spirit",
            MetadataFieldKind::Header,
        )
        .expect("headers parse");

        assert_eq!(
            parsed.get("Authorization"),
            Some(&"Bearer ${env:GITHUB_TOKEN}".to_string())
        );
        assert_eq!(parsed.get("X-Client"), Some(&"spirit".to_string()));
    }

    #[test]
    fn parse_header_metadata_allows_empty_input() {
        let parsed = parse_metadata_map("   ", MetadataFieldKind::Header).expect("empty ok");
        assert!(parsed.is_empty());
    }

    #[test]
    fn new_form_defaults_to_stdio_command_placeholders() {
        let form = new_mcp_add_form();

        assert_eq!(
            form.fields[MCP_ADD_FIELD_SCOPE].label,
            t!("form.instruction.field.scope.label")
        );
        assert_eq!(
            form.fields[MCP_ADD_FIELD_TYPE].label,
            t!("form.instruction.field.type.label")
        );
        assert_eq!(
            form.fields[MCP_ADD_FIELD_ENDPOINT].label,
            t!("form.mcp.field.endpoint.command.label")
        );
        assert_eq!(
            form.fields[MCP_ADD_FIELD_METADATA].label,
            t!("form.mcp.field.metadata.env.label")
        );
        match &form.fields[MCP_ADD_FIELD_TYPE].editor {
            BottomFormFieldEditorView::Choice { options, selected } => {
                assert_eq!(
                    options,
                    &vec![t!("form.instruction.field.type.spirit").into_owned()]
                );
                assert_eq!(*selected, 0);
            }
            _ => panic!("expected Spirit type choice"),
        }
    }

    #[test]
    fn new_rules_form_selects_first_available_checkbox() {
        let form = new_rules_form(&[sample_rule_entry(RuleScope::Workspace, true, true)]);

        assert_eq!(form.selected_field, 1);
    }

    #[test]
    fn select_next_field_skips_sections_and_disabled_checkboxes() {
        let mut form = new_rules_form(&[
            sample_rule_entry(RuleScope::Workspace, true, true),
            sample_rule_entry(RuleScope::User, false, false),
        ]);

        select_next_field(&mut form);

        assert_eq!(form.selected_field, 1);
    }

    #[test]
    fn activate_toggles_selected_checkbox() {
        let mut form = new_rules_form(&[sample_rule_entry(RuleScope::Workspace, true, true)]);

        activate(&mut form);

        assert_eq!(
            rules_form_overrides(&form),
            vec![("workspace-rule".to_string(), false)]
        );
    }

    #[test]
    fn new_skills_form_selects_first_available_checkbox() {
        let form = new_skills_form(&[sample_skill_entry(SkillScope::Workspace, true)]);

        assert_eq!(form.selected_field, 1);
    }

    #[test]
    fn skills_activate_toggles_selected_checkbox() {
        let mut form = new_skills_form(&[sample_skill_entry(SkillScope::Workspace, true)]);

        activate(&mut form);

        assert_eq!(
            skills_form_overrides(&form),
            vec![("workspace-skill".to_string(), false)]
        );
    }

    #[test]
    fn new_extensions_form_selects_first_extension_checkbox() {
        let form = new_extensions_form(&[sample_extension_entry()]);

        assert_eq!(form.selected_field, 1);
    }

    #[test]
    fn extensions_activate_toggles_selected_checkbox() {
        let mut form = new_extensions_form(&[sample_extension_entry()]);

        activate(&mut form);

        match &form.fields[1].editor {
            BottomFormFieldEditorView::Checkbox { checked, .. } => assert!(!*checked),
            _ => panic!("expected checkbox"),
        }
    }

    #[test]
    fn extensions_form_checkbox_reflects_enabled_state() {
        let mut disabled_entry = sample_extension_entry();
        disabled_entry.enabled = false;
        let form = new_extensions_form(&[disabled_entry]);

        match &form.fields[1].editor {
            BottomFormFieldEditorView::Checkbox { checked, .. } => assert!(!*checked),
            _ => panic!("expected checkbox"),
        }
    }

    #[test]
    fn extensions_form_help_lists_instruction_contributions() {
        let mut entry = sample_extension_entry();
        entry.instruction_contributions = Some(CliExtensionInstructionContributions {
            mcp: Some(vec![CliExtensionMcpContributionSummary {
                name: "bundled".to_string(),
                display_name: None,
                transport: "stdio".to_string(),
            }]),
            hooks: Some(vec!["sessionStart".to_string()]),
            skills: Some(vec![CliExtensionSkillContributionSummary {
                name: "demo-skill".to_string(),
                description: "A bundled demo skill.".to_string(),
            }]),
            rules: Some(CliExtensionRuleContributionSummary {
                content: "# Rules".to_string(),
            }),
        });
        let form = new_extensions_form(&[entry]);
        assert!(form.fields[1].help.contains("mcp: bundled (stdio)"));
        assert!(form.fields[1].help.contains("hooks: sessionStart"));
        assert!(form.fields[1].help.contains("skills: demo-skill"));
        assert!(form.fields[1].help.contains("rules: yes"));
    }

    #[test]
    fn extensions_form_help_shows_only_nonempty_author_email() {
        let mut entry = sample_extension_entry();
        entry.author.as_mut().expect("sample author").email = Some("  alice@example.com  ".into());
        let form = new_extensions_form(&[entry]);
        assert!(
            form.fields[1]
                .help
                .contains("author: Spirit\nemail: alice@example.com\n")
        );

        let mut entry = sample_extension_entry();
        entry.author.as_mut().expect("sample author").email = Some("   ".into());
        let form = new_extensions_form(&[entry]);
        assert!(!form.fields[1].help.contains("email:"));
    }

    #[test]
    fn existing_rule_does_not_render_preview_help() {
        let mut entry = sample_rule_entry(RuleScope::Workspace, true, true);
        entry.preview = Some(RulePreview {
            excerpt: "line1\nline2".to_string(),
            truncated: true,
        });

        let form = new_rules_form(&[entry]);
        let help = &form.fields[1].help;
        let path = match &form.fields[1].editor {
            crate::view::BottomFormFieldEditorView::Checkbox { path, .. } => {
                path.as_deref().unwrap_or("")
            }
            _ => "",
        };

        assert!(help.is_empty());
        assert!(path.contains(".spirit") && path.ends_with("AGENTS.md"));
    }

    #[test]
    fn missing_rule_keeps_disabled_row_without_extra_hint() {
        let form = new_rules_form(&[sample_rule_entry(RuleScope::User, false, false)]);
        let help = &form.fields[2].help;
        let disabled = match &form.fields[2].editor {
            crate::view::BottomFormFieldEditorView::Checkbox { disabled, .. } => *disabled,
            _ => false,
        };

        assert!(disabled);
        assert!(help.is_empty());
    }

    #[test]
    fn prompt_form_marks_required_arguments() {
        let form = new_mcp_prompt_form("github", &sample_prompt(true), None);

        assert_eq!(
            form.fields[0].label,
            format!("issue{}", t!("form.prompt.field.required_suffix"))
        );
        assert_eq!(
            form.fields[1].label,
            format!("style{}", t!("form.prompt.field.optional_suffix"))
        );
    }

    #[test]
    fn prompt_form_args_json_requires_required_fields() {
        let form = new_mcp_prompt_form("github", &sample_prompt(true), None);

        let err = to_prompt_args_json(&form).expect_err("missing required field should fail");
        assert!(err.contains("issue"));
    }

    #[test]
    fn prompt_form_args_json_omits_empty_optional_fields() {
        let mut form = new_mcp_prompt_form("github", &sample_prompt(true), None);
        insert_text(&mut form, "123");

        let json = to_prompt_args_json(&form)
            .expect("args json")
            .expect("non-empty args json");

        assert_eq!(json, r#"{"issue":"123"}"#);
    }

    #[test]
    fn prompt_form_preserves_multiline_paste() {
        let mut form = new_mcp_prompt_form("github", &sample_prompt(false), None);

        insert_text(&mut form, "line1\r\nline2");

        let json = to_prompt_args_json(&form)
            .expect("args json")
            .expect("non-empty args json");
        assert_eq!(json, r#"{"issue":"line1\nline2"}"#);
    }

    #[test]
    fn prompt_form_user_message_round_trips() {
        let mut form =
            new_mcp_prompt_form("github", &sample_prompt(true), Some("check what this does"));

        form.selected_field = 2;
        insert_text(&mut form, "\nand give examples");

        let user_message = prompt_user_message(&form)
            .expect("user message")
            .expect("non-empty user message");

        assert_eq!(user_message, "check what this does\nand give examples");
    }

    #[test]
    fn mcp_add_form_normalizes_multiline_paste_to_spaces() {
        let mut form = new_mcp_add_form();

        insert_text(&mut form, "line1\r\nline2");

        let value = match &form.fields[0].editor {
            crate::view::BottomFormFieldEditorView::Text { value, .. } => value,
            _ => panic!("expected text field"),
        };
        assert_eq!(value, "line1 line2");
    }

    fn sample_rule_entry(scope: RuleScope, exists: bool, enabled: bool) -> RuleEntry {
        let (id, title, short_label, path) = match scope {
            RuleScope::Workspace => (
                "workspace-rule",
                "Workspace Rule",
                ".spirit/AGENTS.md",
                PathBuf::from("C:/workspace/.spirit/AGENTS.md"),
            ),
            RuleScope::User => (
                "user-rule",
                "User Rule",
                "AGENTS.md",
                PathBuf::from("C:/users/demo/AppData/Roaming/Spirit/AGENTS.md"),
            ),
        };

        RuleEntry {
            source: RuleSource {
                id: id.to_string(),
                scope,
                title: title.to_string(),
                short_label: short_label.to_string(),
                path,
            },
            exists,
            enabled,
            content: exists.then(|| "body".to_string()),
            preview: exists.then(|| RulePreview {
                excerpt: "body".to_string(),
                truncated: false,
            }),
        }
    }

    fn sample_prompt(required: bool) -> McpDiscoveredPrompt {
        McpDiscoveredPrompt {
            name: "issue-summary".to_string(),
            title: Some("Issue Summary".to_string()),
            description: Some("Summarize an issue with extra context".to_string()),
            arguments: vec![
                McpDiscoveredPromptArgument {
                    name: "issue".to_string(),
                    title: Some("Issue Number".to_string()),
                    description: Some("The issue number to summarize".to_string()),
                    required,
                },
                McpDiscoveredPromptArgument {
                    name: "style".to_string(),
                    title: Some("Style".to_string()),
                    description: Some("Optional style hint".to_string()),
                    required: false,
                },
            ],
        }
    }

    fn sample_skill_entry(scope: SkillScope, enabled: bool) -> SkillEntry {
        let (id, name, description, short_label, path, root_kind) = match scope {
            SkillScope::Workspace => (
                "workspace-skill",
                "code-review",
                "Review code when the user asks for diff analysis.",
                ".spirit/skills/code-review/SKILL.md",
                PathBuf::from("C:/workspace/.spirit/skills/code-review/SKILL.md"),
                SkillRootKind::WorkspaceSpirit,
            ),
            SkillScope::User => (
                "user-skill",
                "data-analysis",
                "Analyze datasets and summarize findings.",
                "skills/data-analysis/SKILL.md",
                PathBuf::from("C:/users/demo/AppData/Roaming/Spirit/skills/data-analysis/SKILL.md"),
                SkillRootKind::User,
            ),
            SkillScope::Extension => (
                "extension-skill",
                "bundled-skill",
                "A skill bundled by an extension.",
                "extension/skills/bundled-skill/SKILL.md",
                PathBuf::from("/extensions/demo/skills/bundled-skill/SKILL.md"),
                SkillRootKind::Extension,
            ),
        };

        SkillEntry {
            source: SkillSource {
                id: id.to_string(),
                scope,
                root_kind,
                name: name.to_string(),
                description: description.to_string(),
                short_label: short_label.to_string(),
                path,
            },
            enabled,
            content: "# Skill body".to_string(),
            preview: SkillPreview {
                excerpt: "# Skill body".to_string(),
                truncated: false,
            },
        }
    }

    fn sample_extension_entry() -> CliExtensionEntry {
        CliExtensionEntry {
            id: "basic-metadata-demo".to_string(),
            display_name: "Basic Metadata Demo".to_string(),
            version: "0.1.0".to_string(),
            enabled: true,
            description: Some("A metadata-only extension fixture.".to_string()),
            author: Some(crate::host_protocol::cli_public::CliExtensionAuthor {
                name: "Spirit".to_string(),
                email: None,
                url: None,
            }),
            main: Some("dist/index.js".to_string()),
            supported_hosts: vec!["cli".to_string(), "desktop".to_string()],
            activation_events: None,
            requested_capabilities: None,
            contributes: None,
            settings_schema: None,
            secret_slots: None,
            archive_file_name: Some("basic-metadata-demo.zip".to_string()),
            instruction_contributions: None,
            installed_at_unix_ms: 0,
            installed: true,
            install_source: Some("archive".to_string()),
        }
    }

    #[test]
    fn hook_add_form_defaults_match_desktop() {
        let form = new_hook_add_form(true);

        assert!(matches!(form.kind, crate::view::BottomFormKind::HookAdd));
        assert_eq!(
            form.fields[HOOK_ADD_FIELD_SCOPE].label,
            t!("form.instruction.field.scope.label")
        );
        assert_eq!(
            form.fields[HOOK_ADD_FIELD_TYPE].label,
            t!("form.instruction.field.type.label")
        );
        match &form.fields[HOOK_ADD_FIELD_TYPE].editor {
            BottomFormFieldEditorView::Choice { options, selected } => {
                assert_eq!(
                    options,
                    &vec![t!("form.instruction.field.type.spirit").into_owned()]
                );
                assert_eq!(*selected, 0);
            }
            _ => panic!("expected Spirit type choice"),
        }
        assert_eq!(
            match &form.fields[HOOK_ADD_FIELD_COMMAND].editor {
                BottomFormFieldEditorView::Text { value, .. } => value.as_str(),
                _ => panic!("expected command text field"),
            },
            "hooks/log-hook.sh"
        );
        assert_eq!(
            match &form.fields[HOOK_ADD_FIELD_TIMEOUT].editor {
                BottomFormFieldEditorView::Text { value, .. } => value.as_str(),
                _ => panic!("expected timeout text field"),
            },
            "30"
        );
    }

    #[test]
    fn hook_add_form_rejects_empty_command() {
        let mut form = new_hook_add_form(true);
        form.selected_field = HOOK_ADD_FIELD_COMMAND;
        if let BottomFormFieldEditorView::Text { value, cursor, .. } =
            &mut form.fields[HOOK_ADD_FIELD_COMMAND].editor
        {
            value.clear();
            *cursor = 0;
        }

        let err = to_hook_save_request(&form).expect_err("empty command");
        assert_eq!(err, t!("form.hooks.validation.command_required"));
    }

    #[test]
    fn hook_add_form_rejects_invalid_timeout() {
        let mut form = new_hook_add_form(true);
        form.selected_field = HOOK_ADD_FIELD_TIMEOUT;
        if let BottomFormFieldEditorView::Text { value, cursor, .. } =
            &mut form.fields[HOOK_ADD_FIELD_TIMEOUT].editor
        {
            *value = "not-a-number".to_string();
            *cursor = value.chars().count();
        }

        let err = to_hook_save_request(&form).expect_err("invalid timeout");
        assert_eq!(err, t!("form.hooks.validation.timeout_invalid"));
    }

    #[test]
    fn hook_add_form_parses_request_with_optional_fields() {
        let mut form = new_hook_add_form(true);
        form.selected_field = HOOK_ADD_FIELD_FAIL_CLOSED;
        move_right(&mut form);

        let request = to_hook_save_request(&form).expect("parse hook request");
        assert_eq!(request.scope, "workspace");
        assert_eq!(request.event, "preToolUse");
        assert_eq!(request.command, "hooks/log-hook.sh");
        assert_eq!(request.timeout, Some(30));
        assert_eq!(request.fail_closed, Some(true));
        assert!(request.matcher.is_none());
    }

    #[test]
    fn hook_add_form_without_workspace_scope_forces_user() {
        let form = new_hook_add_form(false);
        let request = to_hook_save_request(&form).expect("parse hook request");
        assert_eq!(request.scope, "user");
    }

    #[test]
    fn hook_add_enter_on_fail_closed_checkbox_toggles_instead_of_submit() {
        let mut form = new_hook_add_form(true);
        form.selected_field = HOOK_ADD_FIELD_FAIL_CLOSED;

        assert!(hook_add_form_enter_toggles_checkbox(&form));
        activate(&mut form);

        match &form.fields[HOOK_ADD_FIELD_FAIL_CLOSED].editor {
            BottomFormFieldEditorView::Checkbox { checked, .. } => assert!(*checked),
            _ => panic!("expected fail closed checkbox"),
        }
    }
}
