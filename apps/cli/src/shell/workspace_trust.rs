use rust_i18n::t;

use crate::{
    host_protocol::{
        WorkspaceCapabilityTrustDecision, WorkspaceCapabilityTrustHookEntry,
        WorkspaceCapabilityTrustMcpEntry, WorkspaceCapabilityTrustRequest,
    },
    view::{BottomFormFieldEditorView, BottomFormFieldView, BottomFormKind, BottomFormView},
};

pub(crate) const OPTION_COUNT: usize = 3;

pub(crate) fn new_form(
    request_id: impl Into<String>,
    request: &WorkspaceCapabilityTrustRequest,
) -> BottomFormView {
    let has_hooks = !request.hooks.is_empty();
    let mcp_items = request
        .mcp
        .as_ref()
        .map(|section| section.items.as_slice())
        .unwrap_or(&[]);
    let has_mcp = !mcp_items.is_empty();
    let hooks_changed = has_hooks && request.hash_changed;
    let mcp_changed = request
        .mcp
        .as_ref()
        .is_some_and(|section| !section.items.is_empty() && section.hash_changed);
    let any_changed = hooks_changed || mcp_changed;

    let risk_text = match (has_hooks, has_mcp) {
        (true, true) => t!("form.workspace_trust.risk_multiple").into_owned(),
        (false, true) => t!("form.workspace_trust.risk_mcp").into_owned(),
        _ => t!("form.workspace_trust.risk").into_owned(),
    };

    let mut fields = vec![BottomFormFieldView {
        label: String::new(),
        help: String::new(),
        editor: BottomFormFieldEditorView::Section { text: risk_text },
    }];

    if any_changed {
        let changed_text = match (hooks_changed, mcp_changed) {
            (true, true) => t!("form.workspace_trust.multiple_changed").into_owned(),
            (false, true) => t!("form.workspace_trust.mcp_changed").into_owned(),
            _ => t!("form.workspace_trust.hooks_changed").into_owned(),
        };
        fields.push(BottomFormFieldView {
            label: String::new(),
            help: String::new(),
            editor: BottomFormFieldEditorView::Section { text: changed_text },
        });
    }

    if has_hooks || !has_mcp {
        fields.push(BottomFormFieldView {
            label: String::new(),
            help: String::new(),
            editor: BottomFormFieldEditorView::Section {
                text: t!("form.workspace_trust.hooks_heading").into_owned(),
            },
        });

        for hook in &request.hooks {
            fields.push(BottomFormFieldView {
                label: hook.event.clone(),
                help: String::new(),
                editor: BottomFormFieldEditorView::Section {
                    text: format_hook_line(hook),
                },
            });
        }
    }

    if has_mcp {
        fields.push(BottomFormFieldView {
            label: String::new(),
            help: String::new(),
            editor: BottomFormFieldEditorView::Section {
                text: t!("form.workspace_trust.mcp_heading").into_owned(),
            },
        });

        for server in mcp_items {
            fields.push(BottomFormFieldView {
                label: server.name.clone(),
                help: String::new(),
                editor: BottomFormFieldEditorView::Section {
                    text: format_mcp_line(server),
                },
            });
        }
    }

    BottomFormView {
        kind: BottomFormKind::WorkspaceCapabilityTrust {
            request_id: request_id.into(),
            hash_changed: any_changed,
            selected_row: 0,
        },
        title: t!("form.workspace_trust.title").into_owned(),
        fields,
        selected_field: 0,
        scroll_offset: 0,
        footer_hint: t!("form.workspace_trust.footer_hint").into_owned(),
        error_message: None,
    }
}

pub(crate) fn select_next_row(form: &mut BottomFormView) {
    let Some(selected_row) = selected_row_mut(form) else {
        return;
    };
    *selected_row = (*selected_row + 1) % OPTION_COUNT;
}

pub(crate) fn select_prev_row(form: &mut BottomFormView) {
    let Some(selected_row) = selected_row_mut(form) else {
        return;
    };
    *selected_row = if *selected_row == 0 {
        OPTION_COUNT - 1
    } else {
        *selected_row - 1
    };
}

pub(crate) fn selected_row(form: &BottomFormView) -> usize {
    match &form.kind {
        BottomFormKind::WorkspaceCapabilityTrust { selected_row, .. } => {
            (*selected_row).min(OPTION_COUNT - 1)
        }
        _ => 0,
    }
}

pub(crate) fn decision_for_selected_row(form: &BottomFormView) -> WorkspaceCapabilityTrustDecision {
    match selected_row(form) {
        0 => WorkspaceCapabilityTrustDecision::AllowOnce,
        2 => WorkspaceCapabilityTrustDecision::AlwaysTrust,
        _ => WorkspaceCapabilityTrustDecision::Deny,
    }
}

pub(crate) fn option_label(index: usize) -> String {
    match index {
        0 => t!("form.workspace_trust.allow_once").into_owned(),
        1 => t!("form.workspace_trust.deny").into_owned(),
        _ => t!("form.workspace_trust.always_trust").into_owned(),
    }
}

fn selected_row_mut(form: &mut BottomFormView) -> Option<&mut usize> {
    match &mut form.kind {
        BottomFormKind::WorkspaceCapabilityTrust { selected_row, .. } => Some(selected_row),
        _ => None,
    }
}

fn format_hook_line(hook: &WorkspaceCapabilityTrustHookEntry) -> String {
    if hook.resolved_path.trim().is_empty() || hook.resolved_path == hook.command {
        hook.command.clone()
    } else {
        format!("{}  ({})", hook.command, hook.resolved_path)
    }
}

fn format_mcp_line(server: &WorkspaceCapabilityTrustMcpEntry) -> String {
    if server.detail.trim().is_empty() {
        server.transport.clone()
    } else {
        format!("[{}] {}", server.transport, server.detail)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::host_protocol::WorkspaceCapabilityTrustMcpSection;

    #[test]
    fn renders_mcp_only_and_combined_hooks_mcp_trust_forms() {
        rust_i18n::set_locale("en-US");
        let mcp_only = WorkspaceCapabilityTrustRequest {
            workspace_root: "/repo".to_string(),
            content_hash: String::new(),
            hash_changed: false,
            hooks: Vec::new(),
            mcp: Some(WorkspaceCapabilityTrustMcpSection {
                content_hash: "mcp-hash".to_string(),
                hash_changed: true,
                items: vec![WorkspaceCapabilityTrustMcpEntry {
                    name: "local-tools".to_string(),
                    transport: "stdio".to_string(),
                    detail: "node server.js".to_string(),
                    source_path: "/repo/.spirit/mcp.json".to_string(),
                }],
            }),
        };
        let form = new_form("req-mcp", &mcp_only);
        assert!(form.fields.iter().any(|field| field.label == "local-tools"));
        assert!(!form.fields.iter().any(|field| {
            matches!(&field.editor, BottomFormFieldEditorView::Section { text } if text == "Hooks that will run")
        }));

        let combined = WorkspaceCapabilityTrustRequest {
            workspace_root: "/repo".to_string(),
            content_hash: "hook-hash".to_string(),
            hash_changed: false,
            hooks: vec![WorkspaceCapabilityTrustHookEntry {
                event: "sessionStart".to_string(),
                command: "./hook.sh".to_string(),
                resolved_path: "/repo/.spirit/hook.sh".to_string(),
            }],
            mcp: mcp_only.mcp.clone(),
        };
        let combined_form = new_form("req-both", &combined);
        assert!(
            combined_form
                .fields
                .iter()
                .any(|field| field.label == "sessionStart")
        );
        assert!(
            combined_form
                .fields
                .iter()
                .any(|field| field.label == "local-tools")
        );
    }
}
