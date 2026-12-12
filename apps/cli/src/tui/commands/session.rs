use super::super::image_paths::{is_supported_image_path, parse_image_path_and_prompt};
use super::super::*;

impl TuiShell {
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
}
