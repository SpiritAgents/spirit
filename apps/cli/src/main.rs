use anyhow::{Result, anyhow};
use clap::{ArgAction, CommandFactory, Parser, Subcommand};
use crossterm::event::{
    self, Event, KeyCode, KeyEvent, KeyEventKind, KeyModifiers, MouseButton, MouseEventKind,
};
use ratatui::Terminal;
use std::{
    io::{self, IsTerminal, Read},
    time::{Duration, Instant},
};

use spirit::ports::{ApprovalLevel, TuiMode};
use spirit::tui::clipboard::normalize_pasted_text;
use spirit::tui::paste_replay::{
    PasteKeyHandling, PasteReplayTracker, PasteTarget, maybe_log_event_batch,
    next_paste_units_in_batch, paste_target,
};
use spirit::tui::{ClipboardPasteResult, InlineRecreate, TerminalGuard};
use spirit::{
    AutomationCommand, ConfigCommand, ExtensionCommand, GitCommand, GlobalCliOptions, HookCommand,
    McpCommand, ModelCommand, PermissionCommand, RemoteCommand, SessionCommand, SkillCommand,
    TuiShell, bootstrap_config, handle_automation_cli, handle_config_cli, handle_extension_cli,
    handle_git_cli, handle_hooks_cli, handle_mcp_cli, handle_model_cli, handle_permissions_cli,
    handle_session_cli, handle_skill_cli, logging, resolve_session_tui_mode, run_headless_prompt,
    run_serve, tui,
};

const MAX_EVENT_BATCH_PER_TICK: usize = 2048;
const ACTIVE_POLL_INTERVAL: Duration = Duration::from_millis(16);
const IDLE_POLL_INTERVAL: Duration = Duration::from_millis(50);

#[cfg(target_os = "windows")]
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LSHIFT, VK_RSHIFT};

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

    /// Set approval level (persisted for the session).
    #[arg(short = 'a', long, value_enum, value_name = "approval")]
    approval: Option<ApprovalLevel>,

    /// UI language locale code (persisted).
    #[arg(long = "language", short = 'l', value_name = "language", global = true)]
    language: Option<String>,

    /// TUI layout for this process only (not persisted).
    #[arg(short = 't', long = "tui", value_enum, value_name = "tui")]
    tui: Option<TuiMode>,

    #[command(subcommand)]
    command: Option<Commands>,

    /// Headless prompt (must be last). Pass `-` to read from stdin; piped stdin is appended
    /// automatically. Remaining tokens after -p/--prompt are the prompt, including values that
    /// look like flags (e.g. -a), so put -m/-a/-l before -p.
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
    /// Inspect local diagnostics without contacting the daemon
    Debug {
        #[command(subcommand)]
        action: stream_debug::DebugCommand,
    },
    /// Manage workspace, user, and extension skills
    Skill {
        #[command(subcommand)]
        action: Option<SkillCommand>,
    },
    /// Manage and trigger automations
    Automation {
        #[command(subcommand)]
        action: AutomationCommand,
    },
    /// Inspect Git status and worktrees
    Git {
        #[command(subcommand)]
        action: GitCommand,
    },
    /// Start the interactive terminal UI
    Interactive {
        /// TUI layout for this process only (not persisted).
        #[arg(short = 't', long = "tui", value_enum, value_name = "tui")]
        tui: Option<TuiMode>,
    },
    /// Run the shared server daemon in the foreground (WebSocket backend for hosts)
    Serve,
    /// List, configure, and switch models
    Model {
        #[command(subcommand)]
        action: Box<ModelCommand>,
    },
    /// View and update CLI configuration
    Config {
        #[command(subcommand)]
        action: ConfigCommand,
    },
    /// Manage and invoke MCP servers, tools, resources, and prompts
    Mcp {
        #[command(subcommand)]
        action: McpCommand,
    },
    /// Manage installed extensions and marketplaces
    Extension {
        #[command(subcommand)]
        action: ExtensionCommand,
    },
    /// List and validate Agent lifecycle hooks
    Hook {
        #[command(subcommand)]
        action: HookCommand,
    },
    /// Configure and pair Remote Control devices
    Remote {
        #[command(subcommand)]
        action: RemoteCommand,
    },
    /// Evaluate shell and file-read permission rules
    Permission {
        #[command(subcommand)]
        action: PermissionCommand,
    },
    /// List and export stored sessions
    Session {
        #[command(subcommand)]
        action: SessionCommand,
    },
}

mod stream_debug;

fn main() -> Result<()> {
    let cli = Cli::parse();
    if cli.version {
        print!("{}", Cli::command().render_version());
        return Ok(());
    }
    if let Some(Commands::Debug { action }) = &cli.command {
        if !cli.prompt.is_empty() {
            return Err(anyhow!("Debug commands do not accept prompts"));
        }
        return action.run();
    }
    spirit::logging::init_logging();
    let raw_prompt = if cli.prompt.is_empty() {
        None
    } else {
        Some(cli.prompt.join(" "))
    };
    let prompt = resolve_invocation_prompt(
        raw_prompt.as_deref(),
        cli.command.as_ref(),
        io::stdin().is_terminal(),
        io::stdout().is_terminal(),
        || {
            let mut buf = String::new();
            io::stdin().read_to_string(&mut buf)?;
            Ok(buf)
        },
    )?;
    let options = GlobalCliOptions {
        model: cli.model.clone(),
        approval: cli.approval,
        language: cli.language.clone(),
        tui: cli.tui,
    };

    if should_bypass_daemon_bootstrap(prompt.as_deref(), cli.command.as_ref()) {
        return run_serve();
    }

    let config = bootstrap_config(&options)?;

    // --prompt always wins (including when combined with `interactive`).
    if let Some(prompt) = prompt.as_deref() {
        return run_headless_prompt(prompt, &options, config);
    }

    match cli.command {
        Some(Commands::Debug { .. }) => unreachable!("handled before bootstrap"),
        Some(Commands::Skill { action }) => {
            handle_skill_cli(action.unwrap_or(SkillCommand::List { json: false }))?
        }
        Some(Commands::Automation { action }) => handle_automation_cli(action)?,
        Some(Commands::Git { action }) => handle_git_cli(action)?,
        Some(Commands::Serve) => run_serve()?,
        Some(Commands::Interactive { tui }) => {
            let mut interactive_options = options;
            if let Some(mode) = tui {
                interactive_options.tui = Some(mode);
            }
            run_interactive(&interactive_options, &config)?
        }
        None => run_interactive(&options, &config)?,
        Some(Commands::Model { action }) => handle_model_cli(*action)?,
        Some(Commands::Config { action }) => handle_config_cli(action)?,
        Some(Commands::Mcp { action }) => handle_mcp_cli(action)?,
        Some(Commands::Hook { action }) => handle_hooks_cli(action)?,
        Some(Commands::Remote { action }) => spirit::remote::handle_remote_cli(action)?,
        Some(Commands::Permission { action }) => handle_permissions_cli(action)?,
        Some(Commands::Session { action }) => handle_session_cli(action)?,
        Some(Commands::Extension { action }) => handle_extension_cli(action)?,
    }

    Ok(())
}

fn should_bypass_daemon_bootstrap(prompt: Option<&str>, command: Option<&Commands>) -> bool {
    prompt.is_none() && matches!(command, Some(Commands::Serve))
}

const NON_TTY_INTERACTIVE_ERROR: &str = "Interactive mode requires a terminal (TTY). Pass -p/--prompt or pipe a prompt on stdin for non-interactive mode.";

/// Resolves the headless prompt (including piped stdin and `-p -`) and rejects
/// non-TTY interactive invocations before daemon bootstrap runs.
fn resolve_invocation_prompt<F>(
    raw_prompt: Option<&str>,
    command: Option<&Commands>,
    stdin_is_tty: bool,
    stdout_is_tty: bool,
    read_stdin: F,
) -> Result<Option<String>>
where
    F: FnOnce() -> io::Result<String>,
{
    if let Some(prompt) = raw_prompt {
        let trimmed = prompt.trim();
        if trimmed == "-" {
            let piped = read_stdin()?;
            let body = piped.trim_end_matches(['\r', '\n']);
            if body.trim().is_empty() {
                return Err(anyhow!("Prompt cannot be empty"));
            }
            return Ok(Some(body.to_string()));
        }
        if !stdin_is_tty {
            let piped = read_stdin()?;
            let body = piped.trim_end_matches(['\r', '\n']);
            if !body.trim().is_empty() {
                if trimmed.is_empty() {
                    return Ok(Some(body.to_string()));
                }
                return Ok(Some(format!("{trimmed}\n\n{body}")));
            }
        }
        if trimmed.is_empty() {
            return Err(anyhow!("Prompt cannot be empty"));
        }
        return Ok(Some(trimmed.to_string()));
    }

    match command {
        None => {
            if !stdin_is_tty {
                let piped = read_stdin()?;
                let body = piped.trim_end_matches(['\r', '\n']);
                if !body.trim().is_empty() {
                    return Ok(Some(body.to_string()));
                }
                return Err(anyhow!("{NON_TTY_INTERACTIVE_ERROR}"));
            }
            if !stdout_is_tty {
                return Err(anyhow!("{NON_TTY_INTERACTIVE_ERROR}"));
            }
            Ok(None)
        }
        Some(Commands::Interactive { .. }) => {
            if !stdin_is_tty || !stdout_is_tty {
                return Err(anyhow!("{NON_TTY_INTERACTIVE_ERROR}"));
            }
            Ok(None)
        }
        Some(_) => Ok(None),
    }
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
    next: TuiMode,
) -> Result<()> {
    let next_inline = next.is_inline();
    if next_inline == viewport.inline {
        return Ok(());
    }
    if viewport.inline {
        // Push uncommitted live lines into the system scrollback before erasing the chrome, so the conversation does not live only in the viewport about to be cleared.
        let _ = shell.sync_inline_scrollback(terminal)?;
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
    let inline = resolve_session_tui_mode(options, config).is_inline();
    let (mut guard, mut terminal) = TerminalGuard::enter(inline)?;
    let run_result = run_app(&mut terminal, &mut guard, options, config, inline);
    drop(terminal);
    drop(guard);
    run_result
}

fn run_app(
    terminal: &mut Terminal<tui::InlineBackend>,
    guard: &mut TerminalGuard,
    options: &GlobalCliOptions,
    config: &spirit::model_registry::AppConfig,
    inline: bool,
) -> Result<()> {
    let mut shell = TuiShell::new_with_config(inline, config.clone())?;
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
    if let Some(approval) = options.approval {
        shell.apply_cli_approval_level(approval)?;
    }
    shell.run_deferred_session_start()?;
    let mut paste_tracker = PasteReplayTracker::default();
    shell.refresh_suggestions();
    let mut viewport = InlineViewportState::new(inline);
    if !viewport.inline {
        guard.enable_mouse_capture(terminal.backend_mut())?;
    }

    let mut dirty = true;

    while !shell.should_quit() && !guard.termination_requested() {
        if let Some(next) = shell.take_pending_tui_mode() {
            apply_session_tui_switch(terminal, guard, shell, &mut viewport, next)?;
            dirty = true;
        }
        if shell.poll_runtime() {
            dirty = true;
        }
        if shell.handle_stream_stall_timeout() {
            dirty = true;
        }
        if shell.tick() {
            dirty = true;
        }

        if dirty {
            if viewport.inline
                && let Ok(size) = terminal.size()
            {
                let needed = shell.inline_needed_viewport_height(size.width, size.height);
                let target_height = tui::next_inline_viewport_height(
                    viewport.height,
                    needed,
                    size.height,
                    shell.is_pending_response_active(),
                );
                let origin_y = if viewport.last_viewport.height > 0 {
                    viewport.last_viewport.y
                } else {
                    crossterm::cursor::position().map(|(_, y)| y).unwrap_or(0)
                };
                let width_shrunk =
                    viewport.last_viewport.width > 0 && size.width < viewport.last_viewport.width;
                if width_shrunk {
                    terminal.recreate_inline_at_row(origin_y, target_height)?;
                    viewport.height = target_height;
                } else if target_height != viewport.height {
                    terminal.set_inline_height(origin_y, viewport.height, target_height)?;
                    viewport.height = target_height;
                }
            }
            let scrollback_committed = shell.sync_inline_scrollback(terminal)?;
            let completed = terminal.draw(|frame| {
                let feedback = shell.draw(frame);
                if let Some(bottom) = feedback.inline_content_bottom {
                    viewport.last_content_bottom = bottom;
                }
                shell.apply_render_feedback(feedback);
            })?;
            if viewport.inline {
                viewport.last_viewport = completed.buffer.area;
            }
            dirty = scrollback_committed;
        }

        if guard.termination_requested() {
            break;
        }

        let poll_timeout = if shell.has_pending_runtime_activity() || dirty {
            Duration::ZERO
        } else if shell.needs_active_polling() {
            ACTIVE_POLL_INTERVAL
        } else {
            IDLE_POLL_INTERVAL
        };
        let has_event = match event::poll(poll_timeout) {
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

        if process_event_batch(shell, events, &mut paste_tracker) {
            dirty = true;
        }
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
) -> bool {
    maybe_log_event_batch(shell, &events);
    let mut pending_text = String::new();
    let mut bracketed_paste_chars = 0usize;
    let mut bracketed_paste_lines = 0usize;
    let mut changed = false;
    let now = Instant::now();

    paste_tracker.expire_if_idle(now);
    let next_batch_units = (events.len() > 1).then(|| next_paste_units_in_batch(&events));

    for (index, event) in events.iter().enumerate() {
        let next_batch_unit = next_batch_units.as_ref().and_then(|units| units[index]);
        match event {
            Event::Resize(_, _) => {
                changed = true;
                continue;
            }
            Event::Mouse(mouse) => {
                if shell.is_inline_mode() {
                    continue;
                }
                if !is_handled_mouse_event_kind(
                    mouse.kind,
                    shell.blocks_conversation_mouse_selection(),
                ) {
                    continue;
                }
                flush_pending_text(shell, &mut pending_text);
                if handle_mouse_event(shell, *mouse) {
                    changed = true;
                }
            }
            Event::Paste(text) => {
                if shell.is_subagent_view_active() {
                    if shell.has_active_subagent_viewer_approval() {
                        let normalized = normalize_pasted_text(text);
                        bracketed_paste_chars += normalized.chars().count();
                        bracketed_paste_lines += normalized.lines().count().max(1);
                        shell.paste_text_into_subagent_approval(&normalized);
                        changed = true;
                    }
                    continue;
                }
                if shell.is_marketplace_view_active() {
                    if shell.marketplace_filter_accepts_input() {
                        let normalized = normalize_pasted_text(text);
                        bracketed_paste_chars += normalized.chars().count();
                        bracketed_paste_lines += normalized.lines().count().max(1);
                        shell.marketplace_insert_filter_text(&normalized);
                        changed = true;
                    }
                    continue;
                }
                if shell.has_active_overlay() {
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
                changed = true;
            }
            Event::Key(key) => {
                let key = *key;
                if !is_active_key_event_kind(key.kind) {
                    continue;
                }

                match paste_tracker.intercept_key(&key, paste_target(shell), now, next_batch_unit) {
                    PasteKeyHandling::InsertText(text) => {
                        pending_text.push_str(&text);
                        changed = true;
                        continue;
                    }
                    PasteKeyHandling::Suppress => continue,
                    PasteKeyHandling::Passthrough => {}
                }

                if !shell.has_active_overlay()
                    && !shell.is_subagent_view_active()
                    && !shell.is_marketplace_view_active()
                    && !shell.is_bottom_form_active()
                    && pending_text.is_empty()
                    && matches!(key.code, KeyCode::Char('!'))
                    && !has_text_disqualifying_modifier(key.modifiers)
                    && shell.can_enter_shell_mode()
                {
                    flush_pending_text(shell, &mut pending_text);
                    shell.enter_shell_mode();
                    changed = true;
                    continue;
                }

                if !shell.has_active_overlay()
                    && !shell.is_subagent_view_active()
                    && !shell.is_marketplace_view_active()
                    && let Some(ch) = batched_text_char(&key)
                {
                    pending_text.push(ch);
                    changed = true;
                    continue;
                }

                flush_pending_text(shell, &mut pending_text);
                process_key_event(shell, key, paste_tracker, now);
                changed = true;
            }
            Event::FocusGained | Event::FocusLost => {}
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
    changed
}

fn is_active_key_event_kind(kind: KeyEventKind) -> bool {
    matches!(kind, KeyEventKind::Press | KeyEventKind::Repeat)
}

fn is_handled_mouse_event_kind(kind: MouseEventKind, blocks_selection: bool) -> bool {
    match kind {
        MouseEventKind::ScrollUp
        | MouseEventKind::ScrollDown
        | MouseEventKind::Up(MouseButton::Left) => true,
        MouseEventKind::Down(MouseButton::Left)
        | MouseEventKind::Drag(MouseButton::Left)
        | MouseEventKind::Up(MouseButton::Right) => !blocks_selection,
        _ => false,
    }
}

fn handle_mouse_event(shell: &mut TuiShell, mouse: crossterm::event::MouseEvent) -> bool {
    match mouse.kind {
        MouseEventKind::ScrollUp => {
            if !shell.scroll_active_overlay_up(3) {
                shell.scroll_history_up(3);
            }
            true
        }
        MouseEventKind::ScrollDown => {
            if !shell.scroll_active_overlay_down(3) {
                shell.scroll_history_down(3);
            }
            true
        }
        MouseEventKind::Down(MouseButton::Left) => {
            if !shell.blocks_conversation_mouse_selection() {
                shell.conversation_left_down(mouse.column, mouse.row);
                return true;
            }
            false
        }
        MouseEventKind::Drag(MouseButton::Left) => {
            if !shell.blocks_conversation_mouse_selection() {
                shell.conversation_left_drag(mouse.column, mouse.row);
                return true;
            }
            false
        }
        MouseEventKind::Up(MouseButton::Left) => {
            shell.conversation_left_up();
            true
        }
        MouseEventKind::Up(MouseButton::Right) => {
            if !shell.blocks_conversation_mouse_selection() {
                if let Err(e) = shell.copy_conversation_selection() {
                    logging::log_event(&format!("clipboard copy failed: {}", e));
                }
                return true;
            }
            false
        }
        _ => false,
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

fn has_text_disqualifying_modifier(modifiers: KeyModifiers) -> bool {
    modifiers.intersects(
        KeyModifiers::CONTROL
            | KeyModifiers::ALT
            | KeyModifiers::SUPER
            | KeyModifiers::HYPER
            | KeyModifiers::META,
    )
}

fn is_move_to_background_key(key: &KeyEvent) -> bool {
    matches!(key.code, KeyCode::Char(ch) if ch.eq_ignore_ascii_case(&'b'))
        && (key.modifiers.contains(KeyModifiers::CONTROL)
            || key.modifiers.contains(KeyModifiers::SUPER))
        && !key.modifiers.contains(KeyModifiers::ALT)
}

fn batched_text_char(key: &KeyEvent) -> Option<char> {
    match key.code {
        KeyCode::Char(ch) if !has_text_disqualifying_modifier(key.modifiers) => Some(ch),
        _ => None,
    }
}

fn process_key_event(
    shell: &mut TuiShell,
    key: KeyEvent,
    paste_tracker: &mut PasteReplayTracker,
    now: Instant,
) {
    if handle_overlay_key(shell, key) {
        return;
    }
    if shell.is_subagent_view_active() {
        handle_subagent_view_key(shell, key);
        return;
    }
    if shell.is_marketplace_view_active() {
        handle_marketplace_key(shell, key);
        return;
    }
    if shell.is_bottom_form_active() {
        handle_bottom_form_key(shell, key, paste_tracker, now);
        return;
    }
    handle_main_input_key(shell, key, paste_tracker, now);
}

fn handle_simple_picker_key(
    shell: &mut TuiShell,
    key: KeyEvent,
    cancel: fn(&mut TuiShell),
    prev: fn(&mut TuiShell),
    next: fn(&mut TuiShell),
    confirm: fn(&mut TuiShell),
) {
    match key.code {
        KeyCode::Esc => cancel(shell),
        KeyCode::Up => prev(shell),
        KeyCode::Down => next(shell),
        KeyCode::Enter => confirm(shell),
        KeyCode::Char('c') if key.modifiers.contains(KeyModifiers::CONTROL) => shell.request_quit(),
        _ => {}
    }
}

fn handle_overlay_key(shell: &mut TuiShell, key: KeyEvent) -> bool {
    if shell.is_model_picker_active() {
        handle_model_picker_key(shell, key);
        return true;
    }
    if shell.is_language_picker_active() {
        handle_simple_picker_key(
            shell,
            key,
            TuiShell::cancel_language_picker,
            TuiShell::select_prev_language,
            TuiShell::select_next_language,
            TuiShell::confirm_language_picker,
        );
        return true;
    }
    if shell.is_approval_picker_active() {
        handle_simple_picker_key(
            shell,
            key,
            TuiShell::cancel_approval_picker,
            TuiShell::select_prev_approval_level,
            TuiShell::select_next_approval_level,
            TuiShell::confirm_approval_picker,
        );
        return true;
    }
    if shell.is_tui_picker_active() {
        handle_simple_picker_key(
            shell,
            key,
            TuiShell::cancel_tui_picker,
            TuiShell::select_prev_tui_mode,
            TuiShell::select_next_tui_mode,
            TuiShell::confirm_tui_picker,
        );
        return true;
    }
    if shell.is_thread_picker_active() {
        handle_simple_picker_key(
            shell,
            key,
            TuiShell::cancel_thread_picker,
            TuiShell::select_prev_thread,
            TuiShell::select_next_thread,
            TuiShell::confirm_thread_picker,
        );
        return true;
    }
    if shell.is_rewind_picker_active() {
        handle_simple_picker_key(
            shell,
            key,
            TuiShell::cancel_rewind_picker,
            TuiShell::select_prev_rewind_target,
            TuiShell::select_next_rewind_target,
            TuiShell::confirm_rewind_picker,
        );
        return true;
    }
    if shell.is_fork_picker_active() {
        handle_simple_picker_key(
            shell,
            key,
            TuiShell::cancel_fork_picker,
            TuiShell::select_prev_fork_target,
            TuiShell::select_next_fork_target,
            TuiShell::confirm_fork_picker,
        );
        return true;
    }
    if shell.is_subagent_picker_active() {
        handle_simple_picker_key(
            shell,
            key,
            TuiShell::cancel_subagent_picker,
            TuiShell::select_prev_subagent,
            TuiShell::select_next_subagent,
            TuiShell::confirm_subagent_picker,
        );
        return true;
    }
    if shell.is_image_picker_active() {
        handle_simple_picker_key(
            shell,
            key,
            TuiShell::cancel_image_picker,
            TuiShell::select_prev_image,
            TuiShell::select_next_image,
            TuiShell::confirm_image_picker,
        );
        return true;
    }
    false
}

fn handle_model_picker_key(shell: &mut TuiShell, key: KeyEvent) {
    match key.code {
        KeyCode::Esc => shell.cancel_model_picker(),
        KeyCode::Up => shell.select_prev_model(),
        KeyCode::Down => shell.select_next_model(),
        KeyCode::Left => {
            let is_rtl = spirit::locale::current_ui_direction().is_rtl();
            shell.cycle_selected_model_effort(is_rtl);
        }
        KeyCode::Right => {
            let is_rtl = spirit::locale::current_ui_direction().is_rtl();
            shell.cycle_selected_model_effort(!is_rtl);
        }
        KeyCode::Char('t') if !has_text_disqualifying_modifier(key.modifiers) => {
            shell.toggle_selected_model_thinking();
        }
        KeyCode::Char('s') if !has_text_disqualifying_modifier(key.modifiers) => {
            shell.cycle_selected_model_service_tier();
        }
        KeyCode::Char('m') if !has_text_disqualifying_modifier(key.modifiers) => {
            shell.cycle_selected_model_mode();
        }
        KeyCode::Enter => shell.confirm_model_picker(),
        KeyCode::Char('c') if key.modifiers.contains(KeyModifiers::CONTROL) => {
            shell.request_quit();
        }
        _ => {}
    }
}

fn handle_subagent_view_key(shell: &mut TuiShell, key: KeyEvent) {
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
            if !has_text_disqualifying_modifier(key.modifiers)
                && shell.has_active_subagent_viewer_approval()
                && !shell.is_subagent_approval_input_active()
                && matches!(ch.to_ascii_lowercase(), 'y' | 'n' | 't') =>
        {
            let response = match ch.to_ascii_lowercase() {
                'y' => "y",
                'n' => "n",
                _ => "t",
            };
            shell.respond_to_active_subagent_approval(response);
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
            shell.move_subagent_approval_cursor_visual_left()
        }
        KeyCode::Right if shell.is_subagent_approval_input_active() => {
            shell.move_subagent_approval_cursor_visual_right()
        }
        KeyCode::Home if shell.is_subagent_approval_input_active() => {
            shell.move_subagent_approval_cursor_home()
        }
        KeyCode::End if shell.is_subagent_approval_input_active() => {
            shell.move_subagent_approval_cursor_end()
        }
        KeyCode::Char(ch)
            if !has_text_disqualifying_modifier(key.modifiers)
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
}

fn handle_marketplace_key(shell: &mut TuiShell, key: KeyEvent) {
    match key.code {
        KeyCode::Esc => shell.marketplace_go_back(),
        KeyCode::Enter => shell.marketplace_submit_selection(),
        KeyCode::Up => shell.marketplace_move_selection_prev(),
        KeyCode::Down => shell.marketplace_move_selection_next(),
        // The source bar switches sources directly; the list keeps focus.
        KeyCode::Left => {
            let delta = if spirit::locale::current_ui_direction().is_rtl() {
                1
            } else {
                -1
            };
            shell.marketplace_switch_source(delta);
        }
        KeyCode::Right => {
            let delta = if spirit::locale::current_ui_direction().is_rtl() {
                -1
            } else {
                1
            };
            shell.marketplace_switch_source(delta);
        }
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
        KeyCode::Char(ch)
            if !has_text_disqualifying_modifier(key.modifiers)
                && shell.marketplace_filter_accepts_input() =>
        {
            shell.marketplace_insert_filter_char(ch);
        }
        KeyCode::Char('c') if key.modifiers.contains(KeyModifiers::CONTROL) => {
            shell.request_quit();
        }
        _ => {}
    }
}

fn handle_bottom_form_key(
    shell: &mut TuiShell,
    key: KeyEvent,
    paste_tracker: &mut PasteReplayTracker,
    now: Instant,
) {
    match key.code {
        KeyCode::Esc => shell.dismiss_bottom_form(),
        KeyCode::Char(ch)
            if ch.eq_ignore_ascii_case(&'y') && key.modifiers.contains(KeyModifiers::CONTROL) =>
        {
            shell.copy_provider_auth_url()
        }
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
            if ch.eq_ignore_ascii_case(&'v') && key.modifiers.contains(KeyModifiers::CONTROL) =>
        {
            match shell.paste_bottom_form_from_os_clipboard() {
                Ok(text) if !text.is_empty() => {
                    let target = if shell.bottom_form_preserves_newline() {
                        PasteTarget::BottomFormMultiline
                    } else {
                        PasteTarget::BottomFormSingleLine
                    };
                    paste_tracker.prime_explicit_replay_suppression(&text, target, now);
                }
                Ok(_) => {}
                Err(e) => logging::log_event(&format!("clipboard paste failed: {}", e)),
            }
        }
        KeyCode::Char('c') if key.modifiers.contains(KeyModifiers::CONTROL) => {
            shell.request_quit();
        }
        KeyCode::Backspace => shell.bottom_form_backspace(),
        KeyCode::Delete => shell.bottom_form_delete(),
        KeyCode::Char(ch) if !has_text_disqualifying_modifier(key.modifiers) => {
            shell.bottom_form_insert_char(ch)
        }
        _ => {}
    }
}

fn handle_main_input_key(
    shell: &mut TuiShell,
    key: KeyEvent,
    paste_tracker: &mut PasteReplayTracker,
    now: Instant,
) {
    let suggestion_mode = shell.is_input_suggestion_active() && shell.has_slash_suggestions();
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
        KeyCode::Esc => {
            shell.handle_main_input_escape();
        }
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
            match shell.paste_from_os_clipboard() {
                Ok(ClipboardPasteResult::Image(_)) => {}
                Ok(ClipboardPasteResult::Text(text)) if !text.is_empty() => {
                    paste_tracker.prime_explicit_replay_suppression(
                        &text,
                        PasteTarget::MainInput,
                        now,
                    );
                }
                Ok(ClipboardPasteResult::Text(_)) => {}
                Err(e) => logging::log_event(&format!("clipboard paste failed: {}", e)),
            }
        }
        KeyCode::Char('c') if key.modifiers.contains(KeyModifiers::CONTROL) => shell.request_quit(),
        _ if is_move_to_background_key(&key) => {
            shell.move_foreground_tool_to_background();
        }
        KeyCode::Char('o') if key.modifiers.contains(KeyModifiers::CONTROL) => {
            shell.toggle_aux_details()
        }
        KeyCode::Char(ch)
            if ch.eq_ignore_ascii_case(&'a')
                && key.modifiers.contains(KeyModifiers::CONTROL)
                && !key.modifiers.contains(KeyModifiers::ALT) =>
        {
            shell.move_cursor_home();
        }
        KeyCode::Char(ch)
            if ch.eq_ignore_ascii_case(&'e')
                && key.modifiers.contains(KeyModifiers::CONTROL)
                && !key.modifiers.contains(KeyModifiers::ALT) =>
        {
            shell.move_cursor_end();
        }
        KeyCode::Char(ch)
            if ch.eq_ignore_ascii_case(&'w')
                && key.modifiers.contains(KeyModifiers::CONTROL)
                && !key.modifiers.contains(KeyModifiers::ALT) =>
        {
            if shell.delete_word_backward() {
                shell.clamp_cursor();
                shell.refresh_suggestions();
            }
        }
        KeyCode::Char(ch)
            if ch.eq_ignore_ascii_case(&'u')
                && key.modifiers.contains(KeyModifiers::CONTROL)
                && !key.modifiers.contains(KeyModifiers::ALT) =>
        {
            if shell.delete_to_line_start() {
                shell.clamp_cursor();
                shell.refresh_suggestions();
            }
        }
        KeyCode::Char(ch)
            if ch.eq_ignore_ascii_case(&'k')
                && key.modifiers.contains(KeyModifiers::CONTROL)
                && !key.modifiers.contains(KeyModifiers::ALT) =>
        {
            if shell.delete_to_line_end() {
                shell.clamp_cursor();
                shell.refresh_suggestions();
            }
        }
        KeyCode::Char(ch)
            if ch.eq_ignore_ascii_case(&'b')
                && key.modifiers.contains(KeyModifiers::ALT)
                && !key.modifiers.contains(KeyModifiers::CONTROL) =>
        {
            shell.move_cursor_word_left();
        }
        KeyCode::Char(ch)
            if ch.eq_ignore_ascii_case(&'f')
                && key.modifiers.contains(KeyModifiers::ALT)
                && !key.modifiers.contains(KeyModifiers::CONTROL) =>
        {
            shell.move_cursor_word_right();
        }
        KeyCode::Char(ch)
            if ch.eq_ignore_ascii_case(&'d')
                && key.modifiers.contains(KeyModifiers::ALT)
                && !key.modifiers.contains(KeyModifiers::CONTROL) =>
        {
            if shell.delete_word_forward() {
                shell.clamp_cursor();
                shell.refresh_suggestions();
            }
        }
        KeyCode::Up if suggestion_mode => shell.select_prev_suggestion(),
        KeyCode::Down if suggestion_mode => shell.select_next_suggestion(),
        KeyCode::Up => {
            if !shell.move_cursor_up() {
                let _ = shell.recall_previous_input();
            }
        }
        KeyCode::Down => {
            if !shell.move_cursor_down() {
                let _ = shell.recall_next_input();
            }
        }
        KeyCode::Tab if suggestion_mode => shell.complete_selected_suggestion(),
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
        KeyCode::Left
            if key.modifiers.contains(KeyModifiers::ALT)
                || key.modifiers.contains(KeyModifiers::CONTROL) =>
        {
            shell.move_cursor_visual_word_left();
        }
        KeyCode::Right
            if key.modifiers.contains(KeyModifiers::ALT)
                || key.modifiers.contains(KeyModifiers::CONTROL) =>
        {
            shell.move_cursor_visual_word_right();
        }
        KeyCode::Left => shell.move_cursor_visual_left(),
        KeyCode::Right
            if key.modifiers.is_empty()
                && key.kind == KeyEventKind::Press
                && shell.accept_composer_prediction() => {}
        KeyCode::Right => shell.move_cursor_visual_right(),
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
                && (shell.is_input_suggestion_loading() || shell.has_slash_suggestions()) =>
        {
            shell.confirm_selected_file_reference();
        }
        KeyCode::Enter => shell.submit_input(),
        KeyCode::Backspace if key.modifiers.contains(KeyModifiers::ALT) => {
            if shell.delete_word_backward() {
                shell.clamp_cursor();
                shell.refresh_suggestions();
            }
        }
        KeyCode::Backspace if shell.should_exit_shell_mode_on_backspace() => {
            shell.exit_shell_mode();
        }
        KeyCode::Backspace => {
            shell.backspace_at_cursor();
            shell.clamp_cursor();
            shell.refresh_suggestions();
        }
        KeyCode::Delete
            if key.modifiers.contains(KeyModifiers::ALT)
                || key.modifiers.contains(KeyModifiers::CONTROL) =>
        {
            if shell.delete_word_forward() {
                shell.clamp_cursor();
                shell.refresh_suggestions();
            }
        }
        KeyCode::Delete => {
            shell.delete_at_cursor();
            shell.clamp_cursor();
            shell.refresh_suggestions();
        }
        KeyCode::Char(ch) if !has_text_disqualifying_modifier(key.modifiers) => {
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

fn maybe_log_key_event(key: &KeyEvent, should_insert_newline: bool) {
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

    #[test]
    fn prompt_trailing_absorbs_lookalike_flags() {
        let cli = Cli::try_parse_from(["spirit", "-p", "x", "-a", "bypass-approval"])
            .expect("trailing tokens after -p should parse as prompt");
        assert_eq!(cli.prompt, vec!["x", "-a", "bypass-approval"]);
        assert!(cli.approval.is_none());
    }

    #[test]
    fn approval_before_prompt_requires_a_valid_level() {
        let cli = Cli::try_parse_from(["spirit", "-a", "bypass-approval", "-p", "hello"])
            .expect("options before -p should parse normally");
        assert_eq!(cli.approval, Some(ApprovalLevel::BypassApproval));
        assert_eq!(cli.prompt, vec!["hello"]);
        assert!(Cli::try_parse_from(["spirit", "--approval", "unknown"]).is_err());
    }

    #[test]
    fn serve_subcommand_bypasses_daemon_bootstrap_unless_prompt_is_present() {
        let serve = Cli::try_parse_from(["spirit", "serve"]).unwrap();
        assert!(should_bypass_daemon_bootstrap(None, serve.command.as_ref()));

        assert!(!should_bypass_daemon_bootstrap(
            Some("hello"),
            serve.command.as_ref()
        ));

        let interactive = Cli::try_parse_from(["spirit"]).unwrap();
        assert!(!should_bypass_daemon_bootstrap(
            None,
            interactive.command.as_ref()
        ));

        let git = Cli::try_parse_from(["spirit", "git", "status"]).unwrap();
        assert!(!should_bypass_daemon_bootstrap(None, git.command.as_ref()));
    }

    #[test]
    fn batched_text_char_rejects_shortcut_modifiers_and_allows_plain_and_shifted_text() {
        let plain_b = KeyEvent::new(KeyCode::Char('b'), KeyModifiers::NONE);
        let shifted_b = KeyEvent::new(KeyCode::Char('B'), KeyModifiers::SHIFT);
        assert_eq!(batched_text_char(&plain_b), Some('b'));
        assert_eq!(batched_text_char(&shifted_b), Some('B'));

        for modifiers in [
            KeyModifiers::CONTROL,
            KeyModifiers::ALT,
            KeyModifiers::SUPER,
            KeyModifiers::HYPER,
            KeyModifiers::META,
            KeyModifiers::SUPER | KeyModifiers::SHIFT,
            KeyModifiers::ALT | KeyModifiers::SHIFT,
        ] {
            let chord = KeyEvent::new(KeyCode::Char('b'), modifiers);
            assert_eq!(
                batched_text_char(&chord),
                None,
                "expected {:?} chord not to batch as text",
                modifiers
            );
        }
    }

    #[test]
    fn super_b_bypasses_text_batching_and_matches_move_to_background() {
        let super_b = KeyEvent::new(KeyCode::Char('b'), KeyModifiers::SUPER);
        let super_shift_b = KeyEvent::new(
            KeyCode::Char('B'),
            KeyModifiers::SUPER | KeyModifiers::SHIFT,
        );
        let ctrl_b = KeyEvent::new(KeyCode::Char('b'), KeyModifiers::CONTROL);
        let alt_b = KeyEvent::new(KeyCode::Char('b'), KeyModifiers::ALT);
        let super_alt_b =
            KeyEvent::new(KeyCode::Char('b'), KeyModifiers::SUPER | KeyModifiers::ALT);

        assert_eq!(batched_text_char(&super_b), None);
        assert!(is_move_to_background_key(&super_b));
        assert!(is_move_to_background_key(&super_shift_b));
        assert!(is_move_to_background_key(&ctrl_b));
        assert!(!is_move_to_background_key(&alt_b));
        assert!(!is_move_to_background_key(&super_alt_b));
        assert!(!is_move_to_background_key(&KeyEvent::new(
            KeyCode::Char('b'),
            KeyModifiers::NONE
        )));
    }

    #[test]
    fn language_is_global_while_tui_is_scoped_to_interactive_commands() {
        Cli::command().debug_assert();

        let model_list =
            Cli::try_parse_from(["spirit", "model", "list", "--language", "zh-Hans-CN"])
                .expect("--language should be accepted after subcommands");
        assert_eq!(model_list.language.as_deref(), Some("zh-Hans-CN"));

        let interactive_tui =
            Cli::try_parse_from(["spirit", "interactive", "--tui", "inline"]).unwrap();
        assert!(matches!(
            interactive_tui.command,
            Some(Commands::Interactive {
                tui: Some(TuiMode::Inline)
            })
        ));
        assert!(Cli::try_parse_from(["spirit", "model", "list", "--tui", "inline"]).is_err());
    }

    #[test]
    fn resolve_invocation_prompt_handles_piped_stdin_and_non_tty_guards() {
        let cli = Cli::try_parse_from(["spirit", "-p", "-"]).unwrap();
        let dash = resolve_invocation_prompt(
            Some(&cli.prompt.join(" ")),
            cli.command.as_ref(),
            false,
            false,
            || Ok("  indented line\nsecond line\n".to_string()),
        )
        .unwrap();
        assert_eq!(dash.as_deref(), Some("  indented line\nsecond line"));

        assert!(
            resolve_invocation_prompt(Some("-"), None, false, false, || Ok("  \n".to_string()))
                .is_err()
        );

        let combined = resolve_invocation_prompt(Some("review this"), None, false, false, || {
            Ok("diff --git a/x b/x\n+hello\n".to_string())
        })
        .unwrap();
        assert_eq!(
            combined.as_deref(),
            Some("review this\n\ndiff --git a/x b/x\n+hello")
        );

        let dev_null =
            resolve_invocation_prompt(Some("hello"), None, false, false, || Ok(String::new()))
                .unwrap();
        assert_eq!(dev_null.as_deref(), Some("hello"));

        let tty_prompt = resolve_invocation_prompt(Some("hello"), None, true, true, || {
            panic!("must not read stdin when stdin is a TTY")
        })
        .unwrap();
        assert_eq!(tty_prompt.as_deref(), Some("hello"));

        let piped_bare = resolve_invocation_prompt(None, None, false, false, || {
            Ok("summarize this\n".to_string())
        })
        .unwrap();
        assert_eq!(piped_bare.as_deref(), Some("summarize this"));

        assert!(
            resolve_invocation_prompt(None, None, false, true, || Ok(String::new()))
                .unwrap_err()
                .to_string()
                .contains("TTY")
        );
        assert!(
            resolve_invocation_prompt(None, None, true, false, || {
                panic!("must not read stdin when stdin is a TTY")
            })
            .unwrap_err()
            .to_string()
            .contains("TTY")
        );

        assert!(
            resolve_invocation_prompt(
                None,
                Some(&Commands::Interactive { tui: None }),
                false,
                true,
                || Ok("ignored".to_string()),
            )
            .unwrap_err()
            .to_string()
            .contains("TTY")
        );

        let non_interactive =
            resolve_invocation_prompt(None, Some(&Commands::Serve), false, false, || {
                panic!("must not read stdin for subcommands")
            })
            .unwrap();
        assert_eq!(non_interactive, None);

        let interactive_tty = resolve_invocation_prompt(None, None, true, true, || {
            panic!("must not read stdin when launching interactive TTY")
        })
        .unwrap();
        assert_eq!(interactive_tty, None);
    }

    #[test]
    fn ignored_key_and_mouse_events_do_not_trigger_dirty_redraws() {
        assert!(is_active_key_event_kind(KeyEventKind::Press));
        assert!(is_active_key_event_kind(KeyEventKind::Repeat));
        assert!(!is_active_key_event_kind(KeyEventKind::Release));

        assert!(!is_handled_mouse_event_kind(MouseEventKind::Moved, false));
        assert!(!is_handled_mouse_event_kind(MouseEventKind::Moved, true));
        assert!(!is_handled_mouse_event_kind(
            MouseEventKind::Down(MouseButton::Middle),
            false
        ));
        assert!(is_handled_mouse_event_kind(MouseEventKind::ScrollUp, true));
        assert!(is_handled_mouse_event_kind(
            MouseEventKind::ScrollDown,
            true
        ));
        assert!(is_handled_mouse_event_kind(
            MouseEventKind::Down(MouseButton::Left),
            false
        ));
        assert!(!is_handled_mouse_event_kind(
            MouseEventKind::Down(MouseButton::Left),
            true
        ));
        assert!(is_handled_mouse_event_kind(
            MouseEventKind::Drag(MouseButton::Left),
            false
        ));
        assert!(!is_handled_mouse_event_kind(
            MouseEventKind::Drag(MouseButton::Left),
            true
        ));
        assert!(is_handled_mouse_event_kind(
            MouseEventKind::Up(MouseButton::Right),
            false
        ));
        assert!(!is_handled_mouse_event_kind(
            MouseEventKind::Up(MouseButton::Right),
            true
        ));
    }
}
