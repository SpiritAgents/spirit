use rust_i18n::t;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::view::{MessageRole, ThreadMessage, ToolUiBlock, ToolUiPhase};

const MAX_TASK_OUTPUT_CHARS: usize = 16_384;

#[derive(Clone, Default, Deserialize)]
pub(crate) struct TaskOutput {
    #[serde(default)]
    text: String,
    #[serde(default)]
    pub truncated: bool,
    // A restored preview may be shorter than the cap even when marked truncated.
    // Count it on the first append, then track only incoming and evicted scalars.
    #[serde(skip)]
    char_count: Option<usize>,
}

impl TaskOutput {
    pub fn text(&self) -> &str {
        &self.text
    }

    pub fn append(&mut self, text: &str) {
        if text.is_empty() {
            return;
        }
        if text.len() > MAX_TASK_OUTPUT_CHARS {
            let start = if text.is_ascii() {
                Some(text.len() - MAX_TASK_OUTPUT_CHARS)
            } else {
                text.char_indices()
                    .rev()
                    .nth(MAX_TASK_OUTPUT_CHARS - 1)
                    .map(|(idx, _)| idx)
            };
            if let Some(start) = start {
                self.truncated |= !self.text.is_empty() || start > 0;
                self.text.clear();
                self.text.push_str(&text[start..]);
                self.char_count = Some(MAX_TASK_OUTPUT_CHARS);
                return;
            }
        }

        let count =
            self.char_count.unwrap_or_else(|| self.text.chars().count()) + text.chars().count();
        self.text.push_str(text);
        self.char_count = Some(count.min(MAX_TASK_OUTPUT_CHARS));
        if count > MAX_TASK_OUTPUT_CHARS {
            let excess = count - MAX_TASK_OUTPUT_CHARS;
            let cut = if count == self.text.len() {
                excess
            } else {
                self.text
                    .char_indices()
                    .nth(excess)
                    .expect("nonempty retained tail")
                    .0
            };
            self.truncated = true;
            self.text.drain(..cut);
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TaskView {
    id: String,
    tool_call_id: String,
    kind: String,
    status: String,
    input: String,
    output_path: String,
    terminal_event_id: Option<String>,
    final_output_preview: Option<String>,
    session_id: Option<String>,
    session_transcript: Option<String>,
    model: Option<String>,
    worktree_path: Option<String>,
    worktree_branch: Option<String>,
    exit_code: Option<i32>,
}

pub(crate) fn task_tool_message(
    task: &Value,
    output: &TaskOutput,
    notice: bool,
    restored: bool,
    output_error: Option<&str>,
) -> Result<ThreadMessage, String> {
    let record = TaskView::deserialize(task).map_err(|error| error.to_string())?;
    let name = match record.kind.as_str() {
        "execute" => t!("tui.task.execute").into_owned(),
        kind => return Err(format!("Unknown task kind: {kind}")),
    };
    let (headline, phase) = if notice {
        let headline = match record.status.as_str() {
            "completed" => t!("tui.task.completed", task = name),
            "failed" => t!("tui.task.failed", task = name),
            "stopped" => t!("tui.task.stopped", task = name),
            "interrupted" => t!("tui.task.interrupted", task = name),
            status => return Err(format!("Nonterminal task notification: {status}")),
        }
        .into_owned();
        (
            headline,
            if record.status == "completed" {
                ToolUiPhase::Succeeded
            } else {
                ToolUiPhase::Failed
            },
        )
    } else {
        (
            t!("tui.tool.result.execute_done").into_owned(),
            ToolUiPhase::Succeeded,
        )
    };
    let mut metadata = serde_json::Map::new();
    metadata.insert("backgroundTask".into(), task.clone());
    metadata.insert(
        "backgroundTaskOutput".into(),
        json!({ "text": output.text, "truncated": output.truncated }),
    );
    let tool_call_id = if notice {
        let event_id = record
            .terminal_event_id
            .ok_or("Missing task notification event ID")?;
        metadata.insert(
            "taskNotification".into(),
            json!({
                "eventId": event_id, "origin": "background-task", "restored": restored,
                "outputError": output_error,
            }),
        );
        format!("task-notice:{event_id}")
    } else {
        record.tool_call_id
    };
    let mut details = vec![record.id, record.output_path];
    if let Some(model) = record.model {
        details.push(t!("tui.tool.detail.model", model = model).into_owned());
    }
    if let Some(code) = record.exit_code {
        details.push(format!("exit_code: {code}"));
    }
    for (key, value) in [
        ("sessionId", record.session_id),
        ("sessionTranscript", record.session_transcript),
        ("worktree_path", record.worktree_path),
        ("worktree_branch", record.worktree_branch),
    ] {
        if let Some(value) = value {
            details.push(format!("{key}: {value}"));
        }
    }

    if let Some(error) = output_error {
        details.push(error.to_string());
    }
    let detail = record.final_output_preview.unwrap_or(record.input);
    let content = format!(
        "{headline}: {detail}\n{}\n{}",
        details.join("\n"),
        output.text
    );
    Ok(ThreadMessage::with_tool_block(
        MessageRole::Agent,
        content,
        ToolUiBlock {
            metadata,
            tool_call_id: Some(tool_call_id),
            parent_tool_call_id: None,
            tool_name: record.kind,
            artifact: None,
            tool_card_headlines: None,
            phase,
            headline,
            detail_lines: details,
            image_paths: Vec::new(),
            video_paths: Vec::new(),
            args_excerpt: task
                .get("argumentsJson")
                .and_then(Value::as_str)
                .map(String::from),
            output_excerpt: Some(output.text.clone()),
            suppress_expand: None,
        },
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn task() -> Value {
        json!({
            "id": "task_000000000001", "toolCallId": "original-call", "kind": "execute",
            "status": "interrupted", "input": "build", "outputPath": "/tasks/output.log",
            "terminalEventId": "event-1", "elapsedMs": 1200,
        })
    }

    #[test]
    fn task_notification_metadata_survives_timeline_roundtrip() {
        let message = task_tool_message(
            &task(),
            &TaskOutput {
                text: "last output".into(),
                truncated: true,
                ..TaskOutput::default()
            },
            true,
            true,
            Some("Missing output file"),
        )
        .unwrap();
        let snapshots = crate::rewind::conversation_snapshots(
            &[message],
            &std::collections::HashMap::new(),
            None,
        );
        let encoded = serde_json::to_string(&snapshots).unwrap();
        let decoded: Vec<crate::rewind::ConversationMessageSnapshot> =
            serde_json::from_str(&encoded).unwrap();
        let (restored, _) = crate::rewind::restore_conversation(&decoded);
        let block = restored[0].tool_block.as_ref().unwrap();
        assert_eq!(block.tool_call_id.as_deref(), Some("task-notice:event-1"));
        assert_eq!(
            block.metadata["backgroundTask"]["toolCallId"],
            "original-call"
        );
        assert_eq!(
            block.metadata["taskNotification"]["origin"],
            "background-task"
        );
        assert_eq!(
            block.metadata["taskNotification"]["outputError"],
            "Missing output file"
        );
        assert_eq!(block.metadata["backgroundTaskOutput"]["truncated"], true);
        assert_eq!(block.output_excerpt.as_deref(), Some("last output"));
    }

    #[test]
    fn task_output_tail_preserves_unicode_and_reports_truncation() {
        let mut output = TaskOutput::default();
        output.append(&"😀".repeat(16_384));
        assert!(!output.truncated);
        output.append("終");
        assert!(output.truncated);
        assert_eq!(output.text.chars().count(), 16_384);
        assert!(output.text.ends_with('終'));
    }

    #[test]
    fn task_output_continues_restored_previews_across_utf8_evictions() {
        let mut output: TaskOutput = serde_json::from_value(json!({
            "text": "界🚀", "truncated": true,
        }))
        .unwrap();
        output.append(&"x".repeat(MAX_TASK_OUTPUT_CHARS - 2));
        assert!(output.text.starts_with("界🚀"));
        assert!(output.truncated);

        output.append("é");
        assert!(output.text.starts_with('🚀'));
        output.append("ab");
        assert_eq!(
            output.text,
            format!("{}éab", "x".repeat(MAX_TASK_OUTPUT_CHARS - 3))
        );

        output.append(&"終".repeat(MAX_TASK_OUTPUT_CHARS));
        output.append("a");
        assert_eq!(
            output.text,
            format!("{}a", "終".repeat(MAX_TASK_OUTPUT_CHARS - 1))
        );
    }

    #[test]
    fn task_output_append_handles_mixed_utf8_boundaries_and_oversized_chunks() {
        let mut output = TaskOutput::default();
        output.append("");
        assert!(!output.truncated);
        assert!(output.text.is_empty());

        // Oversized single ASCII chunk truncates in one pass without panic.
        let big_ascii = format!("{}{}", "a".repeat(20_000), "XYZ");
        output.append(&big_ascii);
        assert!(output.truncated);
        assert_eq!(output.text.len(), MAX_TASK_OUTPUT_CHARS);
        assert!(output.text.ends_with("XYZ"));

        // Mixed 1/2/3/4-byte UTF-8 incremental appends stay on valid UTF-8 char boundaries.
        let mut mixed = TaskOutput::default();
        for i in 0..4_200 {
            mixed.append(if i % 2 == 0 {
                "aé終😀"
            } else {
                "β中🚀z"
            });
        }
        assert!(mixed.truncated);
        assert_eq!(mixed.text.chars().count(), MAX_TASK_OUTPUT_CHARS);
        assert!(mixed.text.ends_with("β中🚀z"));

        // Oversized multibyte chunk appended to non-empty buffer marks truncated even at exact cap.
        let mut exact_overwrite = TaskOutput::default();
        exact_overwrite.append("prefix");
        exact_overwrite.append(&"終".repeat(MAX_TASK_OUTPUT_CHARS));
        assert!(exact_overwrite.truncated);
        assert_eq!(exact_overwrite.text.chars().count(), MAX_TASK_OUTPUT_CHARS);
        assert!(exact_overwrite.text.starts_with('終'));
    }

    #[test]
    fn task_notifications_require_terminal_state_and_identity() {
        let mut value = task();
        value["status"] = json!("running");
        assert!(task_tool_message(&value, &TaskOutput::default(), true, false, None).is_err());
        value["status"] = json!("completed");
        value.as_object_mut().unwrap().remove("terminalEventId");
        assert!(task_tool_message(&value, &TaskOutput::default(), true, false, None).is_err());
    }
}
