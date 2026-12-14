//! TUI slash command helpers.

use crate::{
    locale,
    mcp_types::McpDiscoveredPrompt,
    tui::TuiShell,
    view::{InputSuggestion, MainInputMode},
};
use rust_i18n::t;

#[derive(Debug, Default)]
pub(crate) struct SlashState {
    pub(crate) commands: Vec<String>,
    pub(crate) prompt_commands: Vec<PromptSlashCommand>,
    pub(crate) suggestions: Vec<InputSuggestion>,
    pub(crate) selected_suggestion: usize,
    pub(crate) dismissed_input: Option<String>,
}

impl SlashState {
    pub(crate) fn new() -> Self {
        Self {
            commands: default_commands(),
            prompt_commands: Vec::new(),
            suggestions: Vec::new(),
            selected_suggestion: 0,
            dismissed_input: None,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct PromptSlashCommand {
    pub(crate) alias: String,
    pub(crate) server: String,
    pub(crate) prompt: McpDiscoveredPrompt,
}

const START_IMPLEMENTING_SLASH: &str = "/start-implementing";

const DEFAULT_SLASH_COMMANDS: &[&str] = &[
    "/help",
    "/clear",
    "/new",
    "/quit",
    "/exit",
    "/continue",
    "/loop",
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
    "/mode",
    "/agent",
    "/plan",
    "/ask",
    "/debug",
];

const RESERVED_SLASH_COMMANDS: &[&str] = &[
    "/help",
    "/clear",
    "/new",
    "/quit",
    "/exit",
    "/continue",
    "/loop",
    START_IMPLEMENTING_SLASH,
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
    "/mode",
    "/agent",
    "/plan",
    "/ask",
    "/debug",
];

pub(crate) fn default_commands() -> Vec<String> {
    DEFAULT_SLASH_COMMANDS
        .iter()
        .map(|command| (*command).to_string())
        .collect()
}

pub(crate) fn slash_commands_for_shell(shell: &TuiShell) -> Vec<String> {
    let mut commands = default_commands();
    if shell.has_active_plan()
        && let Some(index) = commands.iter().position(|command| command == "/compact")
    {
        commands.insert(index, START_IMPLEMENTING_SLASH.to_string());
    }
    commands
}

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

fn starts_with_case_insensitive(value: &str, prefix: &str) -> bool {
    value.to_lowercase().starts_with(&prefix.to_lowercase())
}

fn matches_contextual_command(query: &str, command: &str) -> bool {
    query.eq_ignore_ascii_case(command)
        || (query.len() > command.len()
            && query.is_char_boundary(command.len())
            && query[..command.len()].eq_ignore_ascii_case(command)
            && query[command.len()..].starts_with(' '))
}

pub(crate) fn compute_suggestions(
    shell: &mut TuiShell,
    query: &str,
    slash_commands: &[String],
) -> Vec<InputSuggestion> {
    let mut suggestions = slash_commands
        .iter()
        .filter(|cmd| command_visible(shell, cmd))
        .filter(|cmd| starts_with_case_insensitive(cmd, query))
        .map(|cmd| command_suggestion(cmd))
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
        | "/tui" | "/mode" | "/extension" => {
            format!("{} ", command)
        }
        _ => command.to_string(),
    }
}

/// When the user continues past the primary slash command (e.g. `/model add …`), top-level
/// [`slash_commands`] no longer prefix-match, so we fall back here. We intentionally return a
/// **single** suggestion whose `label` is the primary command (e.g. `/model`) so the TUI can show
/// the static usage block (`ui.rs` only renders it when there is exactly one slash suggestion).
/// `replacement` preserves the full query so applying the suggestion does not erase typed args.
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

    if matches_contextual_command(query, "/loop") {
        return vec![primary_help_suggestion("/loop", query)];
    }

    if shell.has_active_plan() && matches_contextual_command(query, START_IMPLEMENTING_SLASH) {
        return vec![primary_help_suggestion(START_IMPLEMENTING_SLASH, query)];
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
    if matches_contextual_command(query, "/mode") {
        return vec![primary_help_suggestion("/mode", query)];
    }

    Vec::new()
}

fn skill_alias_suggestions(shell: &mut TuiShell, query: &str) -> Vec<InputSuggestion> {
    shell
        .enabled_skill_entries()
        .filter_map(|entry| {
            let alias = skill_slash_alias(&entry.source.name);
            if !starts_with_case_insensitive(&alias, query)
                || is_reserved_skill_alias(shell, &alias)
            {
                return None;
            }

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
    let mut commands = shell.prompt_slash_commands().to_vec();
    commands.retain(|command| starts_with_case_insensitive(&command.alias, query));
    commands.into_iter().map(prompt_suggestion).collect()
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
    let normalized = command.trim().to_lowercase();
    shell
        .prompt_slash_commands()
        .iter()
        .find(|candidate| candidate.alias.to_lowercase() == normalized)
        .cloned()
}

pub(crate) fn resolve_skill_slash_command(shell: &TuiShell, command: &str) -> Option<String> {
    let normalized = command.trim().to_lowercase();
    shell.enabled_skill_entries().find_map(|entry| {
        let alias = skill_slash_alias(&entry.source.name);
        if alias.to_lowercase() == normalized && !is_reserved_skill_alias(shell, &alias) {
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

fn is_reserved_skill_alias(shell: &TuiShell, alias: &str) -> bool {
    let alias_lower = alias.to_lowercase();
    RESERVED_SLASH_COMMANDS
        .iter()
        .any(|reserved| reserved.to_lowercase() == alias_lower)
        || shell
            .prompt_slash_commands()
            .iter()
            .any(|command| command.alias.to_lowercase() == alias_lower)
}

fn prompt_suggestion(command: PromptSlashCommand) -> InputSuggestion {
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
        .map(|argument| argument.name.clone())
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
        label: alias,
        replacement,
        summary,
        details,
    }
}

fn command_visible_in_mode(_command: &str, _input_mode: MainInputMode) -> bool {
    true
}

fn command_visible(shell: &TuiShell, command: &str) -> bool {
    match command {
        "/continue" => shell.can_continue_last_turn(),
        START_IMPLEMENTING_SLASH => shell.has_active_plan(),
        _ => command_visible_in_mode(command, shell.input_mode()),
    }
}

pub(crate) fn help_text(has_active_plan: bool, can_continue_last_turn: bool) -> String {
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

    if has_active_plan {
        lines.push(format!("- {START_IMPLEMENTING_SLASH}"));
    }
    lines.push("- /loop [on|off|status]".to_string());
    lines.push("- /mode [agent|plan|ask|debug]".to_string());
    lines.push("- /agent".to_string());
    lines.push("- /plan".to_string());
    lines.push("- /ask".to_string());
    lines.push("- /debug".to_string());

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
        t!("tui.loop.help").into_owned(),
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
        t!("tui.mode.help").into_owned(),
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
        "/help" => shell.push_agent_message(help_text(
            shell.has_active_plan(),
            shell.can_continue_last_turn(),
        )),
        "/clear" | "/new" => shell.start_new_session_for_slash(),
        "/continue" => shell.handle_continue_slash(),
        "/loop" => shell.handle_loop_slash(&parts[1..]),
        START_IMPLEMENTING_SLASH => shell.handle_start_implementing_slash(),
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
        "/mode" => shell.handle_mode_slash(&parts[1..]),
        "/agent" => shell.handle_direct_mode_slash(MainInputMode::Agent, &parts[1..]),
        "/plan" => shell.handle_direct_mode_slash(MainInputMode::Plan, &parts[1..]),
        "/ask" => shell.handle_direct_mode_slash(MainInputMode::Ask, &parts[1..]),
        "/debug" => shell.handle_direct_mode_slash(MainInputMode::Debug, &parts[1..]),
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
        let text = help_text(true, true);
        for cmd in default_commands() {
            assert!(
                text.contains(&cmd),
                "expected /help output to list {cmd}, got:\n{text}"
            );
        }
        assert!(text.contains(START_IMPLEMENTING_SLASH));
    }

    #[test]
    fn slash_autocomplete_matches_case_insensitively_and_splits_tab_from_enter() {
        let (mut shell, server) = spawn_test_shell();
        let initial_messages = shell.view_model().messages.len();

        // Leading whitespace + mixed-case prefix matches /model.
        shell.insert_text_at_cursor("  /Mod");
        shell.refresh_suggestions();
        let labels: Vec<String> = shell
            .view_model()
            .slash_suggestions
            .iter()
            .map(|item| item.label.clone())
            .collect();
        assert!(
            labels.contains(&"/model".to_string()),
            "expected /model in suggestions for '  /Mod', got {labels:?}"
        );

        // Tab completes to "/model " without executing.
        shell.complete_selected_suggestion();
        assert_eq!(shell.view_model().input.as_ref(), "/model ");
        assert_eq!(shell.view_model().messages.len(), initial_messages);

        // Contextual mixed-case "/Model add" shows /model usage; Tab must not submit.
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

        // Tab on exact "/Help" completes to "/help" without executing; Enter executes /help.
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
        assert_eq!(strip_command_prefix("/Image clear", "/image"), "clear");
        assert_eq!(strip_command_prefix("  /Mcp add", "/mcp"), "add");
        assert_eq!(
            strip_command_prefix("/Extension marketplace demo", "/extension"),
            "marketplace demo"
        );
        assert_eq!(
            strip_command_prefix("/Rewind 2 new prompt", "/rewind"),
            "2 new prompt"
        );
        assert_eq!(strip_command_prefix("/Fork extra", "/fork"), "extra");
        assert_eq!(
            strip_command_prefix("/Session load abc", "/session"),
            "load abc"
        );
        assert_eq!(
            strip_command_prefix("/Subagent open s1", "/subagent"),
            "open s1"
        );
        assert_eq!(strip_command_prefix("/Hook add", "/hook"), "add");
        assert_eq!(strip_command_prefix("/modelx foo", "/model"), "");
    }

    #[test]
    fn mixed_case_commands_and_aliases_preserve_arguments_and_resolve() {
        use crate::mcp_types::McpDiscoveredPrompt;

        let (mut shell, server) = spawn_test_shell();

        // /Image clear preserves the "clear" argument instead of falling back to usage.
        handle_command(&mut shell, "/Image clear");
        let last_msg = shell.view_model().messages.last().unwrap().content.clone();
        assert_eq!(
            last_msg,
            t!("tui.image_queue.cleared", count = 0).into_owned()
        );

        // /Fork extra preserves "extra" and reports usage instead of opening the picker.
        handle_command(&mut shell, "/Fork extra");
        assert!(!shell.is_fork_picker_active());
        let fork_msg = shell.view_model().messages.last().unwrap().content.clone();
        assert_eq!(fork_msg, t!("tui.session.fork.usage").into_owned());

        // Prompt and skill alias resolution match mixed-case and Unicode aliases case-insensitively.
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
                name: "MySkill".to_string(),
                description: "Demo skill".to_string(),
                short_label: "skills/myskill/SKILL.md".to_string(),
                path: std::path::PathBuf::from("skills/myskill/SKILL.md"),
            },
            enabled: true,
            content: String::new(),
            preview: crate::skills::SkillPreview {
                excerpt: String::new(),
                truncated: false,
            },
        }]);
        let resolved_skill = resolve_skill_slash_command(&shell, "/myskill");
        assert_eq!(resolved_skill.as_deref(), Some("MySkill"));

        drop(shell);
        server.join().unwrap();
    }
}
