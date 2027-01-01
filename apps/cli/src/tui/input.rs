use std::{
    collections::VecDeque,
    io::{self, Write},
    path::PathBuf,
    time::{Duration, Instant},
};

use crate::{bidi, locale::TextDirection};

const INTERRUPT_ESCAPE_ARM_WINDOW: Duration = Duration::from_millis(800);
const MAX_INPUT_HISTORY_ENTRIES: usize = 500;

#[derive(Debug, PartialEq, Eq)]
pub enum ClipboardPasteResult {
    Image(PathBuf),
    Text(String),
}

fn char_to_byte_index(text: &str, char_index: usize) -> usize {
    bidi::char_to_byte_index(text, char_index)
}

#[derive(Clone, Default)]
struct HistoryEntry {
    text: String,
    prediction_draft: bool,
}

pub(crate) struct InputState {
    // A prediction is ordinary prose even when it starts with a command prefix.
    // Preserve that distinction across edits and input history navigation.
    pub(super) prediction_draft: bool,
    pub(crate) value: String,
    pub(crate) cursor: usize,
    pub(crate) shell_mode_active: bool,
    wrap_width: Option<usize>,
    preferred_col: Option<usize>,
    history: VecDeque<HistoryEntry>,
    history_index: Option<usize>,
    history_draft: Option<HistoryEntry>,
}

impl InputState {
    pub(crate) fn new() -> Self {
        Self {
            value: String::new(),
            prediction_draft: false,
            cursor: 0,
            shell_mode_active: false,
            wrap_width: None,
            preferred_col: None,
            history: VecDeque::new(),
            history_index: None,
            history_draft: None,
        }
    }

    pub(crate) fn set_wrap_width(&mut self, width: usize) {
        self.wrap_width = Some(width.max(1));
    }

    pub(crate) fn len_chars(&self) -> usize {
        self.value.chars().count()
    }

    pub(crate) fn cursor_byte_index(&self) -> usize {
        char_to_byte_index(&self.value, self.cursor)
    }

    pub(crate) fn set_value(&mut self, value: String) {
        self.prediction_draft = false;
        self.value = value;
        self.cursor = self.len_chars();
        self.preferred_col = None;
    }

    pub(crate) fn set_value_with_edit_reset(&mut self, value: String) {
        self.cancel_history_navigation();
        self.set_value(value);
    }

    pub(crate) fn prepare_for_user_edit(&mut self) {
        self.cancel_history_navigation();
        self.preferred_col = None;
    }

    pub(crate) fn clear_preferred_col(&mut self) {
        self.preferred_col = None;
    }

    pub(crate) fn move_cursor_up(&mut self) -> bool {
        self.move_cursor_by_row(-1)
    }

    pub(crate) fn move_cursor_down(&mut self) -> bool {
        self.move_cursor_by_row(1)
    }

    fn lines_for_vertical_move(&self) -> (&str, usize) {
        if !self.value.contains('\n') {
            return (&self.value, 0);
        }

        // A single visual step can only reach the current or an adjacent logical line.
        // Keep the trailing newline so a full-width line retains its end stop before it.
        let byte = self.cursor_byte_index();
        let start = self.value[..byte]
            .rmatch_indices('\n')
            .nth(1)
            .map_or(0, |(idx, _)| idx + 1);
        let end = self.value[byte..]
            .match_indices('\n')
            .nth(1)
            .map_or(self.value.len(), |(idx, _)| byte + idx + 1);
        (&self.value[start..end], self.value[..start].chars().count())
    }

    fn move_cursor_by_row(&mut self, step: isize) -> bool {
        let (text, start_char) = self.lines_for_vertical_move();
        let rows = bidi::visual_line_cursor_stops(text, self.wrap_width);
        let cursor = (self.cursor - start_char).min(text.chars().count());
        let Some((cur_row, cur_col)) = rows.iter().enumerate().find_map(|(r, stops)| {
            stops
                .iter()
                .find(|&&(idx, _)| idx == cursor)
                .map(|&(_, col)| (r, col))
        }) else {
            return false;
        };
        let Some(target_row) = cur_row.checked_add_signed(step).and_then(|r| rows.get(r)) else {
            return false;
        };
        let target_col = self.preferred_col.unwrap_or(cur_col);
        self.preferred_col = Some(target_col);
        if let Some(&(target_idx, _)) = target_row
            .iter()
            .min_by_key(|&&(_, col)| col.abs_diff(target_col))
        {
            self.cursor = start_char + target_idx;
            return true;
        }
        false
    }

    pub(crate) fn line_start_char_index(&self) -> usize {
        let chars: Vec<char> = self.value.chars().collect();
        let mut i = self.cursor.min(chars.len());
        while i > 0 && chars[i - 1] != '\n' {
            i -= 1;
        }
        i
    }

    pub(crate) fn line_end_char_index(&self) -> usize {
        let chars: Vec<char> = self.value.chars().collect();
        let mut i = self.cursor.min(chars.len());
        while i < chars.len() && chars[i] != '\n' {
            i += 1;
        }
        i
    }

    pub(crate) fn move_cursor_line_start(&mut self) {
        self.cursor = self.line_start_char_index();
        self.preferred_col = None;
    }

    pub(crate) fn move_cursor_line_end(&mut self) {
        self.cursor = self.line_end_char_index();
        self.preferred_col = None;
    }

    pub(crate) fn move_cursor_word_left(&mut self) {
        self.cursor = bidi::word_boundary_prev(&self.value, self.cursor);
        self.preferred_col = None;
    }

    pub(crate) fn move_cursor_word_right(&mut self) {
        self.cursor = bidi::word_boundary_next(&self.value, self.cursor);
        self.preferred_col = None;
    }

    fn delete_char_range(&mut self, start_char: usize, end_char: usize) -> bool {
        if start_char >= end_char {
            return false;
        }
        self.prepare_for_user_edit();
        let start_byte = char_to_byte_index(&self.value, start_char);
        let end_byte = char_to_byte_index(&self.value, end_char);
        self.value.drain(start_byte..end_byte);
        self.cursor = start_char;
        true
    }

    pub(crate) fn delete_word_backward(&mut self) -> bool {
        let end = bidi::clamp_char_to_grapheme_boundary(&self.value, self.cursor);
        let start = bidi::word_boundary_prev(&self.value, end);
        self.delete_char_range(start, end)
    }

    pub(crate) fn delete_word_forward(&mut self) -> bool {
        let start = bidi::clamp_char_to_grapheme_boundary(&self.value, self.cursor);
        let end = bidi::word_boundary_next(&self.value, start);
        self.delete_char_range(start, end)
    }

    pub(crate) fn delete_to_line_start(&mut self) -> bool {
        let end = self.cursor.min(self.len_chars());
        let start = self.line_start_char_index();
        self.delete_char_range(start, end)
    }

    pub(crate) fn delete_to_line_end(&mut self) -> bool {
        let chars: Vec<char> = self.value.chars().collect();
        let start = self.cursor.min(chars.len());
        if start >= chars.len() {
            return false;
        }
        let end = if chars[start] == '\n' {
            start + 1
        } else {
            self.line_end_char_index()
        };
        self.delete_char_range(start, end)
    }

    pub(crate) fn push_history_entry(&mut self, entry: String) {
        if entry.trim().is_empty() {
            self.cancel_history_navigation();
            return;
        }

        if self.history.len() >= MAX_INPUT_HISTORY_ENTRIES {
            self.history.pop_front();
        }
        self.history.push_back(HistoryEntry {
            text: entry,
            prediction_draft: self.prediction_draft,
        });
        self.cancel_history_navigation();
    }

    pub(crate) fn recall_previous_history(&mut self) -> bool {
        if self.history.is_empty() {
            return false;
        }

        match self.history_index {
            Some(0) => {}
            Some(index) => self.history_index = Some(index - 1),
            None => {
                self.history_draft = Some(HistoryEntry {
                    text: self.value.clone(),
                    prediction_draft: self.prediction_draft,
                });
                self.history_index = Some(self.history.len() - 1);
            }
        }

        self.apply_history_selection();
        true
    }

    pub(crate) fn recall_next_history(&mut self) -> bool {
        let Some(index) = self.history_index else {
            return false;
        };

        if index + 1 < self.history.len() {
            self.history_index = Some(index + 1);
            self.apply_history_selection();
            return true;
        }

        let draft = self.history_draft.take().unwrap_or_default();
        self.history_index = None;
        self.restore_entry(draft);
        true
    }

    pub(crate) fn clear_history(&mut self) {
        self.history.clear();
        self.cancel_history_navigation();
    }

    fn cancel_history_navigation(&mut self) {
        self.history_index = None;
        self.history_draft = None;
    }

    fn apply_history_selection(&mut self) {
        let Some(index) = self.history_index else {
            return;
        };
        self.restore_entry(self.history[index].clone());
    }

    fn restore_entry(&mut self, entry: HistoryEntry) {
        self.set_value(entry.text);
        self.prediction_draft = entry.prediction_draft;
    }
}
use super::*;

impl TuiShell {
    pub fn is_file_reference_mode_active(&self) -> bool {
        self.current_file_reference_query().is_some()
    }

    pub fn is_input_suggestion_active(&self) -> bool {
        self.current_input_suggestion_kind().is_some()
    }

    pub fn can_enter_shell_mode(&self) -> bool {
        manual_shell::should_enter_shell_mode(
            '!',
            &self.input.value,
            self.input.cursor,
            self.input.shell_mode_active,
        )
    }

    pub fn enter_shell_mode(&mut self) {
        self.input.shell_mode_active = true;
        self.refresh_suggestions();
    }

    pub fn should_exit_shell_mode_on_backspace(&self) -> bool {
        manual_shell::should_exit_shell_mode_on_backspace(
            &self.input.value,
            self.input.cursor,
            self.input.shell_mode_active,
        )
    }

    pub fn exit_shell_mode(&mut self) {
        self.input.shell_mode_active = false;
        self.set_input(String::new());
        self.refresh_suggestions();
    }

    pub fn active_input_direction(&self) -> TextDirection {
        if self.input.shell_mode_active || self.input.value.trim_start().starts_with('/') {
            return TextDirection::Ltr;
        }
        bidi::detect_paragraph_direction(
            bidi::active_paragraph_slice(&self.input.value, self.input.cursor),
            crate::locale::current_ui_direction(),
        )
    }

    pub fn move_cursor_left(&mut self) {
        self.input.cursor = bidi::prev_grapheme_char_index(&self.input.value, self.input.cursor);
        self.input.clear_preferred_col();
    }

    pub fn move_cursor_right(&mut self) {
        self.input.cursor = bidi::next_grapheme_char_index(&self.input.value, self.input.cursor);
        self.input.clear_preferred_col();
    }

    /// Visual left arrow: moves logically backward in LTR text and logically forward in RTL text.
    pub fn move_cursor_visual_left(&mut self) {
        if self.active_input_direction().is_rtl() {
            self.move_cursor_right();
        } else {
            self.move_cursor_left();
        }
    }

    /// Visual right arrow: moves logically forward in LTR text and logically backward in RTL text.
    pub fn move_cursor_visual_right(&mut self) {
        if self.active_input_direction().is_rtl() {
            self.move_cursor_left();
        } else {
            self.move_cursor_right();
        }
    }

    pub fn move_cursor_up(&mut self) -> bool {
        self.input.move_cursor_up()
    }

    pub fn move_cursor_down(&mut self) -> bool {
        self.input.move_cursor_down()
    }

    pub fn move_cursor_home(&mut self) {
        self.input.move_cursor_line_start();
    }

    pub fn move_cursor_end(&mut self) {
        self.input.move_cursor_line_end();
    }

    pub fn move_cursor_word_left(&mut self) {
        self.input.move_cursor_word_left();
    }

    pub fn move_cursor_word_right(&mut self) {
        self.input.move_cursor_word_right();
    }

    pub fn move_cursor_visual_word_left(&mut self) {
        if self.active_input_direction().is_rtl() {
            self.move_cursor_word_right();
        } else {
            self.move_cursor_word_left();
        }
    }

    pub fn move_cursor_visual_word_right(&mut self) {
        if self.active_input_direction().is_rtl() {
            self.move_cursor_word_left();
        } else {
            self.move_cursor_word_right();
        }
    }

    pub fn delete_word_backward(&mut self) -> bool {
        self.input.delete_word_backward()
    }

    pub fn delete_word_forward(&mut self) -> bool {
        self.input.delete_word_forward()
    }

    pub fn delete_to_line_start(&mut self) -> bool {
        self.input.delete_to_line_start()
    }

    pub fn delete_to_line_end(&mut self) -> bool {
        self.input.delete_to_line_end()
    }

    pub fn insert_char_at_cursor(&mut self, ch: char) {
        self.input.prepare_for_user_edit();
        let cursor_before = self.input.cursor;
        let idx = self.cursor_byte_index();
        self.input.value.insert(idx, ch);
        self.input.cursor += 1;
        if ch == '\n' {
            self.log_input_edit("insert_char", 1, cursor_before);
        }
    }

    pub fn insert_text_at_cursor(&mut self, text: &str) {
        if text.is_empty() {
            return;
        }

        self.input.prepare_for_user_edit();
        let cursor_before = self.input.cursor;
        let idx = self.cursor_byte_index();
        self.input.value.insert_str(idx, text);
        let inserted_chars = text.chars().count();
        self.input.cursor += inserted_chars;
        if should_log_input_edit(text) {
            self.log_input_edit("insert_text", inserted_chars, cursor_before);
        }
    }

    pub fn paste_from_clipboard(&mut self) -> Result<(), String> {
        let text = arboard::Clipboard::new()
            .map_err(|e| e.to_string())?
            .get_text()
            .map_err(|e| e.to_string())?;
        let normalized = clipboard::normalize_pasted_text(&text);
        self.insert_text_at_cursor(&normalized);
        self.clamp_cursor();
        self.refresh_suggestions();
        Ok(())
    }

    /// Opens the OS clipboard once for Ctrl+V in the main composer, preferring an
    /// image payload and falling back to normalized text without re-opening the clipboard.
    pub fn paste_from_os_clipboard(&mut self) -> Result<ClipboardPasteResult, String> {
        let mut clipboard = arboard::Clipboard::new().map_err(|e| e.to_string())?;
        if let Ok(image_data) = clipboard.get_image()
            && let Some(image_path) = clipboard::save_clipboard_rgba_image(
                image_data.width,
                image_data.height,
                image_data.bytes.as_ref(),
                &clipboard::clipboard_images_dir(),
            )
        {
            self.add_pending_image_with_feedback(image_path.clone());
            return Ok(ClipboardPasteResult::Image(image_path));
        }

        let text = clipboard.get_text().map_err(|e| e.to_string())?;
        let normalized = clipboard::normalize_pasted_text(&text);
        self.insert_text_at_cursor(&normalized);
        self.clamp_cursor();
        self.refresh_suggestions();
        Ok(ClipboardPasteResult::Text(normalized))
    }

    /// Opens the OS clipboard once for Ctrl+V in a bottom form and returns the normalized
    /// pasted text so replay suppression does not re-read the clipboard.
    pub fn paste_bottom_form_from_os_clipboard(&mut self) -> Result<String, String> {
        let text = arboard::Clipboard::new()
            .map_err(|e| e.to_string())?
            .get_text()
            .map_err(|e| e.to_string())?;
        self.bottom_form_insert_text(&text);
        Ok(clipboard::normalize_pasted_text(&text))
    }

    pub fn insert_newline_at_cursor(&mut self) {
        self.insert_char_at_cursor('\n');
    }

    pub fn backspace_at_cursor(&mut self) {
        if self.input.cursor == 0 {
            return;
        }
        self.input.prepare_for_user_edit();
        let end = bidi::clamp_char_to_grapheme_boundary(&self.input.value, self.input.cursor);
        let start = bidi::prev_grapheme_char_index(&self.input.value, end);
        let start_byte = char_to_byte_index(&self.input.value, start);
        let end_byte = char_to_byte_index(&self.input.value, end);
        self.input.value.drain(start_byte..end_byte);
        self.input.cursor = start;
    }

    pub fn delete_at_cursor(&mut self) {
        if self.input.cursor >= self.input_len_chars() {
            return;
        }
        self.input.prepare_for_user_edit();
        let start = bidi::clamp_char_to_grapheme_boundary(&self.input.value, self.input.cursor);
        let end = bidi::next_grapheme_char_index(&self.input.value, start);
        let start_byte = char_to_byte_index(&self.input.value, start);
        let end_byte = char_to_byte_index(&self.input.value, end);
        self.input.value.drain(start_byte..end_byte);
        self.input.cursor = start;
    }

    pub fn recall_previous_input(&mut self) -> bool {
        if self.input.shell_mode_active {
            return false;
        }
        let changed = self.input.recall_previous_history();
        if changed {
            self.refresh_suggestions();
        }
        changed
    }

    pub fn recall_next_input(&mut self) -> bool {
        if self.input.shell_mode_active {
            return false;
        }
        let changed = self.input.recall_next_history();
        if changed {
            self.refresh_suggestions();
        }
        changed
    }

    pub(crate) fn clear_input_history(&mut self) {
        self.input.clear_history();
    }

    pub fn clamp_cursor(&mut self) {
        self.input.cursor =
            bidi::clamp_char_to_grapheme_boundary(&self.input.value, self.input.cursor);
    }

    pub fn can_interrupt_current_turn(&self) -> bool {
        self.runtime.is_busy()
            && !self.runtime.has_pending_tool_approval()
            && self.runtime.pending_aux_state().is_some()
    }

    pub fn can_continue_last_turn(&self) -> bool {
        self.last_turn_can_continue
    }

    pub fn clear_interrupt_escape_arm(&mut self) {
        self.interrupt_escape_armed_at = None;
    }

    pub fn handle_interrupt_escape_key(&mut self, now: Instant) -> bool {
        if !self.can_interrupt_current_turn() {
            self.clear_interrupt_escape_arm();
            return false;
        }

        match self.interrupt_escape_armed_at {
            Some(armed_at) if now.duration_since(armed_at) <= INTERRUPT_ESCAPE_ARM_WINDOW => {
                self.abort_current_turn(true);
            }
            _ => {
                self.ring_failure_bell();
                self.interrupt_escape_armed_at = Some(now);
            }
        }
        true
    }

    pub fn abort_current_turn(&mut self, show_continue_hint: bool) {
        if !self.can_interrupt_current_turn() {
            self.clear_interrupt_escape_arm();
            return;
        }

        self.runtime.abort();
        self.apply_runtime_events();
        self.sync_mcp_status();
        self.scroll_history_to_bottom();
        self.clear_interrupt_escape_arm();
        self.last_turn_can_continue = true;
        if show_continue_hint {
            self.push_agent_message(t!("tui.continue.after_abort_hint").into_owned());
        }
    }

    fn ring_failure_bell(&self) {
        let mut stderr = io::stderr();
        let _ = stderr.write_all(b"\x07");
        let _ = stderr.flush();
    }

    pub fn submit_input(&mut self) {
        let raw_message = self.input.value.clone();
        let trimmed_message = raw_message.trim();
        if trimmed_message.is_empty() && self.runtime.session().pending_image_paths().is_empty() {
            return;
        }

        self.clear_interrupt_escape_arm();

        self.clear_conversation_selection();

        if self.runtime.has_pending_tool_approval() {
            self.scroll_history_to_bottom();
            if self.runtime.pending_subagent_approval().is_none() {
                self.messages.push(ThreadMessage {
                    role: MessageRole::User,
                    content: trimmed_message.to_string(),
                    sender: None,
                    tool_block: None,
                });
            }
            self.runtime
                .respond_to_pending_tool_approval(trimmed_message);
            self.apply_runtime_events();
            self.set_input(String::new());
            self.refresh_suggestions();
            return;
        }

        if self.input.shell_mode_active {
            self.scroll_history_to_bottom();
            if self.runtime.is_busy() {
                self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!("tui.busy.pending_reply").into_owned(),
                    sender: None,
                    tool_block: None,
                });
                return;
            }
            self.start_manual_shell_execution(raw_message);
            self.set_input(String::new());
            self.refresh_suggestions();
            return;
        }

        let slash_command = !self.input.prediction_draft && trimmed_message.starts_with('/');
        if slash_command && is_subagents_command(trimmed_message) {
            self.scroll_history_to_bottom();
            self.messages.push(ThreadMessage {
                role: MessageRole::User,
                content: trimmed_message.to_string(),
                sender: None,
                tool_block: None,
            });
            self.handle_slash_command(trimmed_message);
            self.set_input(String::new());
            self.refresh_suggestions();
            return;
        }

        if !slash_command {
            self.flush_pending_provider_config_sync();
            let active = self.runtime.config().active_model.clone();
            if active.is_empty() {
                self.scroll_history_to_bottom();
                self.push_agent_message(t!("tui.send.no_active_model").into_owned());
                return;
            }
            let sendable = match self.runtime.provider_list_instances(None) {
                Ok(listed) => crate::model_registry::model_ref_is_sendable_in_instances(
                    &listed.instances,
                    &active,
                ),
                Err(_) => self.runtime.config().has_sendable_active_model(),
            };
            if !sendable {
                self.scroll_history_to_bottom();
                self.push_agent_message(
                    t!(
                        "tui.model_picker.active_unavailable",
                        model = crate::model_registry::model_ref_key(&active)
                    )
                    .into_owned(),
                );
                return;
            }
        }

        self.scroll_history_to_bottom();

        if self.runtime.is_busy() {
            if self.can_interrupt_current_turn() {
                self.abort_current_turn(false);
            } else {
                self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!("tui.busy.pending_reply").into_owned(),
                    sender: None,
                    tool_block: None,
                });
                return;
            }
        }

        let mut user_content = raw_message.clone();
        if !trimmed_message.is_empty()
            && !slash_command
            && !self.runtime.session().pending_image_paths().is_empty()
        {
            user_content.push_str(
                t!(
                    "tui.user.attached_images",
                    paths = self.runtime.session().pending_image_paths().join(", ")
                )
                .as_ref(),
            );
        }
        if !slash_command && !self.runtime.session().pending_mcp_resources().is_empty() {
            let summary = self
                .runtime
                .session()
                .pending_mcp_resources()
                .iter()
                .map(|resource| resource.short_label())
                .collect::<Vec<_>>()
                .join(" | ");
            user_content
                .push_str(t!("tui.user.attached_mcp_resources", summary = summary).as_ref());
        }
        self.messages.push(ThreadMessage {
            role: MessageRole::User,
            content: user_content,
            sender: None,
            tool_block: None,
        });

        self.input.push_history_entry(raw_message.clone());

        if slash_command {
            self.handle_slash_command(trimmed_message);
        } else if self.submit_runtime_user_turn(raw_message, None).is_err() {
            self.refresh_suggestions();
            return;
        }

        self.set_input(String::new());
        self.refresh_suggestions();
    }

    pub fn select_next_suggestion(&mut self) {
        if self.slash.suggestions.is_empty() {
            return;
        }
        self.slash.selected_suggestion =
            (self.slash.selected_suggestion + 1) % self.slash.suggestions.len();
    }

    pub fn select_prev_suggestion(&mut self) {
        if self.slash.suggestions.is_empty() {
            return;
        }
        if self.slash.selected_suggestion == 0 {
            self.slash.selected_suggestion = self.slash.suggestions.len() - 1;
        } else {
            self.slash.selected_suggestion -= 1;
        }
    }

    pub fn complete_selected_suggestion(&mut self) {
        self.apply_selected_suggestion_with_submit(false);
    }

    pub fn apply_selected_suggestion(&mut self) {
        self.apply_selected_suggestion_with_submit(true);
    }

    fn apply_selected_suggestion_with_submit(&mut self, allow_submit: bool) {
        if let Some(selected) = self
            .slash
            .suggestions
            .get(self.slash.selected_suggestion)
            .cloned()
        {
            match self.current_input_suggestion_kind() {
                Some(InputSuggestionKind::Slash) => {
                    let current = self.input.value.trim();
                    let replacement = selected.replacement.trim_end();
                    if allow_submit && current.to_lowercase() == replacement.to_lowercase() {
                        self.submit_input();
                        return;
                    }
                    self.set_input(selected.replacement);
                }
                Some(InputSuggestionKind::FileReference) => {
                    if !self.replace_current_file_reference(&selected.replacement, false) {
                        return;
                    }
                }
                None => return,
            }
            self.refresh_suggestions();
        }
    }

    pub fn confirm_selected_file_reference(&mut self) {
        if !self.is_file_reference_mode_active() {
            return;
        }

        let Some(selected) = self
            .slash
            .suggestions
            .get(self.slash.selected_suggestion)
            .cloned()
        else {
            return;
        };

        if self.replace_current_file_reference(&selected.replacement, true) {
            self.refresh_suggestions();
        }
    }

    pub fn dismiss_input_suggestions(&mut self) -> bool {
        if !self.is_input_suggestion_active() {
            return false;
        }
        self.slash.dismissed_input = Some(self.input.value.clone());
        self.slash.suggestions.clear();
        self.slash.selected_suggestion = 0;
        self.file_reference_index_loading = false;
        true
    }

    pub(super) fn can_show_composer_prediction(&self) -> bool {
        self.input.value.is_empty()
            && !self.input.shell_mode_active
            && !self.runtime.is_busy()
            && !self.runtime.is_reconnecting()
            && !self.runtime.has_pending_tool_approval()
            && self.runtime.session().pending_image_paths().is_empty()
            && self.runtime.session().pending_mcp_resources().is_empty()
            && !self.has_active_overlay()
            && !self.is_bottom_form_active()
            && !self.is_subagent_view_active()
            && !self.is_marketplace_view_active()
    }

    pub(super) fn composer_prediction(&self) -> Option<(&str, &str)> {
        let (turn_id, suggestion) = self.runtime.composer_prediction()?;
        let session_id = self.runtime.session_id()?;
        (self.can_show_composer_prediction()
            && !self
                .dismissed_predictions
                .get(session_id)
                .is_some_and(|id| id == turn_id))
        .then_some((turn_id, suggestion))
    }

    pub fn accept_composer_prediction(&mut self) -> bool {
        let Some((_, suggestion)) = self.composer_prediction() else {
            return false;
        };
        self.set_input(suggestion.to_owned());
        self.input.prediction_draft = true;
        self.refresh_suggestions();
        true
    }

    pub fn handle_main_input_escape(&mut self) -> bool {
        if let Some((turn_id, _)) = self.composer_prediction()
            && let Some(session_id) = self.runtime.session_id()
        {
            self.dismissed_predictions
                .insert(session_id.to_owned(), turn_id.to_owned());
            return true;
        }
        if self.dismiss_input_suggestions() {
            return true;
        }
        if self.has_conversation_selection() {
            self.clear_conversation_selection();
            return true;
        }
        if self.input.shell_mode_active {
            self.exit_shell_mode();
            return true;
        }
        false
    }

    pub(super) fn is_suggestions_dismissed(&self) -> bool {
        self.slash.dismissed_input.as_deref() == Some(self.input.value.as_str())
    }

    pub(super) fn current_input_suggestion_kind(&self) -> Option<InputSuggestionKind> {
        if self.current_file_reference_query().is_some() {
            return Some(InputSuggestionKind::FileReference);
        }
        if self.current_slash_query().is_some() {
            return Some(InputSuggestionKind::Slash);
        }
        None
    }

    pub(super) fn current_slash_query(&self) -> Option<&str> {
        if self.input.shell_mode_active
            || self.input.prediction_draft
            || self.is_suggestions_dismissed()
        {
            return None;
        }
        slash::current_query(&self.input.value)
    }

    pub(super) fn current_file_reference_query(
        &self,
    ) -> Option<file_reference::ActiveReferenceQuery> {
        if self.input.shell_mode_active
            || self.input.prediction_draft
            || self.is_suggestions_dismissed()
        {
            return None;
        }
        file_reference::current_query(&self.input.value, self.input.cursor)
    }

    fn input_len_chars(&self) -> usize {
        self.input.len_chars()
    }

    fn cursor_byte_index(&self) -> usize {
        self.input.cursor_byte_index()
    }

    pub(super) fn set_input(&mut self, value: String) {
        self.input.set_value_with_edit_reset(value);
    }

    fn format_input_edit_log(
        action: &str,
        inserted_chars: usize,
        cursor_before: usize,
        cursor_after: usize,
        total_chars: usize,
    ) -> String {
        format!(
            "[input] {} inserted_chars={} cursor_before={} cursor_after={} total_chars={}",
            action, inserted_chars, cursor_before, cursor_after, total_chars,
        )
    }

    fn log_input_edit(&self, action: &str, inserted_chars: usize, cursor_before: usize) {
        if !logging::input_debug_logging_enabled() {
            return;
        }
        logging::log_event(&Self::format_input_edit_log(
            action,
            inserted_chars,
            cursor_before,
            self.input.cursor,
            self.input_len_chars(),
        ));
    }

    fn replace_current_file_reference(&mut self, selected: &str, finalize: bool) -> bool {
        let Some(query) = self.current_file_reference_query() else {
            return false;
        };
        self.input.prepare_for_user_edit();
        let (next_input, next_cursor) =
            file_reference::replace_query(&self.input.value, &query, selected, finalize);
        self.input.value = next_input;
        self.input.cursor = next_cursor;
        true
    }
}

#[cfg(test)]
mod tests {
    use super::InputState;
    use super::TuiShell;
    use crate::daemon::{
        client::DaemonClient,
        ws::test_support::{
            SERVER_OPCODE_CLOSE, SERVER_OPCODE_TEXT, accept_ws_handshake, read_client_frame,
            write_server_frame,
        },
    };
    use serde_json::{Value, json};
    use std::{net::TcpListener, thread};

    fn spawn_idle_shell() -> (TuiShell, thread::JoinHandle<()>) {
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
                let method = req["method"].as_str().unwrap_or("");
                let result = match method {
                    "test.notify" => {
                        let event = json!({
                            "jsonrpc":"2.0",
                            "method":"session.composerPrediction",
                            "params":req["params"],
                        });
                        write_server_frame(
                            &mut socket,
                            SERVER_OPCODE_TEXT,
                            event.to_string().as_bytes(),
                            true,
                        )
                        .unwrap();
                        json!({})
                    }
                    "workspace.fileReferenceSuggestions" => json!({
                        "suggestions": ["src/main.rs"],
                        "indexReady": true
                    }),
                    _ => json!({}),
                };
                let resp = json!({ "jsonrpc": "2.0", "id": id, "result": result }).to_string();
                write_server_frame(&mut socket, SERVER_OPCODE_TEXT, resp.as_bytes(), true).unwrap();
            }
        });
        let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
        (
            TuiShell::test_over_client(client, "sess-input-test"),
            server,
        )
    }

    fn notify_prediction(shell: &mut TuiShell, session: &str, turn: &str, suggestion: &str) {
        shell
            .runtime
            .call_host_rpc(
                "test.notify",
                json!({
                    "sessionId":session,
                    "prediction":{"sourceTurnId":turn, "suggestion":suggestion}
                }),
            )
            .unwrap();
        shell.poll_runtime();
    }

    #[test]
    fn composer_prediction_reappears_when_cleared_until_escape_and_never_executes_a_command() {
        let (mut shell, server) = spawn_idle_shell();
        notify_prediction(&mut shell, "other", "a", "/quit");
        assert!(!shell.accept_composer_prediction());
        notify_prediction(&mut shell, "sess-input-test", "a", "/quit");
        assert!(shell.view_model().input.is_empty());
        shell.submit_input();
        assert!(!shell.should_quit());
        assert!(shell.messages.is_empty());
        shell.insert_char_at_cursor('x');
        assert!(!shell.accept_composer_prediction());
        shell.backspace_at_cursor();
        shell.refresh_suggestions();
        assert!(shell.accept_composer_prediction());
        assert_eq!(shell.input.value, "/quit");
        assert!(!shell.is_input_suggestion_active());
        assert!(shell.view_model().composer_prediction_hint.is_none());
        shell.submit_input();
        // There is no model configured, so submitting the draft leaves it editable.
        assert!(!shell.should_quit());
        assert_eq!(shell.input.value, "/quit");
        shell.delete_to_line_start();
        shell.refresh_suggestions();
        assert!(shell.accept_composer_prediction());
        shell.set_input(String::new());
        assert!(shell.handle_main_input_escape());
        notify_prediction(&mut shell, "sess-input-test", "a", "/quit");
        assert!(!shell.accept_composer_prediction());
        assert!(!shell.handle_main_input_escape());
        notify_prediction(&mut shell, "sess-input-test", "b", "Check the tests.");
        assert!(shell.accept_composer_prediction());
        assert_eq!(shell.input.value, "Check the tests.");
        drop(shell);
        server.join().unwrap();
    }

    #[test]
    fn cursor_byte_index_handles_multibyte_input() {
        let mut input = InputState::new();
        input.value = "a你b".to_string();
        input.cursor = 2;

        assert_eq!(input.cursor_byte_index(), "a你".len());
    }

    #[test]
    fn recall_previous_history_walks_backward_and_restores_draft() {
        let mut input = InputState::new();
        input.push_history_entry("what is this".to_string());
        input.push_history_entry("explain again".to_string());
        input.set_value("temporary draft".to_string());

        assert!(input.recall_previous_history());
        assert_eq!(input.value, "explain again");

        assert!(input.recall_previous_history());
        assert_eq!(input.value, "what is this");

        assert!(input.recall_next_history());
        assert_eq!(input.value, "explain again");

        assert!(input.recall_next_history());
        assert_eq!(input.value, "temporary draft");

        assert!(!input.recall_next_history());
    }

    #[test]
    fn manual_edit_cancels_history_navigation() {
        let mut input = InputState::new();
        input.push_history_entry("first entry".to_string());
        input.push_history_entry("second entry".to_string());

        assert!(input.recall_previous_history());
        assert_eq!(input.value, "second entry");

        input.prepare_for_user_edit();
        input.value.push('!');
        input.cursor = input.len_chars();

        assert!(!input.recall_next_history());
        assert_eq!(input.value, "second entry!");
    }

    #[test]
    fn input_history_caps_at_maximum_and_evicts_oldest_entries() {
        let mut input = InputState::new();
        for i in 0..(super::MAX_INPUT_HISTORY_ENTRIES + 25) {
            input.push_history_entry(format!("entry-{i}"));
        }
        assert_eq!(input.history.len(), super::MAX_INPUT_HISTORY_ENTRIES);
        assert_eq!(
            input.history.front().map(|entry| entry.text.as_str()),
            Some("entry-25")
        );
        assert_eq!(
            input.history.back().map(|entry| entry.text.as_str()),
            Some("entry-524")
        );

        assert!(input.recall_previous_history());
        assert_eq!(input.value, "entry-524");
    }

    #[test]
    fn escape_never_quits_and_preserves_idle_draft() {
        let (mut shell, server) = spawn_idle_shell();
        shell.insert_text_at_cursor("unsent draft");

        assert!(!shell.handle_main_input_escape());
        assert!(!shell.should_quit());
        assert_eq!(shell.view_model().input.as_ref(), "unsent draft");

        drop(shell);
        server.join().unwrap();
    }

    #[test]
    fn escape_dismisses_slash_and_file_suggestions_without_quitting() {
        let (mut shell, server) = spawn_idle_shell();

        shell.insert_text_at_cursor("/mod");
        shell.refresh_suggestions();
        assert!(shell.is_input_suggestion_active());
        assert!(shell.has_slash_suggestions());
        assert!(shell.view_model().input_suggestion_kind.is_some());

        assert!(shell.handle_main_input_escape());
        assert!(!shell.should_quit());
        assert!(!shell.is_input_suggestion_active());
        assert!(!shell.has_slash_suggestions());
        assert!(shell.view_model().input_suggestion_kind.is_none());
        assert_eq!(shell.view_model().input.as_ref(), "/mod");

        // Background refresh while draft is unchanged keeps suggestions dismissed.
        shell.refresh_suggestions();
        assert!(!shell.is_input_suggestion_active());

        assert!(!shell.handle_main_input_escape());
        assert!(!shell.should_quit());

        shell.insert_char_at_cursor('e');
        shell.refresh_suggestions();
        assert!(shell.is_input_suggestion_active());
        assert!(shell.has_slash_suggestions());

        shell.set_input("inspect @main".to_string());
        shell.refresh_suggestions();
        assert!(shell.is_file_reference_mode_active());
        assert!(shell.handle_main_input_escape());
        assert!(!shell.is_file_reference_mode_active());
        assert!(!shell.is_input_suggestion_active());
        assert!(!shell.should_quit());

        drop(shell);
        server.join().unwrap();
    }

    #[test]
    fn escape_layers_suggestions_then_selection_then_shell_mode() {
        let (mut shell, server) = spawn_idle_shell();

        // Layer 1 (suggestions) -> Layer 2 (selection) -> no-op
        shell.insert_text_at_cursor("/help");
        shell.refresh_suggestions();
        shell.conversation.sel_anchor = Some((0, 0));
        shell.conversation.sel_head = Some((0, 4));

        assert!(shell.handle_main_input_escape());
        assert!(!shell.is_input_suggestion_active());
        assert!(shell.has_conversation_selection());
        assert!(!shell.should_quit());

        assert!(shell.handle_main_input_escape());
        assert!(!shell.has_conversation_selection());
        assert!(!shell.should_quit());

        assert!(!shell.handle_main_input_escape());
        assert!(!shell.should_quit());

        // Layer 2 (selection) -> Layer 3 (shell mode) -> no-op
        shell.set_input(String::new());
        shell.enter_shell_mode();
        shell.insert_text_at_cursor("ls -la");
        shell.conversation.sel_anchor = Some((1, 0));
        shell.conversation.sel_head = Some((1, 3));

        assert!(shell.handle_main_input_escape());
        assert!(!shell.has_conversation_selection());
        assert!(shell.view_model().shell_mode_active);
        assert!(!shell.should_quit());

        assert!(shell.handle_main_input_escape());
        assert!(!shell.view_model().shell_mode_active);
        assert!(!shell.should_quit());

        assert!(!shell.handle_main_input_escape());
        assert!(!shell.should_quit());

        drop(shell);
        server.join().unwrap();
    }

    #[test]
    fn up_down_moves_across_multiline_lines_before_recalling_history() {
        let mut input = InputState::new();
        input.push_history_entry("previous prompt".to_string());
        input.set_value("line one\nline two\nline three".to_string());

        assert!(input.move_cursor_up());
        assert_eq!(input.cursor, "line one\nline two".chars().count());
        assert_eq!(input.value, "line one\nline two\nline three");

        assert!(input.move_cursor_up());
        assert_eq!(input.cursor, "line one".chars().count());

        assert!(!input.move_cursor_up());
        assert!(input.recall_previous_history());
        assert_eq!(input.value, "previous prompt");

        assert!(!input.move_cursor_down());
        assert!(input.recall_next_history());
        assert_eq!(input.value, "line one\nline two\nline three");
    }

    #[test]
    fn up_down_moves_across_wrapped_lines_and_preserves_preferred_column() {
        let mut input = InputState::new();
        input.set_wrap_width(6);
        input.set_value("abcdef\n\n123456".to_string());
        // Width 6 yields a full row, an empty row, another full row, then a cursor row.
        input.cursor = 11; // '4' at row 2, col 3

        assert!(input.move_cursor_up());
        assert_eq!(input.cursor, 7); // empty middle row 1, col 0

        assert!(input.move_cursor_up());
        assert_eq!(input.cursor, 3);

        assert!(input.move_cursor_down());
        assert_eq!(input.cursor, 7);

        assert!(input.move_cursor_down());
        assert_eq!(input.cursor, 11);

        input.set_wrap_width(8);
        input.set_value("你好你好世界".to_string());
        // row 0: "你好你好" (0..4, cols 0,2,4,6)
        // row 1: "世界" (4..6, cols 0,2,4)
        input.cursor = 5; // between 世 and 界 (row 1, col 2)
        assert!(input.move_cursor_up());
        assert_eq!(input.cursor, 1); // between 你 and 好 (row 0, col 2)
        assert!(!input.move_cursor_up());
        assert!(input.move_cursor_down());
        assert_eq!(input.cursor, 5);
        assert!(!input.move_cursor_down());
    }

    #[test]
    fn vertical_moves_keep_full_width_end_stops_before_crlf() {
        let mut input = InputState::new();
        input.set_wrap_width(4);
        input.set_value("lead\n中\r\nabcd\r\ne\u{301}界z\r\n\nend".to_owned());
        let first_end = "lead\n中\r\nabcd".chars().count();
        let second_end = first_end + "\r\ne\u{301}界z".chars().count();
        input.cursor = first_end;

        assert!(input.move_cursor_down());
        assert_eq!(input.cursor, second_end);
        assert!(input.move_cursor_down());
        assert_eq!(input.cursor, second_end + 2);
        assert!(input.move_cursor_up());
        assert_eq!(input.cursor, second_end);
        assert!(input.move_cursor_up());
        assert_eq!(input.cursor, first_end);
    }

    #[test]
    fn readline_line_and_word_navigation_and_deletion_work() {
        let mut input = InputState::new();
        input.set_value("first line\nhello world foo".to_string());

        input.move_cursor_line_start();
        assert_eq!(input.cursor, "first line\n".chars().count());

        input.move_cursor_line_end();
        assert_eq!(input.cursor, input.len_chars());

        input.move_cursor_word_left();
        assert_eq!(input.cursor, "first line\nhello world ".chars().count());
        input.move_cursor_word_left();
        assert_eq!(input.cursor, "first line\nhello ".chars().count());
        input.move_cursor_word_right();
        assert_eq!(input.cursor, "first line\nhello world".chars().count());

        assert!(input.delete_word_backward());
        assert_eq!(input.value, "first line\nhello  foo");
        assert_eq!(input.cursor, "first line\nhello ".chars().count());

        assert!(input.delete_to_line_end());
        assert_eq!(input.value, "first line\nhello ");

        assert!(input.delete_to_line_start());
        assert_eq!(input.value, "first line\n");
        assert_eq!(input.cursor, "first line\n".chars().count());

        input.cursor = "first line".chars().count();
        assert!(input.delete_to_line_end());
        assert_eq!(input.value, "first line");

        input.set_value("src/main.rs 你好 世界".to_string());
        input.cursor = 0;
        assert!(input.delete_word_forward());
        assert_eq!(input.value, "/main.rs 你好 世界");
        assert!(input.delete_word_forward());
        assert_eq!(input.value, "main.rs 你好 世界");
    }

    #[test]
    fn rtl_arabic_harakat_cursor_deletion_and_word_boundaries() {
        let mut input = InputState::new();
        input.set_value("مَرْحَبًا بِكَ".to_string());
        let end_chars = input.len_chars();
        assert_eq!(input.cursor, end_chars);

        let after_one_left = crate::bidi::prev_grapheme_char_index(&input.value, input.cursor);
        assert_eq!(end_chars - after_one_left, 2);

        input.cursor = end_chars;
        input.move_cursor_word_left();
        assert_eq!(
            &input.value[input.cursor_byte_index()..],
            "بِكَ",
            "word_left should land at start of second Arabic word"
        );

        assert!(input.delete_word_backward());
        assert_eq!(input.value, "بِكَ");
        assert_eq!(input.cursor, 0);

        assert!(input.delete_word_forward());
        assert_eq!(input.value, "");
        assert_eq!(input.cursor, 0);
    }

    #[test]
    fn rtl_visual_navigation_flips_in_rtl_forms_and_keeps_secrets_ltr() {
        use crate::locale::TextDirection;
        use crate::shell::{ask_questions, bottom_form};
        use crate::view::{
            BottomFormFieldEditorView, BottomFormFieldView, BottomFormKind, BottomFormView,
        };

        let mut form = BottomFormView {
            kind: BottomFormKind::McpAdd,
            title: "Form".to_string(),
            fields: vec![
                BottomFormFieldView {
                    label: "Name".to_string(),
                    help: String::new(),
                    editor: BottomFormFieldEditorView::Text {
                        value: "مرحبا".to_string(),
                        cursor: 1,
                        placeholder: String::new(),
                        disabled: false,
                        secret: false,
                    },
                },
                BottomFormFieldView {
                    label: "Token".to_string(),
                    help: String::new(),
                    editor: BottomFormFieldEditorView::Text {
                        value: "abcd".to_string(),
                        cursor: 2,
                        placeholder: String::new(),
                        disabled: false,
                        secret: true,
                    },
                },
                BottomFormFieldView {
                    label: "Mode".to_string(),
                    help: String::new(),
                    editor: BottomFormFieldEditorView::Choice {
                        options: vec!["A".to_string(), "B".to_string(), "C".to_string()],
                        selected: 0,
                    },
                },
            ],
            selected_field: 0,
            scroll_offset: 0,
            footer_hint: String::new(),
            error_message: None,
        };

        bottom_form::move_visual_left(&mut form, TextDirection::Rtl);
        assert!(matches!(
            form.fields[0].editor,
            BottomFormFieldEditorView::Text { cursor: 2, .. }
        ));
        bottom_form::move_visual_right(&mut form, TextDirection::Rtl);
        assert!(matches!(
            form.fields[0].editor,
            BottomFormFieldEditorView::Text { cursor: 1, .. }
        ));

        // Secret text stays LTR even in RTL UI: visual Left retreats (2 -> 1).
        form.selected_field = 1;
        bottom_form::move_visual_left(&mut form, TextDirection::Rtl);
        assert!(matches!(
            form.fields[1].editor,
            BottomFormFieldEditorView::Text { cursor: 1, .. }
        ));

        form.selected_field = 2;
        bottom_form::move_visual_left(&mut form, TextDirection::Rtl);
        assert!(matches!(
            form.fields[2].editor,
            BottomFormFieldEditorView::Choice { selected: 1, .. }
        ));

        let mut aq = ask_questions::new_form(
            Some("req-1".to_string()),
            "tc-1",
            "ask_questions",
            crate::ask_questions::AskQuestionsRequest {
                title: Some("Questions".to_string()),
                questions: vec![
                    crate::ask_questions::AskQuestionsQuestionSpec {
                        id: "q1".to_string(),
                        title: "Q1".to_string(),
                        allow_multiple: false,
                        allow_custom_text: None,
                        options: vec![],
                    },
                    crate::ask_questions::AskQuestionsQuestionSpec {
                        id: "q2".to_string(),
                        title: "Q2".to_string(),
                        allow_multiple: false,
                        allow_custom_text: None,
                        options: vec![],
                    },
                ],
            },
        );
        ask_questions::move_visual_left(&mut aq, TextDirection::Rtl);
        assert_eq!(aq.selected_field, 1);
        ask_questions::move_visual_right(&mut aq, TextDirection::Rtl);
        assert_eq!(aq.selected_field, 0);
    }
}
