//! TUI slash command helpers.

use crate::{locale, mcp_types::McpDiscoveredPrompt, tui::TuiShell, view::InputSuggestion};
use rust_i18n::t;

#[derive(Debug, Default)]
pub(crate) struct SlashState {
    pub(crate) prompt_commands: Vec<PromptSlashCommand>,
    pub(crate) suggestions: Vec<InputSuggestion>,
    pub(crate) selected_suggestion: usize,
    pub(crate) dismissed_input: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct PromptSlashCommand {
    pub(crate) alias: String,
    pub(crate) server: String,
    pub(crate) prompt: McpDiscoveredPrompt,
}

const BUILTIN_SLASH_COMMANDS: &[&str] = &[
    "/help",
    "/clear",
    "/new",
    "/quit",
    "/exit",
    "/continue",
    "/model",
    "/compact",
    "/session",
    "/rewind",
    "/fork",
    "/subagent",
    "/image",
    "/mcp",
    "/hook",
    "/rule",
    "/skill",
    "/extension",
    "/automation",
    "/task",
    "/git",
    "/log",
    "/language",
    "/approval",
    "/remote",
    "/tui",
];

pub(crate) fn current_query(input: &str) -> Option<&str> {
    if input.contains('\n') {
        return None;
    }
    let trimmed = input.trim_start();
    if !trimmed.starts_with('/') {
        return None;
    }
    Some(trimmed)
}

/// Zero-allocation case-insensitive prefix match (ASCII fast path with Unicode lowercase fallback).
fn starts_with_case_insensitive(value: &str, prefix: &str) -> bool {
    if value.is_ascii() && prefix.is_ascii() {
        return value.len() >= prefix.len()
            && value.as_bytes()[..prefix.len()].eq_ignore_ascii_case(prefix.as_bytes());
    }
    let mut value_chars = value.chars().flat_map(char::to_lowercase);
    for prefix_ch in prefix.chars().flat_map(char::to_lowercase) {
        if value_chars.next() != Some(prefix_ch) {
            return false;
        }
    }
    true
}

/// Zero-allocation case-insensitive equality (ASCII fast path with Unicode lowercase fallback).
fn eq_case_insensitive(left: &str, right: &str) -> bool {
    if left.is_ascii() && right.is_ascii() {
        return left.eq_ignore_ascii_case(right);
    }
    left.chars()
        .flat_map(char::to_lowercase)
        .eq(right.chars().flat_map(char::to_lowercase))
}

/// Checks whether `"/{name}"` starts with `query` case-insensitively without allocating `"/{name}"`.
fn slash_prefixed_starts_with_case_insensitive(name: &str, query: &str) -> bool {
    if query.is_empty() {
        return true;
    }
    let Some(rest) = query.strip_prefix('/') else {
        return false;
    };
    starts_with_case_insensitive(name, rest)
}

/// Checks whether `"/{name}"` equals `target` case-insensitively without allocating `"/{name}"`.
fn slash_prefixed_eq_case_insensitive(name: &str, target: &str) -> bool {
    let Some(rest) = target.strip_prefix('/') else {
        return false;
    };
    eq_case_insensitive(name, rest)
}

fn matches_contextual_command(query: &str, command: &str) -> bool {
    query.eq_ignore_ascii_case(command)
        || (query.len() > command.len()
            && query.is_char_boundary(command.len())
            && query[..command.len()].eq_ignore_ascii_case(command)
            && query[command.len()..].starts_with(' '))
}

pub(crate) fn compute_suggestions(shell: &mut TuiShell, query: &str) -> Vec<InputSuggestion> {
    let mut suggestions = BUILTIN_SLASH_COMMANDS
        .iter()
        .copied()
        .filter(|cmd| *cmd != "/continue" || shell.can_continue_last_turn())
        .filter(|cmd| starts_with_case_insensitive(cmd, query))
        .map(command_suggestion)
        .collect::<Vec<_>>();

    suggestions.extend(prompt_alias_suggestions(shell, query));
    suggestions.extend(skill_alias_suggestions(shell, query));

    if suggestions.is_empty() {
        suggestions = contextual_suggestions(shell, query);
    }

    suggestions
}

fn command_suggestion(command: &str) -> InputSuggestion {
    InputSuggestion {
        label: command.to_string(),
        replacement: command_replacement(command),
        summary: String::new(),
        details: Vec::new(),
    }
}

fn command_replacement(command: &str) -> String {
    match command {
        "/model" | "/session" | "/rewind" | "/fork" | "/subagent" | "/image" | "/mcp" | "/hook"
        | "/automation" | "/task" | "/git" | "/log" | "/language" | "/approval" | "/remote"
        | "/tui" | "/extension" => {
            format!("{} ", command)
        }
        _ => command.to_string(),
    }
}

/// A single match shows usage for the primary command. Keep the full query as the
/// replacement so accepting the suggestion preserves arguments already typed.
fn primary_help_suggestion(primary: &str, query: &str) -> InputSuggestion {
    InputSuggestion {
        label: primary.to_string(),
        replacement: query.to_string(),
        summary: String::new(),
        details: Vec::new(),
    }
}

fn contextual_suggestions(shell: &mut TuiShell, query: &str) -> Vec<InputSuggestion> {
    if matches_contextual_command(query, "/model") {
        return vec![primary_help_suggestion("/model", query)];
    }

    if shell.can_continue_last_turn() && matches_contextual_command(query, "/continue") {
        return vec![primary_help_suggestion("/continue", query)];
    }

    if matches_contextual_command(query, "/session") {
        return vec![primary_help_suggestion("/session", query)];
    }

    if matches_contextual_command(query, "/rewind") {
        return vec![primary_help_suggestion("/rewind", query)];
    }
    if matches_contextual_command(query, "/fork") {
        return vec![primary_help_suggestion("/fork", query)];
    }

    if matches_contextual_command(query, "/subagent") {
        return vec![primary_help_suggestion("/subagent", query)];
    }

    if matches_contextual_command(query, "/image") {
        return vec![primary_help_suggestion("/image", query)];
    }

    if matches_contextual_command(query, "/mcp") {
        return vec![primary_help_suggestion("/mcp", query)];
    }

    if matches_contextual_command(query, "/hook") {
        return vec![primary_help_suggestion("/hook", query)];
    }

    if matches_contextual_command(query, "/rule") {
        return vec![primary_help_suggestion("/rule", query)];
    }

    if matches_contextual_command(query, "/skill") {
        return vec![primary_help_suggestion("/skill", query)];
    }

    if matches_contextual_command(query, "/extension") {
        return vec![primary_help_suggestion("/extension", query)];
    }

    if matches_contextual_command(query, "/automation") {
        return vec![primary_help_suggestion("/automation", query)];
    }

    if matches_contextual_command(query, "/task") {
        return vec![primary_help_suggestion("/task", query)];
    }

    if matches_contextual_command(query, "/git") {
        return vec![primary_help_suggestion("/git", query)];
    }

    if matches_contextual_command(query, "/log") {
        return vec![primary_help_suggestion("/log", query)];
    }

    if matches_contextual_command(query, "/language") {
        return vec![primary_help_suggestion("/language", query)];
    }
    if matches_contextual_command(query, "/approval") {
        return vec![primary_help_suggestion("/approval", query)];
    }
    if matches_contextual_command(query, "/remote") {
        return vec![primary_help_suggestion("/remote", query)];
    }
    if matches_contextual_command(query, "/tui") {
        return vec![primary_help_suggestion("/tui", query)];
    }

    Vec::new()
}

fn skill_alias_suggestions(shell: &mut TuiShell, query: &str) -> Vec<InputSuggestion> {
    shell
        .enabled_skill_entries()
        .filter_map(|entry| {
            if !slash_prefixed_starts_with_case_insensitive(&entry.source.name, query)
                || is_reserved_skill_name(shell, &entry.source.name)
            {
                return None;
            }
            let alias = skill_slash_alias(&entry.source.name);
            Some(InputSuggestion {
                label: alias.clone(),
                replacement: format!("{} ", alias),
                summary: entry.source.description.clone(),
                details: vec![format!("path: {}", entry.source.path.display())],
            })
        })
        .collect()
}

fn prompt_alias_suggestions(shell: &mut TuiShell, query: &str) -> Vec<InputSuggestion> {
    shell
        .prompt_slash_commands()
        .iter()
        .filter(|command| starts_with_case_insensitive(&command.alias, query))
        .map(prompt_suggestion)
        .collect()
}

pub(crate) fn strip_command_prefix<'a>(message: &'a str, command: &str) -> &'a str {
    let trimmed = message.trim_start();
    if trimmed.len() >= command.len()
        && trimmed.is_char_boundary(command.len())
        && trimmed[..command.len()].eq_ignore_ascii_case(command)
        && trimmed[command.len()..]
            .chars()
            .next()
            .is_none_or(char::is_whitespace)
    {
        trimmed[command.len()..].trim()
    } else {
        ""
    }
}

pub(crate) fn resolve_prompt_slash_command(
    shell: &TuiShell,
    command: &str,
) -> Option<PromptSlashCommand> {
    let trimmed = command.trim();
    shell
        .prompt_slash_commands()
        .iter()
        .find(|candidate| eq_case_insensitive(&candidate.alias, trimmed))
        .cloned()
}

pub(crate) fn resolve_skill_slash_command(shell: &TuiShell, command: &str) -> Option<String> {
    let trimmed = command.trim();
    shell.enabled_skill_entries().find_map(|entry| {
        if slash_prefixed_eq_case_insensitive(&entry.source.name, trimmed)
            && !is_reserved_skill_name(shell, &entry.source.name)
        {
            Some(entry.source.name.clone())
        } else {
            None
        }
    })
}

pub(crate) fn prompt_slash_alias(server: &str, prompt_name: &str) -> String {
    format!("/{}_{}", server, prompt_name)
}

pub(crate) fn skill_slash_alias(skill_name: &str) -> String {
    format!("/{}", skill_name)
}

fn is_reserved_skill_name(shell: &TuiShell, skill_name: &str) -> bool {
    BUILTIN_SLASH_COMMANDS
        .iter()
        .any(|reserved| slash_prefixed_eq_case_insensitive(skill_name, reserved))
        || shell
            .prompt_slash_commands()
            .iter()
            .any(|command| slash_prefixed_eq_case_insensitive(skill_name, &command.alias))
}

fn prompt_suggestion(command: &PromptSlashCommand) -> InputSuggestion {
    let PromptSlashCommand {
        alias,
        server,
        prompt,
    } = command;
    let replacement = if prompt.arguments.is_empty() {
        alias.clone()
    } else {
        format!("{} ", alias)
    };

    let required_args = prompt
        .arguments
        .iter()
        .filter(|argument| argument.required)
        .map(|argument| argument.name.as_str())
        .collect::<Vec<_>>();
    let summary = prompt
        .description
        .clone()
        .or_else(|| prompt.title.clone())
        .unwrap_or_else(|| {
            if prompt.arguments.is_empty() {
                "MCP prompt".to_string()
            } else {
                t!(
                    "tui.slash.prompt_args_count",
                    count = prompt.arguments.len()
                )
                .into_owned()
            }
        });

    let mut details = vec![format!("server: {}", server)];
    if !required_args.is_empty() {
        details.push(
            t!(
                "tui.slash.prompt_required_args",
                args = required_args.join(", ")
            )
            .into_owned(),
        );
    } else if !prompt.arguments.is_empty() {
        details.push(
            t!(
                "tui.slash.prompt_optional_args",
                count = prompt.arguments.len()
            )
            .into_owned(),
        );
    }

    InputSuggestion {
        label: alias.clone(),
        replacement,
        summary,
        details,
    }
}

pub(crate) fn help_text(can_continue_last_turn: bool) -> String {
    let mut lines = vec![
        t!("tui.help.available_commands").into_owned(),
        "- /help".to_string(),
        "- /clear".to_string(),
        "- /new".to_string(),
        "- /quit".to_string(),
        "- /exit".to_string(),
    ];

    if can_continue_last_turn {
        lines.push("- /continue".to_string());
    }

    lines.extend([
        "- /model [list|use <name>|add|remove <name>|effort <token>|thinking <on|off>|tier <id|default|off>|mode <id|default|off>]".to_string(),
        "- /compact".to_string(),
        "- /session".to_string(),
        "- /session load [id|title]".to_string(),
        "- /rewind".to_string(),
        "- /rewind <index> [new_message]".to_string(),
        "- /fork".to_string(),
        "- /subagent [list|open <session_id>|close]".to_string(),
        "- /image <path> [prompt]".to_string(),
        "- /image pick".to_string(),
        "- /image clear".to_string(),
        "- /mcp [list|add|inspect|tools|resources|prompts]".to_string(),
        "- /hook [list|add]".to_string(),
        "- /<server>_<prompt> [args_json | user_message]".to_string(),
        "- /rule".to_string(),
        "- /skill".to_string(),
        "- /extension [marketplace|list|import <zip>|remove <id>]".to_string(),
        "- /automation [list|run <id|title>|toggle <id|title> [on|off]]".to_string(),
        "- /task [list|run <key|label>]".to_string(),
        "- /git [status|worktrees]".to_string(),
        t!("tui.help.skill_usage").into_owned(),
        t!("tui.help.log_variants").into_owned(),
        format!("- /language [{}]", locale::available_ui_locales_csv()),
        "- /approval [default|bypass-approval]".to_string(),
        "- /remote [enable|disable|status|config|pair|list|rename|revoke]".to_string(),
        "- /tui [inline|fullscreen]".to_string(),
        "".to_string(),
        t!("tui.help.notes_header").into_owned(),
    ]);

    if can_continue_last_turn {
        lines.push(t!("tui.help.continue").into_owned());
    }

    lines.extend([
        t!("tui.session.help.open_selector").into_owned(),
        t!("tui.session.help.rewind").into_owned(),
        t!("tui.session.help.fork").into_owned(),
        t!("tui.help.subagents").into_owned(),
        t!("tui.help.image_pick").into_owned(),
        t!("tui.help.image_queue").into_owned(),
        t!("tui.help.file_reference").into_owned(),
        crate::locale::product_text("tui.help.mcp_add").into_owned(),
        t!("tui.help.hooks_add").into_owned(),
        t!("tui.help.model_add").into_owned(),
        t!("tui.help.mcp_prompt_alias").into_owned(),
        t!("tui.help.mcp_prompt_form").into_owned(),
        t!("tui.help.rules").into_owned(),
        t!("tui.help.skills").into_owned(),
        t!("tui.help.extensions").into_owned(),
        t!("tui.help.marketplace").into_owned(),
        t!("tui.help.automation").into_owned(),
        t!("tui.help.task").into_owned(),
        t!("tui.help.git").into_owned(),
        t!("tui.help.skill_alias").into_owned(),
        t!("tui.help.mcp_server_optional").into_owned(),
        t!("tui.help.log").into_owned(),
        t!("tui.help.language").into_owned(),
        t!("tui.help.approval").into_owned(),
        t!("tui.help.remote").into_owned(),
        t!("tui.tui.help").into_owned(),
        t!("tui.help.mouse").into_owned(),
        t!("tui.help.ctrl_o").into_owned(),
        "".to_string(),
        t!("tui.help.api_key_priority").into_owned(),
    ]);

    lines.join("\n")
}

pub(crate) fn handle_command(shell: &mut TuiShell, message: &str) {
    if shell.handle_prompt_alias_slash(message) {
        return;
    }

    let parts: Vec<&str> = message.split_whitespace().collect();
    let Some(cmd) = parts.first().copied() else {
        return;
    };

    match cmd.to_ascii_lowercase().as_str() {
        "/quit" | "/exit" => {
            shell.push_agent_message(crate::locale::product_text("tui.quit.message").into_owned());
            shell.request_quit();
        }
        "/help" => shell.push_agent_message(help_text(shell.can_continue_last_turn())),
        "/clear" | "/new" => shell.start_new_session_for_slash(),
        "/continue" => shell.handle_continue_slash(),
        "/model" => shell.handle_model_slash(&parts[1..]),
        "/compact" => shell.compact_history_for_slash(),
        "/session" => shell.handle_sessions_slash(message),
        "/rewind" => shell.handle_rewind_slash(message),
        "/fork" => shell.handle_fork_slash(message),
        "/subagent" => shell.handle_subagents_slash(message),
        "/image" => shell.handle_image_slash(message),
        "/mcp" => shell.handle_mcp_slash(message),
        "/hook" => shell.handle_hooks_slash(message),
        "/rule" => shell.handle_rules_slash(&parts[1..]),
        "/skill" => shell.handle_skills_slash(&parts[1..]),
        "/extension" => shell.handle_extensions_slash(message),
        "/automation" => shell.handle_automation_slash(&parts[1..]),
        "/task" => shell.handle_task_slash(&parts[1..]),
        "/git" => shell.handle_git_slash(&parts[1..]),
        "/log" => shell.handle_log_slash(&parts[1..]),
        "/language" => shell.handle_language_slash(&parts[1..]),
        "/approval" => shell.handle_approval_slash(&parts[1..]),
        "/remote" => shell.handle_remote_slash(&parts[1..]),
        "/tui" => shell.handle_tui_slash(&parts[1..]),
        _ => {
            if !shell.handle_skill_alias_slash(message) {
                shell.push_agent_message(t!("tui.slash.unknown_command").into_owned());
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::daemon::{
        client::DaemonClient,
        ws::test_support::{
            SERVER_OPCODE_CLOSE, SERVER_OPCODE_TEXT, accept_ws_handshake, read_client_frame,
            write_server_frame,
        },
    };
    use serde_json::{Value, json};
    use std::{net::TcpListener, thread};

    fn spawn_test_shell() -> (TuiShell, thread::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            accept_ws_handshake(&mut socket).unwrap();
            loop {
                let Ok(frame) = read_client_frame(&mut socket) else {
                    break;
                };
                if frame.opcode == SERVER_OPCODE_CLOSE {
                    break;
                }
                let req: Value = serde_json::from_slice(&frame.payload).unwrap();
                let id = req["id"].as_u64().unwrap();
                let resp = json!({ "jsonrpc": "2.0", "id": id, "result": {} }).to_string();
                write_server_frame(&mut socket, SERVER_OPCODE_TEXT, resp.as_bytes(), true).unwrap();
            }
        });
        let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
        (
            TuiShell::test_over_client(client, "sess-slash-test"),
            server,
        )
    }

    #[test]
    fn current_query_trims_leading_whitespace_and_rejects_multiline() {
        assert_eq!(current_query("/model"), Some("/model"));
        assert_eq!(current_query("  /Model"), Some("/Model"));
        assert_eq!(current_query("\t/help"), Some("/help"));
        assert_eq!(current_query("  hello /model"), None);
        assert_eq!(current_query("/model\nlist"), None);
    }

    #[test]
    fn help_text_includes_every_default_slash_command() {
        let text = help_text(true);
        for &cmd in BUILTIN_SLASH_COMMANDS {
            assert!(
                text.contains(cmd),
                "expected /help output to list {cmd}, got:\n{text}"
            );
        }
    }

    #[test]
    fn slash_autocomplete_matches_case_insensitively_and_splits_tab_from_enter() {
        let (mut shell, server) = spawn_test_shell();
        let initial_messages = shell.view_model().messages.len();

        shell.insert_text_at_cursor("  /Mod");
        shell.refresh_suggestions();
        let labels: Vec<String> = shell
            .view_model()
            .slash_suggestions
            .iter()
            .map(|item| item.label.clone())
            .collect();
        assert_eq!(labels, ["/model"]);

        shell.complete_selected_suggestion();
        assert_eq!(shell.view_model().input.as_ref(), "/model ");
        assert_eq!(shell.view_model().messages.len(), initial_messages);

        shell.move_cursor_end();
        while !shell.view_model().input.is_empty() {
            shell.backspace_at_cursor();
        }
        shell.insert_text_at_cursor("/Model add");
        shell.refresh_suggestions();
        assert_eq!(shell.view_model().slash_suggestions.len(), 1);
        assert_eq!(shell.view_model().slash_suggestions[0].label, "/model");
        shell.complete_selected_suggestion();
        assert_eq!(shell.view_model().input.as_ref(), "/Model add");
        assert_eq!(shell.view_model().messages.len(), initial_messages);

        shell.move_cursor_end();
        while !shell.view_model().input.is_empty() {
            shell.backspace_at_cursor();
        }
        shell.insert_text_at_cursor("  /Help");
        shell.refresh_suggestions();
        assert_eq!(shell.view_model().slash_suggestions.len(), 1);
        assert_eq!(shell.view_model().slash_suggestions[0].label, "/help");
        shell.complete_selected_suggestion();
        assert_eq!(shell.view_model().input.as_ref(), "/help");
        assert_eq!(shell.view_model().messages.len(), initial_messages);

        shell.apply_selected_suggestion();
        let vm = shell.view_model();
        assert!(
            vm.messages.len() > initial_messages,
            "Enter on completed /help should execute the command"
        );
        let help_msg = &vm.messages.last().unwrap().content;
        for cmd in ["/exit", "/approval", "/remote", "/tui"] {
            assert!(
                help_msg.contains(cmd),
                "expected /help reply to include {cmd}, got:\n{help_msg}"
            );
        }

        drop(shell);
        server.join().unwrap();
    }

    #[test]
    fn strip_command_prefix_handles_mixed_case_and_word_boundaries() {
        assert_eq!(strip_command_prefix("  /Mcp add", "/mcp"), "add");
        assert_eq!(
            strip_command_prefix("/Extension marketplace demo", "/extension"),
            "marketplace demo"
        );
        assert_eq!(strip_command_prefix("/modelx foo", "/model"), "");
    }

    #[test]
    fn mixed_case_commands_and_aliases_preserve_arguments_and_resolve() {
        use crate::mcp_types::McpDiscoveredPrompt;

        let (mut shell, server) = spawn_test_shell();

        handle_command(&mut shell, "/Image clear");
        let last_msg = shell.view_model().messages.last().unwrap().content.clone();
        assert_eq!(
            last_msg,
            t!("tui.image_queue.cleared", count = 0).into_owned()
        );

        handle_command(&mut shell, "/Fork extra");
        assert!(!shell.is_fork_picker_active());
        let fork_msg = shell.view_model().messages.last().unwrap().content.clone();
        assert_eq!(fork_msg, t!("tui.session.fork.usage").into_owned());

        shell.set_test_prompt_slash_commands(vec![PromptSlashCommand {
            alias: "/Demo_ÜberPrompt".to_string(),
            server: "demo".to_string(),
            prompt: McpDiscoveredPrompt {
                name: "ÜberPrompt".to_string(),
                title: None,
                description: None,
                arguments: Vec::new(),
            },
        }]);
        let resolved_prompt = resolve_prompt_slash_command(&shell, "/demo_überprompt");
        assert!(resolved_prompt.is_some());
        assert_eq!(resolved_prompt.unwrap().alias, "/Demo_ÜberPrompt");

        shell.set_test_skill_entries(vec![crate::skills::SkillEntry {
            source: crate::skills::SkillSource {
                id: "skill-1".to_string(),
                scope: crate::skills::SkillScope::Workspace,
                root_kind: crate::skills::SkillRootKind::Extension,
                name: "Audit".to_string(),
                description: "Demo skill".to_string(),
                short_label: "skills/audit/SKILL.md".to_string(),
                path: std::path::PathBuf::from("skills/audit/SKILL.md"),
            },
            enabled: true,
            content: String::new(),
            preview: crate::skills::SkillPreview {
                excerpt: String::new(),
                truncated: false,
            },
        }]);
        let resolved_skill = resolve_skill_slash_command(&shell, "/audit");
        assert_eq!(resolved_skill.as_deref(), Some("Audit"));

        drop(shell);
        server.join().unwrap();
    }

    #[test]
    fn zero_alloc_case_insensitive_matchers_handle_ascii_and_unicode() {
        assert!(starts_with_case_insensitive("/model", "/MOD"));
        assert!(!starts_with_case_insensitive("/mod", "/model"));
        assert!(starts_with_case_insensitive(
            "/Demo_ÜberPrompt",
            "/demo_über"
        ));
        assert!(!starts_with_case_insensitive("/Demo_ÜberPrompt", "/demo_x"));
        assert!(eq_case_insensitive("/Demo_ÜberPrompt", "/demo_überprompt"));
        assert!(slash_prefixed_starts_with_case_insensitive("Audit", "/aud"));
        assert!(slash_prefixed_starts_with_case_insensitive("Audit", ""));
        assert!(!slash_prefixed_starts_with_case_insensitive("Audit", "aud"));
        assert!(slash_prefixed_eq_case_insensitive("Audit", "/AUDIT"));
    }
}
