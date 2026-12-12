use super::super::image_paths::trim_wrapped_quotes;
use super::super::*;
use super::split_first_token;

impl TuiShell {
    pub(crate) fn handle_rules_slash(&mut self, args: &[&str]) {
        if !args.is_empty() {
            self.push_agent_message(t!("tui.rules.usage").into_owned());
            return;
        }

        if let Err(err) = self.refresh_rules_from_disk() {
            self.messages.push(ThreadMessage {
                role: MessageRole::Agent,
                content: t!("tui.rules.read_failed", err = err).into_owned(),
                tool_block: None,
            });
            return;
        }

        self.open_rules_form();
        self.messages.push(ThreadMessage {
            role: MessageRole::Agent,
            content: t!("tui.rules.opened").into_owned(),
            tool_block: None,
        });
    }

    pub(crate) fn handle_skills_slash(&mut self, args: &[&str]) {
        if !args.is_empty() {
            self.push_agent_message(t!("tui.skills.usage").into_owned());
            return;
        }

        if let Err(err) = self.refresh_skills_from_disk() {
            self.messages.push(ThreadMessage {
                role: MessageRole::Agent,
                content: t!("tui.skills.read_failed", err = err).into_owned(),
                tool_block: None,
            });
            return;
        }

        self.open_skills_form();
        self.messages.push(ThreadMessage {
            role: MessageRole::Agent,
            content: t!("tui.skills.opened").into_owned(),
            tool_block: None,
        });
    }

    pub(crate) fn handle_extensions_slash(&mut self, message: &str) {
        let tail = message
            .strip_prefix("/extension")
            .map(str::trim)
            .unwrap_or("");
        if tail.is_empty() {
            if let Err(err) = self.refresh_extensions_from_disk() {
                self.push_agent_message(t!("tui.extensions.read_failed", err = err).into_owned());
                return;
            }

            self.open_extensions_form();
            self.push_agent_message(t!("tui.extensions.opened").into_owned());
            return;
        }

        let Some(subcommand) = tail.split_whitespace().next() else {
            self.push_agent_message(t!("tui.extensions.usage").into_owned());
            return;
        };

        match subcommand {
            // Two-level marketplace TUI (list → detail) over the configured sources.
            "marketplace" => {
                let query = tail
                    .strip_prefix("marketplace")
                    .map(str::trim)
                    .unwrap_or("");
                self.open_marketplace_view(if query.is_empty() { None } else { Some(query) });
            }
            "list" if tail == "list" => match self.refresh_extensions_from_disk() {
                Ok(()) => {
                    self.push_agent_message(format_extension_list_message(self.extension_entries()))
                }
                Err(err) => self
                    .push_agent_message(t!("tui.extensions.read_failed", err = err).into_owned()),
            },
            "import" => {
                let raw_path = tail.strip_prefix("import").map(str::trim).unwrap_or("");
                let archive_path = trim_wrapped_quotes(raw_path);
                if archive_path.is_empty() {
                    self.push_agent_message(t!("tui.extensions.usage").into_owned());
                    return;
                }

                let archive_bytes = match fs::read(archive_path) {
                    Ok(bytes) => bytes,
                    Err(err) => {
                        self.push_agent_message(
                            t!("tui.extensions.import_read_failed", err = err).into_owned(),
                        );
                        return;
                    }
                };

                let file_name = Path::new(archive_path)
                    .file_name()
                    .and_then(|value| value.to_str())
                    .map(|value| value.to_string());

                match self
                    .runtime
                    .import_extension_archive(&archive_bytes, file_name.as_deref())
                {
                    Ok(extension) => {
                        if let Err(err) = self.refresh_extensions_from_disk() {
                            self.push_agent_message(
                                t!("tui.extensions.refresh_failed", err = err).into_owned(),
                            );
                            return;
                        }

                        logging::log_event(&format!(
                            "[extensions] import ok id={} version={}",
                            extension.id, extension.version
                        ));
                        self.push_agent_message(format!(
                            "{}\nid: {}\nversion: {}",
                            t!("tui.extensions.imported", name = extension.display_name),
                            extension.id,
                            extension.version,
                        ));
                    }
                    Err(err) => {
                        logging::log_event(&format!("[extensions] import failed: {}", err));
                        self.push_agent_message(
                            t!("tui.extensions.import_failed", err = err).into_owned(),
                        );
                    }
                }
            }
            "remove" => {
                let id = tail.strip_prefix("remove").map(str::trim).unwrap_or("");
                if id.is_empty() {
                    self.push_agent_message(t!("tui.extensions.usage").into_owned());
                    return;
                }

                match self.runtime.delete_extension(id) {
                    Ok(()) => {
                        if let Err(err) = self.refresh_extensions_from_disk() {
                            self.push_agent_message(
                                t!("tui.extensions.refresh_failed", err = err).into_owned(),
                            );
                            return;
                        }

                        self.push_agent_message(t!("tui.extensions.removed", id = id).into_owned());
                    }
                    Err(err) => {
                        self.push_agent_message(
                            t!("tui.extensions.remove_failed", err = err).into_owned(),
                        );
                    }
                }
            }
            _ => self.push_agent_message(t!("tui.extensions.usage").into_owned()),
        }
    }

    pub(crate) fn handle_skill_alias_slash(&mut self, message: &str) -> bool {
        let Some((command, user_message)) = split_first_token(message) else {
            return false;
        };
        let Some(skill_name) = slash::resolve_skill_slash_command(self, command) else {
            return false;
        };

        self.activate_skill_slash(&skill_name, user_message);
        true
    }

    fn activate_skill_slash(&mut self, skill_name: &str, user_message: &str) {
        let Some(skill) = self.find_enabled_skill_entry(skill_name) else {
            self.push_agent_message(
                t!("tui.skills.activate_missing", name = skill_name).into_owned(),
            );
            return;
        };

        if self.runtime.is_busy() {
            self.messages.push(ThreadMessage {
                role: MessageRole::Agent,
                content: t!("tui.busy.pending_reply").into_owned(),
                tool_block: None,
            });
            return;
        }

        let payload = match self.runtime.resolve_active_skill(&skill.clone()) {
            Ok(payload) => payload,
            Err(err) => {
                self.push_agent_message(t!("tui.skills.activate_failed", err = err).into_owned());
                return;
            }
        };
        if let Err(err) = self.runtime.activate_skill(payload) {
            self.push_agent_message(t!("tui.skills.activate_failed", err = err).into_owned());
            return;
        }

        let user_turn = skills::build_activate_skill_user_turn(skill_name, user_message);
        let _ = self.submit_runtime_user_turn(user_turn, None);
    }

    pub(crate) fn handle_hooks_slash(&mut self, message: &str) {
        let tail = message.strip_prefix("/hook").map(str::trim).unwrap_or("");

        if tail.is_empty() || tail == "list" {
            self.push_hooks_overview();
            return;
        }

        if tail == "add" {
            self.open_hook_add_form();
            return;
        }

        self.push_hooks_usage();
    }
}

pub(super) fn format_extension_list_message(entries: &[CliExtensionEntry]) -> String {
    if entries.is_empty() {
        return t!("tui.extensions.list_empty").into_owned();
    }

    let mut lines = vec![t!("tui.extensions.list_header").into_owned()];
    for entry in entries {
        lines.push(format!("- {}", entry.display_name));
        lines.push(format!("  id: {}", entry.id));
        lines.push(format!("  version: {}", entry.version));
        if let Some(description) = entry
            .description
            .as_ref()
            .filter(|value| !value.trim().is_empty())
        {
            lines.push(format!("  description: {}", description));
        }
        if let Some(author) = entry
            .author
            .as_ref()
            .map(|value| value.name.trim())
            .filter(|value| !value.is_empty())
        {
            lines.push(format!("  author: {}", author));
        }
        if let Some(email) = entry
            .author
            .as_ref()
            .and_then(|value| value.email.as_deref())
            .map(str::trim)
            .filter(|value| !value.is_empty())
        {
            lines.push(format!("  email: {}", email));
        }
        if let Some(main) = entry.main.as_ref().filter(|value| !value.trim().is_empty()) {
            lines.push(format!("  main: {}", main));
        }
        if let Some(file_name) = entry
            .archive_file_name
            .as_ref()
            .filter(|value| !value.trim().is_empty())
        {
            lines.push(format!("  source: {}", file_name));
        }
    }

    lines.join("\n")
}
