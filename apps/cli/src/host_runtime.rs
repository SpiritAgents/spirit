use rust_i18n::t;
use serde_json::{Map, Value, json};

use crate::{
    ask_questions::AskQuestionsRequest,
    host_protocol::{BridgeToolApprovalPrompt, BridgeToolApprovalRequest},
    view::{ThreadMessage, ToolUiBlock, ToolUiPhase},
};

#[derive(Clone, Debug)]
pub(crate) struct ToolUiRequest {
    pub(crate) name: String,
    pub(crate) arguments: Value,
}

impl ToolUiRequest {
    pub(crate) fn new(name: impl Into<String>, arguments: Value) -> Self {
        Self {
            name: name.into(),
            arguments,
        }
    }
}

pub enum RuntimeEvent {
    PushMessage(ThreadMessage),
    UpsertToolMessage {
        message: ThreadMessage,
        insert: bool,
    },
    SetFinishTaskNotice(String),
    OpenAskQuestions {
        request_id: Option<String>,
        tool_call_id: String,
        tool_name: String,
        questions: AskQuestionsRequest,
    },
    BeginAssistantResponse,
    UpdatePendingAssistantThinking(String),
    AssistantThinkingSegmentFinalized(String),
    UpdatePendingAssistantCompaction(String),
    AssistantChunk(String),
    ReplacePendingAssistant(String),
    AssistantResponseCompleted,
    RemovePendingAssistant,
}

const FINISH_TASK_DEFAULT_OUTPUT: &str = "Task marked complete.";

pub(crate) fn finish_task_notice_from_execution(request: &Value, output: &str) -> String {
    let summary = request
        .as_object()
        .filter(|obj| obj.get("name").and_then(Value::as_str) == Some("finish_task"))
        .and_then(|obj| obj.get("summary").and_then(Value::as_str))
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .or_else(|| {
            let trimmed = output.trim();
            (!trimmed.is_empty() && trimmed != FINISH_TASK_DEFAULT_OUTPUT).then_some(trimmed)
        });
    match summary {
        Some(summary) => format!("Task completed: {summary}."),
        None => "Task completed.".to_string(),
    }
}

/// The notice follows the turn's tool cards, matching the persisted `after-tools` section, so it
/// never attaches to an assistant row that sits above the execute group.
pub(crate) fn apply_finish_task_notice(
    messages: &mut Vec<ThreadMessage>,
    assistant_aux_by_message: &mut std::collections::HashMap<usize, crate::view::AssistantAuxData>,
    notice: String,
) {
    let trimmed = notice.trim();
    if trimmed.is_empty() {
        return;
    }
    let target_index = messages
        .last()
        .filter(|msg| msg.role == crate::view::MessageRole::Agent && msg.tool_block.is_none())
        .map(|_| messages.len() - 1)
        .unwrap_or_else(|| {
            messages.push(ThreadMessage::new(
                crate::view::MessageRole::Agent,
                String::new(),
            ));
            messages.len() - 1
        });
    assistant_aux_by_message
        .entry(target_index)
        .or_default()
        .finish_task_notice = Some(trimmed.to_string());
}

/// Drops the removed message's aux and shifts later entries so they stay on their messages.
pub(crate) fn remove_aux_for_removed_message(
    assistant_aux_by_message: &mut std::collections::HashMap<usize, crate::view::AssistantAuxData>,
    removed_index: usize,
) {
    *assistant_aux_by_message = std::mem::take(assistant_aux_by_message)
        .into_iter()
        .filter(|(index, _)| *index != removed_index)
        .map(|(index, aux)| {
            let index = if index > removed_index {
                index - 1
            } else {
                index
            };
            (index, aux)
        })
        .collect();
}

pub(crate) fn extract_provider_tool_host_ui(
    host_ui: Option<&Value>,
) -> (Option<String>, Option<bool>) {
    let Some(provider_tool) = host_ui
        .and_then(|ui| ui.get("providerTool"))
        .and_then(Value::as_object)
    else {
        return (None, None);
    };
    let label = provider_tool
        .get("label")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string);
    let suppress_expand = provider_tool.get("suppressExpand").and_then(Value::as_bool);
    (label, suppress_expand)
}

pub(crate) fn upsert_tool_message(
    messages: &mut Vec<ThreadMessage>,
    mut message: ThreadMessage,
    insert: bool,
) {
    let id = message
        .tool_block
        .as_ref()
        .and_then(|tool| tool.tool_call_id.as_deref())
        .filter(|id| !id.is_empty())
        .map(str::to_string);
    if let Some(target_id) = id.as_deref()
        && let Some(existing) = messages.iter_mut().rev().find(|entry| {
            entry
                .tool_block
                .as_ref()
                .and_then(|tool| tool.tool_call_id.as_deref())
                == Some(target_id)
        })
    {
        if let (Some(prev), Some(next)) =
            (existing.tool_block.as_ref(), message.tool_block.as_mut())
        {
            if next.parent_tool_call_id.is_none() {
                next.parent_tool_call_id = prev.parent_tool_call_id.clone();
            }
            if next.provider_tool_label.is_none() {
                next.provider_tool_label = prev.provider_tool_label.clone();
            }
            if next.suppress_expand.is_none() {
                next.suppress_expand = prev.suppress_expand;
            }
        }
        *existing = message;
        return;
    }
    if insert {
        // Append only: message indices key pending-assistant and aux state, so execute inner
        // cards are grouped under their parent at render time instead.
        messages.push(message);
    }
}

fn tool_request_args_excerpt(request: &ToolUiRequest) -> String {
    let value = match request.name.as_str() {
        "create_file" => json!({
            "path": string_arg(request, "path"),
            "content_chars": string_arg(request, "content").map(|value| value.chars().count()),
        }),
        "edit_file" => json!({
            "path": string_arg(request, "path"),
            "old_text_chars": string_arg(request, "old_text").map(|value| value.chars().count()),
            "new_text_chars": string_arg(request, "new_text").map(|value| value.chars().count()),
        }),
        "apply_patch" => json!({
            "operation": {
                "type": apply_patch_operation_type(request),
                "path": apply_patch_path(request),
                "diff_chars": apply_patch_diff_chars(request),
            }
        }),
        "ask_questions" => json!({
            "title": string_arg(request, "title"),
            "questionCount": question_count(request),
        }),
        _ => request.arguments.clone(),
    };
    serde_json::to_string_pretty(&value).unwrap_or_else(|_| "{}".to_string())
}

fn args_object(request: &ToolUiRequest) -> Option<&Map<String, Value>> {
    request.arguments.as_object()
}

fn string_arg<'a>(request: &'a ToolUiRequest, key: &str) -> Option<&'a str> {
    args_object(request)?
        .get(key)
        .and_then(Value::as_str)
        .filter(|value| !value.trim().is_empty())
}

struct McpToolCallDisplay<'a> {
    display_name: &'a str,
    server: &'a str,
    tool: &'a str,
}

/// MCP requests are named `server/tool` and carry `kind: "mcpTool"`; the host tool name is
/// `tool_call`, so neither name identifies them.
fn mcp_tool_call_display(request: &ToolUiRequest) -> Option<McpToolCallDisplay<'_>> {
    if args_object(request)?.get("kind").and_then(Value::as_str) != Some("mcpTool") {
        return None;
    }
    let server = string_arg(request, "server")?;
    Some(McpToolCallDisplay {
        display_name: string_arg(request, "displayName").unwrap_or(server),
        server,
        tool: string_arg(request, "toolName")?,
    })
}

fn u64_arg(request: &ToolUiRequest, key: &str) -> Option<u64> {
    args_object(request)?.get(key).and_then(Value::as_u64)
}

fn read_file_range_display(request: &ToolUiRequest) -> (u64, String) {
    let offset = u64_arg(request, "offset").unwrap_or(1);
    let end = u64_arg(request, "limit")
        .map(|limit| (offset + limit - 1).to_string())
        .unwrap_or_else(|| "default".to_string());
    (offset, end)
}

fn question_count(request: &ToolUiRequest) -> usize {
    if let Some(count) = u64_arg(request, "questionCount") {
        return count as usize;
    }

    args_object(request)
        .and_then(|object| object.get("questions"))
        .and_then(Value::as_array)
        .map(|questions| questions.len())
        .unwrap_or(0)
}

fn apply_patch_operation_object(request: &ToolUiRequest) -> Option<&Map<String, Value>> {
    args_object(request)?
        .get("operation")
        .and_then(Value::as_object)
}

fn apply_patch_path(request: &ToolUiRequest) -> Option<&str> {
    apply_patch_operation_object(request)?
        .get("path")
        .and_then(Value::as_str)
        .filter(|value| !value.trim().is_empty())
}

fn apply_patch_operation_type(request: &ToolUiRequest) -> Option<&str> {
    apply_patch_operation_object(request)?
        .get("type")
        .and_then(Value::as_str)
        .filter(|value| !value.trim().is_empty())
}

fn apply_patch_diff_chars(request: &ToolUiRequest) -> Option<usize> {
    apply_patch_operation_object(request)?
        .get("diff")
        .and_then(Value::as_str)
        .map(|value| value.chars().count())
        .filter(|count| *count > 0)
}

/// Display text for a pending approval, built TUI-side from the structured bridge payload.
/// Returns `(headline_override, body)`: the shell reason lifts into the block headline.
pub(crate) fn approval_prompt_text(
    prompt: &BridgeToolApprovalPrompt,
    tool_name: &str,
) -> (Option<String>, String) {
    match prompt {
        BridgeToolApprovalPrompt::Hook { message } => {
            let body = message
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .map(ToString::to_string)
                .unwrap_or_else(|| {
                    t!("tui.tool.approval.hook_fallback", tool = tool_name).into_owned()
                });
            (None, body)
        }
        BridgeToolApprovalPrompt::Tool { request } => approval_request_text(request),
    }
}

fn approval_request_text(request: &BridgeToolApprovalRequest) -> (Option<String>, String) {
    match request {
        BridgeToolApprovalRequest::Shell {
            command,
            reason,
            terminal,
        } => {
            let reason = reason
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .map(ToString::to_string);
            let body = [
                t!("tui.tool.approval.high_risk.shell").into_owned(),
                t!("tui.tool.approval.field.terminal", name = terminal).into_owned(),
                t!("tui.tool.approval.field.command", command = command).into_owned(),
            ]
            .join("\n");
            (reason, body)
        }
        BridgeToolApprovalRequest::WebFetch { url } => {
            let body = [
                t!("tui.tool.approval.high_risk.fetch_web_page").into_owned(),
                t!("tui.tool.approval.field.url", url = url).into_owned(),
                String::new(),
                t!("tui.tool.approval.web_fetch_warning").into_owned(),
            ]
            .join("\n");
            (None, body)
        }
        BridgeToolApprovalRequest::ReadPath { operation, path } => {
            let headline = if operation == "ls" {
                t!("tui.tool.approval.high_risk.list_directory_outside_workspace").into_owned()
            } else {
                t!("tui.tool.approval.high_risk.read_file_outside_workspace").into_owned()
            };
            let body = [
                headline,
                t!("tui.tool.approval.field.path", path = path).into_owned(),
            ]
            .join("\n");
            (None, body)
        }
        BridgeToolApprovalRequest::CreateFile {
            path,
            content_chars,
        } => {
            let body = [
                t!("tui.tool.approval.high_risk.create_file").into_owned(),
                t!("tui.tool.approval.field.path", path = path).into_owned(),
                t!(
                    "tui.tool.approval.field.content_length",
                    chars = content_chars
                )
                .into_owned(),
            ]
            .join("\n");
            (None, body)
        }
        BridgeToolApprovalRequest::CreatePlan {
            plan_name,
            content_chars,
        } => {
            let body = [
                t!("tui.tool.approval.high_risk.create_plan").into_owned(),
                t!("tui.tool.approval.field.name", name = plan_name).into_owned(),
                t!(
                    "tui.tool.approval.field.content_length",
                    chars = content_chars
                )
                .into_owned(),
            ]
            .join("\n");
            (None, body)
        }
        BridgeToolApprovalRequest::EditFile {
            path,
            old_chars,
            new_chars,
        } => {
            let body = [
                t!("tui.tool.approval.high_risk.edit_file_exact_replacement").into_owned(),
                t!("tui.tool.approval.field.path", path = path).into_owned(),
                t!("tui.tool.approval.field.old_text_length", chars = old_chars).into_owned(),
                t!("tui.tool.approval.field.new_text_length", chars = new_chars).into_owned(),
            ]
            .join("\n");
            (None, body)
        }
        BridgeToolApprovalRequest::DeleteFile { path } => {
            let body = [
                t!("tui.tool.approval.high_risk.delete_file").into_owned(),
                t!("tui.tool.approval.field.path", path = path).into_owned(),
            ]
            .join("\n");
            (None, body)
        }
        BridgeToolApprovalRequest::ApplyPatch {
            operation,
            path,
            diff_lines,
        } => {
            let mut lines = vec![
                t!(
                    "tui.tool.approval.high_risk.apply_patch",
                    operation = operation
                )
                .into_owned(),
                t!("tui.tool.approval.field.path", path = path).into_owned(),
            ];
            if let Some(diff_lines) = diff_lines {
                lines.push(
                    t!("tui.tool.approval.field.diff_lines", lines = diff_lines).into_owned(),
                );
            }
            (None, lines.join("\n"))
        }
        BridgeToolApprovalRequest::CreateAutomation {
            title,
            trigger,
            approval_level,
            overview_chars,
        } => {
            let body = [
                t!("tui.tool.approval.high_risk.create_automation").into_owned(),
                t!("tui.tool.approval.field.title", title = title).into_owned(),
                t!(
                    "tui.tool.approval.field.schedule",
                    schedule = automation_trigger_label(trigger)
                )
                .into_owned(),
                t!(
                    "tui.tool.approval.field.run_approval",
                    level = automation_approval_level_label(approval_level)
                )
                .into_owned(),
                t!(
                    "tui.tool.approval.field.overview_length",
                    characters = overview_chars
                )
                .into_owned(),
            ]
            .join("\n");
            (None, body)
        }
        BridgeToolApprovalRequest::McpAccess { subject, .. } => (
            None,
            t!(
                "tui.tool.approval.use_resource",
                product_name = crate::product::NAME,
                subject = subject
            )
            .into_owned(),
        ),
        BridgeToolApprovalRequest::LazyToolCall {
            provider,
            server,
            tool,
            arguments,
            server_title,
            tool_title,
        } => {
            let args_text = arguments
                .as_ref()
                .map(|value| serde_json::to_string_pretty(value).unwrap_or_default())
                .filter(|text| !text.is_empty())
                .unwrap_or_else(|| t!("tui.tool.approval.field.no_arguments").into_owned());
            let headline = match provider.as_str() {
                "mcp" => t!("tui.tool.approval.high_risk.lazy_mcp_tool_call").into_owned(),
                other => [
                    t!("tui.tool.approval.high_risk.lazy_tool_call").into_owned(),
                    t!("tui.tool.approval.field.provider", provider = other).into_owned(),
                ]
                .join("\n"),
            };
            // MCP names prefer the spec display titles the daemon attaches; other providers and
            // servers that advertise none keep the raw ids.
            let is_mcp = provider == "mcp";
            let server = mcp_display_name(server, server_title.as_deref(), is_mcp);
            let tool = mcp_display_name(tool, tool_title.as_deref(), is_mcp);
            let body = [
                headline,
                t!("tui.tool.approval.field.server", server = server).into_owned(),
                t!("tui.tool.approval.field.tool", tool = tool).into_owned(),
                t!("tui.tool.approval.field.arguments", arguments = args_text).into_owned(),
            ]
            .join("\n");
            (None, body)
        }
    }
}

fn mcp_display_name<'a>(id: &'a str, title: Option<&'a str>, is_mcp: bool) -> &'a str {
    title
        .map(str::trim)
        .filter(|title| is_mcp && !title.is_empty())
        .unwrap_or(id)
}

fn automation_approval_level_label(approval_level: &str) -> String {
    match approval_level {
        "auto-approval" => t!("tui.tool.approval.level.auto").into_owned(),
        "bypass-approval" => t!("tui.tool.approval.level.bypass").into_owned(),
        _ => t!("tui.tool.approval.level.default").into_owned(),
    }
}

fn automation_trigger_label(trigger: &Value) -> String {
    let kind = trigger.get("kind").and_then(Value::as_str).unwrap_or("");
    if kind.starts_with("extension:")
        && let Some(label) = trigger.get("label").and_then(Value::as_str)
    {
        return label.to_owned();
    }
    if kind == "time" {
        let schedule = trigger.get("schedule").cloned().unwrap_or(Value::Null);
        let schedule_kind = schedule.get("kind").and_then(Value::as_str).unwrap_or("");
        if schedule_kind == "hourly" {
            return t!("tui.tool.approval.schedule.hourly").into_owned();
        }
        let hour = schedule.get("hour").and_then(Value::as_u64).unwrap_or(0);
        let minute = schedule.get("minute").and_then(Value::as_u64).unwrap_or(0);
        let time = format!("{hour:02}:{minute:02}");
        if schedule_kind == "daily" {
            return t!("tui.tool.approval.schedule.daily", time = time).into_owned();
        }
        if schedule_kind == "weekly" {
            let weekday_index = schedule.get("weekday").and_then(Value::as_u64).unwrap_or(0);
            let weekday =
                t!(format!("tui.tool.approval.schedule.weekday{weekday_index}")).into_owned();
            return t!(
                "tui.tool.approval.schedule.weekly",
                weekday = weekday,
                time = time
            )
            .into_owned();
        }
    }
    trigger.to_string()
}

fn truncate_for_preview(text: &str, max_chars: usize) -> String {
    let chars = text.chars().collect::<Vec<_>>();
    if chars.len() <= max_chars {
        return text.to_string();
    }

    let mut out = chars.into_iter().take(max_chars).collect::<String>();
    out.push_str(t!("tui.tool.preview_truncated").as_ref());
    out
}

fn truncate_output_for_tool_ui(text: &str, max_chars: usize) -> String {
    truncate_for_preview(text, max_chars)
}

fn spirit_ui_suppresses_expand(arguments: &Value) -> bool {
    arguments
        .get("_spiritUi")
        .and_then(|ui| ui.get("suppressExpand"))
        .and_then(Value::as_bool)
        .unwrap_or(false)
}

fn spirit_ui_input_excerpt(arguments: &Value) -> Option<String> {
    arguments
        .get("_spiritUi")
        .and_then(|ui| ui.get("inputExcerpt"))
        .and_then(Value::as_str)
        .map(str::to_string)
}

fn spirit_ui_label(arguments: &Value) -> Option<String> {
    arguments
        .get("_spiritUi")
        .and_then(|ui| ui.get("label"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
}

fn flatten_execute_code_preview(request: &ToolUiRequest) -> Option<String> {
    string_arg(request, "code")
        .map(|value| {
            value
                .lines()
                .map(str::trim)
                .filter(|line| !line.is_empty())
                .collect::<Vec<_>>()
                .join(" ")
        })
        .filter(|value| !value.is_empty())
}

pub(crate) fn build_tool_preview_block(
    tool_name: &str,
    tool_call_id: &str,
    request: &ToolUiRequest,
) -> ToolUiBlock {
    build_tool_in_progress_block(tool_name, tool_call_id, None, request, ToolUiPhase::Preview)
}

pub(crate) fn build_tool_running_block(
    tool_name: &str,
    tool_call_id: &str,
    parent_tool_call_id: Option<String>,
    request: &ToolUiRequest,
) -> ToolUiBlock {
    build_tool_in_progress_block(
        tool_name,
        tool_call_id,
        parent_tool_call_id,
        request,
        ToolUiPhase::Running,
    )
}

fn build_tool_in_progress_block(
    tool_name: &str,
    tool_call_id: &str,
    parent_tool_call_id: Option<String>,
    request: &ToolUiRequest,
    phase: ToolUiPhase,
) -> ToolUiBlock {
    let (headline, detail_lines) = preview_summary_for_tool(tool_name, request);
    let suppress_expand = spirit_ui_suppresses_expand(&request.arguments);
    let provider_tool_label = spirit_ui_label(&request.arguments);
    let args_excerpt = if suppress_expand {
        spirit_ui_input_excerpt(&request.arguments)
    } else {
        Some(tool_request_args_excerpt(request))
    };
    ToolUiBlock {
        tool_call_id: Some(tool_call_id.to_string()),
        parent_tool_call_id,
        tool_name: tool_name.to_string(),
        provider_tool_label,
        phase,
        headline,
        detail_lines,
        image_paths: Vec::new(),
        video_paths: Vec::new(),
        args_excerpt,
        output_excerpt: None,
        metadata: Default::default(),
        suppress_expand: suppress_expand.then_some(true),
    }
}

fn preview_summary_for_tool(tool_name: &str, request: &ToolUiRequest) -> (String, Vec<String>) {
    if let Some(mcp) = mcp_tool_call_display(request) {
        return (
            t!(
                "tui.tool.preview.call_generic",
                tool = format!("MCP {} / {}", mcp.display_name, mcp.tool)
            )
            .into_owned(),
            Vec::new(),
        );
    }
    match tool_name {
        "read_file" => {
            let path = string_arg(request, "path")
                .or_else(|| string_arg(request, "filePath"))
                .map(str::to_string)
                .unwrap_or_else(|| t!("tui.tool.fallback_file").into_owned());
            (t!("tui.tool.preview.read").into_owned(), vec![path])
        }
        "ls" => (
            t!("tui.tool.preview.ls").into_owned(),
            vec![string_arg(request, "path").unwrap_or(".").to_string()],
        ),
        "glob" => (
            t!("tui.tool.preview.glob").into_owned(),
            vec![string_arg(request, "pattern").unwrap_or("**/*").to_string()],
        ),
        "shell" => (
            t!("tui.tool.preview.shell").into_owned(),
            string_arg(request, "command")
                .map(|value| vec![value.to_string()])
                .unwrap_or_default(),
        ),
        "execute" => (
            t!("tui.tool.preview.execute").into_owned(),
            flatten_execute_code_preview(request).into_iter().collect(),
        ),
        "edit_file" => {
            let path = string_arg(request, "path")
                .map(str::to_string)
                .unwrap_or_else(|| t!("tui.tool.fallback_file").into_owned());
            let mut lines = vec![path];
            if let Some(old) = string_arg(request, "old_text") {
                lines.push(
                    t!(
                        "tui.tool.preview.old_text_chars",
                        count = old.chars().count()
                    )
                    .into_owned(),
                );
            }
            if let Some(new) = string_arg(request, "new_text") {
                lines.push(
                    t!(
                        "tui.tool.preview.new_text_chars",
                        count = new.chars().count()
                    )
                    .into_owned(),
                );
            }
            (t!("tui.tool.preview.edit").into_owned(), lines)
        }
        "create_file" => {
            let path = string_arg(request, "path")
                .map(str::to_string)
                .unwrap_or_else(|| t!("tui.tool.fallback_file").into_owned());
            let mut lines = vec![path];
            if let Some(content) = string_arg(request, "content") {
                lines.push(
                    t!(
                        "tui.tool.preview.content_chars",
                        count = content.chars().count()
                    )
                    .into_owned(),
                );
            }
            (t!("tui.tool.preview.create").into_owned(), lines)
        }
        "apply_patch" => {
            let path = apply_patch_path(request)
                .map(str::to_string)
                .unwrap_or_else(|| t!("tui.tool.fallback_file").into_owned());
            let mut lines = vec![path];
            if let Some(chars) = apply_patch_diff_chars(request) {
                lines.push(t!("tui.tool.preview.diff_chars", count = chars).into_owned());
            }
            let headline = match apply_patch_operation_type(request) {
                Some("create_file") => t!("tui.tool.preview.create").into_owned(),
                Some("update_file") => t!("tui.tool.preview.edit").into_owned(),
                Some("delete_file") => t!("tui.tool.preview.delete").into_owned(),
                _ => t!("tui.tool.preview.patch").into_owned(),
            };
            (headline, lines)
        }
        "web_search" => {
            if let Some(query) = spirit_ui_input_excerpt(&request.arguments)
                .or_else(|| string_arg(request, "query").map(str::to_string))
            {
                return (t!("tui.tool.preview.web_search").into_owned(), vec![query]);
            }
            (t!("tui.tool.preview.web_search").into_owned(), Vec::new())
        }
        _ => (
            t!("tui.tool.preview.call_generic", tool = tool_name).into_owned(),
            Vec::new(),
        ),
    }
}

pub(crate) fn tool_approval_block(
    tool_name: &str,
    tool_call_id: Option<&str>,
    prompt: &BridgeToolApprovalPrompt,
    supports_remember: bool,
    auto_review_block_reason: Option<&str>,
) -> ToolUiBlock {
    let (shell_reason, body) = approval_prompt_text(prompt, tool_name);
    let mut detail_lines = body
        .lines()
        .map(|line| line.to_string())
        .collect::<Vec<_>>();
    if let Some(reason) = auto_review_block_reason
        .map(str::trim)
        .filter(|r| !r.is_empty())
    {
        detail_lines.push(t!("tui.tool.approval.block_reason", reason = reason).into_owned());
    }
    detail_lines.push(if supports_remember {
        t!("tui.tool.approval.shortcuts_remember").into_owned()
    } else {
        t!("tui.tool.approval.shortcuts").into_owned()
    });
    ToolUiBlock {
        tool_call_id: tool_call_id.map(String::from),
        parent_tool_call_id: None,
        tool_name: tool_name.to_string(),
        provider_tool_label: None,
        phase: ToolUiPhase::PendingApproval,
        headline: shell_reason.unwrap_or_else(|| t!("tui.tool.approval.headline").into_owned()),
        detail_lines,
        image_paths: Vec::new(),
        video_paths: Vec::new(),
        args_excerpt: None,
        output_excerpt: None,
        metadata: Default::default(),
        suppress_expand: None,
    }
}

pub(crate) fn tool_failed_block(
    tool_name: &str,
    tool_call_id: Option<&str>,
    summary: &str,
    err: &str,
) -> ToolUiBlock {
    ToolUiBlock {
        tool_call_id: tool_call_id.map(String::from),
        parent_tool_call_id: None,
        tool_name: tool_name.to_string(),
        provider_tool_label: None,
        phase: ToolUiPhase::Failed,
        headline: summary.to_string(),
        detail_lines: Vec::new(),
        image_paths: Vec::new(),
        video_paths: Vec::new(),
        args_excerpt: None,
        output_excerpt: Some(truncate_output_for_tool_ui(err, 2000)),
        metadata: Default::default(),
        suppress_expand: None,
    }
}

pub(crate) fn build_tool_result_block(
    request: &ToolUiRequest,
    tool_name: &str,
    tool_call_id: Option<&str>,
    output: &str,
) -> ToolUiBlock {
    let args_excerpt = tool_request_args_excerpt(request);
    let make_block = |headline: String,
                      detail_lines: Vec<String>,
                      image_paths: Vec<String>,
                      video_paths: Vec<String>,
                      output_excerpt: Option<String>| ToolUiBlock {
        tool_call_id: tool_call_id.map(String::from),
        parent_tool_call_id: None,
        tool_name: tool_name.to_string(),
        provider_tool_label: None,
        phase: ToolUiPhase::Succeeded,
        headline,
        detail_lines,
        image_paths,
        video_paths,
        args_excerpt: Some(args_excerpt.clone()),
        output_excerpt,
        metadata: Default::default(),
        suppress_expand: None,
    };
    let output_excerpt = || Some(truncate_output_for_tool_ui(output, 3600));
    if let Some(mcp) = mcp_tool_call_display(request) {
        return make_block(
            t!("tui.tool.result.mcp_done").into_owned(),
            vec![
                format!("Server: {} ({})", mcp.display_name, mcp.server),
                format!("Tool: {}", mcp.tool),
            ],
            Vec::new(),
            Vec::new(),
            output_excerpt(),
        );
    }
    match request.name.as_str() {
        "web_fetch" => make_block(
            t!("tui.tool.result.web_fetch_done").into_owned(),
            vec![format!(
                "URL: {}",
                string_arg(request, "url").unwrap_or("<unknown>")
            )],
            Vec::new(),
            Vec::new(),
            output_excerpt(),
        ),
        "ls" => make_block(
            t!("tui.tool.result.ls_done").into_owned(),
            vec![
                t!(
                    "tui.tool.detail.path",
                    path = string_arg(request, "path").unwrap_or("<unknown>")
                )
                .into_owned(),
            ],
            Vec::new(),
            Vec::new(),
            output_excerpt(),
        ),
        "glob" => make_block(
            t!("tui.tool.result.glob_done").into_owned(),
            vec![
                t!(
                    "tui.tool.detail.pattern",
                    pattern = string_arg(request, "pattern").unwrap_or("<unknown>")
                )
                .into_owned(),
            ],
            Vec::new(),
            Vec::new(),
            output_excerpt(),
        ),
        "read_file" => {
            let (offset, end) = read_file_range_display(request);
            make_block(
                t!("tui.tool.result.read_done").into_owned(),
                vec![
                    t!(
                        "tui.tool.detail.path",
                        path = string_arg(request, "path").unwrap_or("<unknown>")
                    )
                    .into_owned(),
                    t!("tui.tool.detail.line_range", start = offset, end = end).into_owned(),
                ],
                Vec::new(),
                Vec::new(),
                None,
            )
        }
        "grep" => make_block(
            t!("tui.tool.result.grep_done").into_owned(),
            vec![
                t!(
                    "tui.tool.detail.query",
                    query = string_arg(request, "query").unwrap_or("<unknown>")
                )
                .into_owned(),
            ],
            Vec::new(),
            Vec::new(),
            output_excerpt(),
        ),
        "subagent" => make_block(
            t!("tui.tool.result.subagent_done").into_owned(),
            vec![
                t!(
                    "tui.tool.detail.task",
                    task = string_arg(request, "prompt")
                        .or_else(|| string_arg(request, "task"))
                        .unwrap_or("<unknown>")
                )
                .into_owned(),
            ],
            Vec::new(),
            Vec::new(),
            output_excerpt(),
        ),
        "ask_questions" => make_block(
            t!("tui.tool.result.ask_done").into_owned(),
            vec![
                t!(
                    "tui.tool.detail.question_count",
                    count = question_count(request)
                )
                .into_owned(),
            ],
            Vec::new(),
            Vec::new(),
            output_excerpt(),
        ),
        "generate_image" => {
            let image_paths = generated_image_paths_from_output(output);
            let detail_lines = image_paths
                .iter()
                .map(|path| t!("tui.tool.detail.path", path = path).into_owned())
                .collect();
            make_block(
                t!("tui.tool.result.image_done").into_owned(),
                detail_lines,
                image_paths,
                Vec::new(),
                output_excerpt(),
            )
        }
        "generate_video" => {
            let video_paths = generated_video_paths_from_output(output);
            let detail_lines = video_paths
                .iter()
                .map(|path| t!("tui.tool.detail.path", path = path).into_owned())
                .collect();
            make_block(
                t!("tui.tool.result.video_done").into_owned(),
                detail_lines,
                Vec::new(),
                video_paths,
                output_excerpt(),
            )
        }
        "create_file" => make_block(
            t!("tui.tool.result.file_created").into_owned(),
            vec![
                t!(
                    "tui.tool.detail.path",
                    path = string_arg(request, "path").unwrap_or("<unknown>")
                )
                .into_owned(),
            ],
            Vec::new(),
            Vec::new(),
            None,
        ),
        "edit_file" => make_block(
            t!("tui.tool.result.file_edited").into_owned(),
            vec![
                t!(
                    "tui.tool.detail.path",
                    path = string_arg(request, "path").unwrap_or("<unknown>")
                )
                .into_owned(),
            ],
            Vec::new(),
            Vec::new(),
            None,
        ),
        "delete_file" => make_block(
            t!("tui.tool.result.file_deleted").into_owned(),
            vec![
                t!(
                    "tui.tool.detail.path",
                    path = string_arg(request, "path").unwrap_or("<unknown>")
                )
                .into_owned(),
            ],
            Vec::new(),
            Vec::new(),
            None,
        ),
        "apply_patch" => {
            let path = apply_patch_path(request).unwrap_or("<unknown>");
            let headline = match apply_patch_operation_type(request) {
                Some("create_file") => t!("tui.tool.result.file_created").into_owned(),
                Some("update_file") => t!("tui.tool.result.file_edited").into_owned(),
                Some("delete_file") => t!("tui.tool.result.file_deleted").into_owned(),
                _ => t!("tui.tool.result.patch_applied").into_owned(),
            };
            make_block(
                headline,
                vec![t!("tui.tool.detail.path", path = path).into_owned()],
                Vec::new(),
                Vec::new(),
                None,
            )
        }
        "shell" => make_block(
            t!("tui.tool.result.shell_done").into_owned(),
            vec![
                t!(
                    "tui.tool.detail.command",
                    command = string_arg(request, "command").unwrap_or("<unknown>")
                )
                .into_owned(),
            ],
            Vec::new(),
            Vec::new(),
            output_excerpt(),
        ),
        "execute" => make_block(
            t!("tui.tool.result.execute_done").into_owned(),
            flatten_execute_code_preview(request).into_iter().collect(),
            Vec::new(),
            Vec::new(),
            output_excerpt(),
        ),
        _ => make_block(
            t!("tui.tool.result.generic_done").into_owned(),
            Vec::new(),
            Vec::new(),
            Vec::new(),
            output_excerpt(),
        ),
    }
}

pub(crate) fn format_tool_ui_message(
    request: &ToolUiRequest,
    tool_name: &str,
    output: &str,
) -> String {
    if let Some(mcp) = mcp_tool_call_display(request) {
        return t!(
            "tui.tool.message.mcp_done",
            display = mcp.display_name,
            server = mcp.server,
            tool = mcp.tool,
            output = truncate_for_preview(output, 1200)
        )
        .into_owned();
    }
    match request.name.as_str() {
        "web_fetch" => t!(
            "tui.tool.message.web_fetch_done",
            url = string_arg(request, "url").unwrap_or("<unknown>")
        )
        .into_owned(),
        "ls" => t!(
            "tui.tool.message.ls_done",
            path = string_arg(request, "path").unwrap_or("<unknown>")
        )
        .into_owned(),
        "glob" => output.to_string(),
        "read_file" => {
            let (offset, end) = read_file_range_display(request);
            t!(
                "tui.tool.message.read_done",
                path = string_arg(request, "path").unwrap_or("<unknown>"),
                start = offset,
                end = end
            )
            .into_owned()
        }
        "grep" => output.to_string(),
        "subagent" => t!(
            "tui.tool.message.subagent_done",
            task = string_arg(request, "prompt")
                .or_else(|| string_arg(request, "task"))
                .unwrap_or("<unknown>"),
            output = truncate_for_preview(output, 1200)
        )
        .into_owned(),
        "ask_questions" => t!(
            "tui.tool.message.ask_done",
            tool = tool_name,
            output = truncate_for_preview(output, 1200)
        )
        .into_owned(),
        "generate_image" => t!(
            "tui.tool.message.image_done",
            output = truncate_for_preview(output, 1200)
        )
        .into_owned(),
        "generate_video" => t!(
            "tui.tool.message.video_done",
            output = truncate_for_preview(output, 1200)
        )
        .into_owned(),
        "create_file" => t!(
            "tui.tool.message.file_created",
            path = string_arg(request, "path").unwrap_or("<unknown>")
        )
        .into_owned(),
        "edit_file" => t!(
            "tui.tool.message.file_edited",
            path = string_arg(request, "path").unwrap_or("<unknown>")
        )
        .into_owned(),
        "delete_file" => t!(
            "tui.tool.message.file_deleted",
            path = string_arg(request, "path").unwrap_or("<unknown>")
        )
        .into_owned(),
        "apply_patch" => t!(
            "tui.tool.message.patch_applied",
            path = apply_patch_path(request).unwrap_or("<unknown>")
        )
        .into_owned(),
        "shell" => t!(
            "tui.tool.message.generic_done",
            tool = tool_name,
            output = truncate_for_preview(output, 1200)
        )
        .into_owned(),
        _ => t!(
            "tui.tool.message.generic_done",
            tool = tool_name,
            output = truncate_for_preview(output, 1200)
        )
        .into_owned(),
    }
}

fn generated_image_paths_from_output(output: &str) -> Vec<String> {
    generated_media_paths_from_output(output, &["path:", "image_ref:", "read_file_path:"])
}

fn generated_video_paths_from_output(output: &str) -> Vec<String> {
    generated_media_paths_from_output(output, &["path:", "video_ref:", "read_file_path:"])
}

fn generated_media_paths_from_output(output: &str, prefixes: &[&str]) -> Vec<String> {
    let mut paths = Vec::new();
    for line in output.lines() {
        let trimmed = line.trim();
        let Some((_, path)) = prefixes.iter().find_map(|prefix| {
            trimmed
                .strip_prefix(prefix)
                .map(|value| (*prefix, value.trim()))
        }) else {
            continue;
        };
        if path.is_empty() {
            continue;
        }
        if !paths.iter().any(|existing| existing == path) {
            paths.push(path.to_string());
        }
    }
    paths
}

#[cfg(test)]
mod tests {
    use super::{
        ToolUiPhase, ToolUiRequest, automation_trigger_label, build_tool_preview_block,
        build_tool_result_block, build_tool_running_block, format_tool_ui_message,
        tool_approval_block, tool_request_args_excerpt,
    };
    use crate::host_protocol::{BridgeToolApprovalPrompt, BridgeToolApprovalRequest};
    use rust_i18n::t;
    use serde_json::{Value, json};

    #[test]
    fn automation_trigger_uses_the_validated_provider_label() {
        assert_eq!(
            automation_trigger_label(&json!({
                "kind": "extension:personal/demo/activity",
                "config": {"repository": "demo"},
                "label": "Repository Activity"
            })),
            "Repository Activity"
        );
    }

    #[test]
    fn removing_a_message_shifts_later_aux_onto_the_same_messages() {
        let mut aux = std::collections::HashMap::new();
        for (index, notice) in [(0, "before"), (1, "removed"), (3, "after")] {
            aux.insert(
                index,
                crate::view::AssistantAuxData {
                    finish_task_notice: Some(notice.to_string()),
                    ..Default::default()
                },
            );
        }

        super::remove_aux_for_removed_message(&mut aux, 1);

        let notice = |index: usize| {
            aux.get(&index)
                .and_then(|a| a.finish_task_notice.as_deref())
        };
        assert_eq!(notice(0), Some("before"));
        assert_eq!(notice(2), Some("after"));
        assert_eq!(aux.len(), 2);
    }

    #[test]
    fn inner_mcp_tool_cards_show_server_and_tool() {
        let request = ToolUiRequest::new(
            "docs/search",
            json!({
                "kind": "mcpTool",
                "server": "docs",
                "displayName": "Docs",
                "toolName": "search",
                "arguments": { "query": "agents" },
            }),
        );

        let running = build_tool_running_block("tool_call", "exec-1#cm1", None, &request);
        assert!(
            running.headline.contains("MCP Docs / search"),
            "running headline should name the MCP tool, got: {}",
            running.headline
        );

        let finished = build_tool_result_block(&request, "tool_call", Some("exec-1#cm1"), "ok");
        assert_eq!(
            finished.detail_lines,
            vec![
                "Server: Docs (docs)".to_string(),
                "Tool: search".to_string()
            ]
        );
        assert!(format_tool_ui_message(&request, "tool_call", "ok").contains("Docs"));
    }

    #[test]
    fn shell_tool_args_excerpt_keeps_reason_field() {
        let excerpt = tool_request_args_excerpt(&ToolUiRequest::new(
            "shell",
            json!({ "command": "echo hello", "reason": "smoke test" }),
        ));
        let parsed: Value = serde_json::from_str(&excerpt).expect("args excerpt json");
        assert_eq!(
            parsed,
            json!({ "command": "echo hello", "reason": "smoke test" })
        );
    }

    #[test]
    fn tool_result_block_keeps_tool_call_id_for_shell() {
        let block = build_tool_result_block(
            &ToolUiRequest::new(
                "shell",
                json!({ "command": "echo hello", "reason": "smoke test" }),
            ),
            "shell",
            Some("call_00_demo"),
            "hello\n",
        );

        assert_eq!(block.tool_call_id.as_deref(), Some("call_00_demo"));
        assert_eq!(block.tool_name, "shell");
        assert_eq!(
            block.headline,
            t!("tui.tool.result.shell_done").into_owned()
        );
        assert_eq!(
            block.args_excerpt.as_deref(),
            Some("{\n  \"command\": \"echo hello\",\n  \"reason\": \"smoke test\"\n}")
        );
    }

    #[test]
    fn generate_image_result_block_shows_generated_path() {
        let output = "[generated image]\npath: C:/Users/pc/AppData/Roaming/Spirit/generated-images/example.png\nmime_type: image/png\nmodel: image-model";
        let block = build_tool_result_block(
            &ToolUiRequest::new("generate_image", json!({ "prompt": "draw a picture" })),
            "generate_image",
            Some("tool-call-image"),
            output,
        );

        assert_eq!(
            block.headline,
            t!("tui.tool.result.image_done").into_owned()
        );
        assert_eq!(
            block.detail_lines,
            vec![
                t!(
                    "tui.tool.detail.path",
                    path = "C:/Users/pc/AppData/Roaming/Spirit/generated-images/example.png"
                )
                .into_owned()
            ]
        );
        assert_eq!(
            block.image_paths,
            vec!["C:/Users/pc/AppData/Roaming/Spirit/generated-images/example.png"]
        );
        assert!(
            block
                .output_excerpt
                .as_deref()
                .is_some_and(|text| text.contains("path:"))
        );
    }

    #[test]
    fn generate_video_result_block_shows_managed_uri() {
        let output = "[generated video]\nvideo_ref: spirit://generated/video/example.mp4\nread_file_path: spirit://generated/video/example.mp4\nmime_type: video/mp4\nmodel: video-model";
        let block = build_tool_result_block(
            &ToolUiRequest::new("generate_video", json!({ "prompt": "generate a video" })),
            "generate_video",
            Some("tool-call-video"),
            output,
        );

        assert_eq!(
            block.headline,
            t!("tui.tool.result.video_done").into_owned()
        );
        assert_eq!(
            block.detail_lines,
            vec![
                t!(
                    "tui.tool.detail.path",
                    path = "spirit://generated/video/example.mp4"
                )
                .into_owned()
            ]
        );
        assert_eq!(
            block.video_paths,
            vec!["spirit://generated/video/example.mp4"]
        );
    }

    #[test]
    fn tool_approval_block_shows_auto_review_block_reason_before_shortcuts() {
        let block = tool_approval_block(
            "shell",
            Some("call_00_block"),
            &BridgeToolApprovalPrompt::Tool {
                request: BridgeToolApprovalRequest::Shell {
                    command: "rm -rf /".to_string(),
                    reason: None,
                    terminal: "zsh".to_string(),
                },
            },
            false,
            Some("destructive command"),
        );

        assert_eq!(
            block.detail_lines.last(),
            Some(&t!("tui.tool.approval.shortcuts").into_owned())
        );
        assert!(block.detail_lines.iter().any(|line| {
            line.as_str()
                == t!(
                    "tui.tool.approval.block_reason",
                    reason = "destructive command"
                )
                .as_ref()
        }));
    }

    #[test]
    fn mcp_access_approval_asks_to_use_the_subject() {
        let request: BridgeToolApprovalRequest = serde_json::from_value(json!({
            "kind": "mcp_access",
            "server": "browser",
            "subject": "https://example.test",
            "serverTitle": "Browser",
        }))
        .expect("mcp_access request");
        let block = tool_approval_block(
            "tool_call",
            Some("call_access"),
            &BridgeToolApprovalPrompt::Tool { request },
            false,
            None,
        );
        let question = t!(
            "tui.tool.approval.use_resource",
            product_name = crate::product::NAME,
            subject = "https://example.test"
        )
        .into_owned();
        assert!(block.detail_lines.contains(&question));
        assert!(question.contains("https://example.test"));
    }

    #[test]
    fn mcp_tool_call_approval_prefers_spec_display_names() {
        let request: BridgeToolApprovalRequest = serde_json::from_value(json!({
            "kind": "lazy_tool_call",
            "provider": "mcp",
            "server": "issue-tracker",
            "tool": "create_issue",
            "serverTitle": "Issue Tracker Cloud",
            "toolTitle": "New Issue",
        }))
        .expect("lazy_tool_call request");
        let block = tool_approval_block(
            "tool_call",
            Some("call_mcp_titles"),
            &BridgeToolApprovalPrompt::Tool { request },
            false,
            None,
        );
        assert!(
            block.detail_lines.contains(
                &t!(
                    "tui.tool.approval.field.server",
                    server = "Issue Tracker Cloud"
                )
                .into_owned()
            )
        );
        assert!(
            block
                .detail_lines
                .contains(&t!("tui.tool.approval.field.tool", tool = "New Issue").into_owned())
        );
    }

    #[test]
    fn mcp_tool_call_approval_without_titles_keeps_raw_ids() {
        let request: BridgeToolApprovalRequest = serde_json::from_value(json!({
            "kind": "lazy_tool_call",
            "provider": "mcp",
            "server": "issue-tracker",
            "tool": "create_issue",
            "serverTitle": "  ",
        }))
        .expect("lazy_tool_call request");
        let block = tool_approval_block(
            "tool_call",
            None,
            &BridgeToolApprovalPrompt::Tool { request },
            false,
            None,
        );
        assert!(block.detail_lines.contains(
            &t!("tui.tool.approval.field.server", server = "issue-tracker").into_owned()
        ));
        assert!(
            block
                .detail_lines
                .contains(&t!("tui.tool.approval.field.tool", tool = "create_issue").into_owned())
        );
    }

    #[test]
    fn tool_approval_block_uses_shell_reason_as_headline() {
        let block = tool_approval_block(
            "shell",
            Some("call_00_demo"),
            &BridgeToolApprovalPrompt::Tool {
                request: BridgeToolApprovalRequest::Shell {
                    command: "echo hi".to_string(),
                    reason: Some("check build output".to_string()),
                    terminal: "Command Prompt (cmd.exe)".to_string(),
                },
            },
            true,
            None,
        );

        assert_eq!(block.headline, "check build output");
        assert_eq!(
            block.detail_lines,
            vec![
                "High-risk tool call: shell".to_string(),
                "Terminal: Command Prompt (cmd.exe)".to_string(),
                "Command: echo hi".to_string(),
                t!("tui.tool.approval.shortcuts_remember").into_owned(),
            ]
        );
    }

    #[test]
    fn read_file_preview_block_uses_read_headline() {
        let block = build_tool_preview_block(
            "read_file",
            "call_preview_read",
            &ToolUiRequest::new(
                "read_file",
                json!({
                    "path": "src/main.rs",
                    "offset": 1,
                    "limit": 20
                }),
            ),
        );

        assert_eq!(block.tool_call_id.as_deref(), Some("call_preview_read"));
        assert_eq!(block.tool_name, "read_file");
        assert_eq!(block.phase, ToolUiPhase::Preview);
        assert_eq!(block.headline, t!("tui.tool.preview.read").into_owned());
        assert_eq!(block.detail_lines, vec!["src/main.rs".to_string()]);
    }

    #[test]
    fn read_file_tool_message_uses_read_file_wording() {
        let message = format_tool_ui_message(
            &ToolUiRequest::new(
                "read_file",
                json!({
                    "path": "src/main.rs",
                    "offset": 3,
                    "limit": 7
                }),
            ),
            "read_file",
            "line3\nline4\n",
        );

        assert_eq!(
            message,
            t!(
                "tui.tool.message.read_done",
                path = "src/main.rs",
                start = 3,
                end = "9"
            )
            .into_owned()
        );
    }

    #[test]
    fn read_file_tool_block_keeps_legacy_summary_shape() {
        let block = build_tool_result_block(
            &ToolUiRequest::new(
                "read_file",
                json!({
                    "path": "src/main.rs",
                    "offset": 3,
                    "limit": 7
                }),
            ),
            "read_file",
            Some("call_01_read"),
            "line3\nline4\n",
        );

        assert_eq!(block.tool_call_id.as_deref(), Some("call_01_read"));
        assert_eq!(block.headline, t!("tui.tool.result.read_done").into_owned());
        assert_eq!(
            block.detail_lines,
            vec![
                t!("tui.tool.detail.path", path = "src/main.rs").into_owned(),
                t!("tui.tool.detail.line_range", start = 3, end = "9").into_owned()
            ]
        );
        assert!(block.output_excerpt.is_none());
    }

    #[test]
    fn glob_tool_block_shows_pattern_detail_and_output_excerpt() {
        let output = "[glob]\npattern: src/**/*.ts\nmatches: 2\n\nsrc/app.ts\nsrc/lib/util.ts\n";
        let block = build_tool_result_block(
            &ToolUiRequest::new("glob", json!({ "pattern": "src/**/*.ts" })),
            "glob",
            Some("call_02_glob"),
            output,
        );

        assert_eq!(block.tool_call_id.as_deref(), Some("call_02_glob"));
        assert_eq!(block.headline, t!("tui.tool.result.glob_done").into_owned());
        assert_eq!(
            block.detail_lines,
            vec![t!("tui.tool.detail.pattern", pattern = "src/**/*.ts").into_owned()]
        );
        assert!(
            block
                .output_excerpt
                .as_deref()
                .is_some_and(|text| text.contains("src/app.ts"))
        );
    }

    #[test]
    fn provider_tool_preview_sets_suppress_expand_and_query_excerpt() {
        let block = build_tool_preview_block(
            "web_search",
            "call_provider_01",
            &ToolUiRequest::new(
                "web_search",
                json!({
                    "status": "in_progress",
                    "_spiritUi": {
                        "inputExcerpt": "latest AI news",
                        "suppressExpand": true
                    }
                }),
            ),
        );

        assert_eq!(block.suppress_expand, Some(true));
        assert_eq!(block.args_excerpt.as_deref(), Some("latest AI news"));
        assert_eq!(
            block.headline,
            t!("tui.tool.preview.web_search").into_owned()
        );
        assert_eq!(block.detail_lines, vec!["latest AI news".to_string()]);
    }
}
