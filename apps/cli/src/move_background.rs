use std::time::{Duration, Instant};

use crate::view::{ThreadMessage, ToolUiPhase};

const MOVE_BACKGROUND_HINT_DELAY: Duration = Duration::from_secs(10);

pub(crate) fn is_moveable_background_tool_message(message: &ThreadMessage) -> bool {
    moveable_background_tool_call_id(message).is_some()
}

pub(crate) fn moveable_background_tool_call_id(message: &ThreadMessage) -> Option<&str> {
    let tool = message.tool_block.as_ref()?;
    if tool.tool_name != "execute"
        || tool.phase != ToolUiPhase::Running
        || tool.metadata.contains_key("backgroundTask")
        || tool.metadata.contains_key("taskNotification")
    {
        return None;
    }
    tool.tool_call_id
        .as_deref()
        .map(str::trim)
        .filter(|tool_call_id| !tool_call_id.is_empty())
}

#[cfg(test)]
pub(crate) fn first_moveable_background_tool_call_id(messages: &[ThreadMessage]) -> Option<&str> {
    messages.iter().find_map(moveable_background_tool_call_id)
}

#[derive(Default)]
pub(crate) struct MoveBackgroundHintState {
    target: Option<(String, Instant)>,
}

impl MoveBackgroundHintState {
    #[cfg(test)]
    pub(crate) fn sync(&mut self, messages: &[ThreadMessage], now: Instant) {
        self.sync_target(first_moveable_background_tool_call_id(messages), now);
    }

    pub(crate) fn sync_target(&mut self, target_id: Option<&str>, now: Instant) {
        if self.target_id() == target_id {
            return;
        }
        self.target = target_id.map(|tool_call_id| (tool_call_id.to_owned(), now));
    }

    pub(crate) fn visible(&self, now: Instant) -> bool {
        self.target.as_ref().is_some_and(|(_, started_at)| {
            now.duration_since(*started_at) >= MOVE_BACKGROUND_HINT_DELAY
        })
    }

    fn target_id(&self) -> Option<&str> {
        self.target
            .as_ref()
            .map(|(tool_call_id, _)| tool_call_id.as_str())
    }
}

#[cfg(test)]
mod tests {
    use serde_json::Map;

    use super::*;
    use crate::view::{MessageRole, ToolUiBlock};

    fn tool_message(tool_call_id: &str, tool_name: &str, phase: ToolUiPhase) -> ThreadMessage {
        ThreadMessage::with_tool_block(
            MessageRole::Agent,
            "",
            ToolUiBlock {
                metadata: Map::new(),
                tool_call_id: Some(tool_call_id.to_string()),
                parent_tool_call_id: None,
                tool_name: tool_name.to_string(),
                artifact: None,
                tool_card_headlines: None,
                phase,
                headline: String::new(),
                detail_lines: Vec::new(),
                image_paths: Vec::new(),
                video_paths: Vec::new(),
                args_excerpt: None,
                output_excerpt: None,
                suppress_expand: None,
            },
        )
    }

    #[test]
    fn selects_only_the_first_running_execute_call() {
        let messages = vec![
            tool_message("done", "execute", ToolUiPhase::Succeeded),
            tool_message("approval", "execute", ToolUiPhase::PendingApproval),
            tool_message("inner-shell", "shell", ToolUiPhase::Running),
            tool_message("inner-subagent", "subagent", ToolUiPhase::Running),
            tool_message("first", "execute", ToolUiPhase::Running),
            tool_message("second", "execute", ToolUiPhase::Running),
        ];
        assert_eq!(
            first_moveable_background_tool_call_id(&messages),
            Some("first")
        );
    }

    #[test]
    fn ignores_calls_that_are_already_backgrounded() {
        let mut message = tool_message("detached", "execute", ToolUiPhase::Running);
        message.tool_block.as_mut().expect("tool").metadata.insert(
            "backgroundTask".to_string(),
            serde_json::json!({ "id": "task" }),
        );
        assert_eq!(first_moveable_background_tool_call_id(&[message]), None);
    }

    #[test]
    fn changing_the_background_target_resets_the_hint_delay() {
        let now = Instant::now();
        let messages = vec![tool_message("call", "execute", ToolUiPhase::Running)];
        let mut state = MoveBackgroundHintState::default();
        state.sync(&messages, now);
        assert!(!state.visible(now + MOVE_BACKGROUND_HINT_DELAY / 2));
        assert!(state.visible(now + MOVE_BACKGROUND_HINT_DELAY));

        let next_messages = vec![tool_message("next", "execute", ToolUiPhase::Running)];
        state.sync(&next_messages, now + MOVE_BACKGROUND_HINT_DELAY);
        assert!(!state.visible(now + MOVE_BACKGROUND_HINT_DELAY));
        assert!(state.visible(now + MOVE_BACKGROUND_HINT_DELAY * 2));
    }
}
