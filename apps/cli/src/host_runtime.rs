use rust_i18n::t;
use serde_json::{Map, Value, json};
use std::collections::HashMap;

use crate::{
    ask_questions::AskQuestionsRequest,
    host_protocol::{BridgeToolApprovalPrompt, BridgeToolApprovalRequest},
    view::{
        ContextUsageView, LocalizedToolCardHeadlines, ThreadMessage, ToolArtifactKind, ToolUiBlock,
        ToolUiPhase, resolve_tool_card_headline,
    },
};

#[derive(Clone, Debug, serde::Deserialize)]
struct ArtifactCard {
    artifact: ToolArtifactKind,
    headlines: LocalizedToolCardHeadlines,
}

#[derive(Clone, Debug)]
pub(crate) struct ToolUiRequest {
    pub(crate) name: String,
    pub(crate) arguments: Value,
    artifact_card: Option<ArtifactCard>,
}

impl ToolUiRequest {
    pub(crate) fn new(name: impl Into<String>, arguments: Value) -> Self {
        Self {
            name: name.into(),
            arguments,
            artifact_card: None,
        }
    }

    // Only the host can attach a card. Raw model-authored streaming arguments are not metadata.
    pub(crate) fn from_host(name: String, mut arguments: Map<String, Value>) -> Self {
        let artifact_card = if name == "tool_call"
            && arguments.get("kind").and_then(Value::as_str) == Some("lazyToolGateway")
        {
            arguments
                .remove("mcpToolCard")
                .and_then(|value| serde_json::from_value::<ArtifactCard>(value).ok())
                .filter(|card| !card.headlines.is_empty())
        } else {
            None
        };
        Self {
            name,
            arguments: Value::Object(arguments),
            artifact_card,
        }
    }

    fn artifact_headline(&self, phase: ToolUiPhase) -> Option<&str> {
        resolve_tool_card_headline(
            &self.artifact_card.as_ref()?.headlines,
            rust_i18n::locale().as_ref(),
            phase,
        )
    }
}

pub enum RuntimeEvent {
    PushMessage(ThreadMessage),
    UpsertToolMessage {
        message: ThreadMessage,
        insert: bool,
    },
    /// A direct generation turn returns host artifact paths or the original error.
    DirectModelTurnFinished(Result<Vec<String>, String>),
    TurnFinished(crate::host_protocol::SessionTurnFinishedNotification),
    OpenAskQuestions {
        request_id: Option<String>,
        tool_call_id: String,
        tool_name: String,
        questions: AskQuestionsRequest,
    },
    BeginAssistantResponse,
    UpdatePendingAssistantThinking(String),
    AssistantThinkingSegmentFinalized(String),
    BackgroundCompactionCompleted(String),
    UpdatePendingAssistantCompaction(String),
    AssistantChunk(String),
    ReplacePendingAssistant(String),
    AssistantResponseCompleted,
    RemovePendingAssistant,
    ProvidersChanged {
        reason: String,
        instance_id: Option<String>,
    },
    ContextUsageUpdated(ContextUsageView),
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

pub(crate) fn apply_provider_tool_host_ui(block: &mut ToolUiBlock, host_ui: Option<&Value>) {
    let Some(provider_tool) = host_ui
        .and_then(|ui| ui.get("providerTool"))
        .and_then(Value::as_object)
    else {
        return;
    };
    if let Some(headlines) = provider_tool
        .get("headlines")
        .and_then(|value| serde_json::from_value::<LocalizedToolCardHeadlines>(value.clone()).ok())
        .filter(|map| !map.is_empty())
    {
        block.tool_card_headlines = Some(headlines);
    }
    if block.tool_name == "external"
        && let Some(detail) = provider_tool.get("detail").and_then(Value::as_str)
    {
        block
            .detail_lines
            .extend(detail.trim().lines().map(str::to_owned));
    }
    if block.phase == ToolUiPhase::Succeeded
        && let Some(suppress) = provider_tool.get("suppressExpand").and_then(Value::as_bool)
    {
        block.suppress_expand = Some(suppress);
    }
}

fn tool_call_id_of(message: &ThreadMessage) -> Option<&str> {
    message
        .tool_block
        .as_ref()
        .and_then(|tool| tool.tool_call_id.as_deref())
        .filter(|id| !id.is_empty())
}

pub(crate) fn merge_existing_tool_metadata(existing: &ThreadMessage, next: &mut ThreadMessage) {
    if let (Some(prev), Some(next_block)) = (existing.tool_block.as_ref(), next.tool_block.as_mut())
    {
        if next_block.parent_tool_call_id.is_none() {
            next_block.parent_tool_call_id = prev.parent_tool_call_id.clone();
        }
        next_block.artifact = next_block.artifact.or(prev.artifact);
        if next_block.tool_card_headlines.is_none() {
            next_block.tool_card_headlines = prev.tool_card_headlines.clone();
        }
        // Output chunks can omit the native presentation. A later detail takes precedence.
        if prev.tool_name == "external"
            && prev.phase == ToolUiPhase::Running
            && next_block.tool_name == "external"
            && matches!(
                next_block.phase,
                ToolUiPhase::Running | ToolUiPhase::Succeeded | ToolUiPhase::Failed
            )
            && next_block.detail_lines.is_empty()
        {
            next_block.detail_lines.clone_from(&prev.detail_lines);
        }
        if next_block.suppress_expand.is_none() {
            next_block.suppress_expand = prev.suppress_expand;
        }
    }
}

/// Owned index of tool messages and the active foreground moveable `execute` tool,
/// maintained directly alongside `TuiShell::messages`.
#[derive(Default)]
pub(crate) struct ToolMessageIndex {
    by_id: HashMap<String, usize>,
    moveable_execute_idx: Option<usize>,
    moveable_execute_dirty: bool,
}

impl ToolMessageIndex {
    pub(crate) fn clear(&mut self) {
        self.by_id.clear();
        self.moveable_execute_idx = None;
        self.moveable_execute_dirty = false;
    }

    pub(crate) fn rebuild(&mut self, messages: &[ThreadMessage]) {
        self.by_id.clear();
        self.moveable_execute_idx = None;
        self.moveable_execute_dirty = false;
        for (idx, message) in messages.iter().enumerate() {
            if let Some(id) = tool_call_id_of(message) {
                self.by_id.entry(id.to_string()).or_insert(idx);
            }
            if self.moveable_execute_idx.is_none()
                && crate::move_background::is_moveable_background_tool_message(message)
            {
                self.moveable_execute_idx = Some(idx);
            }
        }
    }

    pub(crate) fn on_push(&mut self, new_idx: usize, message: &ThreadMessage) {
        if let Some(id) = tool_call_id_of(message) {
            self.by_id.entry(id.to_string()).or_insert(new_idx);
        }
        if self.moveable_execute_idx.is_none()
            && !self.moveable_execute_dirty
            && crate::move_background::is_moveable_background_tool_message(message)
        {
            self.moveable_execute_idx = Some(new_idx);
        }
    }

    pub(crate) fn on_remove(&mut self, removed_idx: usize, removed: &ThreadMessage) {
        if let Some(id) = tool_call_id_of(removed)
            && self.by_id.get(id).copied() == Some(removed_idx)
        {
            self.by_id.remove(id);
        }
        for idx in self.by_id.values_mut() {
            if *idx > removed_idx {
                *idx -= 1;
            }
        }
        match self.moveable_execute_idx {
            Some(idx) if idx == removed_idx => {
                self.moveable_execute_idx = None;
                self.moveable_execute_dirty = true;
            }
            Some(idx) if idx > removed_idx => {
                self.moveable_execute_idx = Some(idx - 1);
            }
            _ => {}
        }
    }

    pub(crate) fn on_pop(&mut self, popped_idx: usize, popped: &ThreadMessage) {
        if let Some(id) = tool_call_id_of(popped)
            && self.by_id.get(id).copied() == Some(popped_idx)
        {
            self.by_id.remove(id);
        }
        if self.moveable_execute_idx == Some(popped_idx) {
            self.moveable_execute_idx = None;
            self.moveable_execute_dirty = true;
        }
    }

    pub(crate) fn upsert(
        &mut self,
        messages: &mut Vec<ThreadMessage>,
        mut message: ThreadMessage,
        insert: bool,
    ) {
        if let Some(target_id) = tool_call_id_of(&message)
            && let Some(&idx) = self.by_id.get(target_id)
            && messages.get(idx).and_then(tool_call_id_of) == Some(target_id)
        {
            let existing = &mut messages[idx];
            let was_moveable =
                crate::move_background::is_moveable_background_tool_message(existing);
            let is_moveable = crate::move_background::is_moveable_background_tool_message(&message);
            merge_existing_tool_metadata(existing, &mut message);
            *existing = message;
            if !self.moveable_execute_dirty {
                if was_moveable && !is_moveable {
                    if self.moveable_execute_idx == Some(idx) {
                        self.moveable_execute_idx = None;
                        self.moveable_execute_dirty = true;
                    }
                } else if !was_moveable
                    && is_moveable
                    && self.moveable_execute_idx.is_none_or(|cur| idx < cur)
                {
                    self.moveable_execute_idx = Some(idx);
                }
            }
            return;
        }

        if insert {
            // Append only: message indices key pending-assistant and aux state, so execute inner
            // cards are grouped under their parent at render time instead.
            let new_idx = messages.len();
            self.on_push(new_idx, &message);
            messages.push(message);
        }
    }

    pub(crate) fn moveable_execute_target<'a>(
        &mut self,
        messages: &'a [ThreadMessage],
    ) -> Option<(usize, &'a str)> {
        if self.moveable_execute_dirty {
            self.moveable_execute_idx = messages
                .iter()
                .position(crate::move_background::is_moveable_background_tool_message);
            self.moveable_execute_dirty = false;
        }
        let idx = self.moveable_execute_idx?;
        let id = messages
            .get(idx)
            .and_then(crate::move_background::moveable_background_tool_call_id)?;
        Some((idx, id))
    }
}

#[cfg(test)]
pub(crate) fn upsert_tool_message(
    messages: &mut Vec<ThreadMessage>,
    mut message: ThreadMessage,
    insert: bool,
) {
    let existing_idx = tool_call_id_of(&message).and_then(|target_id| {
        messages
            .iter()
            .position(|entry| tool_call_id_of(entry) == Some(target_id))
    });
    if let Some(idx) = existing_idx {
        let existing = &mut messages[idx];
        merge_existing_tool_metadata(existing, &mut message);
        *existing = message;
        return;
    }
    if insert {
        messages.push(message);
    }
}

fn tool_request_args_excerpt(request: &ToolUiRequest) -> String {
    // Persist the same MCP target that the Web renderer uses to restore media dimensions.
    if request.artifact_card.is_some()
        && let Some(target) = string_arg(request, "argumentsJson")
    {
        return target.to_owned();
    }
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
        BridgeToolApprovalPrompt::Hook { message, request } => {
            let hook_message = message
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .map(ToString::to_string)
                .unwrap_or_else(|| {
                    t!("tui.tool.approval.hook_fallback", tool = tool_name).into_owned()
                });
            match request {
                None | Some(BridgeToolApprovalRequest::Unknown) => (None, hook_message),
                Some(request) => {
                    let (headline, body) = approval_request_text(request);
                    (headline, format!("{hook_message}\n{body}"))
                }
            }
        }
        BridgeToolApprovalPrompt::Tool { request } => approval_request_text(request),
        BridgeToolApprovalPrompt::Unknown => (
            None,
            t!("tui.tool.approval.hook_fallback", tool = tool_name).into_owned(),
        ),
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
        BridgeToolApprovalRequest::ReadPath {
            operation,
            path,
            workspace_external,
        } => {
            let headline = match (operation.as_str(), workspace_external) {
                ("ls", Some(false)) => t!("tui.tool.preview.ls").into_owned(),
                (_, Some(false)) => t!("tui.tool.preview.read").into_owned(),
                ("ls", _) => {
                    t!("tui.tool.approval.high_risk.list_directory_outside_workspace").into_owned()
                }
                _ => t!("tui.tool.approval.high_risk.read_file_outside_workspace").into_owned(),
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
        BridgeToolApprovalRequest::McpAccess {
            title,
            primary_text,
            body,
            requested_approval_level,
            ..
        } => {
            let mut lines = vec![title.clone()];
            lines.extend(primary_text.iter().cloned());
            if let Some(detail) = body.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                lines.push(detail.to_owned());
            }
            if let Some(level) = requested_approval_level {
                lines.push(
                    t!(
                        "tui.tool.approval.field.run_approval",
                        level = requested_approval_level_label(level)
                    )
                    .into_owned(),
                );
            }
            (None, lines.join("\n"))
        }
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
        BridgeToolApprovalRequest::Unknown => (
            None,
            t!("tui.tool.approval.hook_fallback", tool = "unknown").into_owned(),
        ),
    }
}

fn mcp_display_name<'a>(id: &'a str, title: Option<&'a str>, is_mcp: bool) -> &'a str {
    title
        .map(str::trim)
        .filter(|title| is_mcp && !title.is_empty())
        .unwrap_or(id)
}

fn requested_approval_level_label(approval_level: &str) -> String {
    match approval_level {
        "bypass-approval" => t!("tui.tool.approval.level.bypass").into_owned(),
        _ => t!("tui.tool.approval.level.default").into_owned(),
    }
}

fn truncate_for_preview(text: &str, max_chars: usize) -> String {
    let (prefix, truncated) = crate::bidi::truncate_graphemes(text, max_chars);
    if !truncated {
        return text.to_string();
    }

    let mut out = prefix.to_string();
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

fn spirit_ui_headlines(arguments: &Value) -> Option<crate::view::LocalizedToolCardHeadlines> {
    arguments
        .get("_spiritUi")
        .and_then(|ui| ui.get("headlines"))
        .and_then(|value| {
            serde_json::from_value::<crate::view::LocalizedToolCardHeadlines>(value.clone()).ok()
        })
        .filter(|map| !map.is_empty())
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
    let (headline, detail_lines) = request
        .artifact_headline(phase)
        .map(|headline| (headline.to_owned(), Vec::new()))
        .unwrap_or_else(|| preview_summary_for_tool(tool_name, request));
    let suppress_expand = spirit_ui_suppresses_expand(&request.arguments);
    let tool_card_headlines = request
        .artifact_card
        .as_ref()
        .map(|card| card.headlines.clone())
        .or_else(|| spirit_ui_headlines(&request.arguments));
    let args_excerpt = if suppress_expand {
        spirit_ui_input_excerpt(&request.arguments)
    } else {
        Some(tool_request_args_excerpt(request))
    };
    ToolUiBlock {
        tool_call_id: Some(tool_call_id.to_string()),
        parent_tool_call_id,
        tool_name: tool_name.to_string(),
        tool_card_headlines,
        artifact: request.artifact_card.as_ref().map(|card| card.artifact),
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
            let mut details = vec![path];
            if let Some(range) = string_arg(request, "rangeLabel") {
                details.push(range.to_owned());
            }
            (t!("tui.tool.preview.read").into_owned(), details)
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
        "set_thread_title" => {
            let detail = string_arg(request, "title")
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .map(|value| vec![value.to_string()])
                .unwrap_or_default();
            (t!("tui.tool.preview.rename_thread").into_owned(), detail)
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
) -> ToolUiBlock {
    let (shell_reason, body) = approval_prompt_text(prompt, tool_name);
    let mut detail_lines = body
        .lines()
        .map(|line| line.to_string())
        .collect::<Vec<_>>();
    detail_lines.push(if supports_remember {
        t!("tui.tool.approval.shortcuts_remember").into_owned()
    } else {
        t!("tui.tool.approval.shortcuts").into_owned()
    });
    ToolUiBlock {
        tool_call_id: tool_call_id.map(String::from),
        parent_tool_call_id: None,
        tool_name: tool_name.to_string(),
        tool_card_headlines: None,
        artifact: None,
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

const TOOL_RESULT_OUTPUT_EXCERPT_MAX_CHARS: usize = 3600;
const TOOL_FAILED_OUTPUT_EXCERPT_MAX_CHARS: usize = 2000;
const TOOL_MESSAGE_PREVIEW_MAX_CHARS: usize = 1200;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ShellToolResult {
    pub(crate) command: String,
    pub(crate) exit_code: Option<i64>,
    pub(crate) output: String,
    pub(crate) truncated: bool,
    pub(crate) output_path: Option<String>,
}

/// Parses a serialized `ShellToolResult` JSON payload produced by the backend `shell` tool
/// (`packages/agent-core/src/shell-tool-result.ts`). Returns `None` for non-JSON payloads
/// (e.g. plain error strings or transport errors) so callers can fall back to raw text.
pub(crate) fn parse_shell_tool_result(text: &str) -> Option<ShellToolResult> {
    let trimmed = text.trim();
    if !trimmed.starts_with('{') {
        return None;
    }
    let Value::Object(map) = serde_json::from_str::<Value>(trimmed).ok()? else {
        return None;
    };
    let _terminal = map.get("terminal")?.as_str()?;
    let _workspace = map.get("workspace")?.as_str()?;
    let command = map.get("command")?.as_str()?.to_string();
    let exit_code = match map.get("exitCode")? {
        Value::Null => None,
        Value::Number(num) => {
            if let Some(code) = num.as_i64() {
                Some(code)
            } else if let Some(value) = num.as_f64()
                && value.is_finite()
                && value.fract() == 0.0
                && value >= i64::MIN as f64
                && value < 9_223_372_036_854_775_808.0
            {
                Some(value as i64)
            } else {
                return None;
            }
        }
        _ => return None,
    };
    let output = map.get("output")?.as_str()?.to_string();
    let truncated = match map.get("truncated") {
        None => false,
        Some(Value::Bool(flag)) => *flag,
        Some(_) => return None,
    };
    let output_path = match map.get("outputPath") {
        None => None,
        Some(Value::String(path)) => Some(path.clone()),
        Some(_) => return None,
    };
    Some(ShellToolResult {
        command,
        exit_code,
        output,
        truncated,
        output_path,
    })
}

fn append_shell_result_detail_lines(
    detail_lines: &mut Vec<String>,
    parsed: &ShellToolResult,
    request_command: Option<&str>,
    include_zero_exit_code: bool,
) {
    let command = request_command
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .or_else(|| {
            let trimmed = parsed.command.trim();
            (!trimmed.is_empty()).then_some(trimmed)
        })
        .unwrap_or("<unknown>");
    let command_line = t!("tui.tool.detail.command", command = command).into_owned();
    let has_command = detail_lines.iter().any(|existing| {
        let trimmed = existing.trim();
        trimmed == command_line || trimmed == command
    });
    if !has_command {
        detail_lines.push(command_line);
    }
    if let Some(code) = parsed.exit_code
        && (code != 0 || include_zero_exit_code)
    {
        let exit_line = t!("tui.tool.detail.exit_code", code = code).into_owned();
        if !detail_lines
            .iter()
            .any(|existing| existing.trim() == exit_line)
        {
            detail_lines.push(exit_line);
        }
    }
    if parsed.truncated {
        let truncated_line = t!("tui.tool.detail.output_truncated").into_owned();
        if !detail_lines
            .iter()
            .any(|existing| existing.trim() == truncated_line)
        {
            detail_lines.push(truncated_line);
        }
    }
    if let Some(path) = parsed
        .output_path
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        let path_line = t!("tui.tool.detail.path", path = path).into_owned();
        if !detail_lines
            .iter()
            .any(|existing| existing.trim() == path_line)
        {
            detail_lines.push(path_line);
        }
    }
}

fn shell_output_excerpt(output: &str, max_chars: usize) -> Option<String> {
    if output.trim().is_empty() {
        None
    } else {
        Some(truncate_output_for_tool_ui(output, max_chars))
    }
}

/// Normalizes a persisted `shell` tool snapshot hydrated from the daemon timeline (which
/// Desktop/Web stores with empty `detail_lines` and raw `ShellToolResult` JSON in
/// `output_excerpt`).
pub(crate) fn normalize_shell_tool_snapshot(snapshot: &mut crate::rewind::ToolBlockSnapshot) {
    if snapshot.tool_name != "shell"
        || !matches!(
            snapshot.phase,
            crate::rewind::ToolBlockSnapshotPhase::Succeeded
                | crate::rewind::ToolBlockSnapshotPhase::Failed
        )
        || !snapshot.detail_lines.is_empty()
    {
        return;
    }
    let Some(raw_output) = snapshot.output_excerpt.as_deref() else {
        return;
    };
    let Some(parsed) = parse_shell_tool_result(raw_output) else {
        return;
    };
    let is_failed = snapshot.phase == crate::rewind::ToolBlockSnapshotPhase::Failed
        || parsed.exit_code != Some(0);
    if is_failed && snapshot.phase == crate::rewind::ToolBlockSnapshotPhase::Succeeded {
        snapshot.phase = crate::rewind::ToolBlockSnapshotPhase::Failed;
    }
    let max_chars = if is_failed {
        TOOL_FAILED_OUTPUT_EXCERPT_MAX_CHARS
    } else {
        TOOL_RESULT_OUTPUT_EXCERPT_MAX_CHARS
    };
    append_shell_result_detail_lines(&mut snapshot.detail_lines, &parsed, None, is_failed);
    snapshot.output_excerpt = shell_output_excerpt(&parsed.output, max_chars);
}

pub(crate) fn tool_output_for_message(tool_name: &str, output: &str, failed: bool) -> String {
    if tool_name == "shell"
        && let Some(parsed) = parse_shell_tool_result(output)
    {
        if !parsed.output.trim().is_empty() {
            return truncate_for_preview(&parsed.output, TOOL_MESSAGE_PREVIEW_MAX_CHARS);
        }
        if let Some(code) = parsed.exit_code
            && (code != 0 || failed)
        {
            return t!("tui.tool.detail.exit_code", code = code).into_owned();
        }
        return String::new();
    }
    if failed {
        output.to_string()
    } else {
        truncate_for_preview(output, TOOL_MESSAGE_PREVIEW_MAX_CHARS)
    }
}

pub(crate) fn format_tool_failed_message(tool_name: &str, output: &str) -> String {
    let display = tool_output_for_message(tool_name, output, true);
    t!("tui.tool.failed", output = display).into_owned()
}

pub(crate) fn tool_failed_block(
    tool_name: &str,
    tool_call_id: Option<&str>,
    request: Option<&ToolUiRequest>,
    summary: &str,
    err: &str,
) -> ToolUiBlock {
    let mut detail_lines = Vec::new();
    let output_excerpt = if tool_name == "shell" {
        let request_command = request.and_then(|req| string_arg(req, "command"));
        if let Some(parsed) = parse_shell_tool_result(err) {
            append_shell_result_detail_lines(&mut detail_lines, &parsed, request_command, true);
            shell_output_excerpt(&parsed.output, TOOL_FAILED_OUTPUT_EXCERPT_MAX_CHARS)
        } else {
            if let Some(command) = request_command {
                detail_lines.push(t!("tui.tool.detail.command", command = command).into_owned());
            }
            Some(truncate_output_for_tool_ui(
                err,
                TOOL_FAILED_OUTPUT_EXCERPT_MAX_CHARS,
            ))
        }
    } else {
        Some(truncate_output_for_tool_ui(
            err,
            TOOL_FAILED_OUTPUT_EXCERPT_MAX_CHARS,
        ))
    };
    ToolUiBlock {
        tool_call_id: tool_call_id.map(String::from),
        parent_tool_call_id: None,
        tool_name: tool_name.to_string(),
        tool_card_headlines: request
            .and_then(|req| req.artifact_card.as_ref())
            .map(|card| card.headlines.clone()),
        artifact: request
            .and_then(|req| req.artifact_card.as_ref())
            .map(|card| card.artifact),
        phase: ToolUiPhase::Failed,
        headline: summary.to_string(),
        detail_lines,
        image_paths: Vec::new(),
        video_paths: Vec::new(),
        args_excerpt: request
            .filter(|req| req.artifact_card.is_some())
            .map(tool_request_args_excerpt),
        output_excerpt,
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
    let make_block =
        |headline: String, detail_lines: Vec<String>, output_excerpt: Option<String>| ToolUiBlock {
            tool_call_id: tool_call_id.map(String::from),
            parent_tool_call_id: None,
            tool_name: tool_name.to_string(),
            tool_card_headlines: request
                .artifact_card
                .as_ref()
                .map(|card| card.headlines.clone()),
            artifact: request.artifact_card.as_ref().map(|card| card.artifact),
            phase: ToolUiPhase::Succeeded,
            headline,
            detail_lines,
            image_paths: Vec::new(),
            video_paths: Vec::new(),
            args_excerpt: Some(args_excerpt.clone()),
            output_excerpt,
            metadata: Default::default(),
            suppress_expand: None,
        };
    let output_excerpt = || {
        Some(truncate_output_for_tool_ui(
            output,
            TOOL_RESULT_OUTPUT_EXCERPT_MAX_CHARS,
        ))
    };
    if let Some(headline) = request.artifact_headline(ToolUiPhase::Succeeded) {
        return make_block(headline.to_owned(), Vec::new(), output_excerpt());
    }
    if let Some(mcp) = mcp_tool_call_display(request) {
        return make_block(
            t!("tui.tool.result.mcp_done").into_owned(),
            vec![
                format!("Server: {} ({})", mcp.display_name, mcp.server),
                format!("Tool: {}", mcp.tool),
            ],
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
            output_excerpt(),
        ),
        "read_file" => {
            let path = string_arg(request, "path")
                .or_else(|| string_arg(request, "filePath"))
                .unwrap_or("<unknown>");
            let mut details = vec![t!("tui.tool.detail.path", path = path).into_owned()];
            if let Some(range) = string_arg(request, "rangeLabel") {
                details.push(range.to_owned());
            } else if u64_arg(request, "offset").is_some() || u64_arg(request, "limit").is_some() {
                let (offset, end) = read_file_range_display(request);
                details
                    .push(t!("tui.tool.detail.line_range", start = offset, end = end).into_owned());
            }
            make_block(t!("tui.tool.result.read_done").into_owned(), details, None)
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
            output_excerpt(),
        ),
        "create_file" => make_block(
            t!("tui.tool.result.file_created").into_owned(),
            vec![
                t!(
                    "tui.tool.detail.path",
                    path = string_arg(request, "path").unwrap_or("<unknown>")
                )
                .into_owned(),
            ],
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
                None,
            )
        }
        "shell" => {
            let request_command = string_arg(request, "command");
            let mut detail_lines = Vec::new();
            let excerpt = if let Some(parsed) = parse_shell_tool_result(output) {
                append_shell_result_detail_lines(
                    &mut detail_lines,
                    &parsed,
                    request_command,
                    false,
                );
                shell_output_excerpt(&parsed.output, TOOL_RESULT_OUTPUT_EXCERPT_MAX_CHARS)
            } else {
                detail_lines.push(
                    t!(
                        "tui.tool.detail.command",
                        command = request_command.unwrap_or("<unknown>")
                    )
                    .into_owned(),
                );
                shell_output_excerpt(output, TOOL_RESULT_OUTPUT_EXCERPT_MAX_CHARS)
            };
            make_block(
                t!("tui.tool.result.shell_done").into_owned(),
                detail_lines,
                excerpt,
            )
        }
        "execute" => make_block(
            t!("tui.tool.result.execute_done").into_owned(),
            flatten_execute_code_preview(request).into_iter().collect(),
            output_excerpt(),
        ),
        "set_thread_title" => {
            let detail = string_arg(request, "title")
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .map(|value| vec![value.to_string()])
                .unwrap_or_default();
            make_block(
                t!("tui.tool.result.rename_thread_done").into_owned(),
                detail,
                None,
            )
        }
        _ => make_block(
            t!("tui.tool.result.generic_done").into_owned(),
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
    if let Some(headline) = request.artifact_headline(ToolUiPhase::Succeeded) {
        return format!("[tool] {headline}\n{}", truncate_for_preview(output, 1200));
    }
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
            output = tool_output_for_message("shell", output, false)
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

#[cfg(test)]
mod tests {
    #[test]
    fn removing_a_message_shifts_later_aux_onto_the_same_messages() {
        let mut aux = std::collections::HashMap::new();
        for (index, notice) in [(0, "before"), (1, "removed"), (3, "after")] {
            aux.insert(
                index,
                crate::view::AssistantAuxData {
                    thinking: Some(notice.to_string()),
                    ..Default::default()
                },
            );
        }

        super::remove_aux_for_removed_message(&mut aux, 1);

        let notice = |index: usize| aux.get(&index).and_then(|a| a.thinking.as_deref());
        assert_eq!(notice(0), Some("before"));
        assert_eq!(notice(2), Some("after"));
        assert_eq!(aux.len(), 2);
    }

    #[test]
    fn parse_shell_tool_result_handles_valid_and_invalid_payloads() {
        let valid = serde_json::json!({
            "terminal": "zsh",
            "workspace": "/repo",
            "command": "echo hi",
            "exitCode": 0,
            "output": "line 1\nline 2\n",
        })
        .to_string();
        let parsed = super::parse_shell_tool_result(&format!("  {valid}\n"))
            .expect("valid ShellToolResult parses");
        assert_eq!(parsed.command, "echo hi");
        assert_eq!(parsed.exit_code, Some(0));
        assert_eq!(parsed.output, "line 1\nline 2\n");
        assert!(!parsed.truncated);
        assert_eq!(parsed.output_path, None);

        let failed = serde_json::json!({
            "terminal": "zsh",
            "workspace": "/repo",
            "command": "cargo test",
            "exitCode": 101,
            "output": "failed",
            "truncated": true,
            "outputPath": "/logs/out.log",
        })
        .to_string();
        let parsed_failed = super::parse_shell_tool_result(&failed).expect("failed payload parses");
        assert_eq!(parsed_failed.exit_code, Some(101));
        assert!(parsed_failed.truncated);
        assert_eq!(parsed_failed.output_path.as_deref(), Some("/logs/out.log"));

        let signal_killed = serde_json::json!({
            "terminal": "zsh",
            "workspace": "/repo",
            "command": "sleep 60",
            "exitCode": null,
            "output": "",
        })
        .to_string();
        let parsed_signal =
            super::parse_shell_tool_result(&signal_killed).expect("null exitCode parses");
        assert_eq!(parsed_signal.exit_code, None);

        for (raw_code, expected) in [
            ("0.0", 0_i64),
            ("-1", -1_i64),
            ("3221225477", 3_221_225_477_i64),
        ] {
            let payload = format!(
                r#"{{"terminal":"zsh","workspace":"/repo","command":"run","exitCode":{raw_code},"output":""}}"#
            );
            let parsed = super::parse_shell_tool_result(&payload)
                .unwrap_or_else(|| panic!("expected exitCode {raw_code} to parse"));
            assert_eq!(parsed.exit_code, Some(expected));
        }

        for invalid in [
            "",
            "Permission denied",
            "[1, 2, 3]",
            r#"{"status":"ok"}"#,
            r#"{"terminal":"zsh","workspace":"/repo","command":"ls","exitCode":"0","output":""}"#,
            r#"{"terminal":"zsh","workspace":"/repo","command":"ls","exitCode":1.5,"output":""}"#,
            r#"{"terminal":"zsh","workspace":"/repo","command":"ls","exitCode":1e20,"output":""}"#,
            r#"{"terminal":"zsh","workspace":"/repo","command":"ls","exitCode":9223372036854775808,"output":""}"#,
            r#"{"terminal":"zsh","workspace":"/repo","command":"ls","exitCode":0,"output":"","truncated":"yes"}"#,
            r#"{"terminal":"zsh","workspace":"/repo","command":"ls","exitCode":0,"output":"","outputPath":123}"#,
            r#"{"terminal":"zsh","workspace":"/repo","command":"ls","exitCode":0,"output":"cut…<preview truncated>"#,
        ] {
            assert!(
                super::parse_shell_tool_result(invalid).is_none(),
                "expected invalid payload to fall back: {invalid}"
            );
        }
    }

    #[test]
    fn build_tool_result_block_parses_shell_result_and_truncates_output_after_parsing() {
        let request =
            super::ToolUiRequest::new("shell", serde_json::json!({ "command": "ls -la" }));
        // Metadata alone exceeds the limit while the decoded output fits.
        let workspace = "/".to_string() + &"a".repeat(super::TOOL_RESULT_OUTPUT_EXCERPT_MAX_CHARS);
        let multiline = "row\n".repeat(8);
        let raw_json = serde_json::json!({
            "terminal": "zsh",
            "workspace": workspace,
            "command": "ls -la",
            "exitCode": 0,
            "output": multiline,
            "truncated": true,
        })
        .to_string();
        let block = super::build_tool_result_block(&request, "shell", Some("call-1"), &raw_json);
        assert_eq!(block.output_excerpt.as_deref(), Some(multiline.as_str()));

        let huge_output = "x".repeat(super::TOOL_RESULT_OUTPUT_EXCERPT_MAX_CHARS + 50);
        let huge_json = serde_json::json!({
            "terminal": "zsh",
            "workspace": "/repo",
            "command": "cat big.txt",
            "exitCode": 0,
            "output": huge_output,
        })
        .to_string();
        let huge_block =
            super::build_tool_result_block(&request, "shell", Some("call-2"), &huge_json);
        let excerpt = huge_block.output_excerpt.expect("truncated excerpt");
        assert!(excerpt.starts_with(&"x".repeat(32)));
        assert!(excerpt.len() < huge_output.len());
        assert!(!excerpt.contains("\"terminal\""));
    }

    #[test]
    fn failed_shell_without_output_keeps_the_exit_code() {
        let empty_failed_json = serde_json::json!({
            "terminal": "zsh",
            "workspace": "/repo",
            "command": "false",
            "exitCode": 1,
            "output": "",
        })
        .to_string();
        let empty_block = super::tool_failed_block(
            "shell",
            Some("call-empty"),
            None,
            "Tool execution failed",
            &empty_failed_json,
        );
        assert_eq!(
            empty_block.detail_lines,
            vec!["Command: false", "Exit code: 1"]
        );
        assert_eq!(empty_block.output_excerpt, None);
    }

    #[test]
    fn hook_approval_keeps_the_mcp_preview_and_run_level_in_the_card() {
        let prompt = serde_json::from_value(serde_json::json!({
            "kind": "hook",
            "message": "  Check the schedule.  ",
            "request": {
                "kind": "mcp_access",
                "server": "tasks",
                "title": "Schedule a daily review?",
                "body": "Summarize recent changes.",
                "requestedApprovalLevel": "bypass-approval",
                "notificationBody": "Review requested."
            }
        }))
        .expect("deserialize hook approval");
        let block = super::tool_approval_block("schedule", Some("call-1"), &prompt, false);
        assert_eq!(
            block.detail_lines,
            [
                "Check the schedule.".to_string(),
                "Schedule a daily review?".to_string(),
                "Summarize recent changes.".to_string(),
                rust_i18n::t!(
                    "tui.tool.approval.field.run_approval",
                    level = rust_i18n::t!("tui.tool.approval.level.bypass")
                )
                .into_owned(),
                rust_i18n::t!("tui.tool.approval.shortcuts").into_owned(),
            ]
        );
    }

    #[test]
    fn hook_approval_without_a_message_keeps_the_workspace_read_preview() {
        let prompt = serde_json::from_value(serde_json::json!({
            "kind": "hook",
            "request": {
                "kind": "read_path",
                "operation": "read_file",
                "path": "src/main.rs",
                "workspaceExternal": false
            }
        }))
        .expect("deserialize hook approval");
        let (_, body) = super::approval_prompt_text(&prompt, "read_file");
        assert_eq!(
            body,
            [
                rust_i18n::t!("tui.tool.approval.hook_fallback", tool = "read_file"),
                rust_i18n::t!("tui.tool.preview.read"),
                rust_i18n::t!("tui.tool.approval.field.path", path = "src/main.rs"),
            ]
            .join("\n")
        );
    }

    #[test]
    fn approval_prompt_text_formats_tool_variants_and_unknown_fallbacks() {
        rust_i18n::set_locale("en-US");

        let (reason, shell_body) = super::approval_prompt_text(
            &crate::host_protocol::BridgeToolApprovalPrompt::Tool {
                request: crate::host_protocol::BridgeToolApprovalRequest::Shell {
                    command: "cargo clippy".to_string(),
                    reason: Some("  verify lints  ".to_string()),
                    terminal: "zsh".to_string(),
                },
            },
            "shell",
        );
        assert_eq!(reason.as_deref(), Some("verify lints"));
        assert!(shell_body.contains("cargo clippy"));
        assert!(shell_body.contains("zsh"));

        let (patch_reason, patch_body) = super::approval_prompt_text(
            &crate::host_protocol::BridgeToolApprovalPrompt::Tool {
                request: crate::host_protocol::BridgeToolApprovalRequest::ApplyPatch {
                    operation: "update".to_string(),
                    path: "src/lib.rs".to_string(),
                    diff_lines: Some(12),
                },
            },
            "apply_patch",
        );
        assert!(patch_reason.is_none());
        assert!(patch_body.contains("src/lib.rs"));
        assert!(patch_body.contains("12"));

        let (_, lazy_body) = super::approval_prompt_text(
            &crate::host_protocol::BridgeToolApprovalPrompt::Tool {
                request: crate::host_protocol::BridgeToolApprovalRequest::LazyToolCall {
                    provider: "mcp".to_string(),
                    server: "srv".to_string(),
                    tool: "search".to_string(),
                    arguments: Some(serde_json::json!({ "q": "spirit" })),
                    server_title: Some("Workspace Search".to_string()),
                    tool_title: Some("Query Index".to_string()),
                },
            },
            "mcp",
        );
        assert!(lazy_body.contains("Workspace Search"));
        assert!(lazy_body.contains("Query Index"));
        assert!(lazy_body.contains("spirit"));

        let (_, hook_fallback) = super::approval_prompt_text(
            &crate::host_protocol::BridgeToolApprovalPrompt::Hook {
                message: Some("   ".to_string()),
                request: None,
            },
            "custom_tool",
        );
        assert!(hook_fallback.contains("custom_tool"));

        let (_, unknown_prompt) = super::approval_prompt_text(
            &crate::host_protocol::BridgeToolApprovalPrompt::Unknown,
            "future_tool",
        );
        assert!(unknown_prompt.contains("future_tool"));
    }
}
