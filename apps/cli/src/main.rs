use anyhow::Result;
use clap::{ArgAction, CommandFactory, Parser, Subcommand};
use crossterm::event::{
    self, Event, KeyCode, KeyEventKind, KeyModifiers, MouseButton, MouseEventKind,
};
use ratatui::Terminal;
use std::{
    io,
    time::{Duration, Instant},
};

use spirit::tui::{InlineRecreate, TerminalGuard};
use spirit::{
    ConfigCommand, ExtensionCommand, ExtensionMarketplaceCommand, GlobalCliOptions, HookCommand,
    McpCommand, ModelAddCommand, ModelCommand, PermissionCommand, SessionCommand, TuiShell,
    bootstrap_config, handle_config_cli, handle_extension_cli, handle_hooks_cli, handle_mcp_cli,
    handle_model_cli, handle_permissions_cli, handle_session_cli, logging, print_skills_stub,
    resolve_session_tui_mode, run_headless_prompt, run_serve, tui, ui,
};

const MAX_EVENT_BATCH_PER_TICK: usize = 2048;
const IMPLICIT_PASTE_MAX_GAP: Duration = Duration::from_millis(180);
const EXPLICIT_PASTE_REPLAY_MAX_GAP: Duration = Duration::from_millis(750);
const MAX_RECENT_BURST_CHARS: usize = 4096;

#[cfg(target_os = "windows")]
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LSHIFT, VK_RSHIFT};

// A haiku for every Rustacean chasing determinism in async:
// Async futures wake  /  Borrow checker guards the stack  /  CLI whispers back
#[derive(Parser)]
#[command(name = "spirit")]
#[command(version)]
#[command(disable_version_flag = true)]
#[command(about = format!("{} — AI productivity agent", spirit::product::NAME), long_about = None)]
struct Cli {
    /// Print version
    #[arg(short = 'v', long = "version", action = ArgAction::SetTrue)]
    version: bool,

    /// Switch to this model (persisted). Used by headless and TUI.
    #[arg(short = 'm', long, value_name = "model")]
    model: Option<String>,

    /// Set approval level: default, auto-approval, bypass-approval (persisted for the session).
    #[arg(short = 'a', long, value_name = "approval")]
    approval: Option<String>,

    /// UI language locale code (persisted).
    #[arg(long = "language", short = 'l', value_name = "language")]
    language: Option<String>,

    /// TUI layout for this process only: inline or fullscreen (not persisted).
    #[arg(short = 't', long = "tui", value_name = "tui", global = true)]
    tui: Option<String>,

    #[command(subcommand)]
    command: Option<Commands>,

    /// Headless prompt (must be last). Remaining tokens after -p/--prompt are the prompt,
    /// including values that look like flags (e.g. -a), so put -m/-a/-l before -p.
    #[arg(
        short = 'p',
        long,
        value_name = "prompt",
        allow_hyphen_values = true,
        trailing_var_arg = true,
        num_args = 1..
    )]
    prompt: Vec<String>,
}

#[derive(Subcommand)]
enum Commands {
    Skill,
    Interactive,
    /// Run the shared server daemon in the foreground (WebSocket backend for hosts)
    Serve,
    Model {
        #[command(subcommand)]
        action: Box<ModelAction>,
    },
    Config {
        #[command(subcommand)]
        action: ConfigAction,
    },
    Mcp {
        #[command(subcommand)]
        action: McpAction,
    },
    Extension {
        #[command(subcommand)]
        action: ExtensionAction,
    },
    Hook {
        #[command(subcommand)]
        action: HookAction,
    },
    Remote {
        #[command(subcommand)]
        action: RemoteAction,
    },
    Permission {
        #[command(subcommand)]
        action: PermissionAction,
    },
    /// List and export stored sessions
    Session {
        #[command(subcommand)]
        action: SessionAction,
    },
}

#[derive(Subcommand)]
enum ModelAction {
    List,
    Add {
        #[arg(value_name = "name")]
        name: String,
        /// Provider contribution ID, extensionId::providerId, or existing instance ID.
        #[arg(long, value_name = "provider")]
        provider: Option<String>,
        /// Provider connectForm option as key=value (repeatable; do not pass secrets here).
        #[arg(long = "option", value_name = "key=value")]
        options: Vec<String>,
        /// Bind a credential slot to an environment variable as slot=ENV_VAR (repeatable).
        #[arg(long = "credential-env", value_name = "slot=ENV_VAR")]
        credential_envs: Vec<String>,
        /// Unified effort token: default, none, minimal, low, medium, high, xhigh, max.
        #[arg(long, value_name = "token")]
        effort: Option<String>,
        #[arg(long = "capability", value_name = "capability", value_parser = ["languageModel", "image", "audio", "video", "imageGeneration", "videoGeneration"])]
        capabilities: Vec<String>,
        #[arg(long, value_name = "context_length")]
        context_length: Option<u64>,
    },
    Remove {
        #[arg(value_name = "name")]
        name: String,
    },
    Use {
        #[arg(value_name = "name")]
        name: String,
    },
    Current,
}

#[derive(Subcommand)]
enum ConfigAction {
    Show,
    SetBase {
        #[arg(value_name = "url")]
        url: String,
    },
    SetImageModel {
        #[arg(value_name = "name")]
        name: String,
    },
    ClearImageModel,
    SetVideoModel {
        #[arg(value_name = "name")]
        name: String,
    },
    ClearVideoModel,
}

#[derive(Subcommand)]
enum McpAction {
    List,
    Show,
    Init {
        #[arg(long, default_value_t = false)]
        force: bool,
    },
    Enable {
        #[arg(value_name = "name")]
        name: String,
    },
    Disable {
        #[arg(value_name = "name")]
        name: String,
    },
    Inspect {
        #[arg(value_name = "name")]
        name: String,
    },
    Tools {
        #[arg(value_name = "name")]
        name: String,
    },
    CallTool {
        #[arg(value_name = "name")]
        name: String,
        #[arg(value_name = "tool")]
        tool: String,
        #[arg(long, value_name = "args_json")]
        args_json: Option<String>,
    },
    Resources {
        #[arg(value_name = "name")]
        name: String,
    },
    Prompts {
        #[arg(value_name = "name")]
        name: String,
    },
    ReadResource {
        #[arg(value_name = "name")]
        name: String,
        #[arg(value_name = "uri")]
        uri: String,
    },
    GetPrompt {
        #[arg(value_name = "name")]
        name: String,
        #[arg(value_name = "prompt")]
        prompt: String,
        #[arg(long, value_name = "args_json")]
        args_json: Option<String>,
    },
}

#[derive(Subcommand)]
enum HookAction {
    List {
        #[arg(long, value_name = "path")]
        workspace: Option<std::path::PathBuf>,
    },
    Validate {
        #[arg(long, value_name = "path")]
        workspace: Option<std::path::PathBuf>,
    },
}

#[derive(Subcommand)]
enum PermissionAction {
    /// Check a shell command or read_file path against the permission allowlist.
    /// Rule evaluation runs daemon-side, so a reachable shared daemon is required.
    Check {
        /// Shell command to check
        #[arg(
            long,
            value_name = "command",
            conflicts_with = "read_file",
            required_unless_present = "read_file"
        )]
        shell: Option<String>,
        /// read_file path to check
        #[arg(long, value_name = "path")]
        read_file: Option<String>,
    },
}

#[derive(Subcommand)]
enum SessionAction {
    /// List stored sessions, most recently active first
    List {
        /// Print the session list as JSON
        #[arg(long)]
        json: bool,
    },
    /// Print a complete stored session as JSON
    Export {
        /// Session id, or an unambiguous prefix of it
        #[arg(value_name = "id")]
        id: String,
        /// Output format; JSON is the only one for now
        #[arg(long, required = true)]
        json: bool,
    },
}

#[derive(Subcommand)]
enum RemoteAction {
    Enable {
        #[arg(long)]
        host: Option<String>,
        #[arg(long)]
        port: Option<u16>,
    },
    Disable,
    Status,
    Config {
        #[arg(long)]
        host: Option<String>,
        #[arg(long)]
        port: Option<u16>,
    },
    Pair {
        #[arg(long)]
        name: Option<String>,
        #[arg(long)]
        origin: Option<String>,
    },
    List,
    Rename {
        device_id: String,
        name: String,
    },
    Revoke {
        device_id: String,
    },
}

#[derive(Subcommand)]
enum ExtensionAction {
    List,
    Import {
        #[arg(value_name = "archive")]
        archive: String,
    },
    Remove {
        #[arg(value_name = "id")]
        id: String,
    },
    /// Install an extension from a configured marketplace
    Install {
        #[arg(value_name = "name")]
        name: String,
        /// Marketplace source name when multiple sources provide the same extension
        #[arg(long, value_name = "marketplace")]
        marketplace: Option<String>,
        /// Confirm installing an unverified or revoked entry
        #[arg(long = "review-acknowledged")]
        review_acknowledged: bool,
    },
    /// Update an installed extension from its recorded marketplace source
    Update {
        #[arg(value_name = "name")]
        name: String,
        /// Confirm updating to an unverified or revoked entry
        #[arg(long = "review-acknowledged")]
        review_acknowledged: bool,
    },
    /// Manage extension marketplaces
    Marketplace {
        #[command(subcommand)]
        action: ExtensionMarketplaceAction,
    },
}

#[derive(Subcommand)]
enum ExtensionMarketplaceAction {
    /// Add a marketplace from a local directory, a git repository, or an HTTP index URL
    Add {
        #[arg(value_name = "url|path")]
        locator: String,
        /// Git ref (tag, branch, or commit); defaults to the remote default branch
        #[arg(long, value_name = "ref")]
        git_ref: Option<String>,
    },
    /// List configured marketplaces
    List,
    /// Remove a marketplace by name
    Remove {
        #[arg(value_name = "name")]
        name: String,
    },
}

fn main() -> Result<()> {
    spirit::logging::init_logging();
    let cli = Cli::parse();
    if cli.version {
        print!("{}", Cli::command().render_version());
        return Ok(());
    }
    let prompt = if cli.prompt.is_empty() {
        None
    } else {
        Some(cli.prompt.join(" "))
    };
    let options = GlobalCliOptions {
        prompt: prompt.clone(),
        model: cli.model.clone(),
        approval: cli.approval.clone(),
        language: cli.language.clone(),
        tui: cli.tui.clone(),
    };

    let config = bootstrap_config(&options)?;

    // --prompt always wins (including when combined with `interactive`).
    if let Some(prompt) = prompt.as_deref() {
        return run_headless_prompt(prompt, &options, config);
    }

    match cli.command {
        Some(Commands::Skill) => print_skills_stub(),
        Some(Commands::Serve) => run_serve()?,
        Some(Commands::Interactive) | None => run_interactive(&options, &config)?,
        Some(Commands::Model { action }) => handle_model_cli(into_model_command(*action))?,
        Some(Commands::Config { action }) => handle_config_cli(into_config_command(action))?,
        Some(Commands::Mcp { action }) => handle_mcp_cli(into_mcp_command(action))?,
        Some(Commands::Hook { action }) => handle_hooks_cli(into_hook_command(action))?,
        Some(Commands::Remote { action }) => {
            spirit::remote::handle_remote_cli(into_remote_command(action))?
        }
        Some(Commands::Permission { action }) => {
            handle_permissions_cli(into_permission_command(action))?
        }
        Some(Commands::Session { action }) => handle_session_cli(into_session_command(action))?,
        Some(Commands::Extension { action }) => {
            handle_extension_cli(into_extension_command(action))?
        }
    }

    Ok(())
}

fn into_remote_command(action: RemoteAction) -> spirit::RemoteCommand {
    match action {
        RemoteAction::Enable { host, port } => spirit::RemoteCommand::Enable { host, port },
        RemoteAction::Disable => spirit::RemoteCommand::Disable,
        RemoteAction::Status => spirit::RemoteCommand::Status,
        RemoteAction::Config { host, port } => spirit::RemoteCommand::Config { host, port },
        RemoteAction::Pair { name, origin } => spirit::RemoteCommand::Pair { name, origin },
        RemoteAction::List => spirit::RemoteCommand::List,
        RemoteAction::Rename { device_id, name } => {
            spirit::RemoteCommand::Rename { device_id, name }
        }
        RemoteAction::Revoke { device_id } => spirit::RemoteCommand::Revoke { device_id },
    }
}

fn into_model_command(action: ModelAction) -> ModelCommand {
    match action {
        ModelAction::List => ModelCommand::List,
        ModelAction::Add {
            name,
            provider,
            options,
            credential_envs,
            effort,
            capabilities,
            context_length,
        } => ModelCommand::Add(Box::new(ModelAddCommand {
            name,
            provider,
            options,
            credential_envs,
            effort,
            capabilities,
            context_length,
        })),
        ModelAction::Remove { name } => ModelCommand::Remove { name },
        ModelAction::Use { name } => ModelCommand::Use { name },
        ModelAction::Current => ModelCommand::Current,
    }
}

fn into_config_command(action: ConfigAction) -> ConfigCommand {
    match action {
        ConfigAction::Show => ConfigCommand::Show,
        ConfigAction::SetBase { url } => ConfigCommand::SetBase { url },
        ConfigAction::SetImageModel { name } => ConfigCommand::SetImageModel { name },
        ConfigAction::ClearImageModel => ConfigCommand::ClearImageModel,
        ConfigAction::SetVideoModel { name } => ConfigCommand::SetVideoModel { name },
        ConfigAction::ClearVideoModel => ConfigCommand::ClearVideoModel,
    }
}

fn into_extension_command(action: ExtensionAction) -> ExtensionCommand {
    match action {
        ExtensionAction::List => ExtensionCommand::List,
        ExtensionAction::Import { archive } => ExtensionCommand::Import { archive },
        ExtensionAction::Remove { id } => ExtensionCommand::Remove { id },
        ExtensionAction::Install {
            name,
            marketplace,
            review_acknowledged,
        } => ExtensionCommand::Install {
            name,
            marketplace,
            review_acknowledged,
        },
        ExtensionAction::Update {
            name,
            review_acknowledged,
        } => ExtensionCommand::Update {
            name,
            review_acknowledged,
        },
        ExtensionAction::Marketplace { action } => ExtensionCommand::Marketplace {
            action: into_extension_marketplace_command(action),
        },
    }
}

fn into_extension_marketplace_command(
    action: ExtensionMarketplaceAction,
) -> ExtensionMarketplaceCommand {
    match action {
        ExtensionMarketplaceAction::Add { locator, git_ref } => {
            ExtensionMarketplaceCommand::Add { locator, git_ref }
        }
        ExtensionMarketplaceAction::List => ExtensionMarketplaceCommand::List,
        ExtensionMarketplaceAction::Remove { name } => ExtensionMarketplaceCommand::Remove { name },
    }
}

fn into_mcp_command(action: McpAction) -> McpCommand {
    match action {
        McpAction::List => McpCommand::List,
        McpAction::Show => McpCommand::Show,
        McpAction::Init { force } => McpCommand::Init { force },
        McpAction::Enable { name } => McpCommand::Enable { name },
        McpAction::Disable { name } => McpCommand::Disable { name },
        McpAction::Inspect { name } => McpCommand::Inspect { name },
        McpAction::Tools { name } => McpCommand::Tools { name },
        McpAction::CallTool {
            name,
            tool,
            args_json,
        } => McpCommand::CallTool {
            name,
            tool,
            args_json,
        },
        McpAction::Resources { name } => McpCommand::Resources { name },
        McpAction::Prompts { name } => McpCommand::Prompts { name },
        McpAction::ReadResource { name, uri } => McpCommand::ReadResource { name, uri },
        McpAction::GetPrompt {
            name,
            prompt,
            args_json,
        } => McpCommand::GetPrompt {
            name,
            prompt,
            args_json,
        },
    }
}

fn into_hook_command(action: HookAction) -> HookCommand {
    match action {
        HookAction::List { workspace } => HookCommand::List { workspace },
        HookAction::Validate { workspace } => HookCommand::Validate { workspace },
    }
}

fn into_permission_command(action: PermissionAction) -> PermissionCommand {
    match action {
        PermissionAction::Check { shell, read_file } => {
            PermissionCommand::Check { shell, read_file }
        }
    }
}

fn into_session_command(action: SessionAction) -> SessionCommand {
    match action {
        SessionAction::List { json } => SessionCommand::List { json },
        SessionAction::Export { id, json: _ } => SessionCommand::Export { id },
    }
}

fn is_inline_tui(mode: &str) -> bool {
    mode == spirit::ports::TUI_MODE_INLINE
}

struct InlineViewportState {
    inline: bool,
    last_viewport: ratatui::layout::Rect,
    last_content_bottom: u16,
    height: u16,
}

impl InlineViewportState {
    fn new(inline: bool) -> Self {
        Self {
            inline,
            last_viewport: ratatui::layout::Rect::default(),
            last_content_bottom: 0,
            height: tui::INLINE_BOOTSTRAP_HEIGHT,
        }
    }

    fn reset(&mut self, inline: bool) {
        self.inline = inline;
        self.last_viewport = ratatui::layout::Rect::default();
        self.last_content_bottom = 0;
        self.height = tui::INLINE_BOOTSTRAP_HEIGHT;
    }
}

fn apply_session_tui_switch(
    terminal: &mut Terminal<tui::InlineBackend>,
    guard: &mut TerminalGuard,
    shell: &mut TuiShell,
    viewport: &mut InlineViewportState,
    next: &str,
) -> Result<()> {
    let next_inline = is_inline_tui(next);
    if next_inline == viewport.inline {
        return Ok(());
    }
    if viewport.inline {
        // Push uncommitted live lines into the system scrollback before erasing the chrome, so the conversation does not live only in the viewport about to be cleared.
        shell.sync_inline_scrollback(terminal)?;
    }
    guard.teardown_viewport(terminal, viewport.inline, viewport.last_viewport)?;
    *terminal = guard.create_viewport_terminal(next_inline)?;
    if !next_inline {
        guard.enable_mouse_capture(terminal.backend_mut())?;
    }
    let _ = terminal.hide_cursor();
    shell.apply_tui_mode(next_inline);
    viewport.reset(next_inline);
    Ok(())
}

fn run_interactive(
    options: &GlobalCliOptions,
    config: &spirit::model_registry::AppConfig,
) -> Result<()> {
    let inline = is_inline_tui(&resolve_session_tui_mode(options, config));
    let (mut guard, mut terminal) = TerminalGuard::enter(inline)?;
    let run_result = run_app(&mut terminal, &mut guard, options, inline);
    drop(terminal);
    drop(guard);
    run_result
}

fn run_app(
    terminal: &mut Terminal<tui::InlineBackend>,
    guard: &mut TerminalGuard,
    options: &GlobalCliOptions,
    inline: bool,
) -> Result<()> {
    let mut shell = TuiShell::new_with_mode(inline)?;
    let result = run_shell(terminal, guard, options, inline, &mut shell);
    shell.shutdown();
    result
}

fn run_shell(
    terminal: &mut Terminal<tui::InlineBackend>,
    guard: &mut TerminalGuard,
    options: &GlobalCliOptions,
    inline: bool,
    shell: &mut TuiShell,
) -> Result<()> {
    if let Some(approval) = options.approval.as_deref() {
        shell.apply_cli_approval_level(approval)?;
    }
    shell.run_deferred_session_start()?;
    let mut paste_tracker = PasteReplayTracker::default();
    shell.refresh_suggestions();
    let mut viewport = InlineViewportState::new(inline);
    if !viewport.inline {
        guard.enable_mouse_capture(terminal.backend_mut())?;
    }

    while !shell.should_quit() && !guard.termination_requested() {
        if let Some(next) = shell.take_pending_tui_mode() {
            apply_session_tui_switch(terminal, guard, shell, &mut viewport, &next)?;
        }
        shell.poll_runtime();
        shell.handle_stream_stall_timeout();
        shell.tick();
        if viewport.inline {
            if let Ok(size) = terminal.size() {
                let needed = shell.inline_needed_viewport_height(size.width, size.height);
                let origin_y = if viewport.last_viewport.height > 0 {
                    viewport.last_viewport.y
                } else {
                    crossterm::cursor::position().map(|(_, y)| y).unwrap_or(0)
                };
                let width_shrunk =
                    viewport.last_viewport.width > 0 && size.width < viewport.last_viewport.width;
                if width_shrunk {
                    terminal.recreate_inline_at_row(origin_y, needed)?;
                    viewport.height = needed;
                } else if needed != viewport.height {
                    terminal.set_inline_height(origin_y, viewport.height, needed)?;
                    viewport.height = needed;
                }
            }
        }
        shell.sync_inline_scrollback(terminal)?;
        let completed = terminal.draw(|frame| {
            shell.sync_remote_control_confirmation();
            let app = shell.view_model();
            let feedback = ui::draw_ui(frame, &app, shell.ui_runtime_state_mut());
            if let Some(bottom) = feedback.inline_content_bottom {
                viewport.last_content_bottom = bottom;
            }
            shell.apply_render_feedback(feedback);
        })?;
        if viewport.inline {
            viewport.last_viewport = completed.buffer.area;
        }

        if guard.termination_requested() {
            break;
        }

        let has_event = match event::poll(Duration::from_millis(100)) {
            Ok(ready) => ready,
            Err(err) if err.kind() == io::ErrorKind::Interrupted => {
                if guard.termination_requested() {
                    break;
                }
                continue;
            }
            Err(err) => return Err(err.into()),
        };
        if !has_event {
            continue;
        }

        let first = match event::read() {
            Ok(evt) => evt,
            Err(err) if err.kind() == io::ErrorKind::Interrupted => {
                if guard.termination_requested() {
                    break;
                }
                continue;
            }
            Err(err) => return Err(err.into()),
        };
        let mut events = vec![first];
        while events.len() < MAX_EVENT_BATCH_PER_TICK {
            match event::poll(Duration::from_millis(0)) {
                Ok(true) => match event::read() {
                    Ok(evt) => events.push(evt),
                    Err(err) if err.kind() == io::ErrorKind::Interrupted => break,
                    Err(err) => return Err(err.into()),
                },
                Ok(false) => break,
                Err(err) if err.kind() == io::ErrorKind::Interrupted => break,
                Err(err) => return Err(err.into()),
            }
        }

        process_event_batch(shell, events, &mut paste_tracker);
    }

    if viewport.inline {
        tui::leave_inline_prompt(terminal, viewport.last_content_bottom)?;
    }

    Ok(())
}

fn process_event_batch(
    shell: &mut TuiShell,
    events: Vec<Event>,
    paste_tracker: &mut PasteReplayTracker,
) {
    maybe_log_event_batch(shell, &events);
    let mut pending_text = String::new();
    let mut bracketed_paste_chars = 0usize;
    let mut bracketed_paste_lines = 0usize;
    let now = Instant::now();

    paste_tracker.expire_if_idle(now);

    for index in 0..events.len() {
        let next_batch_unit = next_paste_unit_in_batch(&events[index + 1..]);
        match &events[index] {
            Event::Resize(_, _) => continue,
            Event::Mouse(mouse) => {
                if shell.is_inline_mode() {
                    continue;
                }
                flush_pending_text(shell, &mut pending_text);
                match mouse.kind {
                    MouseEventKind::ScrollUp => {
                        if shell.is_subagent_view_active() {
                            shell.scroll_subagent_view_up(3)
                        } else if !shell.scroll_active_bottom_form_up(3) {
                            shell.scroll_history_up(3)
                        }
                    }
                    MouseEventKind::ScrollDown => {
                        if shell.is_subagent_view_active() {
                            shell.scroll_subagent_view_down(3)
                        } else if !shell.scroll_active_bottom_form_down(3) {
                            shell.scroll_history_down(3)
                        }
                    }
                    MouseEventKind::Down(MouseButton::Left) => {
                        shell.conversation_left_down(mouse.column, mouse.row);
                    }
                    MouseEventKind::Drag(MouseButton::Left) => {
                        shell.conversation_left_drag(mouse.column, mouse.row);
                    }
                    MouseEventKind::Up(MouseButton::Left) => {
                        shell.conversation_left_up();
                    }
                    MouseEventKind::Up(MouseButton::Right) => {
                        if let Err(e) = shell.copy_conversation_selection() {
                            logging::log_event(&format!("clipboard copy failed: {}", e));
                        }
                    }
                    _ => {}
                }
            }
            Event::Paste(text) => {
                if shell.is_model_list_overlay_active()
                    || shell.is_language_picker_active()
                    || shell.is_approval_picker_active()
                    || shell.is_tui_picker_active()
                    || shell.is_mode_picker_active()
                    || shell.is_thread_picker_active()
                    || shell.is_rewind_picker_active()
                    || shell.is_fork_picker_active()
                    || shell.is_subagent_picker_active()
                    || shell.is_subagent_view_active()
                    || shell.is_image_picker_active()
                    || shell.is_marketplace_view_active()
                {
                    continue;
                }
                let normalized = normalize_pasted_text(text);
                bracketed_paste_chars += normalized.chars().count();
                bracketed_paste_lines += normalized.lines().count().max(1);
                let Some(target) = paste_target(shell) else {
                    continue;
                };
                paste_tracker.prime_explicit_replay_suppression(&normalized, target, now);
                pending_text.push_str(&normalized);
            }
            Event::Key(key) => {
                let key = *key;
                if !matches!(key.kind, KeyEventKind::Press | KeyEventKind::Repeat) {
                    continue;
                }

                match paste_tracker.intercept_key(&key, paste_target(shell), now, next_batch_unit) {
                    PasteKeyHandling::InsertText(text) => {
                        pending_text.push_str(&text);
                        continue;
                    }
                    PasteKeyHandling::Suppress => continue,
                    PasteKeyHandling::Passthrough => {}
                }

                if !shell.is_model_list_overlay_active()
                    && !shell.is_language_picker_active()
                    && !shell.is_approval_picker_active()
                    && !shell.is_tui_picker_active()
                    && !shell.is_mode_picker_active()
                    && !shell.is_thread_picker_active()
                    && !shell.is_rewind_picker_active()
                    && !shell.is_fork_picker_active()
                    && !shell.is_subagent_picker_active()
                    && !shell.is_subagent_view_active()
                    && !shell.is_image_picker_active()
                    && !shell.is_marketplace_view_active()
                    && !shell.is_bottom_form_active()
                    && pending_text.is_empty()
                    && matches!(key.code, KeyCode::Char('!'))
                    && !key.modifiers.contains(KeyModifiers::CONTROL)
                    && shell.can_enter_shell_mode()
                {
                    flush_pending_text(shell, &mut pending_text);
                    shell.enter_shell_mode();
                    continue;
                }

                if !shell.is_model_list_overlay_active()
                    && !shell.is_language_picker_active()
                    && !shell.is_approval_picker_active()
                    && !shell.is_tui_picker_active()
                    && !shell.is_mode_picker_active()
                    && !shell.is_thread_picker_active()
                    && !shell.is_rewind_picker_active()
                    && !shell.is_fork_picker_active()
                    && !shell.is_subagent_picker_active()
                    && !shell.is_subagent_view_active()
                    && !shell.is_image_picker_active()
                    && !shell.is_marketplace_view_active()
                    && let Some(ch) = batched_text_char(&key)
                {
                    pending_text.push(ch);
                    continue;
                }

                flush_pending_text(shell, &mut pending_text);
                process_key_event(shell, key, paste_tracker, now);
            }
            _ => {}
        }
    }

    flush_pending_text(shell, &mut pending_text);
    if bracketed_paste_chars > 0 {
        logging::log_event(&format!(
            "[paste] chars={} lines={}",
            bracketed_paste_chars,
            bracketed_paste_lines.max(1)
        ));
    }
}

fn flush_pending_text(shell: &mut TuiShell, pending_text: &mut String) {
    if pending_text.is_empty() {
        return;
    }

    if shell.is_bottom_form_active() {
        shell.bottom_form_insert_text(pending_text);
    } else {
        shell.insert_text_at_cursor(pending_text);
        shell.clamp_cursor();
        shell.refresh_suggestions();
    }
    pending_text.clear();
}

fn batched_text_char(key: &crossterm::event::KeyEvent) -> Option<char> {
    match key.code {
        KeyCode::Char(ch) if !key.modifiers.contains(KeyModifiers::CONTROL) => Some(ch),
        _ => None,
    }
}

fn process_key_event(
    shell: &mut TuiShell,
    key: crossterm::event::KeyEvent,
    paste_tracker: &mut PasteReplayTracker,
    now: Instant,
) {
    if shell.is_model_picker_active() {
        match key.code {
            KeyCode::Esc => shell.cancel_model_picker(),
            KeyCode::Up => shell.select_prev_model(),
            KeyCode::Down => shell.select_next_model(),
            KeyCode::Left => shell.cycle_selected_model_effort(false),
            KeyCode::Right => shell.cycle_selected_model_effort(true),
            KeyCode::Char('t') if !key.modifiers.contains(KeyModifiers::CONTROL) => {
                shell.toggle_selected_model_thinking();
            }
            KeyCode::Char('s') if !key.modifiers.contains(KeyModifiers::CONTROL) => {
                shell.cycle_selected_model_service_tier();
            }
            KeyCode::Char('m') if !key.modifiers.contains(KeyModifiers::CONTROL) => {
                shell.cycle_selected_model_mode();
            }
            KeyCode::Enter => shell.confirm_model_picker(),
            KeyCode::Char('c') if key.modifiers.contains(KeyModifiers::CONTROL) => {
                shell.request_quit();
            }
            _ => {}
        }
        return;
    }

    if shell.is_language_picker_active() {
        match key.code {
            KeyCode::Esc => shell.cancel_language_picker(),
            KeyCode::Up => shell.select_prev_language(),
            KeyCode::Down => shell.select_next_language(),
            KeyCode::Enter => shell.confirm_language_picker(),
            KeyCode::Char('c') if key.modifiers.contains(KeyModifiers::CONTROL) => {
                shell.request_quit();
            }
            _ => {}
        }
        return;
    }

    if shell.is_approval_picker_active() {
        match key.code {
            KeyCode::Esc => shell.cancel_approval_picker(),
            KeyCode::Up => shell.select_prev_approval_level(),
            KeyCode::Down => shell.select_next_approval_level(),
            KeyCode::Enter => shell.confirm_approval_picker(),
            KeyCode::Char('c') if key.modifiers.contains(KeyModifiers::CONTROL) => {
                shell.request_quit();
            }
            _ => {}
        }
        return;
    }

    if shell.is_tui_picker_active() {
        match key.code {
            KeyCode::Esc => shell.cancel_tui_picker(),
            KeyCode::Up => shell.select_prev_tui_mode(),
            KeyCode::Down => shell.select_next_tui_mode(),
            KeyCode::Enter => shell.confirm_tui_picker(),
            KeyCode::Char('c') if key.modifiers.contains(KeyModifiers::CONTROL) => {
                shell.request_quit();
            }
            _ => {}
        }
        return;
    }

    if shell.is_mode_picker_active() {
        match key.code {
            KeyCode::Esc => shell.cancel_mode_picker(),
            KeyCode::Up => shell.select_prev_mode(),
            KeyCode::Down => shell.select_next_mode(),
            KeyCode::Enter => shell.confirm_mode_picker(),
            KeyCode::Char('c') if key.modifiers.contains(KeyModifiers::CONTROL) => {
                shell.request_quit();
            }
            _ => {}
        }
        return;
    }

    if shell.is_thread_picker_active() {
        match key.code {
            KeyCode::Esc => shell.cancel_thread_picker(),
            KeyCode::Up => shell.select_prev_thread(),
            KeyCode::Down => shell.select_next_thread(),
            KeyCode::Enter => shell.confirm_thread_picker(),
            KeyCode::Char('c') if key.modifiers.contains(KeyModifiers::CONTROL) => {
                shell.request_quit();
            }
            _ => {}
        }
        return;
    }

    if shell.is_rewind_picker_active() {
        match key.code {
            KeyCode::Esc => shell.cancel_rewind_picker(),
            KeyCode::Up => shell.select_prev_rewind_target(),
            KeyCode::Down => shell.select_next_rewind_target(),
            KeyCode::Enter => shell.confirm_rewind_picker(),
            KeyCode::Char('c') if key.modifiers.contains(KeyModifiers::CONTROL) => {
                shell.request_quit();
            }
            _ => {}
        }
        return;
    }

    if shell.is_fork_picker_active() {
        match key.code {
            KeyCode::Esc => shell.cancel_fork_picker(),
            KeyCode::Up => shell.select_prev_fork_target(),
            KeyCode::Down => shell.select_next_fork_target(),
            KeyCode::Enter => shell.confirm_fork_picker(),
            KeyCode::Char('c') if key.modifiers.contains(KeyModifiers::CONTROL) => {
                shell.request_quit();
            }
            _ => {}
        }
        return;
    }

    if shell.is_subagent_picker_active() {
        match key.code {
            KeyCode::Esc => shell.cancel_subagent_picker(),
            KeyCode::Up => shell.select_prev_subagent(),
            KeyCode::Down => shell.select_next_subagent(),
            KeyCode::Enter => shell.confirm_subagent_picker(),
            KeyCode::Char('c') if key.modifiers.contains(KeyModifiers::CONTROL) => {
                shell.request_quit();
            }
            _ => {}
        }
        return;
    }

    if shell.is_subagent_view_active() {
        match key.code {
            KeyCode::Esc => {
                if shell.is_subagent_approval_input_active() {
                    shell.cancel_subagent_approval_input();
                } else {
                    shell.close_subagent_view();
                }
            }
            KeyCode::Char('o') if key.modifiers.contains(KeyModifiers::CONTROL) => {
                shell.toggle_aux_details()
            }
            KeyCode::Char(ch)
                if ch.eq_ignore_ascii_case(&'v')
                    && key.modifiers.contains(KeyModifiers::CONTROL)
                    && shell.has_active_subagent_viewer_approval() =>
            {
                if let Err(e) = shell.paste_subagent_approval_from_clipboard() {
                    logging::log_event(&format!("clipboard paste failed: {}", e));
                }
            }
            KeyCode::Char(ch)
                if !key.modifiers.contains(KeyModifiers::CONTROL)
                    && shell.has_active_subagent_viewer_approval()
                    && !shell.is_subagent_approval_input_active()
                    && ch.eq_ignore_ascii_case(&'y') =>
            {
                shell.respond_to_active_subagent_approval("y")
            }
            KeyCode::Char(ch)
                if !key.modifiers.contains(KeyModifiers::CONTROL)
                    && shell.has_active_subagent_viewer_approval()
                    && !shell.is_subagent_approval_input_active()
                    && ch.eq_ignore_ascii_case(&'n') =>
            {
                shell.respond_to_active_subagent_approval("n")
            }
            KeyCode::Char(ch)
                if !key.modifiers.contains(KeyModifiers::CONTROL)
                    && shell.has_active_subagent_viewer_approval()
                    && !shell.is_subagent_approval_input_active()
                    && ch.eq_ignore_ascii_case(&'t') =>
            {
                shell.respond_to_active_subagent_approval("t")
            }
            KeyCode::Enter if shell.has_active_subagent_viewer_approval() => {
                if shell.is_subagent_approval_input_active() {
                    shell.submit_subagent_approval_input();
                } else {
                    shell.begin_subagent_approval_input();
                }
            }
            KeyCode::Backspace if shell.is_subagent_approval_input_active() => {
                shell.backspace_subagent_approval_input()
            }
            KeyCode::Delete if shell.is_subagent_approval_input_active() => {
                shell.delete_subagent_approval_input()
            }
            KeyCode::Left if shell.is_subagent_approval_input_active() => {
                shell.move_subagent_approval_cursor_left()
            }
            KeyCode::Right if shell.is_subagent_approval_input_active() => {
                shell.move_subagent_approval_cursor_right()
            }
            KeyCode::Home if shell.is_subagent_approval_input_active() => {
                shell.move_subagent_approval_cursor_home()
            }
            KeyCode::End if shell.is_subagent_approval_input_active() => {
                shell.move_subagent_approval_cursor_end()
            }
            KeyCode::Char(ch)
                if !key.modifiers.contains(KeyModifiers::CONTROL)
                    && shell.is_subagent_approval_input_active() =>
            {
                shell.insert_subagent_approval_char(ch)
            }
            KeyCode::Up => shell.scroll_subagent_view_up(2),
            KeyCode::Down => shell.scroll_subagent_view_down(2),
            KeyCode::PageUp => shell.scroll_subagent_view_up(8),
            KeyCode::PageDown => shell.scroll_subagent_view_down(8),
            KeyCode::Char('c') if key.modifiers.contains(KeyModifiers::CONTROL) => {
                shell.request_quit();
            }
            _ => {}
        }
        return;
    }

    if shell.is_image_picker_active() {
        match key.code {
            KeyCode::Esc => shell.cancel_image_picker(),
            KeyCode::Up => shell.select_prev_image(),
            KeyCode::Down => shell.select_next_image(),
            KeyCode::Enter => shell.confirm_image_picker(),
            KeyCode::Char('c') if key.modifiers.contains(KeyModifiers::CONTROL) => {
                shell.request_quit();
            }
            _ => {}
        }
        return;
    }

    if shell.is_marketplace_view_active() {
        match key.code {
            KeyCode::Esc => shell.marketplace_go_back(),
            KeyCode::Enter => shell.marketplace_submit_selection(),
            KeyCode::Up => shell.marketplace_move_selection_prev(),
            KeyCode::Down => shell.marketplace_move_selection_next(),
            // The source bar switches sources directly; the list keeps focus.
            KeyCode::Left => shell.marketplace_switch_source(-1),
            KeyCode::Right => shell.marketplace_switch_source(1),
            KeyCode::Char('r') if key.modifiers.contains(KeyModifiers::CONTROL) => {
                if let Err(err) = shell.refresh_marketplace_catalog() {
                    shell.push_agent_message(format!("{}", err));
                }
            }
            KeyCode::Char('l')
                if key.modifiers.contains(KeyModifiers::CONTROL)
                    && shell.marketplace_filter_accepts_input() =>
            {
                shell.marketplace_clear_filter();
            }
            KeyCode::Backspace if shell.marketplace_filter_accepts_input() => {
                shell.marketplace_backspace_filter()
            }
            KeyCode::Delete if shell.marketplace_filter_accepts_input() => {
                shell.marketplace_backspace_filter()
            }
            KeyCode::Char(ch)
                if !key.modifiers.contains(KeyModifiers::CONTROL)
                    && !key.modifiers.contains(KeyModifiers::ALT)
                    && shell.marketplace_filter_accepts_input() =>
            {
                shell.marketplace_insert_filter_char(ch);
            }
            KeyCode::Char('c') if key.modifiers.contains(KeyModifiers::CONTROL) => {
                shell.request_quit();
            }
            _ => {}
        }
        return;
    }

    if shell.is_bottom_form_active() {
        match key.code {
            KeyCode::Esc => shell.dismiss_bottom_form(),
            KeyCode::Up => shell.select_prev_bottom_form_field(),
            KeyCode::Down => shell.select_next_bottom_form_field(),
            KeyCode::Left => shell.bottom_form_move_left(),
            KeyCode::Right => shell.bottom_form_move_right(),
            KeyCode::Home => shell.bottom_form_move_home(),
            KeyCode::End => shell.bottom_form_move_end(),
            KeyCode::Enter if enter_should_insert_newline(key.modifiers) => {
                shell.bottom_form_insert_char('\n');
            }
            KeyCode::Enter => shell.activate_bottom_form(),
            KeyCode::Char(ch)
                if ch.eq_ignore_ascii_case(&'v')
                    && key.modifiers.contains(KeyModifiers::CONTROL) =>
            {
                if let Err(e) = shell.paste_bottom_form_from_clipboard() {
                    logging::log_event(&format!("clipboard paste failed: {}", e));
                } else if let Some(text) = load_clipboard_text() {
                    let target = if shell.bottom_form_preserves_newline() {
                        PasteTarget::BottomFormMultiline
                    } else {
                        PasteTarget::BottomFormSingleLine
                    };
                    paste_tracker.prime_explicit_replay_suppression(&text, target, now);
                }
            }
            KeyCode::Char('c') if key.modifiers.contains(KeyModifiers::CONTROL) => {
                shell.request_quit();
            }
            KeyCode::Backspace => shell.bottom_form_backspace(),
            KeyCode::Delete => shell.bottom_form_delete(),
            KeyCode::Char(ch) if !key.modifiers.contains(KeyModifiers::CONTROL) => {
                shell.bottom_form_insert_char(ch)
            }
            _ => {}
        }
        return;
    }

    let suggestion_mode =
        shell.is_input_suggestion_active() && !shell.view_model().slash_suggestions.is_empty();
    let should_insert_newline =
        matches!(key.code, KeyCode::Enter) && enter_should_insert_newline(key.modifiers);
    maybe_log_key_event(&key, should_insert_newline);

    if matches!(key.code, KeyCode::Esc) && shell.handle_interrupt_escape_key(now) {
        return;
    }
    if !matches!(key.code, KeyCode::Esc) {
        shell.clear_interrupt_escape_arm();
    }

    match key.code {
        KeyCode::Esc => shell.request_quit(),
        KeyCode::Char(ch)
            if ch.eq_ignore_ascii_case(&'c')
                && key.modifiers.contains(KeyModifiers::CONTROL)
                && key.modifiers.contains(KeyModifiers::SHIFT)
                && !shell.is_inline_mode() =>
        {
            if let Err(e) = shell.copy_conversation_selection() {
                logging::log_event(&format!("clipboard copy failed: {}", e));
            }
        }
        KeyCode::Char(ch)
            if ch.eq_ignore_ascii_case(&'v') && key.modifiers.contains(KeyModifiers::CONTROL) =>
        {
            // Try paste image first
            if let Some(image_path) = load_clipboard_image() {
                shell.add_pending_image_with_feedback(image_path);
            } else if let Err(e) = shell.paste_from_clipboard() {
                logging::log_event(&format!("clipboard paste failed: {}", e));
            } else if let Some(text) = load_clipboard_text() {
                paste_tracker.prime_explicit_replay_suppression(&text, PasteTarget::MainInput, now);
            }
        }
        KeyCode::Char('c') if key.modifiers.contains(KeyModifiers::CONTROL) => shell.request_quit(),
        KeyCode::Char(ch)
            if ch.eq_ignore_ascii_case(&'b')
                && (key.modifiers.contains(KeyModifiers::CONTROL)
                    || key.modifiers.contains(KeyModifiers::SUPER))
                && !key.modifiers.contains(KeyModifiers::ALT) =>
        {
            shell.move_foreground_tool_to_background();
        }
        KeyCode::Char('o') if key.modifiers.contains(KeyModifiers::CONTROL) => {
            shell.toggle_aux_details()
        }
        KeyCode::Up if suggestion_mode => shell.select_prev_suggestion(),
        KeyCode::Down if suggestion_mode => shell.select_next_suggestion(),
        KeyCode::Up => {
            shell.recall_previous_input();
        }
        KeyCode::Down => {
            shell.recall_next_input();
        }
        KeyCode::Tab if suggestion_mode => shell.apply_selected_suggestion(),
        KeyCode::PageUp if !shell.is_inline_mode() => shell.scroll_history_up(8),
        KeyCode::PageDown if !shell.is_inline_mode() => shell.scroll_history_down(8),
        KeyCode::Home
            if key.modifiers.contains(KeyModifiers::CONTROL) && !shell.is_inline_mode() =>
        {
            shell.scroll_history_to_top()
        }
        KeyCode::End
            if key.modifiers.contains(KeyModifiers::CONTROL) && !shell.is_inline_mode() =>
        {
            shell.scroll_history_to_bottom()
        }
        KeyCode::Left => shell.move_cursor_left(),
        KeyCode::Right => shell.move_cursor_right(),
        KeyCode::Home => shell.move_cursor_home(),
        KeyCode::End => shell.move_cursor_end(),
        KeyCode::Enter if should_insert_newline => {
            shell.insert_newline_at_cursor();
            shell.clamp_cursor();
            shell.refresh_suggestions();
        }
        KeyCode::Enter if suggestion_mode => shell.apply_selected_suggestion(),
        KeyCode::Enter
            if shell.is_file_reference_mode_active()
                && (shell.view_model().input_suggestion_loading
                    || !shell.view_model().slash_suggestions.is_empty()) =>
        {
            shell.confirm_selected_file_reference();
        }
        KeyCode::Enter => shell.submit_input(),
        KeyCode::Backspace if shell.should_exit_shell_mode_on_backspace() => {
            shell.exit_shell_mode();
        }
        KeyCode::Backspace => {
            shell.backspace_at_cursor();
            shell.clamp_cursor();
            shell.refresh_suggestions();
        }
        KeyCode::Delete => {
            shell.delete_at_cursor();
            shell.clamp_cursor();
            shell.refresh_suggestions();
        }
        KeyCode::Char(ch) if !key.modifiers.contains(KeyModifiers::CONTROL) => {
            shell.insert_char_at_cursor(ch);
            shell.clamp_cursor();
            shell.refresh_suggestions();
        }
        _ => {}
    }
}

fn enter_should_insert_newline(modifiers: KeyModifiers) -> bool {
    if modifiers.contains(KeyModifiers::CONTROL) {
        return false;
    }

    // Windows Terminal / ConPTY often omit SHIFT on Shift+Enter; `shift_pressed_fallback` fixes that.
    // Some builds map Shift+Enter to Alt+Enter instead.
    shift_pressed_fallback()
        || modifiers.contains(KeyModifiers::SHIFT)
        || modifiers.contains(KeyModifiers::ALT)
}

fn maybe_log_key_event(key: &crossterm::event::KeyEvent, should_insert_newline: bool) {
    if !matches!(key.code, KeyCode::Enter | KeyCode::Char('\\')) {
        return;
    }

    logging::log_event(&format!(
        "[keyboard] key={:?} shift_fallback={} insert_newline={}",
        key,
        shift_pressed_fallback(),
        should_insert_newline
    ));
}

fn normalize_pasted_text(text: &str) -> String {
    text.replace("\r\n", "\n").replace('\r', "\n")
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum PasteTarget {
    MainInput,
    BottomFormSingleLine,
    BottomFormMultiline,
}

impl PasteTarget {
    fn newline_text(self) -> &'static str {
        match self {
            Self::MainInput => "\n",
            Self::BottomFormSingleLine => " ",
            Self::BottomFormMultiline => "\n",
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            Self::MainInput => "main-input",
            Self::BottomFormSingleLine => "bottom-form-single-line",
            Self::BottomFormMultiline => "bottom-form-multiline",
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
enum PasteKeyHandling {
    Passthrough,
    InsertText(String),
    Suppress,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum PasteTrackingMode {
    ImplicitReplay,
    ExplicitReplaySuppression,
}

#[derive(Debug)]
struct PasteTrackingState {
    mode: PasteTrackingMode,
    source_text: Vec<char>,
    cursor: usize,
    first_seen_at: Instant,
    last_seen_at: Instant,
    target: PasteTarget,
    logged: bool,
}

#[derive(Debug)]
struct RecentBurst {
    target: PasteTarget,
    chars: Vec<char>,
    first_seen_at: Instant,
    last_seen_at: Instant,
}

#[derive(Debug, Default)]
struct PasteReplayTracker {
    state: Option<PasteTrackingState>,
    recent_burst: Option<RecentBurst>,
}

impl PasteReplayTracker {
    fn expire_if_idle(&mut self, now: Instant) {
        if let Some(state) = self.state.as_ref() {
            let max_gap = match state.mode {
                PasteTrackingMode::ImplicitReplay => IMPLICIT_PASTE_MAX_GAP,
                PasteTrackingMode::ExplicitReplaySuppression => EXPLICIT_PASTE_REPLAY_MAX_GAP,
            };
            if now.duration_since(state.last_seen_at) > max_gap {
                self.state = None;
            }
        }
        if let Some(burst) = self.recent_burst.as_ref()
            && now.duration_since(burst.last_seen_at) > IMPLICIT_PASTE_MAX_GAP
        {
            self.recent_burst = None;
        }
    }

    fn prime_explicit_replay_suppression(&mut self, text: &str, target: PasteTarget, now: Instant) {
        self.recent_burst = None;
        let normalized = normalize_pasted_text(text);
        if normalized.is_empty() {
            self.state = None;
            return;
        }

        logging::log_event(&format!(
            "[paste] primed explicit replay suppression chars={} lines={}",
            normalized.chars().count(),
            normalized.lines().count().max(1)
        ));

        self.state = Some(PasteTrackingState {
            mode: PasteTrackingMode::ExplicitReplaySuppression,
            source_text: normalized.chars().collect(),
            cursor: 0,
            first_seen_at: now,
            last_seen_at: now,
            target,
            logged: false,
        });
    }

    fn record_burst_char(&mut self, ch: char, target: PasteTarget, now: Instant) {
        match self.recent_burst.as_mut() {
            Some(burst)
                if burst.target == target
                    && now.duration_since(burst.last_seen_at) <= IMPLICIT_PASTE_MAX_GAP =>
            {
                if burst.chars.len() >= MAX_RECENT_BURST_CHARS {
                    burst.chars.remove(0);
                }
                burst.chars.push(ch);
                burst.last_seen_at = now;
            }
            _ => {
                self.recent_burst = Some(RecentBurst {
                    target,
                    chars: vec![ch],
                    first_seen_at: now,
                    last_seen_at: now,
                });
            }
        }
    }

    fn intercept_key(
        &mut self,
        key: &crossterm::event::KeyEvent,
        target: Option<PasteTarget>,
        now: Instant,
        next_batch_unit: Option<char>,
    ) -> PasteKeyHandling {
        self.intercept_key_with(
            key,
            target,
            now,
            next_batch_unit,
            load_multiline_clipboard_text,
        )
    }

    fn intercept_key_with<F>(
        &mut self,
        key: &crossterm::event::KeyEvent,
        target: Option<PasteTarget>,
        now: Instant,
        next_batch_unit: Option<char>,
        load_multiline_clipboard: F,
    ) -> PasteKeyHandling
    where
        F: FnOnce() -> Option<String>,
    {
        self.expire_if_idle(now);

        let Some(unit) = key_to_paste_unit(key) else {
            if matches!(key.code, KeyCode::Esc) {
                self.state = None;
            }
            self.recent_burst = None;
            return PasteKeyHandling::Passthrough;
        };

        if self.advance_existing_state(unit, target, now) {
            self.recent_burst = None;
            return self.resolve_existing_state(unit, now);
        }

        let Some(target) = target else {
            self.recent_burst = None;
            return PasteKeyHandling::Passthrough;
        };

        // Ordinary character keys never touch the OS clipboard; record them in a
        // lightweight burst buffer and only probe the clipboard on Enter after a
        // rapid multi-character burst or a short/blank first line followed in the
        // same read batch by the next pasted key.
        if unit != '\n' {
            self.record_burst_char(unit, target, now);
            return PasteKeyHandling::Passthrough;
        }

        let burst = self.recent_burst.take();
        let rapid_multi_char_burst = burst.as_ref().is_some_and(|b| {
            b.target == target
                && b.chars.len() >= 2
                && now.duration_since(b.first_seen_at) <= IMPLICIT_PASTE_MAX_GAP
        });
        let short_first_line_with_continuation = next_batch_unit.is_some()
            && burst.as_ref().is_none_or(|b| {
                b.target == target && now.duration_since(b.first_seen_at) <= IMPLICIT_PASTE_MAX_GAP
            });
        if !rapid_multi_char_burst && !short_first_line_with_continuation {
            return PasteKeyHandling::Passthrough;
        }

        let Some(clipboard_text) = load_multiline_clipboard() else {
            return PasteKeyHandling::Passthrough;
        };
        let normalized = normalize_pasted_text(&clipboard_text);
        if !normalized.contains('\n') {
            return PasteKeyHandling::Passthrough;
        }
        let clipboard_chars: Vec<char> = normalized.chars().collect();
        let Some(first_newline_idx) = clipboard_chars.iter().position(|&c| c == '\n') else {
            return PasteKeyHandling::Passthrough;
        };
        let first_line = &clipboard_chars[..first_newline_idx];
        let burst_chars = burst.as_ref().map_or(&[][..], |b| b.chars.as_slice());
        if !burst_chars.ends_with(first_line) {
            return PasteKeyHandling::Passthrough;
        }
        if first_line.len() < 2
            && (next_batch_unit.is_none()
                || clipboard_chars.get(first_newline_idx + 1).copied() != next_batch_unit)
        {
            return PasteKeyHandling::Passthrough;
        }

        let first_seen_at = burst.as_ref().map_or(now, |b| b.first_seen_at);
        let cursor_after_newline = first_newline_idx + 1;
        logging::log_event(&format!(
            "[paste] translated replayed newline target={} elapsed_ms={} matched_chars={}",
            target.as_str(),
            now.duration_since(first_seen_at).as_millis(),
            first_line.len()
        ));

        if cursor_after_newline < clipboard_chars.len() {
            self.state = Some(PasteTrackingState {
                mode: PasteTrackingMode::ImplicitReplay,
                source_text: clipboard_chars,
                cursor: cursor_after_newline,
                first_seen_at,
                last_seen_at: now,
                target,
                logged: false,
            });
        }

        PasteKeyHandling::InsertText(target.newline_text().to_string())
    }

    fn advance_existing_state(
        &mut self,
        unit: char,
        target: Option<PasteTarget>,
        now: Instant,
    ) -> bool {
        let Some(state) = self.state.as_mut() else {
            return false;
        };

        if state.mode == PasteTrackingMode::ImplicitReplay && Some(state.target) != target {
            self.state = None;
            return false;
        }

        if state.source_text.get(state.cursor).copied() != Some(unit) {
            self.state = None;
            return false;
        }

        state.cursor += 1;
        state.last_seen_at = now;
        true
    }

    fn resolve_existing_state(&mut self, unit: char, now: Instant) -> PasteKeyHandling {
        let Some(state) = self.state.as_mut() else {
            return PasteKeyHandling::Passthrough;
        };

        let handling = match state.mode {
            PasteTrackingMode::ExplicitReplaySuppression => {
                if !state.logged {
                    logging::log_event(
                        "[paste] suppressed replayed key stream after explicit clipboard paste",
                    );
                    state.logged = true;
                }
                PasteKeyHandling::Suppress
            }
            PasteTrackingMode::ImplicitReplay => {
                if unit == '\n' && now.duration_since(state.first_seen_at) <= IMPLICIT_PASTE_MAX_GAP
                {
                    logging::log_event(&format!(
                        "[paste] translated replayed newline target={} elapsed_ms={} matched_chars={}",
                        state.target.as_str(),
                        now.duration_since(state.first_seen_at).as_millis(),
                        state.cursor.saturating_sub(1)
                    ));
                    PasteKeyHandling::InsertText(state.target.newline_text().to_string())
                } else if unit == '\n' {
                    self.state = None;
                    return PasteKeyHandling::Passthrough;
                } else {
                    PasteKeyHandling::InsertText(unit.to_string())
                }
            }
        };

        let should_clear = state.cursor >= state.source_text.len();
        if should_clear {
            self.state = None;
        }
        handling
    }
}

fn paste_target(shell: &TuiShell) -> Option<PasteTarget> {
    if shell.is_model_list_overlay_active()
        || shell.is_language_picker_active()
        || shell.is_approval_picker_active()
        || shell.is_tui_picker_active()
        || shell.is_mode_picker_active()
        || shell.is_thread_picker_active()
        || shell.is_rewind_picker_active()
        || shell.is_fork_picker_active()
        || shell.is_image_picker_active()
        || shell.is_marketplace_view_active()
    {
        None
    } else if shell.is_bottom_form_active() {
        Some(if shell.bottom_form_preserves_newline() {
            PasteTarget::BottomFormMultiline
        } else {
            PasteTarget::BottomFormSingleLine
        })
    } else {
        Some(PasteTarget::MainInput)
    }
}

fn load_clipboard_text() -> Option<String> {
    let text = arboard::Clipboard::new().ok()?.get_text().ok()?;
    let normalized = normalize_pasted_text(&text);
    (!normalized.is_empty()).then_some(normalized)
}

fn load_clipboard_image() -> Option<std::path::PathBuf> {
    use image::{ImageBuffer, Rgba};
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    let mut clipboard = match arboard::Clipboard::new() {
        Ok(c) => c,
        Err(e) => {
            logging::log_event(&format!("[clipboard] cannot access clipboard: {}", e));
            return None;
        }
    };

    let image = match clipboard.get_image() {
        Ok(i) => i,
        Err(_) => return None,
    };

    let temp_dir = std::env::temp_dir().join("spirit").join("clipboard-images");
    if let Err(e) = fs::create_dir_all(&temp_dir) {
        logging::log_event(&format!("[clipboard] cannot create temp directory: {}", e));
        return None;
    }

    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()?
        .as_nanos();
    let filename = format!("clipboard_{}.png", timestamp);
    let path = temp_dir.join(filename);

    let rgba: Vec<u8> = image
        .bytes
        .chunks_exact(4)
        .flat_map(|bgra| [bgra[2], bgra[1], bgra[0], bgra[3]])
        .collect();

    let img =
        match ImageBuffer::<Rgba<u8>, _>::from_vec(image.width as u32, image.height as u32, rgba) {
            Some(i) => i,
            None => {
                logging::log_event("[clipboard] image format conversion failed");
                return None;
            }
        };

    if let Err(e) = img.save_with_format(&path, image::ImageFormat::Png) {
        logging::log_event(&format!("[clipboard] cannot save image: {}", e));
        return None;
    }

    Some(path)
}

fn load_multiline_clipboard_text() -> Option<String> {
    let normalized = load_clipboard_text()?;
    normalized.contains('\n').then_some(normalized)
}

fn key_to_paste_unit(key: &crossterm::event::KeyEvent) -> Option<char> {
    if key.modifiers.contains(KeyModifiers::CONTROL) {
        return None;
    }

    match key.code {
        KeyCode::Char(ch) => Some(ch),
        KeyCode::Enter => Some('\n'),
        _ => None,
    }
}

fn next_paste_unit_in_batch(remaining: &[Event]) -> Option<char> {
    remaining.iter().find_map(|evt| match evt {
        Event::Key(key) if matches!(key.kind, KeyEventKind::Press | KeyEventKind::Repeat) => {
            key_to_paste_unit(key)
        }
        _ => None,
    })
}

fn maybe_log_event_batch(shell: &TuiShell, events: &[Event]) {
    let mut key_events = 0usize;
    let mut char_keys = 0usize;
    let mut enter_keys = 0usize;
    let mut paste_events = 0usize;

    for event in events {
        match event {
            Event::Paste(_) => paste_events += 1,
            Event::Key(key) if matches!(key.kind, KeyEventKind::Press | KeyEventKind::Repeat) => {
                key_events += 1;
                match key.code {
                    KeyCode::Char(_) => char_keys += 1,
                    KeyCode::Enter => enter_keys += 1,
                    _ => {}
                }
            }
            _ => {}
        }
    }

    if paste_events == 0 && !(enter_keys > 0 && char_keys >= 4) {
        return;
    }

    logging::log_event(&format!(
        "[input-batch] target={} events={} keys={} chars={} enters={} paste_events={} busy={} bottom_form={}",
        paste_target(shell)
            .map(PasteTarget::as_str)
            .unwrap_or("picker"),
        events.len(),
        key_events,
        char_keys,
        enter_keys,
        paste_events,
        shell.view_model().pending_response_active,
        shell.is_bottom_form_active()
    ));
}

#[cfg(target_os = "windows")]
fn shift_pressed_fallback() -> bool {
    unsafe {
        (GetAsyncKeyState(VK_LSHIFT as i32) as u16 & 0x8000) != 0
            || (GetAsyncKeyState(VK_RSHIFT as i32) as u16 & 0x8000) != 0
    }
}

#[cfg(not(target_os = "windows"))]
fn shift_pressed_fallback() -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    use crossterm::event::{KeyCode, KeyEvent, KeyEventKind, KeyEventState, KeyModifiers};

    #[test]
    fn model_add_accepts_generic_options_and_rejects_removed_vendor_flags() {
        let parsed = Cli::try_parse_from([
            "spirit",
            "--model",
            "acme::model-1",
            "model",
            "add",
            "model-1",
            "--provider",
            "acme",
            "--option",
            "region=eu",
            "--option",
            "maxRetries=3",
            "--credential-env",
            "apiKey=ACME_API_KEY",
            "--effort",
            "high",
            "--capability",
            "languageModel",
            "--capability",
            "audio",
        ])
        .expect("parse generic model add");

        assert_eq!(parsed.model.as_deref(), Some("acme::model-1"));
        match parsed.command {
            Some(Commands::Model { action }) => match *action {
                ModelAction::Add {
                    name,
                    provider,
                    options,
                    credential_envs,
                    effort,
                    capabilities,
                    ..
                } => {
                    assert_eq!(name, "model-1");
                    assert_eq!(provider.as_deref(), Some("acme"));
                    assert_eq!(options, vec!["region=eu", "maxRetries=3"]);
                    assert_eq!(credential_envs, vec!["apiKey=ACME_API_KEY"]);
                    assert_eq!(effort.as_deref(), Some("high"));
                    assert_eq!(capabilities, vec!["languageModel", "audio"]);
                }
                _ => panic!("expected ModelAction::Add"),
            },
            _ => panic!("expected Commands::Model"),
        }

        for removed in [
            "--transport-kind",
            "--reasoning-effort",
            "--azure-resource-name",
            "--provider-site",
            "--billing-plan",
            "--workspace-id",
            "--vertex-project",
            "--aws-region",
            "--key",
        ] {
            assert!(
                Cli::try_parse_from(["spirit", "model", "add", "m1", removed, "val"]).is_err(),
                "removed flag {removed} must be rejected"
            );
        }
    }

    #[test]
    fn remote_management_subcommands_parse() {
        let cli = Cli::try_parse_from([
            "spirit",
            "remote",
            "enable",
            "--host",
            "127.0.0.1",
            "--port",
            "7788",
        ])
        .expect("parse remote enable");
        match cli.command {
            Some(Commands::Remote {
                action: RemoteAction::Enable { host, port },
            }) => {
                assert_eq!(host.as_deref(), Some("127.0.0.1"));
                assert_eq!(port, Some(7788));
            }
            _ => panic!("unexpected command"),
        }

        let pair = Cli::try_parse_from(["spirit", "remote", "pair", "--name", "Test Device"])
            .expect("parse remote pair");
        match pair.command {
            Some(Commands::Remote {
                action: RemoteAction::Pair { name, origin },
            }) => {
                assert_eq!(name.as_deref(), Some("Test Device"));
                assert_eq!(origin, None);
            }
            _ => panic!("unexpected command"),
        }
    }

    #[test]
    fn session_subcommands_parse() {
        let list = Cli::try_parse_from(["spirit", "session", "list"]).expect("parse session list");
        assert!(matches!(
            list.command,
            Some(Commands::Session {
                action: SessionAction::List { json: false }
            })
        ));
        let list_json = Cli::try_parse_from(["spirit", "session", "list", "--json"])
            .expect("parse session list --json");
        assert!(matches!(
            list_json.command,
            Some(Commands::Session {
                action: SessionAction::List { json: true }
            })
        ));

        let export = Cli::try_parse_from(["spirit", "session", "export", "0b6f7d1e", "--json"])
            .expect("parse session export");
        match export.command {
            Some(Commands::Session {
                action: SessionAction::Export { id, json },
            }) => {
                assert_eq!(id, "0b6f7d1e");
                assert!(json);
            }
            _ => panic!("unexpected command"),
        }
    }

    #[test]
    fn session_export_requires_an_id_and_the_json_format() {
        assert!(Cli::try_parse_from(["spirit", "session", "export", "0b6f7d1e"]).is_err());
        assert!(Cli::try_parse_from(["spirit", "session", "export", "--json"]).is_err());
    }

    #[test]
    fn prompt_trailing_absorbs_lookalike_flags() {
        let cli = Cli::try_parse_from(["spirit", "-p", "x", "-a", "bypass-approval"])
            .expect("trailing tokens after -p should parse as prompt");
        assert_eq!(cli.prompt, vec!["x", "-a", "bypass-approval"]);
        assert!(cli.approval.is_none());
    }

    #[test]
    fn approval_before_prompt_still_applies() {
        let cli = Cli::try_parse_from(["spirit", "-a", "bypass-approval", "-p", "hello"])
            .expect("options before -p should parse normally");
        assert_eq!(cli.approval.as_deref(), Some("bypass-approval"));
        assert_eq!(cli.prompt, vec!["hello"]);
    }

    fn key(code: KeyCode) -> KeyEvent {
        KeyEvent {
            code,
            modifiers: KeyModifiers::NONE,
            kind: KeyEventKind::Press,
            state: KeyEventState::NONE,
        }
    }

    fn ctrl_v() -> KeyEvent {
        KeyEvent {
            code: KeyCode::Char('v'),
            modifiers: KeyModifiers::CONTROL,
            kind: KeyEventKind::Press,
            state: KeyEventState::NONE,
        }
    }

    #[test]
    fn ordinary_typing_never_reads_os_clipboard() {
        let mut tracker = PasteReplayTracker::default();
        let start = Instant::now();
        let mut clipboard_reads = 0usize;

        for (index, ch) in "Hello world, typing normally".chars().enumerate() {
            let handling = tracker.intercept_key_with(
                &key(KeyCode::Char(ch)),
                Some(PasteTarget::MainInput),
                start + Duration::from_millis(index as u64 * 40),
                None,
                || {
                    clipboard_reads += 1;
                    Some("Hello\nWorld".to_string())
                },
            );
            assert_eq!(handling, PasteKeyHandling::Passthrough);
        }
        assert_eq!(clipboard_reads, 0);

        // Pressing Enter after ordinary typing (> IMPLICIT_PASTE_MAX_GAP) also skips the clipboard.
        let enter_handling = tracker.intercept_key_with(
            &key(KeyCode::Enter),
            Some(PasteTarget::MainInput),
            start + Duration::from_millis(28 * 40 + 50),
            None,
            || {
                clipboard_reads += 1;
                Some("Hello\nWorld".to_string())
            },
        );
        assert_eq!(enter_handling, PasteKeyHandling::Passthrough);
        assert_eq!(clipboard_reads, 0);

        // A standalone blank Enter or single-char confirmation + Enter without batch continuation
        // also skips the clipboard.
        assert_eq!(
            tracker.intercept_key_with(
                &key(KeyCode::Enter),
                Some(PasteTarget::MainInput),
                start + Duration::from_millis(2000),
                None,
                || {
                    clipboard_reads += 1;
                    Some("\nWorld".to_string())
                },
            ),
            PasteKeyHandling::Passthrough
        );
        assert_eq!(
            tracker.intercept_key_with(
                &key(KeyCode::Char('y')),
                Some(PasteTarget::MainInput),
                start + Duration::from_millis(2500),
                None,
                || {
                    clipboard_reads += 1;
                    Some("y\nWorld".to_string())
                },
            ),
            PasteKeyHandling::Passthrough
        );
        assert_eq!(
            tracker.intercept_key_with(
                &key(KeyCode::Enter),
                Some(PasteTarget::MainInput),
                start + Duration::from_millis(2505),
                None,
                || {
                    clipboard_reads += 1;
                    Some("y\nWorld".to_string())
                },
            ),
            PasteKeyHandling::Passthrough
        );
        assert_eq!(clipboard_reads, 0);
    }

    #[test]
    fn implicit_multiline_replay_handles_single_char_and_blank_first_lines_in_batch() {
        let start = Instant::now();

        // Single-character first line (e.g., JSON block starting with "{\n  \"a\": 1\n}").
        let mut tracker = PasteReplayTracker::default();
        let json_clipboard = "{\n  \"a\": 1\n}";
        let mut clipboard_reads = 0usize;
        assert_eq!(
            tracker.intercept_key_with(
                &key(KeyCode::Char('{')),
                Some(PasteTarget::MainInput),
                start,
                Some('\n'),
                || {
                    clipboard_reads += 1;
                    Some(json_clipboard.to_string())
                }
            ),
            PasteKeyHandling::Passthrough
        );
        assert_eq!(clipboard_reads, 0);
        assert_eq!(
            tracker.intercept_key_with(
                &key(KeyCode::Enter),
                Some(PasteTarget::MainInput),
                start + Duration::from_millis(2),
                Some(' '),
                || {
                    clipboard_reads += 1;
                    Some(json_clipboard.to_string())
                }
            ),
            PasteKeyHandling::InsertText("\n".to_string())
        );
        assert_eq!(clipboard_reads, 1);

        // Leading blank line ("\n\nline3") followed by continuation keys in the same batch.
        let mut blank_tracker = PasteReplayTracker::default();
        let blank_clipboard = "\n\nline3";
        let mut blank_reads = 0usize;
        assert_eq!(
            blank_tracker.intercept_key_with(
                &key(KeyCode::Enter),
                Some(PasteTarget::MainInput),
                start,
                Some('\n'),
                || {
                    blank_reads += 1;
                    Some(blank_clipboard.to_string())
                }
            ),
            PasteKeyHandling::InsertText("\n".to_string())
        );
        assert_eq!(blank_reads, 1);
        assert_eq!(
            blank_tracker.intercept_key_with(
                &key(KeyCode::Enter),
                Some(PasteTarget::MainInput),
                start + Duration::from_millis(2),
                Some('l'),
                || {
                    blank_reads += 1;
                    Some(blank_clipboard.to_string())
                }
            ),
            PasteKeyHandling::InsertText("\n".to_string())
        );
        assert_eq!(blank_reads, 1);
    }

    #[test]
    fn implicit_multiline_replay_inserts_newline_and_reads_clipboard_once() {
        let mut tracker = PasteReplayTracker::default();
        let clipboard = "Hello\nThis is a test\nbro";
        let start = Instant::now();
        let mut clipboard_reads = 0usize;

        for (ch, offset) in [('H', 0), ('e', 5), ('l', 10), ('l', 15), ('o', 20)] {
            assert_eq!(
                tracker.intercept_key_with(
                    &key(KeyCode::Char(ch)),
                    Some(PasteTarget::MainInput),
                    start + Duration::from_millis(offset),
                    None,
                    || {
                        clipboard_reads += 1;
                        Some(clipboard.to_string())
                    }
                ),
                PasteKeyHandling::Passthrough
            );
        }
        assert_eq!(clipboard_reads, 0);

        assert_eq!(
            tracker.intercept_key_with(
                &key(KeyCode::Enter),
                Some(PasteTarget::MainInput),
                start + Duration::from_millis(25),
                None,
                || {
                    clipboard_reads += 1;
                    Some(clipboard.to_string())
                }
            ),
            PasteKeyHandling::InsertText("\n".to_string())
        );
        assert_eq!(clipboard_reads, 1);

        // Subsequent lines in the same paste stream reuse the cached state without re-reading the clipboard.
        let mut offset = 30u64;
        for ch in "This is a test".chars() {
            assert_eq!(
                tracker.intercept_key_with(
                    &key(KeyCode::Char(ch)),
                    Some(PasteTarget::MainInput),
                    start + Duration::from_millis(offset),
                    None,
                    || {
                        clipboard_reads += 1;
                        Some(clipboard.to_string())
                    }
                ),
                PasteKeyHandling::InsertText(ch.to_string())
            );
            offset += 2;
        }
        assert_eq!(
            tracker.intercept_key_with(
                &key(KeyCode::Enter),
                Some(PasteTarget::MainInput),
                start + Duration::from_millis(offset),
                None,
                || {
                    clipboard_reads += 1;
                    Some(clipboard.to_string())
                }
            ),
            PasteKeyHandling::InsertText("\n".to_string())
        );
        assert_eq!(clipboard_reads, 1);
    }

    #[test]
    fn implicit_multiline_replay_normalizes_newline_in_single_line_bottom_form() {
        let mut tracker = PasteReplayTracker::default();
        let clipboard = "Header\nBearer";
        let start = Instant::now();
        let mut clipboard_reads = 0usize;

        for (index, ch) in ['H', 'e', 'a', 'd', 'e', 'r'].into_iter().enumerate() {
            assert_eq!(
                tracker.intercept_key_with(
                    &key(KeyCode::Char(ch)),
                    Some(PasteTarget::BottomFormSingleLine),
                    start + Duration::from_millis(index as u64 * 5),
                    None,
                    || {
                        clipboard_reads += 1;
                        Some(clipboard.to_string())
                    }
                ),
                PasteKeyHandling::Passthrough
            );
        }

        assert_eq!(
            tracker.intercept_key_with(
                &key(KeyCode::Enter),
                Some(PasteTarget::BottomFormSingleLine),
                start + Duration::from_millis(35),
                None,
                || {
                    clipboard_reads += 1;
                    Some(clipboard.to_string())
                }
            ),
            PasteKeyHandling::InsertText(" ".to_string())
        );
        assert_eq!(clipboard_reads, 1);
    }

    #[test]
    fn implicit_multiline_replay_preserves_newline_in_multiline_bottom_form() {
        let mut tracker = PasteReplayTracker::default();
        let clipboard = "line1\nline2";
        let start = Instant::now();
        let mut clipboard_reads = 0usize;

        for (index, ch) in ['l', 'i', 'n', 'e', '1'].into_iter().enumerate() {
            assert_eq!(
                tracker.intercept_key_with(
                    &key(KeyCode::Char(ch)),
                    Some(PasteTarget::BottomFormMultiline),
                    start + Duration::from_millis(index as u64 * 5),
                    None,
                    || {
                        clipboard_reads += 1;
                        Some(clipboard.to_string())
                    }
                ),
                PasteKeyHandling::Passthrough
            );
        }

        assert_eq!(
            tracker.intercept_key_with(
                &key(KeyCode::Enter),
                Some(PasteTarget::BottomFormMultiline),
                start + Duration::from_millis(30),
                None,
                || {
                    clipboard_reads += 1;
                    Some(clipboard.to_string())
                }
            ),
            PasteKeyHandling::InsertText("\n".to_string())
        );
        assert_eq!(clipboard_reads, 1);
    }

    #[test]
    fn delayed_enter_is_not_treated_as_implicit_paste() {
        let mut tracker = PasteReplayTracker::default();
        let clipboard = "Hello\nWorld";
        let start = Instant::now();
        let mut clipboard_reads = 0usize;

        for (index, ch) in ['H', 'e', 'l', 'l', 'o'].into_iter().enumerate() {
            assert_eq!(
                tracker.intercept_key_with(
                    &key(KeyCode::Char(ch)),
                    Some(PasteTarget::MainInput),
                    start + Duration::from_millis(index as u64 * 80),
                    None,
                    || {
                        clipboard_reads += 1;
                        Some(clipboard.to_string())
                    }
                ),
                PasteKeyHandling::Passthrough
            );
        }

        assert_eq!(
            tracker.intercept_key_with(
                &key(KeyCode::Enter),
                Some(PasteTarget::MainInput),
                start + Duration::from_millis(500),
                None,
                || {
                    clipboard_reads += 1;
                    Some(clipboard.to_string())
                }
            ),
            PasteKeyHandling::Passthrough
        );
        assert_eq!(clipboard_reads, 0);
    }

    #[test]
    fn explicit_paste_suppresses_following_replay() {
        let mut tracker = PasteReplayTracker::default();
        let start = Instant::now();
        tracker.prime_explicit_replay_suppression("Hello\nWorld", PasteTarget::MainInput, start);

        assert_eq!(
            tracker.intercept_key(&ctrl_v(), Some(PasteTarget::MainInput), start, None),
            PasteKeyHandling::Passthrough
        );
        assert_eq!(
            tracker.intercept_key(
                &key(KeyCode::Char('H')),
                Some(PasteTarget::MainInput),
                start + Duration::from_millis(5),
                None
            ),
            PasteKeyHandling::Suppress
        );
        for (index, ch) in ['e', 'l', 'l', 'o'].into_iter().enumerate() {
            assert_eq!(
                tracker.intercept_key(
                    &key(KeyCode::Char(ch)),
                    Some(PasteTarget::MainInput),
                    start + Duration::from_millis(10 + index as u64 * 5),
                    None
                ),
                PasteKeyHandling::Suppress
            );
        }
        assert_eq!(
            tracker.intercept_key(
                &key(KeyCode::Enter),
                Some(PasteTarget::MainInput),
                start + Duration::from_millis(35),
                None
            ),
            PasteKeyHandling::Suppress
        );
    }
}
