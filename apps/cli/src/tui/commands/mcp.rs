use super::super::mcp_actions::{PromptTail, classify_prompt_tail, non_empty_opt};
use super::super::*;
use super::split_first_token;

impl TuiShell {
    pub(crate) fn handle_mcp_slash(&mut self, message: &str) {
        let tail = slash::strip_command_prefix(message, "/mcp");

        if tail.is_empty() || tail == "list" {
            self.push_mcp_overview();
            return;
        }

        if tail == "add" {
            self.open_mcp_add_form();
            self.messages.push(ThreadMessage {
                role: MessageRole::Agent,
                content: t!("tui.mcp.add_form_opened").into_owned(),
                sender: None,
                tool_block: None,
            });
            return;
        }

        if tail == "inspect" || tail.starts_with("inspect ") {
            let server = if tail == "inspect" {
                match self.resolve_default_mcp_server("inspect") {
                    Some(server) => server,
                    None => return,
                }
            } else {
                tail.strip_prefix("inspect ")
                    .unwrap_or_default()
                    .trim()
                    .to_string()
            };

            match self.runtime.inspect_mcp_server(&server) {
                Ok(inspection) => {
                    self.messages.push(ThreadMessage {
                        role: MessageRole::Agent,
                        content: format!(
                            "server: {}\ndisplay: {}\nprotocol: {}\npeer: {} {}\ncapabilities: tools={} resources={} prompts={}\ncounts: tools={} resources={} prompts={}",
                            inspection.name,
                            inspection.display_name,
                            inspection.protocol_version,
                            inspection.server_name,
                            inspection.server_version,
                            inspection.supports_tools,
                            inspection.supports_resources,
                            inspection.supports_prompts,
                            inspection.tools_count,
                            inspection.resources_count,
                            inspection.prompts_count,
                        ),
                        sender: None,
                        tool_block: None,
                    });
                }
                Err(err) => self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!("tui.mcp.inspect_failed", err = err).into_owned(),
                    sender: None,
                    tool_block: None,
                }),
            }
            return;
        }

        if tail == "tools" || tail.starts_with("tools ") {
            let server = if tail == "tools" {
                match self.resolve_default_mcp_server("tools") {
                    Some(server) => server,
                    None => return,
                }
            } else {
                tail.strip_prefix("tools ")
                    .unwrap_or_default()
                    .trim()
                    .to_string()
            };

            match self.runtime.list_mcp_tools(&server) {
                Ok(tools) if tools.is_empty() => self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!("tui.mcp.tools_empty", server = server).into_owned(),
                    sender: None,
                    tool_block: None,
                }),
                Ok(tools) => {
                    let count = tools.len();
                    let lines = tools
                        .into_iter()
                        .map(|tool| {
                            let desc = tool
                                .description
                                .unwrap_or_else(|| t!("tui.mcp.no_description").into_owned());
                            format!("- {}: {}", tool.name, desc)
                        })
                        .collect::<Vec<_>>()
                        .join("\n");
                    self.messages.push(ThreadMessage {
                        role: MessageRole::Agent,
                        content: format!(
                            "{}\n{}",
                            t!("cli.mcp.tools_header", count = count),
                            lines
                        ),
                        sender: None,
                        tool_block: None,
                    });
                }
                Err(err) => self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!("tui.mcp.tools_read_failed", err = err).into_owned(),
                    sender: None,
                    tool_block: None,
                }),
            }
            return;
        }

        if tail == "resources" || tail.starts_with("resources ") {
            let server = if tail == "resources" {
                match self.resolve_default_mcp_server("resources") {
                    Some(server) => server,
                    None => return,
                }
            } else {
                tail.strip_prefix("resources ")
                    .unwrap_or_default()
                    .trim()
                    .to_string()
            };

            match self.runtime.list_mcp_resources(&server) {
                Ok(resources) if resources.is_empty() => self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!("tui.mcp.resources_empty", server = server).into_owned(),
                    sender: None,
                    tool_block: None,
                }),
                Ok(resources) => {
                    let count = resources.len();
                    let lines = resources
                        .into_iter()
                        .map(|resource| format!("- {} ({})", resource.uri, resource.name))
                        .collect::<Vec<_>>()
                        .join("\n");
                    self.messages.push(ThreadMessage {
                        role: MessageRole::Agent,
                        content: format!(
                            "{}\n{}",
                            t!("cli.mcp.resources_header", count = count),
                            lines
                        ),
                        sender: None,
                        tool_block: None,
                    });
                }
                Err(err) => self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!("tui.mcp.resources_read_failed", err = err).into_owned(),
                    sender: None,
                    tool_block: None,
                }),
            }
            return;
        }

        if tail == "prompts" || tail.starts_with("prompts ") {
            let server = if tail == "prompts" {
                match self.resolve_default_mcp_server("prompts") {
                    Some(server) => server,
                    None => return,
                }
            } else {
                tail.strip_prefix("prompts ")
                    .unwrap_or_default()
                    .trim()
                    .to_string()
            };

            match self.runtime.list_mcp_prompts(&server) {
                Ok(prompts) if prompts.is_empty() => self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!("tui.mcp.prompts_empty", server = server).into_owned(),
                    sender: None,
                    tool_block: None,
                }),
                Ok(prompts) => {
                    let count = prompts.len();
                    let lines = prompts
                        .into_iter()
                        .map(|prompt| {
                            let desc = prompt
                                .description
                                .unwrap_or_else(|| t!("tui.mcp.no_description").into_owned());
                            format!("- {}: {}", prompt.name, desc)
                        })
                        .collect::<Vec<_>>()
                        .join("\n");
                    self.messages.push(ThreadMessage {
                        role: MessageRole::Agent,
                        content: format!(
                            "{}\n{}",
                            t!("cli.mcp.prompts_header", count = count),
                            lines
                        ),
                        sender: None,
                        tool_block: None,
                    });
                }
                Err(err) => self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!("tui.mcp.prompts_read_failed", err = err).into_owned(),
                    sender: None,
                    tool_block: None,
                }),
            }
            return;
        }

        if let Some(rest) = tail.strip_prefix("prompt ") {
            let tail = rest.trim();
            let (server, rest) = match split_first_token(tail) {
                Some((candidate_server, remainder))
                    if self.server_exists(candidate_server) && !remainder.is_empty() =>
                {
                    (candidate_server.to_string(), remainder)
                }
                _ => {
                    let server = match self.resolve_default_mcp_server("prompt") {
                        Some(server) => server,
                        None => return,
                    };
                    (server, tail)
                }
            };

            let Some((prompt_name, prompt_tail)) = split_first_token(rest) else {
                self.push_mcp_usage();
                return;
            };
            match self.resolve_mcp_prompt_definition(&server, prompt_name) {
                Ok(prompt_definition) => {
                    match classify_prompt_tail(&prompt_definition, prompt_tail) {
                        PromptTail::ArgsJson(args_json) => {
                            self.apply_mcp_prompt_command(
                                &server,
                                prompt_name,
                                Some(args_json),
                                None,
                            );
                        }
                        PromptTail::UserMessage(user_message)
                            if prompt_definition.arguments.is_empty() =>
                        {
                            self.apply_mcp_prompt_command(
                                &server,
                                prompt_name,
                                None,
                                Some(user_message),
                            );
                        }
                        PromptTail::Empty if prompt_definition.arguments.is_empty() => {
                            self.apply_mcp_prompt_command(&server, prompt_name, None, None);
                        }
                        PromptTail::Empty => {
                            self.open_mcp_prompt_form(&server, &prompt_definition, None);
                            self.messages.push(ThreadMessage {
                                role: MessageRole::Agent,
                                content: t!(
                                    "tui.bottom_form.prompt_opened",
                                    server = server,
                                    prompt = prompt_name
                                )
                                .into_owned(),
                                sender: None,
                                tool_block: None,
                            });
                        }
                        PromptTail::UserMessage(user_message) => {
                            self.open_mcp_prompt_form(
                                &server,
                                &prompt_definition,
                                Some(user_message),
                            );
                            self.messages.push(ThreadMessage {
                                role: MessageRole::Agent,
                                content: t!(
                                    "tui.bottom_form.prompt_opened",
                                    server = server,
                                    prompt = prompt_name
                                )
                                .into_owned(),
                                sender: None,
                                tool_block: None,
                            });
                        }
                    }
                }
                Err(err) => self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!("tui.mcp.prompt_args_read_failed", err = err).into_owned(),
                    sender: None,
                    tool_block: None,
                }),
            }
            return;
        }

        if let Some(rest) = tail.strip_prefix("tool call ") {
            let Some((server, rest)) = split_first_token(rest) else {
                self.push_mcp_usage();
                return;
            };
            let Some((tool, args_json)) = split_first_token(rest) else {
                self.push_mcp_usage();
                return;
            };
            match self
                .runtime
                .execute_mcp_tool(server, tool, non_empty_opt(args_json))
            {
                Ok(()) => {
                    let _ = self.apply_runtime_events();
                }
                Err(err) => self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!("tui.mcp.tool_call_failed", err = err).into_owned(),
                    sender: None,
                    tool_block: None,
                }),
            }
            return;
        }

        if let Some(rest) = tail.strip_prefix("resource attach ") {
            let Some((server, rest)) = split_first_token(rest) else {
                self.push_mcp_usage();
                return;
            };
            let uri = rest.trim();
            if uri.is_empty() {
                self.push_mcp_usage();
                return;
            }
            match self.runtime.attach_mcp_resource(server, uri) {
                Ok(label) => self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!(
                        "tui.mcp.resource_attached",
                        count = self.runtime.session().pending_mcp_resources().len(),
                        label = label
                    )
                    .into_owned(),
                    sender: None,
                    tool_block: None,
                }),
                Err(err) => self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!("tui.mcp.resource_attach_failed", err = err).into_owned(),
                    sender: None,
                    tool_block: None,
                }),
            }
            return;
        }

        if tail == "resource clear" {
            let cleared = self.runtime.clear_pending_mcp_resources();
            self.messages.push(ThreadMessage {
                role: MessageRole::Agent,
                content: t!("tui.mcp.resource_queue_cleared", count = cleared).into_owned(),
                sender: None,
                tool_block: None,
            });
            return;
        }

        self.push_mcp_usage();
    }

    pub(crate) fn handle_prompt_alias_slash(&mut self, message: &str) -> bool {
        let Some((command, rest)) = split_first_token(message) else {
            return false;
        };

        let Some(resolved) = slash::resolve_prompt_slash_command(self, command) else {
            return false;
        };

        let server = resolved.server;
        let prompt = resolved.prompt;

        match classify_prompt_tail(&prompt, rest) {
            PromptTail::ArgsJson(args_json) => {
                self.apply_mcp_prompt_command(&server, &prompt.name, Some(args_json), None);
            }
            PromptTail::UserMessage(user_message) if prompt.arguments.is_empty() => {
                self.apply_mcp_prompt_command(&server, &prompt.name, None, Some(user_message));
            }
            PromptTail::Empty if prompt.arguments.is_empty() => {
                self.apply_mcp_prompt_command(&server, &prompt.name, None, None);
            }
            PromptTail::Empty => {
                self.open_mcp_prompt_form(&server, &prompt, None);
                self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!(
                        "tui.bottom_form.prompt_opened",
                        server = server,
                        prompt = prompt.name
                    )
                    .into_owned(),
                    sender: None,
                    tool_block: None,
                });
            }
            PromptTail::UserMessage(user_message) => {
                self.open_mcp_prompt_form(&server, &prompt, Some(user_message));
                self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!(
                        "tui.bottom_form.prompt_opened",
                        server = server,
                        prompt = prompt.name
                    )
                    .into_owned(),
                    sender: None,
                    tool_block: None,
                });
            }
        }
        true
    }
}
