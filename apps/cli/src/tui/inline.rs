use super::*;
use anyhow::anyhow;
use crossterm::{
    cursor::{Hide, MoveTo},
    execute,
    style::Print,
    terminal::{Clear, ClearType as CrosstermClearType},
};
use ratatui::{
    Terminal, TerminalOptions, Viewport,
    backend::{Backend, ClearType, CrosstermBackend, WindowSize},
    buffer::{Buffer, Cell},
    layout::{Position, Size},
    text::Line,
    widgets::{Paragraph, Widget},
};
use std::io;
use unicode_width::UnicodeWidthStr;

/// Start with a 1-line inline viewport (`append_lines(0)`); during load the cursor stays on the
/// line below the command. The first frame grows to the real layout height via
/// `inline_needed_viewport_height`.
pub const INLINE_BOOTSTRAP_HEIGHT: u16 = 1;

/// Wraps Crossterm so rebuilding the viewport at the original y can disable `append_lines`,
/// avoiding extra blank lines that would push the UI away.
pub struct InlineBackend {
    inner: CrosstermBackend<io::Stdout>,
    suppress_append_lines: bool,
}

impl InlineBackend {
    pub fn new() -> Self {
        Self {
            inner: CrosstermBackend::new(io::stdout()),
            suppress_append_lines: false,
        }
    }

    pub fn set_suppress_append_lines(&mut self, suppress: bool) {
        self.suppress_append_lines = suppress;
    }
}

impl Default for InlineBackend {
    fn default() -> Self {
        Self::new()
    }
}

/// When `inline_height` rows already fit below the origin on screen, rebuilding the viewport
/// does not need another newline. Near the bottom with too few rows, `append_lines` must really
/// run, otherwise ratatui treats it as "scrolled" and shifts y upward.
pub fn should_suppress_inline_append(cursor_y: u16, rows: u16, inline_height: u16) -> bool {
    let available = rows.saturating_sub(cursor_y).saturating_sub(1);
    let need = inline_height.saturating_sub(1);
    need.saturating_sub(available) == 0
}

impl io::Write for InlineBackend {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.inner.write(buf)
    }

    fn flush(&mut self) -> io::Result<()> {
        io::Write::flush(&mut self.inner)
    }
}

impl Backend for InlineBackend {
    type Error = io::Error;

    fn draw<'a, I>(&mut self, content: I) -> io::Result<()>
    where
        I: Iterator<Item = (u16, u16, &'a Cell)>,
    {
        self.inner.draw(content)
    }

    fn append_lines(&mut self, n: u16) -> io::Result<()> {
        if self.suppress_append_lines {
            return Ok(());
        }
        self.inner.append_lines(n)
    }

    fn hide_cursor(&mut self) -> io::Result<()> {
        self.inner.hide_cursor()
    }

    fn show_cursor(&mut self) -> io::Result<()> {
        self.inner.show_cursor()
    }

    fn get_cursor_position(&mut self) -> io::Result<Position> {
        self.inner.get_cursor_position()
    }

    fn set_cursor_position<P: Into<Position>>(&mut self, position: P) -> io::Result<()> {
        self.inner.set_cursor_position(position)
    }

    fn clear(&mut self) -> io::Result<()> {
        self.inner.clear()
    }

    fn clear_region(&mut self, clear_type: ClearType) -> io::Result<()> {
        self.inner.clear_region(clear_type)
    }

    fn size(&self) -> io::Result<Size> {
        self.inner.size()
    }

    fn window_size(&mut self) -> io::Result<WindowSize> {
        self.inner.window_size()
    }

    fn flush(&mut self) -> io::Result<()> {
        Backend::flush(&mut self.inner)
    }
}

pub trait InlineRecreate {
    /// Only for horizontal shrink: ratatui inline `resize` clears the screen and sets y to 0.
    fn recreate_inline_at_row(&mut self, y: u16, height: u16) -> Result<()>;
    /// Grow/shrink: swap the Inline height without the full-screen clear used for shrink.
    fn set_inline_height(&mut self, y: u16, old_height: u16, new_height: u16) -> Result<()>;
}

impl InlineRecreate for Terminal<InlineBackend> {
    fn recreate_inline_at_row(&mut self, y: u16, height: u16) -> Result<()> {
        recreate_inline_terminal_at(self, y, height)
    }

    fn set_inline_height(&mut self, y: u16, old_height: u16, new_height: u16) -> Result<()> {
        set_inline_viewport_height(self, y, old_height, new_height)
    }
}

/// ratatui `resize` on horizontal shrink clears the screen and sets the inline origin to y=0 (#2355).
/// We cannot push the viewport back with `insert_before` — that inserts blank lines and separates
/// the fragments from the new frame. Only called when the width shrinks: rebuild at the original y
/// and clear the wrapped-line fragments.
fn recreate_inline_terminal_at(
    terminal: &mut Terminal<InlineBackend>,
    at_y: u16,
    height: u16,
) -> Result<()> {
    let (_, rows) = crossterm::terminal::size().map_err(|err| anyhow!("{err}"))?;
    let y = at_y.min(rows.saturating_sub(1));
    let inline_height = height.max(1).min(rows.max(1));
    let suppress = should_suppress_inline_append(y, rows, inline_height);
    execute!(io::stdout(), Hide, MoveTo(0, y)).map_err(|err| anyhow!("{err}"))?;
    let mut backend = InlineBackend::new();
    backend.set_suppress_append_lines(suppress);
    *terminal = Terminal::with_options(
        backend,
        TerminalOptions {
            viewport: Viewport::Inline(inline_height),
        },
    )
    .map_err(|err| anyhow!("{err}"))?;
    terminal.backend_mut().set_suppress_append_lines(false);
    terminal.clear().map_err(|err| anyhow!("{err}"))?;
    terminal.hide_cursor().map_err(|err| anyhow!("{err}"))?;
    Ok(())
}

/// Stabilizes inline viewport height changes: clamps both heights to `1..=rows` and suppresses
/// transient downward shrinks while a response is actively streaming so ratatui does not
/// destructively reconstruct the `Terminal` on momentary 1-frame dips.
pub fn next_inline_viewport_height(
    current_height: u16,
    needed_height: u16,
    rows: u16,
    pending_response_active: bool,
) -> u16 {
    let max_h = rows.max(1);
    let current = current_height.max(1).min(max_h);
    let needed = needed_height.max(1).min(max_h);
    if pending_response_active && needed < current {
        current
    } else {
        needed
    }
}

fn inline_viewport_resize_target(old_height: u16, new_height: u16, rows: u16) -> Option<u16> {
    let max_rows = rows.max(1);
    let clamped_new = new_height.max(1).min(max_rows);
    if clamped_new == old_height {
        None
    } else {
        Some(clamped_new)
    }
}

/// The `n` in ratatui `Viewport::Inline(n)` only takes effect at construction, so growing the
/// height requires a fresh Terminal. When there is enough space, suppress append and skip the
/// clear (grow in place). When growth at the bottom edge forces a newline, let `with_options`
/// scroll from column 0 of the origin and then clear — the first frame assumes the area is empty,
/// so fragments brought in by the scroll must be removed.
fn set_inline_viewport_height(
    terminal: &mut Terminal<InlineBackend>,
    at_y: u16,
    old_height: u16,
    new_height: u16,
) -> Result<()> {
    let (_, rows) = crossterm::terminal::size().map_err(|err| anyhow!("{err}"))?;
    let max_rows = rows.max(1);
    let old_clamped = old_height.max(1).min(max_rows);
    let Some(new_height) = inline_viewport_resize_target(old_height, new_height, rows) else {
        return Ok(());
    };
    let y = at_y.min(rows.saturating_sub(1));
    let scrolled = new_height > old_clamped && !should_suppress_inline_append(y, rows, new_height);
    execute!(io::stdout(), Hide, MoveTo(0, y)).map_err(|err| anyhow!("{err}"))?;
    let mut backend = InlineBackend::new();
    backend.set_suppress_append_lines(!scrolled);
    *terminal = Terminal::with_options(
        backend,
        TerminalOptions {
            viewport: Viewport::Inline(new_height),
        },
    )
    .map_err(|err| anyhow!("{err}"))?;
    terminal.backend_mut().set_suppress_append_lines(false);
    if scrolled {
        // Scrolling pulled old UI / cargo output into the new viewport; ratatui's first frame
        // assumes the area is empty, so it must be cleared first.
        terminal.clear().map_err(|err| anyhow!("{err}"))?;
    } else if new_height < old_height {
        let erase_from = y.saturating_add(new_height);
        if erase_from < rows {
            execute!(
                io::stdout(),
                MoveTo(0, erase_from),
                Clear(CrosstermClearType::FromCursorDown)
            )
            .map_err(|err| anyhow!("{err}"))?;
        }
    }
    terminal.hide_cursor().map_err(|err| anyhow!("{err}"))?;
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum InlineLeaveAction {
    None,
    MoveTo(u16),
    /// Content sits on the last row: first go to column 0 of that row, then scroll one line
    /// out with a newline for the shell.
    ScrollLastRow,
}

pub(super) fn inline_leave_action(content_bottom: u16, rows: u16) -> InlineLeaveAction {
    if content_bottom == 0 {
        InlineLeaveAction::None
    } else if content_bottom >= rows {
        InlineLeaveAction::ScrollLastRow
    } else {
        InlineLeaveAction::MoveTo(content_bottom)
    }
}

/// On Ctrl+C / exit the cursor is still inside the input box. zsh marks the unterminated line
/// with `%` and prints the prompt over it, covering the bottom border and footer. Move the cursor
/// to the next line (column 0) below the last inline block so the shell prompt appears under the
/// complete UI.
pub fn leave_inline_prompt<B: Backend + io::Write>(
    terminal: &mut Terminal<B>,
    content_bottom: u16,
) -> Result<()> {
    let (_, rows) = crossterm::terminal::size().map_err(|err| anyhow!("{err}"))?;
    match inline_leave_action(content_bottom, rows) {
        InlineLeaveAction::None => {}
        InlineLeaveAction::MoveTo(y) => {
            execute!(terminal.backend_mut(), MoveTo(0, y)).map_err(|err| anyhow!("{err}"))?;
        }
        InlineLeaveAction::ScrollLastRow => {
            // In raw mode `\n` is only an LF: it does not return to column 0, and a single newline
            // from inside the input box cannot get past the footer.
            execute!(
                terminal.backend_mut(),
                MoveTo(0, rows.saturating_sub(1)),
                Print("\n")
            )
            .map_err(|err| anyhow!("{err}"))?;
        }
    }
    Ok(())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum InlineScrollbackPlan {
    NoOp,
    Clamp {
        messages: usize,
        trailing_standalone_aux: bool,
    },
    Commit {
        messages: usize,
        trailing_standalone_aux: bool,
    },
}

pub(super) struct InlineScrollback {
    committed_messages: usize,
    committed_trailing_standalone_aux: bool,
}

impl InlineScrollback {
    pub fn new() -> Self {
        Self {
            committed_messages: 0,
            committed_trailing_standalone_aux: false,
        }
    }

    pub fn reset(&mut self) {
        self.committed_messages = 0;
        self.committed_trailing_standalone_aux = false;
    }

    pub fn committed_messages(&self) -> usize {
        self.committed_messages
    }

    pub fn committed_trailing_standalone_aux(&self) -> bool {
        self.committed_trailing_standalone_aux
    }

    fn plan(
        &self,
        message_count: usize,
        has_trailing_standalone_aux: bool,
        busy: bool,
    ) -> InlineScrollbackPlan {
        if message_count < self.committed_messages {
            // The main-screen scrollback cannot retract already-inserted messages; after a shrink
            // (e.g. /rewind or /compact) clamp the boundary without re-inserting from 0.
            return InlineScrollbackPlan::Clamp {
                messages: message_count,
                trailing_standalone_aux: has_trailing_standalone_aux,
            };
        }
        if busy {
            return InlineScrollbackPlan::NoOp;
        }
        if message_count > self.committed_messages {
            return InlineScrollbackPlan::Commit {
                messages: message_count,
                trailing_standalone_aux: has_trailing_standalone_aux,
            };
        }
        if has_trailing_standalone_aux && !self.committed_trailing_standalone_aux {
            InlineScrollbackPlan::Commit {
                messages: message_count,
                trailing_standalone_aux: true,
            }
        } else if !has_trailing_standalone_aux && self.committed_trailing_standalone_aux {
            InlineScrollbackPlan::Clamp {
                messages: message_count,
                trailing_standalone_aux: false,
            }
        } else {
            InlineScrollbackPlan::NoOp
        }
    }

    fn mark_committed(&mut self, messages: usize, trailing_standalone_aux: bool) {
        self.committed_messages = messages;
        self.committed_trailing_standalone_aux = trailing_standalone_aux;
    }
}

impl TuiShell {
    pub fn is_inline_mode(&self) -> bool {
        self.inline_mode
    }

    pub fn current_tui_mode(&self) -> crate::ports::TuiMode {
        if self.inline_mode {
            crate::ports::TuiMode::Inline
        } else {
            crate::ports::TuiMode::Fullscreen
        }
    }

    pub fn take_pending_tui_mode(&mut self) -> Option<crate::ports::TuiMode> {
        self.pending_tui_mode.take()
    }

    pub fn apply_tui_mode(&mut self, inline: bool) {
        self.inline_mode = inline;
        if inline {
            self.ui_runtime_state = crate::ui::UiRuntimeState::default();
            // Do not reset the scrollback: lines inserted with insert_before before switching to
            // fullscreen are still on the main screen; re-inserting them on return would duplicate.
        } else {
            self.ui_runtime_state = crate::ui::UiRuntimeState::from_terminal_query();
        }
    }

    pub fn inline_needed_viewport_height(&mut self, term_width: u16, term_rows: u16) -> u16 {
        let mut ui_state =
            std::mem::replace(&mut self.ui_runtime_state, UiRuntimeState::placeholder());
        let height = {
            let app = self.view_model();
            crate::ui::inline_needed_viewport_height(&app, term_width, term_rows, &mut ui_state)
        };
        self.ui_runtime_state = ui_state;
        height
    }

    pub fn sync_inline_scrollback<B: Backend + io::Write>(
        &mut self,
        terminal: &mut Terminal<B>,
    ) -> Result<bool> {
        if !self.inline_mode {
            return Ok(false);
        }
        let width = terminal
            .size()
            .map_err(|err| anyhow!("{err}"))?
            .width
            .max(1);
        let mut ui_state =
            std::mem::replace(&mut self.ui_runtime_state, UiRuntimeState::placeholder());
        let (message_count, has_trailing_standalone, busy) = {
            let app = self.view_model();
            let message_count = app
                .history_truncated_before
                .saturating_add(app.messages.len());
            let busy = app.pending_response_active;
            let (has_trailing_standalone, _) =
                crate::ui::inline_history_uncommitted_lines(&app, width, &mut ui_state, false);
            (message_count, has_trailing_standalone, busy)
        };
        match self
            .inline_scrollback
            .plan(message_count, has_trailing_standalone, busy)
        {
            InlineScrollbackPlan::NoOp => {
                self.ui_runtime_state = ui_state;
                Ok(false)
            }
            InlineScrollbackPlan::Clamp {
                messages,
                trailing_standalone_aux,
            } => {
                self.ui_runtime_state = ui_state;
                self.inline_scrollback
                    .mark_committed(messages, trailing_standalone_aux);
                Ok(true)
            }
            InlineScrollbackPlan::Commit {
                messages,
                trailing_standalone_aux,
            } => {
                let (_, uncommitted_lines) = {
                    let app = self.view_model();
                    crate::ui::inline_history_uncommitted_lines(&app, width, &mut ui_state, true)
                };
                self.ui_runtime_state = ui_state;
                let inserted = !uncommitted_lines.is_empty();
                if inserted {
                    insert_scrollback_lines(terminal, uncommitted_lines)?;
                }
                self.inline_scrollback
                    .mark_committed(messages, trailing_standalone_aux);
                Ok(inserted)
            }
        }
    }
}

fn insert_scrollback_lines<B: Backend>(
    terminal: &mut Terminal<B>,
    lines: Vec<Line<'static>>,
) -> Result<()> {
    if lines.is_empty() {
        return Ok(());
    }
    const CHUNK: usize = 256;
    let mut rest = lines;
    while !rest.is_empty() {
        let n = rest.len().min(CHUNK);
        let chunk: Vec<_> = rest.drain(..n).collect();
        let height = chunk.len() as u16;
        terminal
            .insert_before(height, |buf| {
                Paragraph::new(chunk).render(buf.area, buf);
                crate::ui::apply_no_color_if_enabled(buf);
                clear_wide_char_continuation_cells(buf);
            })
            .map_err(|err| anyhow!("{err}"))?;
    }
    Ok(())
}

/// Without scrolling-regions, `insert_before` prints cell by cell. Paragraph writes a wide
/// character at x while x+1 still holds the default space; printed as-is it becomes "欢 迎".
/// Clear the placeholder cells after wide characters to an empty string; Print("") takes no columns.
fn clear_wide_char_continuation_cells(buf: &mut Buffer) {
    let area = buf.area;
    for y in area.y..area.y.saturating_add(area.height) {
        let mut x = area.x;
        let end = area.x.saturating_add(area.width);
        while x < end {
            let width = UnicodeWidthStr::width(buf[(x, y)].symbol()).max(1) as u16;
            if width >= 2 {
                for dx in 1..width {
                    let nx = x.saturating_add(dx);
                    if nx < end {
                        buf[(nx, y)].set_symbol("");
                    }
                }
            }
            x = x.saturating_add(width);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{
        InlineLeaveAction, InlineScrollback, InlineScrollbackPlan, inline_leave_action,
        inline_viewport_resize_target, next_inline_viewport_height, should_suppress_inline_append,
    };
    use crate::{
        ui::{UiRuntimeState, inline_history_uncommitted_lines},
        view::{AssistantAuxData, MessageRole, ThreadMessage, TuiViewModel},
    };
    use std::borrow::Cow;
    use std::collections::HashMap;

    #[test]
    fn idle_commits_only_new_messages() {
        let mut scrollback = InlineScrollback::new();
        assert_eq!(
            scrollback.plan(2, false, false),
            InlineScrollbackPlan::Commit {
                messages: 2,
                trailing_standalone_aux: false
            }
        );
        scrollback.mark_committed(2, false);
        assert_eq!(scrollback.committed_messages(), 2);
        assert_eq!(scrollback.plan(2, false, false), InlineScrollbackPlan::NoOp);
        assert_eq!(scrollback.plan(4, false, true), InlineScrollbackPlan::NoOp);
        assert_eq!(
            scrollback.plan(4, false, false),
            InlineScrollbackPlan::Commit {
                messages: 4,
                trailing_standalone_aux: false
            }
        );
        scrollback.mark_committed(4, false);
        assert_eq!(scrollback.plan(4, false, false), InlineScrollbackPlan::NoOp);
    }

    #[test]
    fn history_shrink_clamps_without_reinserting() {
        let mut scrollback = InlineScrollback::new();
        scrollback.mark_committed(5, false);
        assert_eq!(
            scrollback.plan(2, false, false),
            InlineScrollbackPlan::Clamp {
                messages: 2,
                trailing_standalone_aux: false
            }
        );
        scrollback.mark_committed(2, false);
        assert_eq!(scrollback.committed_messages(), 2);
        assert_eq!(scrollback.plan(2, false, false), InlineScrollbackPlan::NoOp);
        assert_eq!(
            scrollback.plan(3, false, false),
            InlineScrollbackPlan::Commit {
                messages: 3,
                trailing_standalone_aux: false
            }
        );
        scrollback.reset();
        assert_eq!(scrollback.committed_messages(), 0);
        assert_eq!(
            scrollback.plan(2, false, false),
            InlineScrollbackPlan::Commit {
                messages: 2,
                trailing_standalone_aux: false
            }
        );
    }

    #[test]
    fn ctrl_o_toggle_and_width_shrink_do_not_duplicate_committed_messages() {
        let messages = vec![
            ThreadMessage::new(MessageRole::User, "Hello world from inline mode"),
            ThreadMessage::new(
                MessageRole::Agent,
                "This is a long assistant response that will wrap into multiple visual lines when the terminal width shrinks.",
            ),
        ];
        let mut aux_map = HashMap::new();
        aux_map.insert(
            1,
            AssistantAuxData {
                thinking: Some("Line 1 of detailed thinking\nLine 2\nLine 3\nLine 4".to_string()),
                ..AssistantAuxData::default()
            },
        );
        let config = crate::model_registry::AppConfig::default();
        let mut runtime = UiRuntimeState::default();
        let mut scrollback = InlineScrollback::new();

        fn make_app<'a>(
            msgs: &'a [ThreadMessage],
            aux_map: &'a HashMap<usize, AssistantAuxData>,
            config: &'a crate::model_registry::AppConfig,
            show_aux_details: bool,
            sb: &InlineScrollback,
        ) -> TuiViewModel<'a> {
            TuiViewModel {
                input: Cow::Borrowed(""),
                input_cursor: 0,
                input_mode: crate::view::MainInputMode::Agent,
                shell_mode_active: false,
                pending_image_paths: Cow::Borrowed(&[]),
                pending_mcp_resources: Cow::Borrowed(&[]),
                loop_enabled: false,
                approval_level: crate::ports::ApprovalLevel::Default,
                history_truncated_before: 0,
                messages: Cow::Borrowed(msgs),
                assistant_aux_by_message: Cow::Borrowed(aux_map),
                config: Cow::Borrowed(config),
                show_aux_details,
                input_suggestion_kind: None,
                input_suggestion_loading: false,
                slash_suggestions: Cow::Borrowed(&[]),
                selected_suggestion: 0,
                rewind_picker: None,
                fork_picker: None,
                model_picker_active: false,
                model_picker_index: 0,
                model_picker_items: Cow::Borrowed(&[]),
                language_picker_active: false,
                language_picker_index: 0,
                approval_picker_active: false,
                approval_picker_index: 0,
                tui_picker_active: false,
                tui_picker_index: 0,
                mode_picker_active: false,
                mode_picker_index: 0,
                thread_picker_active: false,
                thread_picker_index: 0,
                thread_picker_sessions: Cow::Borrowed(&[]),
                subagent_picker_active: false,
                subagent_picker_index: 0,
                subagent_sessions: Vec::new(),
                subagent_view: None,
                subagent_history_offset_from_bottom: 0,
                pending_subagent_approval: None,
                subagent_approval_input: None,
                image_picker_active: false,
                image_picker_index: 0,
                image_picker_files: Cow::Borrowed(&[]),
                marketplace_view: None,
                bottom_form: None,
                history_offset_from_bottom: 0,
                pending_response_active: false,
                move_background_hint_visible: false,
                pending_assistant_msg_index: None,
                pending_aux: None,
                thinking_spinner_index: 0,
                persisted_standalone_pending_aux: None,
                persisted_standalone_pending_aux_anchor: None,
                cli_ui_hooks: Cow::Borrowed(&[]),
                todo_strip: None,
                conversation_sel_anchor: None,
                conversation_sel_head: None,
                inline_mode: true,
                committed_history_messages: sb.committed_messages(),
                committed_trailing_standalone_aux: sb.committed_trailing_standalone_aux(),
                context_usage: None,
                daemon_reconnecting: false,
                direction: crate::locale::TextDirection::Ltr,
            }
        }

        // 1. Initial idle commit at width 80 with aux details collapsed
        let app = make_app(&messages, &aux_map, &config, false, &scrollback);
        let (trailing, initial_lines) =
            inline_history_uncommitted_lines(&app, 80, &mut runtime, true);
        assert!(!initial_lines.is_empty());
        assert_eq!(
            scrollback.plan(messages.len(), trailing, false),
            InlineScrollbackPlan::Commit {
                messages: 2,
                trailing_standalone_aux: false
            }
        );
        scrollback.mark_committed(2, trailing);

        // 2. Toggle Ctrl+O (expand aux details): must NOT plan a commit or produce uncommitted lines
        let app_expanded = make_app(&messages, &aux_map, &config, true, &scrollback);
        let (trailing_exp, expanded_uncommitted) =
            inline_history_uncommitted_lines(&app_expanded, 80, &mut runtime, true);
        assert_eq!(
            scrollback.plan(messages.len(), trailing_exp, false),
            InlineScrollbackPlan::NoOp
        );
        assert!(
            expanded_uncommitted.is_empty(),
            "Ctrl+O expansion must not re-emit already-committed messages"
        );

        // 3. Shrink terminal width from 80 -> 28: must NOT plan a commit or produce uncommitted lines
        let (trailing_narrow, narrow_uncommitted) =
            inline_history_uncommitted_lines(&app_expanded, 28, &mut runtime, true);
        assert_eq!(
            scrollback.plan(messages.len(), trailing_narrow, false),
            InlineScrollbackPlan::NoOp
        );
        assert!(
            narrow_uncommitted.is_empty(),
            "terminal width shrink must not re-emit already-committed messages"
        );

        // 4. Add a new message after resize + Ctrl+O: only the new message (and separator) commits
        let mut extended = messages.clone();
        extended.push(ThreadMessage::new(MessageRole::User, "NEW_MESSAGE_ONLY"));
        let app_extended = make_app(&extended, &aux_map, &config, true, &scrollback);
        let (trailing_ext, next_lines) =
            inline_history_uncommitted_lines(&app_extended, 28, &mut runtime, true);
        assert_eq!(
            scrollback.plan(extended.len(), trailing_ext, false),
            InlineScrollbackPlan::Commit {
                messages: 3,
                trailing_standalone_aux: false
            }
        );
        let joined: String = next_lines
            .iter()
            .map(|l| {
                l.spans
                    .iter()
                    .map(|s| s.content.as_ref())
                    .collect::<String>()
            })
            .collect::<Vec<_>>()
            .join("\n");
        assert!(joined.contains("NEW_MESSAGE_ONLY"), "got: {joined:?}");
        assert!(
            !joined.contains("Hello world from inline mode"),
            "earlier message must not be duplicated: {joined:?}"
        );
        assert!(
            !joined.contains("long assistant response"),
            "earlier assistant message must not be duplicated: {joined:?}"
        );
    }

    #[test]
    fn truncated_history_window_tracks_global_message_ids_without_duplication() {
        let config = crate::model_registry::AppConfig::default();
        let aux_map = HashMap::new();
        let mut runtime = UiRuntimeState::default();
        let mut scrollback = InlineScrollback::new();

        fn make_truncated_app<'a>(
            history_truncated_before: usize,
            msgs: &'a [ThreadMessage],
            aux_map: &'a HashMap<usize, AssistantAuxData>,
            config: &'a crate::model_registry::AppConfig,
            sb: &InlineScrollback,
        ) -> TuiViewModel<'a> {
            TuiViewModel {
                input: Cow::Borrowed(""),
                input_cursor: 0,
                input_mode: crate::view::MainInputMode::Agent,
                shell_mode_active: false,
                pending_image_paths: Cow::Borrowed(&[]),
                pending_mcp_resources: Cow::Borrowed(&[]),
                loop_enabled: false,
                approval_level: crate::ports::ApprovalLevel::Default,
                history_truncated_before,
                messages: Cow::Borrowed(msgs),
                assistant_aux_by_message: Cow::Borrowed(aux_map),
                config: Cow::Borrowed(config),
                show_aux_details: false,
                input_suggestion_kind: None,
                input_suggestion_loading: false,
                slash_suggestions: Cow::Borrowed(&[]),
                selected_suggestion: 0,
                rewind_picker: None,
                fork_picker: None,
                model_picker_active: false,
                model_picker_index: 0,
                model_picker_items: Cow::Borrowed(&[]),
                language_picker_active: false,
                language_picker_index: 0,
                approval_picker_active: false,
                approval_picker_index: 0,
                tui_picker_active: false,
                tui_picker_index: 0,
                mode_picker_active: false,
                mode_picker_index: 0,
                thread_picker_active: false,
                thread_picker_index: 0,
                thread_picker_sessions: Cow::Borrowed(&[]),
                subagent_picker_active: false,
                subagent_picker_index: 0,
                subagent_sessions: Vec::new(),
                subagent_view: None,
                subagent_history_offset_from_bottom: 0,
                pending_subagent_approval: None,
                subagent_approval_input: None,
                image_picker_active: false,
                image_picker_index: 0,
                image_picker_files: Cow::Borrowed(&[]),
                marketplace_view: None,
                bottom_form: None,
                history_offset_from_bottom: 0,
                pending_response_active: false,
                move_background_hint_visible: false,
                pending_assistant_msg_index: None,
                pending_aux: None,
                thinking_spinner_index: 0,
                persisted_standalone_pending_aux: None,
                persisted_standalone_pending_aux_anchor: None,
                cli_ui_hooks: Cow::Borrowed(&[]),
                todo_strip: None,
                conversation_sel_anchor: None,
                conversation_sel_head: None,
                inline_mode: true,
                committed_history_messages: sb.committed_messages(),
                committed_trailing_standalone_aux: sb.committed_trailing_standalone_aux(),
                context_usage: None,
                daemon_reconnecting: false,
                direction: crate::locale::TextDirection::Ltr,
            }
        }

        // Window starting at global index 10 with 2 visible messages -> global count = 12 (ids 11, 12)
        let window1 = vec![
            ThreadMessage::new(MessageRole::User, "TRUNCATED_MSG_10"),
            ThreadMessage::new(MessageRole::Agent, "TRUNCATED_MSG_11"),
        ];
        let app1 = make_truncated_app(10, &window1, &aux_map, &config, &scrollback);
        let total1 = app1
            .history_truncated_before
            .saturating_add(app1.messages.len());
        assert_eq!(total1, 12);
        let (trailing1, lines1) = inline_history_uncommitted_lines(&app1, 60, &mut runtime, true);
        assert!(!lines1.is_empty());
        assert_eq!(
            scrollback.plan(total1, trailing1, false),
            InlineScrollbackPlan::Commit {
                messages: 12,
                trailing_standalone_aux: false
            }
        );
        scrollback.mark_committed(total1, trailing1);

        // Narrowing terminal with history_truncated_before > 0 produces zero uncommitted lines
        let app1_narrow = make_truncated_app(10, &window1, &aux_map, &config, &scrollback);
        let (trailing1_n, lines1_n) =
            inline_history_uncommitted_lines(&app1_narrow, 24, &mut runtime, true);
        assert_eq!(
            scrollback.plan(total1, trailing1_n, false),
            InlineScrollbackPlan::NoOp
        );
        assert!(lines1_n.is_empty());

        // Window slides forward by 1 (history_truncated_before = 11, visible = [MSG_11, MSG_12], total = 13)
        let window2 = vec![
            ThreadMessage::new(MessageRole::Agent, "TRUNCATED_MSG_11"),
            ThreadMessage::new(MessageRole::User, "TRUNCATED_MSG_12_NEW"),
        ];
        let app2 = make_truncated_app(11, &window2, &aux_map, &config, &scrollback);
        let total2 = app2
            .history_truncated_before
            .saturating_add(app2.messages.len());
        assert_eq!(total2, 13);
        let (trailing2, lines2) = inline_history_uncommitted_lines(&app2, 24, &mut runtime, true);
        assert_eq!(
            scrollback.plan(total2, trailing2, false),
            InlineScrollbackPlan::Commit {
                messages: 13,
                trailing_standalone_aux: false
            }
        );
        let joined: String = lines2
            .iter()
            .map(|l| {
                l.spans
                    .iter()
                    .map(|s| s.content.as_ref())
                    .collect::<String>()
            })
            .collect::<Vec<_>>()
            .join("\n");
        assert!(joined.contains("TRUNCATED_MSG_12_NEW"), "got: {joined:?}");
        assert!(
            !joined.contains("TRUNCATED_MSG_11"),
            "already-committed message must not re-emit after window slide: {joined:?}"
        );
    }

    #[test]
    fn suppress_append_only_when_viewport_fits_below_cursor() {
        assert!(should_suppress_inline_append(8, 59, 5));
        assert!(should_suppress_inline_append(53, 59, 5));
        assert!(!should_suppress_inline_append(56, 59, 5));
    }

    #[test]
    fn leave_scrolls_from_last_row_when_content_hits_screen_bottom() {
        assert_eq!(inline_leave_action(0, 59), InlineLeaveAction::None);
        assert_eq!(inline_leave_action(13, 59), InlineLeaveAction::MoveTo(13));
        assert_eq!(inline_leave_action(55, 59), InlineLeaveAction::MoveTo(55));
        assert_eq!(
            inline_leave_action(59, 59),
            InlineLeaveAction::ScrollLastRow
        );
        assert_eq!(
            inline_leave_action(60, 59),
            InlineLeaveAction::ScrollLastRow
        );
    }

    #[test]
    fn inline_viewport_height_avoids_mid_stream_shrink_churn() {
        // Growing during streaming is immediate.
        assert_eq!(next_inline_viewport_height(6, 12, 40, true), 12);
        // Transient dip during streaming holds current height instead of reconstructing Terminal.
        assert_eq!(next_inline_viewport_height(12, 8, 40, true), 12);
        // Once idle, shrinks smoothly to needed height.
        assert_eq!(next_inline_viewport_height(12, 8, 40, false), 8);
        // Always clamps to terminal rows.
        assert_eq!(next_inline_viewport_height(50, 60, 40, true), 40);
    }

    #[test]
    fn inline_viewport_resize_reconstructs_when_terminal_shrinks_below_old_height() {
        // Shrinking terminal from 40 -> 20 rows while Viewport::Inline(30) is active must still
        // reconstruct Terminal with Viewport::Inline(20), even though old_clamped == new_height.
        assert_eq!(inline_viewport_resize_target(30, 20, 20), Some(20));
        // Unchanged unclamped height is a no-op.
        assert_eq!(inline_viewport_resize_target(20, 20, 20), None);
        assert_eq!(inline_viewport_resize_target(20, 20, 40), None);
        // Growing or shrinking within terminal rows returns the clamped target.
        assert_eq!(inline_viewport_resize_target(12, 8, 40), Some(8));
        assert_eq!(inline_viewport_resize_target(8, 50, 25), Some(25));
    }
}
