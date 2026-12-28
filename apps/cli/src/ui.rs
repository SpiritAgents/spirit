use std::collections::HashMap;
use std::io::IsTerminal;
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use image::ImageReader;
use ratatui::{
    layout::{Constraint, Direction, Layout, Rect},
    style::{Color, Modifier, Style},
    text::{Line, Span},
    widgets::{Block, BorderType, Borders, Clear, Paragraph, Wrap},
};
use ratatui_image::picker::{Picker, cap_parser::QueryStdioOptions};
use ratatui_image::{Resize, StatefulImage, protocol::StatefulProtocol};
use rust_i18n::t;
use unicode_width::UnicodeWidthStr;

mod conversation;
mod forms;
mod input;
mod markdown;
mod marketplace;
mod pickers;
mod subagent;
mod text;
mod theme;

pub use conversation::PlainHistoryRows;
pub(crate) use pickers::{approval_level_label, tui_mode_label};
pub(crate) use theme::apply_no_color_if_enabled;

use conversation::*;
use forms::*;
use input::*;
use markdown::*;
use marketplace::*;
use pickers::*;
use subagent::*;
use text::*;
use theme::*;

#[cfg(test)]
use crate::conversation_select::flatten_wrapped_history;
use crate::{
    conversation_select::{CellPointer, NormRange, normalize_selection},
    logging,
    ports::SubagentSessionStatus,
    session::PendingMcpResource,
    shell::{
        ask_questions as ask_questions_form, manual_shell, workspace_trust as workspace_trust_form,
    },
    view::{
        AskQuestionsOptionView, AskQuestionsQuestionView, AssistantAuxKind,
        BottomFormFieldEditorView, BottomFormFieldView, BottomFormKind, BottomFormView,
        CliUiHookSlot, ConversationPanelHit, InputSuggestion, InputSuggestionKind,
        MarketplaceViewModel, MessageRole, MessageSender, PendingAssistantAux,
        PendingSubagentApprovalView, SubagentApprovalInputView, SubagentSessionDetailView,
        ThreadMessage, ToolUiBlock, ToolUiPhase, TuiViewModel,
    },
};

const SLASH_SUGGESTION_VISIBLE_ITEMS: usize = 10;
const SLASH_SUGGESTION_BLOCK_HEIGHT: u16 = 12;
#[derive(Clone, Debug, Default)]
pub struct UiRenderFeedback {
    pub conversation_panel: Option<ConversationPanelRenderFeedback>,
    pub bottom_form_scroll_offset: Option<usize>,
    pub subagent_history_offset_from_bottom: Option<usize>,
    /// Inline: the row after the last drawn content block (ratatui `Rect::bottom`, excluding that row).
    pub inline_content_bottom: Option<u16>,
    pub input_inner_width: Option<usize>,
}

/// Inclusive visual row bounds of a rendered message in wrapped conversation history.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ConversationMessageRenderRange {
    pub message_id: usize,
    pub start_line: usize,
    pub end_line: usize,
}

#[derive(Clone, Debug)]
pub struct ConversationPanelRenderFeedback {
    pub hit: ConversationPanelHit,
    pub plain_rows: PlainHistoryRows,
    pub message_ranges: Arc<Vec<ConversationMessageRenderRange>>,
    pub history_offset_from_bottom: usize,
}

const DEFAULT_IMAGE_CACHE_MAX_ENTRIES: usize = 16;
const TERMINAL_IMAGE_QUERY_TIMEOUT: Duration = Duration::from_millis(120);

static CACHED_TERMINAL_PICKER: OnceLock<Picker> = OnceLock::new();

enum CachedRenderedImage {
    Ready(Box<StatefulProtocol>),
    Failed,
}

struct CachedImageEntry {
    state: CachedRenderedImage,
    last_used: u64,
}

pub struct ImageRenderState {
    picker: Picker,
    cache: HashMap<String, CachedImageEntry>,
    access_clock: u64,
    max_entries: usize,
}

impl ImageRenderState {
    /// Probes terminal image capabilities once per process before the event loop and
    /// mouse capture start, with a short bounded timeout (120ms vs 2s default) and a
    /// 0ms fast path when stdin/stdout is not a TTY. Subsequent `/tui` mode toggles
    /// reuse the cached `Picker` without re-querying stdio.
    pub fn from_terminal_query() -> Self {
        if !std::io::stdin().is_terminal() || !std::io::stdout().is_terminal() {
            return Self::halfblocks();
        }
        let picker = CACHED_TERMINAL_PICKER
            .get_or_init(|| {
                let options = QueryStdioOptions {
                    timeout: TERMINAL_IMAGE_QUERY_TIMEOUT,
                    ..QueryStdioOptions::default()
                };
                match Picker::from_query_stdio_with_options(options) {
                    Ok(picker) => {
                        logging::log_event(
                            "[ui:image] initialized ratatui-image picker from terminal query",
                        );
                        picker
                    }
                    Err(err) => {
                        logging::log_event(&format!(
                            "[ui:image] terminal query failed, falling back to halfblocks: {err:#}"
                        ));
                        Picker::halfblocks()
                    }
                }
            })
            .clone();
        Self {
            picker,
            cache: HashMap::new(),
            access_clock: 0,
            max_entries: DEFAULT_IMAGE_CACHE_MAX_ENTRIES,
        }
    }

    pub fn halfblocks() -> Self {
        Self {
            picker: Picker::halfblocks(),
            cache: HashMap::new(),
            access_clock: 0,
            max_entries: DEFAULT_IMAGE_CACHE_MAX_ENTRIES,
        }
    }

    pub fn clear_cache(&mut self) {
        self.cache.clear();
    }

    #[cfg(test)]
    pub(crate) fn with_max_entries(mut self, max_entries: usize) -> Self {
        self.max_entries = max_entries.max(1);
        self
    }

    #[cfg(test)]
    pub(crate) fn cached_len(&self) -> usize {
        self.cache.len()
    }

    #[cfg(test)]
    pub(crate) fn contains_cached_path(&self, path: &str) -> bool {
        self.cache.contains_key(path)
    }

    fn next_access_tick(&mut self) -> u64 {
        self.access_clock = self.access_clock.wrapping_add(1);
        self.access_clock
    }

    fn evict_lru_if_full(&mut self) {
        while self.cache.len() >= self.max_entries {
            let Some(lru_key) = self
                .cache
                .iter()
                .min_by_key(|(_, entry)| entry.last_used)
                .map(|(key, _)| key.clone())
            else {
                break;
            };
            self.cache.remove(&lru_key);
        }
    }

    pub fn render_path_in_area(&mut self, frame: &mut ratatui::Frame<'_>, path: &str, area: Rect) {
        if area.width == 0 || area.height == 0 || path.trim().is_empty() {
            return;
        }

        let tick = self.next_access_tick();
        if let Some(entry) = self.cache.get_mut(path) {
            entry.last_used = tick;
        } else {
            self.evict_lru_if_full();
            let loaded = load_cached_rendered_image(path, &self.picker);
            self.cache.insert(
                path.to_string(),
                CachedImageEntry {
                    state: loaded,
                    last_used: tick,
                },
            );
        }

        let mut encoding_error = None;
        if let Some(CachedImageEntry {
            state: CachedRenderedImage::Ready(protocol),
            ..
        }) = self.cache.get_mut(path)
        {
            frame.render_stateful_widget(
                StatefulImage::default().resize(Resize::Fit(None)),
                area,
                protocol.as_mut(),
            );
            encoding_error = protocol
                .last_encoding_result()
                .and_then(Result::err)
                .map(|err| format!("{err:#}"));
        }

        if let Some(err) = encoding_error {
            logging::log_event(&format!(
                "[ui:image] rendering failed for {}: {}",
                path, err
            ));
            if let Some(entry) = self.cache.get_mut(path) {
                entry.state = CachedRenderedImage::Failed;
            }
        }
    }
}

fn load_cached_rendered_image(path: &str, picker: &Picker) -> CachedRenderedImage {
    match ImageReader::open(path) {
        Ok(reader) => match reader.decode() {
            Ok(image) => CachedRenderedImage::Ready(Box::new(picker.new_resize_protocol(image))),
            Err(err) => {
                let message = format!("decode failed: {err:#}");
                logging::log_event(&format!(
                    "[ui:image] failed to decode {}: {}",
                    path, message
                ));
                CachedRenderedImage::Failed
            }
        },
        Err(err) => {
            let message = format!("open failed: {err:#}");
            logging::log_event(&format!("[ui:image] failed to open {}: {}", path, message));
            CachedRenderedImage::Failed
        }
    }
}

pub struct UiRuntimeState {
    image_render: ImageRenderState,
    conversation_cache: ConversationRenderCache,
    input_wrap_cache: InputWrapCache,
}

impl Default for UiRuntimeState {
    fn default() -> Self {
        Self {
            image_render: ImageRenderState::halfblocks(),
            conversation_cache: ConversationRenderCache::default(),
            input_wrap_cache: InputWrapCache::default(),
        }
    }
}

impl UiRuntimeState {
    pub fn from_terminal_query() -> Self {
        Self {
            image_render: ImageRenderState::from_terminal_query(),
            conversation_cache: ConversationRenderCache::default(),
            input_wrap_cache: InputWrapCache::default(),
        }
    }

    pub(crate) fn placeholder() -> Self {
        Self::default()
    }

    pub fn image_render_mut(&mut self) -> &mut ImageRenderState {
        &mut self.image_render
    }
}

pub fn draw_ui(
    frame: &mut ratatui::Frame<'_>,
    app: &TuiViewModel<'_>,
    runtime: &mut UiRuntimeState,
) -> UiRenderFeedback {
    if app.inline_mode {
        return draw_inline_ui(frame, app, runtime);
    }
    let mut feedback = UiRenderFeedback::default();
    set_active_cli_ui_hooks(app.cli_ui_hooks.to_vec());
    let flags = SurfaceFlags::from_view_model(app);

    let root_chunks = Layout::default()
        .direction(Direction::Vertical)
        .constraints(if flags.show_footer() {
            vec![Constraint::Min(0), Constraint::Length(1)]
        } else {
            vec![Constraint::Min(0)]
        })
        .split(frame.area());
    let content_area = root_chunks[0];
    let input_inner_width = content_area.width.saturating_sub(2) as usize;
    feedback.input_inner_width = Some(input_inner_width);
    let input_height = input_block_height_cached(
        app,
        input_inner_width,
        content_area.height,
        &mut runtime.input_wrap_cache,
    );
    let bottom_form_height = app
        .bottom_form
        .as_ref()
        .map(|f| {
            bottom_form_display_height(f, content_area.width, content_area.height, input_height)
        })
        .unwrap_or(0);

    let marketplace_height = app
        .marketplace_view
        .as_ref()
        .map(|view| {
            marketplace_panel_height(view, content_area.height, content_area.width, input_height)
        })
        .unwrap_or(0);

    let chunks = Layout::default()
        .direction(Direction::Vertical)
        .constraints(if flags.show_bottom_form {
            vec![
                Constraint::Min(0),
                Constraint::Length(input_height),
                Constraint::Length(bottom_form_height),
            ]
        } else if flags.show_marketplace {
            vec![
                Constraint::Min(0),
                Constraint::Length(input_height),
                Constraint::Length(marketplace_height),
            ]
        } else if flags.show_picker {
            vec![
                Constraint::Min(5),
                Constraint::Length(input_height),
                Constraint::Length(7),
            ]
        } else if flags.show_suggestions {
            vec![
                Constraint::Min(5),
                Constraint::Length(input_height),
                Constraint::Length(SLASH_SUGGESTION_BLOCK_HEIGHT),
            ]
        } else {
            vec![
                Constraint::Min(4),
                Constraint::Length(input_height),
                Constraint::Length(1),
            ]
        })
        .split(content_area);

    let inner_x = chunks[0].x;
    let inner_y = chunks[0].y;
    let inner_w = chunks[0].width.max(1);
    let inner_h = chunks[0].height.max(1);
    let history_view_height = inner_h as usize;
    let w = inner_w.max(1);
    let wrapped = build_wrapped_history_cached(app, w, &mut runtime.conversation_cache);
    let total_visual_lines = wrapped.total_visual_lines;
    let norm = conversation_norm_for_paint(app, total_visual_lines);
    let max_scroll = total_visual_lines.saturating_sub(history_view_height);
    let offset_bottom = app.history_offset_from_bottom.min(max_scroll);
    let history_scroll = max_scroll.saturating_sub(offset_bottom);
    let visible = wrapped.slice_visual_lines(history_scroll, history_view_height, norm);
    let history_empty = visible.is_empty();
    let history = Paragraph::new(visible);
    frame.render_widget(history, chunks[0]);
    if history_empty && should_render_empty_state(app) {
        render_empty_state_glyph(frame, chunks[0]);
    }
    render_history_tool_images(
        frame,
        chunks[0],
        history_scroll,
        history_view_height,
        &wrapped.image_blocks,
        runtime,
        app.direction,
    );
    feedback.conversation_panel = Some(ConversationPanelRenderFeedback {
        hit: ConversationPanelHit {
            x: inner_x,
            y: inner_y,
            w: inner_w,
            h: inner_h,
            scroll: history_scroll,
            total_lines: total_visual_lines,
        },
        plain_rows: wrapped.plain_rows(),
        message_ranges: Arc::clone(&wrapped.message_ranges),
        history_offset_from_bottom: offset_bottom,
    });

    draw_input_block(
        frame,
        app,
        chunks[1],
        flags.show_bottom_form,
        &mut runtime.input_wrap_cache,
    );

    let overlay_area = if flags.has_overlay() {
        Some(chunks[2])
    } else {
        None
    };
    draw_aux_overlay(
        frame,
        app,
        chunks[1],
        overlay_area,
        &flags,
        &mut feedback,
        &mut runtime.input_wrap_cache,
    );

    if flags.show_footer() {
        let footer = Paragraph::new(build_footer_line(app, chunks[2].width as usize));
        frame.render_widget(footer, chunks[2]);
        frame.render_widget(Clear, root_chunks[1]);
    }

    if let Some(view) = &app.subagent_view {
        feedback.subagent_history_offset_from_bottom = draw_subagent_viewer(
            frame,
            frame.area(),
            view,
            app.subagent_history_offset_from_bottom,
            app.show_aux_details,
            app.pending_subagent_approval.as_ref(),
            app.subagent_approval_input.as_ref(),
            app.thinking_spinner_index,
            app.direction,
        );
    }

    clear_active_cli_ui_hooks();
    apply_no_color_if_enabled(frame.buffer_mut());
    feedback
}

pub(crate) fn inline_history_uncommitted_lines(
    app: &TuiViewModel<'_>,
    width: u16,
    runtime: &mut UiRuntimeState,
    slice_uncommitted: bool,
) -> (bool, Vec<Line<'static>>) {
    set_active_cli_ui_hooks(app.cli_ui_hooks.to_vec());
    let wrapped = build_wrapped_history_cached(app, width.max(1), &mut runtime.conversation_cache);
    clear_active_cli_ui_hooks();
    let has_trailing_standalone = wrapped.has_trailing_standalone_aux();
    let lines = if slice_uncommitted {
        let start = wrapped
            .visual_line_end_for_committed(
                app.committed_history_messages,
                app.committed_trailing_standalone_aux,
            )
            .min(wrapped.total_visual_lines);
        let count = wrapped.total_visual_lines.saturating_sub(start);
        wrapped.slice_visual_lines(start, count, None)
    } else {
        Vec::new()
    };
    (has_trailing_standalone, lines)
}

struct InlineChromeLayout {
    input_height: u16,
    overlay_h: u16,
    footer_h: u16,
    gap_h: u16,
    live_h: u16,
}

impl InlineChromeLayout {
    fn total(&self) -> u16 {
        self.live_h
            .saturating_add(self.gap_h)
            .saturating_add(self.input_height)
            .saturating_add(self.footer_h)
            .saturating_add(self.overlay_h)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct SurfaceFlags {
    show_model_picker: bool,
    show_language_picker: bool,
    show_approval_picker: bool,
    show_tui_picker: bool,
    show_thread_picker: bool,
    show_subagent_picker: bool,
    show_image_picker: bool,
    show_picker: bool,
    show_marketplace: bool,
    show_bottom_form: bool,
    show_suggestions: bool,
}

impl SurfaceFlags {
    fn from_view_model(app: &TuiViewModel<'_>) -> Self {
        let show_bottom_form = app.bottom_form.is_some();
        let show_marketplace = !show_bottom_form && app.marketplace_view.is_some();
        let allow_picker = !show_bottom_form && !show_marketplace;
        let show_model_picker = allow_picker && app.model_picker_active;
        let show_language_picker = allow_picker && app.language_picker_active;
        let show_approval_picker = allow_picker && app.approval_picker_active;
        let show_tui_picker = allow_picker && app.tui_picker_active;
        let show_thread_picker = allow_picker && app.thread_picker_active;
        let show_subagent_picker = allow_picker && app.subagent_picker_active;
        let show_image_picker = allow_picker && app.image_picker_active;
        let show_picker = show_model_picker
            || show_language_picker
            || show_approval_picker
            || show_tui_picker
            || show_thread_picker
            || show_subagent_picker
            || show_image_picker;
        let show_history_picker = app.rewind_picker.is_some() || app.fork_picker.is_some();
        let show_suggestions = app.input_suggestion_kind.is_some()
            && !show_bottom_form
            && !show_marketplace
            && !show_picker
            && !show_history_picker;

        Self {
            show_model_picker,
            show_language_picker,
            show_approval_picker,
            show_tui_picker,
            show_thread_picker,
            show_subagent_picker,
            show_image_picker,
            show_picker,
            show_marketplace,
            show_bottom_form,
            show_suggestions,
        }
    }

    fn has_overlay(&self) -> bool {
        self.show_bottom_form || self.show_marketplace || self.show_picker || self.show_suggestions
    }

    fn show_footer(&self) -> bool {
        !self.has_overlay()
    }
}

fn inline_history_picker_active(app: &TuiViewModel<'_>) -> bool {
    app.rewind_picker.is_some() || app.fork_picker.is_some()
}

fn inline_uncommitted_live_count(
    app: &TuiViewModel<'_>,
    width: u16,
    runtime: &mut UiRuntimeState,
) -> u16 {
    set_active_cli_ui_hooks(app.cli_ui_hooks.to_vec());
    let wrapped = build_wrapped_history_cached(app, width.max(1), &mut runtime.conversation_cache);
    clear_active_cli_ui_hooks();
    let total = wrapped.total_visual_lines;
    if inline_history_picker_active(app) {
        return total.min(u16::MAX as usize) as u16;
    }
    let committed = wrapped
        .visual_line_end_for_committed(
            app.committed_history_messages,
            app.committed_trailing_standalone_aux,
        )
        .min(total);
    total.saturating_sub(committed).min(u16::MAX as usize) as u16
}

fn inline_shows_empty_state(app: &TuiViewModel<'_>, live_count: u16, flags: &SurfaceFlags) -> bool {
    live_count == 0
        && should_render_empty_state(app)
        && !inline_history_picker_active(app)
        && !flags.has_overlay()
}

fn measure_inline_chrome(
    app: &TuiViewModel<'_>,
    width: u16,
    viewport_h: u16,
    live_count: u16,
    flags: &SurfaceFlags,
    wrap_cache: &mut InputWrapCache,
) -> InlineChromeLayout {
    let input_inner_width = width.saturating_sub(2) as usize;
    let footer_h: u16 = if flags.show_footer() { 1 } else { 0 };
    let usable_h = viewport_h.saturating_sub(footer_h);
    let raw_desired_input = input_block_desired_height_cached(app, input_inner_width, wrap_cache);
    let desired_input = raw_desired_input.min(MAX_INPUT_BLOCK_HEIGHT).min(usable_h);
    let capped_input = input_block_height_from_desired(raw_desired_input, viewport_h).min(usable_h);
    let bottom_form_height = app
        .bottom_form
        .as_ref()
        .map(|f| bottom_form_display_height(f, width, viewport_h, capped_input))
        .unwrap_or(0);

    let overlay_desired = if flags.show_bottom_form {
        bottom_form_height
    } else if flags.show_marketplace {
        app.marketplace_view
            .as_ref()
            .map(|view| marketplace_panel_height(view, viewport_h, width, capped_input))
            .unwrap_or(0)
    } else if flags.show_picker {
        7
    } else if flags.show_suggestions {
        SLASH_SUGGESTION_BLOCK_HEIGHT
    } else {
        0
    };
    let other_needed = live_count
        .saturating_add(overlay_desired)
        .saturating_add(footer_h);
    let input_height = if desired_input.saturating_add(other_needed) <= viewport_h {
        desired_input
    } else {
        capped_input
    };
    let overlay_h = overlay_desired.min(usable_h.saturating_sub(input_height));
    let reserved_below_live = input_height
        .saturating_add(overlay_h)
        .saturating_add(footer_h);
    let gap_h: u16 = if viewport_h > reserved_below_live {
        1
    } else {
        0
    };
    let max_live_h = viewport_h
        .saturating_sub(reserved_below_live)
        .saturating_sub(gap_h);
    let live_h = if inline_shows_empty_state(app, live_count, flags) {
        let (glyph_w, glyph_h) = empty_state_glyph_size();
        if width >= glyph_w && max_live_h >= glyph_h {
            glyph_h.saturating_add(1).min(max_live_h)
        } else {
            0
        }
    } else {
        live_count.min(max_live_h)
    };
    InlineChromeLayout {
        input_height,
        overlay_h,
        footer_h,
        gap_h,
        live_h,
    }
}

/// The inline viewport follows the current layout, capped by terminal height.
pub(crate) fn inline_needed_viewport_height(
    app: &TuiViewModel<'_>,
    term_width: u16,
    term_rows: u16,
    runtime: &mut UiRuntimeState,
) -> u16 {
    if app.subagent_view.is_some() {
        return term_rows.max(1);
    }
    let flags = SurfaceFlags::from_view_model(app);
    let live_count = inline_uncommitted_live_count(app, term_width, runtime);
    measure_inline_chrome(
        app,
        term_width,
        term_rows,
        live_count,
        &flags,
        &mut runtime.input_wrap_cache,
    )
    .total()
    .max(1)
    .min(term_rows.max(1))
}

fn draw_inline_ui(
    frame: &mut ratatui::Frame<'_>,
    app: &TuiViewModel<'_>,
    runtime: &mut UiRuntimeState,
) -> UiRenderFeedback {
    let mut feedback = UiRenderFeedback::default();
    set_active_cli_ui_hooks(app.cli_ui_hooks.to_vec());
    let flags = SurfaceFlags::from_view_model(app);
    let area = frame.area();
    feedback.input_inner_width = Some(area.width.saturating_sub(2) as usize);
    let history_picker = inline_history_picker_active(app);
    let wrapped =
        build_wrapped_history_cached(app, area.width.max(1), &mut runtime.conversation_cache);
    let total_lines = wrapped.total_visual_lines;
    let committed = if history_picker {
        0
    } else {
        wrapped
            .visual_line_end_for_committed(
                app.committed_history_messages,
                app.committed_trailing_standalone_aux,
            )
            .min(total_lines)
    };
    let live_len = total_lines.saturating_sub(committed);
    let layout = measure_inline_chrome(
        app,
        area.width,
        area.height,
        live_len.min(u16::MAX as usize) as u16,
        &flags,
        &mut runtime.input_wrap_cache,
    );
    let InlineChromeLayout {
        input_height,
        overlay_h,
        footer_h,
        gap_h,
        live_h,
    } = layout;

    let mut constraints = Vec::new();
    if live_h > 0 {
        constraints.push(Constraint::Length(live_h));
    }
    if gap_h > 0 {
        constraints.push(Constraint::Length(gap_h));
    }
    constraints.push(Constraint::Length(input_height));
    if footer_h > 0 {
        constraints.push(Constraint::Length(footer_h));
    }
    if overlay_h > 0 {
        constraints.push(Constraint::Length(overlay_h));
    }
    let chunks = Layout::default()
        .direction(Direction::Vertical)
        .constraints(constraints)
        .split(area);

    let mut idx = 0;
    if live_h > 0 {
        let live_area = chunks[idx];
        if inline_shows_empty_state(app, live_len.min(u16::MAX as usize) as u16, &flags) {
            render_empty_state_glyph(frame, live_area);
        } else {
            let live_visible = if history_picker {
                let max_scroll = total_lines.saturating_sub(live_h as usize);
                let offset_bottom = app.history_offset_from_bottom.min(max_scroll);
                let history_scroll = max_scroll.saturating_sub(offset_bottom);
                let visible = wrapped.slice_visual_lines(history_scroll, live_h as usize, None);
                feedback.conversation_panel = Some(ConversationPanelRenderFeedback {
                    hit: ConversationPanelHit {
                        x: live_area.x,
                        y: live_area.y,
                        w: live_area.width.max(1),
                        h: live_area.height.max(1),
                        scroll: history_scroll,
                        total_lines,
                    },
                    plain_rows: wrapped.plain_rows(),
                    message_ranges: Arc::clone(&wrapped.message_ranges),
                    history_offset_from_bottom: offset_bottom,
                });
                visible
            } else {
                let start = if live_len > live_h as usize {
                    total_lines.saturating_sub(live_h as usize)
                } else {
                    committed
                };
                wrapped.slice_visual_lines(start, live_h as usize, None)
            };
            frame.render_widget(Paragraph::new(live_visible), live_area);
        }
        idx += 1;
    }
    if gap_h > 0 {
        idx += 1;
    }
    let input_area = chunks[idx];
    idx += 1;
    let footer_area = if footer_h > 0 {
        let area = chunks[idx];
        idx += 1;
        Some(area)
    } else {
        None
    };
    let overlay_area = if overlay_h > 0 {
        Some(chunks[idx])
    } else {
        None
    };

    draw_input_block(
        frame,
        app,
        input_area,
        flags.show_bottom_form,
        &mut runtime.input_wrap_cache,
    );
    if let Some(footer_area) = footer_area {
        let footer = Paragraph::new(build_footer_line(app, footer_area.width as usize));
        frame.render_widget(footer, footer_area);
    }
    draw_aux_overlay(
        frame,
        app,
        input_area,
        overlay_area,
        &flags,
        &mut feedback,
        &mut runtime.input_wrap_cache,
    );

    let mut content_bottom = input_area.bottom();
    if let Some(footer) = footer_area {
        content_bottom = content_bottom.max(footer.bottom());
    }
    if let Some(overlay) = overlay_area {
        content_bottom = content_bottom.max(overlay.bottom());
    }
    feedback.inline_content_bottom = Some(content_bottom);

    if let Some(view) = &app.subagent_view {
        feedback.subagent_history_offset_from_bottom = draw_subagent_viewer(
            frame,
            frame.area(),
            view,
            app.subagent_history_offset_from_bottom,
            app.show_aux_details,
            app.pending_subagent_approval.as_ref(),
            app.subagent_approval_input.as_ref(),
            app.thinking_spinner_index,
            app.direction,
        );
    }

    clear_active_cli_ui_hooks();
    apply_no_color_if_enabled(frame.buffer_mut());
    feedback
}

fn draw_input_block(
    frame: &mut ratatui::Frame<'_>,
    app: &TuiViewModel<'_>,
    area: Rect,
    show_bottom_form: bool,
    wrap_cache: &mut InputWrapCache,
) {
    let inner_width = area.width.saturating_sub(2) as usize;
    let inner_height = area.height.saturating_sub(2);
    let (input_cursor_row, input_cursor_col) =
        input_cursor_position_cached(app, inner_width, wrap_cache);
    let scroll_y = input_vertical_scroll(input_cursor_row, inner_height);
    maybe_log_input_cursor_diagnostics(
        app,
        inner_width,
        input_cursor_row,
        input_cursor_col,
        wrap_cache,
    );
    let input_border_style = input_block_border_style(app.shell_mode_active, show_bottom_form);
    let input = Paragraph::new(build_input_lines_cached(
        app,
        inner_width,
        show_bottom_form,
        wrap_cache,
    ))
    .scroll((scroll_y, 0))
    .block(
        Block::default()
            .borders(Borders::ALL)
            .border_type(BorderType::Rounded)
            .border_style(input_border_style),
    );
    frame.render_widget(input, area);
}

fn set_main_input_cursor(
    frame: &mut ratatui::Frame<'_>,
    app: &TuiViewModel<'_>,
    input_area: Rect,
    wrap_cache: &mut InputWrapCache,
) {
    let inner_width = input_area.width.saturating_sub(2);
    let inner_height = input_area.height.saturating_sub(2);
    if inner_width == 0 || inner_height == 0 {
        return;
    }
    let (input_cursor_row, input_cursor_col) =
        input_cursor_position_cached(app, usize::from(inner_width), wrap_cache);
    let scroll_y = input_vertical_scroll(input_cursor_row, inner_height);
    let visible_row = input_cursor_row
        .saturating_sub(scroll_y)
        .min(inner_height.saturating_sub(1));
    let visible_col = input_cursor_col.min(inner_width.saturating_sub(1));
    let cursor_x = input_area.x + 1 + visible_col;
    let cursor_y = input_area.y + 1 + visible_row;
    frame.set_cursor_position((cursor_x, cursor_y));
}

fn draw_aux_overlay(
    frame: &mut ratatui::Frame<'_>,
    app: &TuiViewModel<'_>,
    input_area: Rect,
    overlay: Option<Rect>,
    flags: &SurfaceFlags,
    feedback: &mut UiRenderFeedback,
    wrap_cache: &mut InputWrapCache,
) {
    let dir = app.direction;
    if flags.show_bottom_form {
        if let (Some(form), Some(overlay)) = (&app.bottom_form, overlay) {
            let render = draw_bottom_form_with_dir(frame, overlay, form, dir);
            if let Some(scroll_offset) = render.scroll_offset {
                feedback.bottom_form_scroll_offset = Some(scroll_offset);
            }
            if let Some((cursor_x, cursor_y)) = render.cursor {
                frame.set_cursor_position((cursor_x, cursor_y));
            }
        }
        return;
    }
    if flags.show_marketplace {
        if let (Some(view), Some(overlay)) = (&app.marketplace_view, overlay) {
            draw_marketplace_view(frame, overlay, view, dir);
        }
        return;
    }
    if !flags.show_picker {
        set_main_input_cursor(frame, app, input_area, wrap_cache);
    }

    let Some(overlay) = overlay else {
        return;
    };
    let picker_width = inline_picker_area_for_dir(overlay, dir).width as usize;
    if flags.show_model_picker {
        let picker_lines = build_model_picker_lines(app, 5, picker_width);
        draw_inline_picker_with_dir(frame, overlay, picker_lines, dir);
    } else if flags.show_approval_picker {
        let picker_lines = build_approval_picker_lines(app, 5, picker_width);
        draw_inline_picker_with_dir(frame, overlay, picker_lines, dir);
    } else if flags.show_tui_picker {
        let picker_lines = build_tui_picker_lines(app, 5, picker_width);
        draw_inline_picker_with_dir(frame, overlay, picker_lines, dir);
    } else if flags.show_language_picker {
        let picker_lines = build_language_picker_lines(app, 5, picker_width);
        draw_inline_picker_with_dir(frame, overlay, picker_lines, dir);
    } else if flags.show_thread_picker {
        let picker_lines = build_thread_picker_lines(app, 5, picker_width);
        draw_inline_picker_with_dir(frame, overlay, picker_lines, dir);
    } else if flags.show_subagent_picker {
        let picker_lines = build_subagent_picker_lines(app, 5, picker_width);
        draw_inline_picker_with_dir(frame, overlay, picker_lines, dir);
    } else if flags.show_image_picker {
        let picker_lines = build_image_picker_lines(app, 5, picker_width);
        draw_inline_picker_with_dir(frame, overlay, picker_lines, dir);
    } else if flags.show_suggestions {
        let use_inline_suggestions = suggestions_use_inline_picker(app);
        let suggestion_content_width = if use_inline_suggestions {
            inline_picker_area_for_dir(overlay, dir).width as usize
        } else {
            overlay.width.saturating_sub(2) as usize
        };
        let suggestions = build_suggestion_lines(
            app,
            SLASH_SUGGESTION_VISIBLE_ITEMS,
            suggestion_content_width,
        );
        if use_inline_suggestions {
            draw_inline_picker_with_dir(frame, overlay, suggestions, dir);
        } else {
            let suggestion_frame_style = patch_style_border(
                conversation_body_text_style(),
                cli_ui_border_color(CliUiHookSlot::SlashSuggestions)
                    .or(cli_ui_accent_color(CliUiHookSlot::SlashSuggestions)),
            );
            let suggestion_title = input_suggestion_title(app);
            let suggestions_widget = Paragraph::new(suggestions)
                .block(
                    Block::default()
                        .borders(Borders::ALL)
                        .border_style(suggestion_frame_style)
                        .title(Line::from(Span::styled(
                            suggestion_title,
                            suggestion_frame_style,
                        )))
                        .title_alignment(crate::bidi::text_direction_to_alignment(dir)),
                )
                .wrap(Wrap { trim: true });
            frame.render_widget(suggestions_widget, overlay);
        }
    }
}

fn render_history_tool_images(
    frame: &mut ratatui::Frame<'_>,
    history_area: Rect,
    history_scroll: usize,
    history_view_height: usize,
    image_blocks: &[HistoryImageRenderBlock],
    runtime: &mut UiRuntimeState,
    direction: crate::locale::TextDirection,
) {
    for block in image_blocks {
        let visual_top = block.visual_top_line;
        let visual_bottom = visual_top.saturating_add(block.reserved_rows as usize);
        let view_bottom = history_scroll.saturating_add(history_view_height);
        if visual_top < history_scroll || visual_bottom > view_bottom {
            continue;
        }

        let local_top = visual_top.saturating_sub(history_scroll) as u16;
        let x_offset = block.x_offset.min(history_area.width);
        let render_width = history_area.width.saturating_sub(x_offset);
        if render_width == 0 {
            continue;
        }

        let render_x = if direction.is_rtl() {
            history_area.x
        } else {
            history_area.x.saturating_add(x_offset)
        };
        let render_area = Rect {
            x: render_x,
            y: history_area.y.saturating_add(local_top),
            width: render_width,
            height: block
                .reserved_rows
                .min(history_area.height.saturating_sub(local_top)),
        };
        runtime
            .image_render_mut()
            .render_path_in_area(frame, &block.path, render_area);
    }
}

#[cfg(test)]
mod tests;
