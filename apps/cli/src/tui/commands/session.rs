use super::super::image_paths::{is_supported_image_path, parse_image_path_and_prompt};
use super::super::*;

impl TuiShell {
    pub(crate) fn handle_sessions_slash(&mut self, message: &str) {
        let tail = slash::strip_command_prefix(message, "/session");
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
            sender: None,
            tool_block: None,
        });
    }

    pub(crate) fn handle_subagents_slash(&mut self, message: &str) {
        let tail = slash::strip_command_prefix(message, "/subagent");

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
            sender: None,
            tool_block: None,
        });
    }

    pub(crate) fn handle_image_slash(&mut self, message: &str) {
        let tail = slash::strip_command_prefix(message, "/image");

        if tail == "clear" {
            let cleared = self.runtime.clear_pending_images();
            self.messages.push(ThreadMessage {
                role: MessageRole::Agent,
                content: t!("tui.image_queue.cleared", count = cleared).into_owned(),
                sender: None,
                tool_block: None,
            });
            return;
        }

        if tail.is_empty() {
            self.messages.push(ThreadMessage {
                role: MessageRole::Agent,
                content: t!("tui.image.usage").into_owned(),
                sender: None,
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
                sender: None,
                tool_block: None,
            });
            return;
        }
        if !is_supported_image_path(raw_path) {
            self.messages.push(ThreadMessage {
                role: MessageRole::Agent,
                content: t!("tui.image.unsupported_type").into_owned(),
                sender: None,
                tool_block: None,
            });
            return;
        }
        if !Path::new(raw_path).exists() {
            self.messages.push(ThreadMessage {
                role: MessageRole::Agent,
                content: t!("tui.image.not_found", path = raw_path).into_owned(),
                sender: None,
                tool_block: None,
            });
            return;
        }

        if !prompt.is_empty() {
            if self.runtime.is_busy() {
                self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!("tui.busy.pending_reply").into_owned(),
                    sender: None,
                    tool_block: None,
                });
                return;
            }
            self.scroll_history_to_bottom();
            self.messages.push(ThreadMessage {
                role: MessageRole::User,
                content: t!("tui.user.attached_image", prompt = prompt, path = raw_path)
                    .into_owned(),
                sender: None,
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
            sender: None,
            tool_block: None,
        });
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
                sender: None,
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
}
