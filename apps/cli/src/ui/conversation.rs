use super::*;
use crate::subagent_display::{
    has_active_subagent_tool_in_messages,
    parse_pending_subagent_status_text as parse_subagent_status_text,
    strip_subagent_spinner_prefix,
};
use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::sync::Arc;

const TOOL_CARD_RAIL_SYMBOL: &str = "▌ ";
const INNER_TOOL_CARD_GUTTER: &str = "  │ ";
const TOOL_IMAGE_MAX_ROWS: u16 = 12;
const TOOL_IMAGE_MEDIUM_ROWS: u16 = 8;
const TOOL_IMAGE_MIN_ROWS: u16 = 6;

// Rasterized from packages/brand/assets/glyph-{black,white}.svg (142x157) into 2x4 Braille dots.
#[rustfmt::skip]
pub(in crate::ui) const EMPTY_STATE_GLYPH_LINES: &[&str] = &[
    "⣷⣦⣤⣀",
    "⢸⣿⣿⣿⣿⣶⣤⣄⡀",
    "⢸⣿⣿⡿⠛⠛⠛⠉⠉⠁",
    "⠈⣿⡿⠁",
    " ⡟",
];

pub(in crate::ui) fn empty_state_glyph_size() -> (u16, u16) {
    let glyph_w = EMPTY_STATE_GLYPH_LINES
        .iter()
        .map(|line| UnicodeWidthStr::width(*line))
        .max()
        .unwrap_or(0) as u16;
    let title_w = UnicodeWidthStr::width(crate::product::NAME)
        .saturating_add(1)
        .saturating_add(UnicodeWidthStr::width(env!("CARGO_PKG_VERSION"))) as u16;
    let width = glyph_w.max(title_w);
    // 5 glyph rows + 1 blank spacer row + 1 title row
    let height = EMPTY_STATE_GLYPH_LINES.len() as u16 + 2;
    (width, height)
}

pub(in crate::ui) fn should_render_empty_state(app: &TuiViewModel<'_>) -> bool {
    app.messages.is_empty()
        && !app.pending_response_active
        && app.pending_aux.is_none()
        && app.persisted_standalone_pending_aux.is_none()
}

pub(in crate::ui) fn render_empty_state_glyph(frame: &mut ratatui::Frame<'_>, area: Rect) {
    let (block_w, block_h) = empty_state_glyph_size();
    if area.width < block_w || area.height < block_h {
        return;
    }
    let glyph_w = EMPTY_STATE_GLYPH_LINES
        .iter()
        .map(|line| UnicodeWidthStr::width(*line))
        .max()
        .unwrap_or(0) as u16;
    let title = crate::product::NAME;
    let version = env!("CARGO_PKG_VERSION");
    let title_w = UnicodeWidthStr::width(title)
        .saturating_add(1)
        .saturating_add(UnicodeWidthStr::width(version)) as u16;
    let glyph_pad = " ".repeat((block_w.saturating_sub(glyph_w) / 2) as usize);
    let title_pad = " ".repeat((block_w.saturating_sub(title_w) / 2) as usize);

    let x = area.x + (area.width - block_w) / 2;
    let y = area.y + (area.height - block_h) / 2;
    let target = Rect::new(x, y, block_w, block_h);
    let fg_style = Style::default().fg(Color::Reset);
    let title_style = fg_style.add_modifier(Modifier::BOLD);
    let version_style = subtle_aux_text_style();

    let mut lines: Vec<Line<'static>> = EMPTY_STATE_GLYPH_LINES
        .iter()
        .map(|row| Line::from(Span::styled(format!("{glyph_pad}{row}"), fg_style)))
        .collect();
    lines.push(Line::default());
    let mut title_spans = Vec::with_capacity(3);
    if !title_pad.is_empty() {
        title_spans.push(Span::raw(title_pad));
    }
    title_spans.push(Span::styled(title, title_style));
    title_spans.push(Span::styled(format!(" {version}"), version_style));
    lines.push(Line::from(title_spans));
    frame.render_widget(Paragraph::new(lines), target);
}

#[cfg(test)]
pub(in crate::ui) struct HistoryRenderResult {
    pub(in crate::ui) lines: Vec<Line<'static>>,
}

#[derive(Clone, Debug)]
pub(in crate::ui) struct HistoryImageRenderBlock {
    pub(in crate::ui) path: String,
    pub(in crate::ui) visual_top_line: usize,
    pub(in crate::ui) reserved_rows: u16,
    pub(in crate::ui) x_offset: u16,
}

#[derive(Clone, Debug)]
struct PendingHistoryImageRenderBlock {
    path: String,
    line_offset_in_block: usize,
    reserved_rows: u16,
    x_offset: u16,
}

const CONVERSATION_BLOCK_CACHE_CAPACITY: usize = 512;
const CONVERSATION_BLOCK_CACHE_EVICT_TARGET: usize = 384;

#[derive(Clone, Debug)]
struct CachedWrappedBlock {
    logical_line_count: usize,
    wrapped_lines: Vec<Line<'static>>,
    plain_rows: Vec<String>,
    logical_line_offsets: Vec<usize>,
    pending_image_block: Option<PendingHistoryImageRenderBlock>,
    tool_call_id: Option<String>,
    parent_tool_call_id: Option<String>,
}

#[derive(Clone, Debug)]
struct WrappedHistorySegment {
    visual_start: usize,
    visual_len: usize,
    has_trailing_blank: bool,
    block: Arc<CachedWrappedBlock>,
}

/// Zero-copy shareable view over wrapped plain-text rows for mouse selection copy.
#[derive(Clone, Debug, Default)]
pub struct PlainHistoryRows {
    segments: Arc<Vec<WrappedHistorySegment>>,
    total_lines: usize,
}

impl PlainHistoryRows {
    pub fn len(&self) -> usize {
        self.total_lines
    }

    pub fn is_empty(&self) -> bool {
        self.total_lines == 0
    }

    pub fn get_row(&self, line_idx: usize) -> Option<&str> {
        if line_idx >= self.total_lines {
            return None;
        }
        let seg_idx = match self
            .segments
            .binary_search_by_key(&line_idx, |seg| seg.visual_start)
        {
            Ok(idx) => idx,
            Err(idx) => idx.checked_sub(1)?,
        };
        let seg = self.segments.get(seg_idx)?;
        let local = line_idx.checked_sub(seg.visual_start)?;
        if local < seg.block.plain_rows.len() {
            seg.block.plain_rows.get(local).map(String::as_str)
        } else if seg.has_trailing_blank && local == seg.block.plain_rows.len() {
            Some("")
        } else {
            None
        }
    }

    pub fn selection_plain_text(&self, sel: NormRange) -> String {
        if self.total_lines == 0 || sel.line_start >= self.total_lines {
            return String::new();
        }
        let end = sel.line_end.min(self.total_lines.saturating_sub(1));
        let mut chunks: Vec<String> = Vec::with_capacity(end.saturating_sub(sel.line_start) + 1);
        for line_idx in sel.line_start..=end {
            let Some(row) = self.get_row(line_idx) else {
                break;
            };
            let cs = if line_idx == sel.line_start {
                sel.col_start
            } else {
                0
            };
            let ce = if line_idx == sel.line_end {
                sel.col_end_excl
            } else {
                usize::MAX
            };
            chunks.push(crate::conversation_select::slice_row_by_display_cols(
                row, cs, ce,
            ));
        }
        chunks.join("\n")
    }
}

#[derive(Clone, Debug)]
pub(in crate::ui) struct CachedWrappedHistory {
    segments: Arc<Vec<WrappedHistorySegment>>,
    pub(in crate::ui) total_visual_lines: usize,
    pub(in crate::ui) message_ranges: Arc<Vec<ConversationMessageRenderRange>>,
    pub(in crate::ui) image_blocks: Arc<Vec<HistoryImageRenderBlock>>,
}

impl CachedWrappedHistory {
    pub(in crate::ui) fn plain_rows(&self) -> PlainHistoryRows {
        PlainHistoryRows {
            segments: Arc::clone(&self.segments),
            total_lines: self.total_visual_lines,
        }
    }

    /// Extracts only the visual lines in `[start..end)` (O(end - start + log N)).
    pub(in crate::ui) fn slice_visual_lines(
        &self,
        start: usize,
        count: usize,
        selection: Option<NormRange>,
    ) -> Vec<Line<'static>> {
        if count == 0 || start >= self.total_visual_lines {
            return Vec::new();
        }
        let end = start.saturating_add(count).min(self.total_visual_lines);
        let mut out = Vec::with_capacity(end - start);
        let first_seg = match self
            .segments
            .binary_search_by_key(&start, |seg| seg.visual_start)
        {
            Ok(idx) => idx,
            Err(idx) => idx.saturating_sub(1),
        };

        for seg in &self.segments[first_seg..] {
            if seg.visual_start >= end {
                break;
            }
            let seg_end = seg.visual_start.saturating_add(seg.visual_len);
            if seg_end <= start {
                continue;
            }
            let local_start = start.saturating_sub(seg.visual_start);
            let local_end = end.min(seg_end).saturating_sub(seg.visual_start);
            let content_len = seg.block.wrapped_lines.len();
            let content_end = local_end.min(content_len);
            if local_start < content_end {
                out.extend(
                    seg.block.wrapped_lines[local_start..content_end]
                        .iter()
                        .cloned(),
                );
            }
            if seg.has_trailing_blank && local_end > content_len && local_start <= content_len {
                out.push(Line::from(""));
            }
        }

        if let Some(sel) = selection {
            let shifted = NormRange {
                line_start: sel.line_start.saturating_sub(start),
                col_start: if sel.line_start >= start {
                    sel.col_start
                } else {
                    0
                },
                line_end: sel.line_end.saturating_sub(start),
                col_end_excl: sel.col_end_excl,
            };
            if sel.line_end >= start && sel.line_start < end {
                crate::conversation_select::apply_selection_to_wrapped_lines(&mut out, shifted);
            }
        }
        out
    }
}

#[derive(Default)]
pub(in crate::ui) struct ConversationRenderCache {
    blocks: HashMap<u64, (u64, Arc<CachedWrappedBlock>)>,
    clock: u64,
    active_pending_block: Option<(u64, Arc<CachedWrappedBlock>)>,
    last_assembly_key: Option<u64>,
    last_assembled: Option<CachedWrappedHistory>,
    #[cfg(test)]
    pub(in crate::ui) settled_block_builds: usize,
}

impl ConversationRenderCache {
    fn next_tick(&mut self) -> u64 {
        self.clock = self.clock.wrapping_add(1);
        self.clock
    }

    fn get_settled(&mut self, key: u64) -> Option<Arc<CachedWrappedBlock>> {
        let tick = self.next_tick();
        if let Some((last_used, block)) = self.blocks.get_mut(&key) {
            *last_used = tick;
            return Some(Arc::clone(block));
        }
        None
    }

    fn insert_settled(&mut self, key: u64, block: Arc<CachedWrappedBlock>) {
        if self.blocks.len() >= CONVERSATION_BLOCK_CACHE_CAPACITY {
            let mut timestamps: Vec<u64> = self.blocks.values().map(|(ts, _)| *ts).collect();
            let remove_count = self
                .blocks
                .len()
                .saturating_sub(CONVERSATION_BLOCK_CACHE_EVICT_TARGET);
            if remove_count > 0 && remove_count < timestamps.len() {
                let (_, threshold, _) = timestamps.select_nth_unstable(remove_count);
                let cutoff = *threshold;
                self.blocks.retain(|_, (ts, _)| *ts > cutoff);
            }
        }
        let tick = self.next_tick();
        self.blocks.insert(key, (tick, block));
    }
}

struct PendingAssembledBlock {
    message_id: Option<usize>,
    block: Arc<CachedWrappedBlock>,
}

fn group_pending_assembled_blocks(
    blocks: Vec<PendingAssembledBlock>,
) -> Vec<PendingAssembledBlock> {
    let mut grouped: Vec<PendingAssembledBlock> = Vec::with_capacity(blocks.len());
    for entry in blocks {
        let insert_at = entry
            .block
            .parent_tool_call_id
            .as_deref()
            .and_then(|parent| {
                let parent_idx = grouped
                    .iter()
                    .rposition(|item| item.block.tool_call_id.as_deref() == Some(parent))?;
                let mut idx = parent_idx + 1;
                while idx < grouped.len()
                    && grouped[idx].block.parent_tool_call_id.as_deref() == Some(parent)
                {
                    idx += 1;
                }
                Some(idx)
            });
        match insert_at {
            Some(idx) => grouped.insert(idx, entry),
            None => grouped.push(entry),
        }
    }
    grouped
}

fn shares_assembled_execute_group(
    prev: &PendingAssembledBlock,
    next: &PendingAssembledBlock,
) -> bool {
    let Some(next_parent) = next.block.parent_tool_call_id.as_deref() else {
        return false;
    };
    prev.block.tool_call_id.as_deref() == Some(next_parent)
        || prev.block.parent_tool_call_id.as_deref() == Some(next_parent)
}

fn hash_cli_ui_hooks(hooks: &[crate::view::CliUiHookView]) -> u64 {
    let mut h = DefaultHasher::new();
    hooks.len().hash(&mut h);
    for hook in hooks {
        hook.slot.hash(&mut h);
        std::mem::discriminant(&hook.variant).hash(&mut h);
        if let Some(v) = hook.variant {
            (v as u8).hash(&mut h);
        }
        hook.tokens.foreground.map(|v| v as u8).hash(&mut h);
        hook.tokens.border.map(|v| v as u8).hash(&mut h);
        hook.tokens.accent.map(|v| v as u8).hash(&mut h);
        hook.prefix.hash(&mut h);
        hook.suffix.hash(&mut h);
    }
    h.finish()
}

fn hash_pending_aux(aux: &PendingAssistantAux, h: &mut DefaultHasher) {
    (aux.kind as u8).hash(h);
    aux.status_text.hash(h);
    aux.detail_text.hash(h);
}

#[allow(clippy::too_many_arguments)]
fn compute_message_block_key(
    app: &TuiViewModel<'_>,
    msg: &ThreadMessage,
    global_idx: usize,
    wrap_width: u16,
    max_width: usize,
    hooks_hash: u64,
    locale_str: &str,
    is_pending_assistant: bool,
) -> u64 {
    let mut h = DefaultHasher::new();
    wrap_width.hash(&mut h);
    max_width.hash(&mut h);
    app.inline_mode.hash(&mut h);
    app.show_aux_details.hash(&mut h);
    hooks_hash.hash(&mut h);
    locale_str.hash(&mut h);

    let message_id = global_idx + 1;
    let selected_rewind =
        msg.role == MessageRole::User && app.is_rewind_selected_message(message_id);
    let selected_fork = msg.role == MessageRole::Agent && app.is_fork_selected_message(message_id);
    let deemphasized = should_picker_deemphasize_message(app, message_id);
    selected_rewind.hash(&mut h);
    selected_fork.hash(&mut h);
    deemphasized.hash(&mut h);

    (msg.role as u8).hash(&mut h);
    msg.content.hash(&mut h);

    if let Some(tool) = &msg.tool_block {
        true.hash(&mut h);
        tool.tool_call_id.hash(&mut h);
        tool.parent_tool_call_id.hash(&mut h);
        tool.tool_name.hash(&mut h);
        tool.provider_tool_label.hash(&mut h);
        (tool.phase as u8).hash(&mut h);
        tool.headline.hash(&mut h);
        tool.detail_lines.hash(&mut h);
        tool.image_paths.hash(&mut h);
        tool.video_paths.hash(&mut h);
        tool.args_excerpt.hash(&mut h);
        tool.output_excerpt.hash(&mut h);
        tool.suppress_expand.hash(&mut h);
    } else {
        false.hash(&mut h);
    }

    if msg.role == MessageRole::Agent {
        if let Some(aux) = app.assistant_aux_for_message(global_idx) {
            true.hash(&mut h);
            aux.thinking.hash(&mut h);
            aux.compaction.hash(&mut h);
            aux.finish_task_notice.hash(&mut h);
        } else {
            false.hash(&mut h);
        }
    }

    is_pending_assistant.hash(&mut h);
    if is_pending_assistant {
        if let Some(pending_aux) = app.pending_aux_state() {
            true.hash(&mut h);
            hash_pending_aux(pending_aux, &mut h);
            app.thinking_spinner_index.hash(&mut h);
        } else {
            false.hash(&mut h);
        }
    }

    h.finish()
}

pub(in crate::ui) fn build_wrapped_history_cached(
    app: &TuiViewModel<'_>,
    wrap_width: u16,
    cache: &mut ConversationRenderCache,
) -> CachedWrappedHistory {
    let wrap_width = wrap_width.max(1);
    let max_width = wrap_width.saturating_sub(1) as usize;
    let hooks_hash = hash_cli_ui_hooks(&app.cli_ui_hooks);
    let locale_guard = rust_i18n::locale();
    let locale_str = &*locale_guard;

    let (visible_messages, skipped, start_index) = visible_messages(app);
    let effective_standalone_pending_aux = effective_standalone_pending_aux(app);
    let render_standalone_pending_aux =
        should_render_standalone_pending_aux(app, start_index, visible_messages.len());
    let standalone_insert_before = standalone_pending_aux_insert_before_message_index(
        app,
        start_index,
        visible_messages.len(),
    );

    let mut assembly_hasher = DefaultHasher::new();
    wrap_width.hash(&mut assembly_hasher);
    app.inline_mode.hash(&mut assembly_hasher);
    app.show_aux_details.hash(&mut assembly_hasher);
    hooks_hash.hash(&mut assembly_hasher);
    locale_str.hash(&mut assembly_hasher);
    skipped.hash(&mut assembly_hasher);
    start_index.hash(&mut assembly_hasher);
    standalone_insert_before.hash(&mut assembly_hasher);

    let standalone_animate = render_standalone_pending_aux
        && effective_standalone_pending_aux.is_some_and(|pending_aux| {
            app.pending_aux
                .as_ref()
                .is_some_and(|live| std::ptr::eq(live, pending_aux))
        });
    if render_standalone_pending_aux && let Some(pending_aux) = effective_standalone_pending_aux {
        true.hash(&mut assembly_hasher);
        hash_pending_aux(pending_aux, &mut assembly_hasher);
        standalone_animate.hash(&mut assembly_hasher);
        if standalone_animate {
            app.thinking_spinner_index.hash(&mut assembly_hasher);
        }
    } else {
        false.hash(&mut assembly_hasher);
    }

    let mut entry_keys: Vec<(usize, usize, u64, bool)> = Vec::with_capacity(visible_messages.len());
    for (idx, msg) in visible_messages.iter().enumerate() {
        let global_idx = start_index + idx;
        if should_hide_pending_assistant_placeholder(
            app,
            msg,
            idx,
            global_idx,
            visible_messages.len(),
        ) {
            continue;
        }
        let is_pending_assistant =
            msg.role == MessageRole::Agent && app.is_pending_assistant_message(global_idx);
        let key = compute_message_block_key(
            app,
            msg,
            global_idx,
            wrap_width,
            max_width,
            hooks_hash,
            locale_str,
            is_pending_assistant,
        );
        global_idx.hash(&mut assembly_hasher);
        key.hash(&mut assembly_hasher);
        entry_keys.push((idx, global_idx, key, is_pending_assistant));
    }

    let assembly_key = assembly_hasher.finish();
    if cache.last_assembly_key == Some(assembly_key)
        && let Some(assembled) = cache.last_assembled.as_ref()
    {
        return assembled.clone();
    }

    let standalone_block: Option<Arc<CachedWrappedBlock>> = if render_standalone_pending_aux {
        effective_standalone_pending_aux.map(|pending_aux| {
            let rendered = render_standalone_pending_aux_lines(
                pending_aux,
                app.show_aux_details,
                app.thinking_spinner_index,
                standalone_animate,
            );
            let (wrapped_lines, plain_rows, logical_line_offsets) =
                crate::conversation_select::flatten_wrapped_history_with_offsets(
                    &rendered, wrap_width,
                );
            Arc::new(CachedWrappedBlock {
                logical_line_count: rendered.len(),
                wrapped_lines,
                plain_rows,
                logical_line_offsets,
                pending_image_block: None,
                tool_call_id: None,
                parent_tool_call_id: None,
            })
        })
    } else {
        None
    };

    let mut pending_blocks: Vec<PendingAssembledBlock> = Vec::with_capacity(entry_keys.len() + 2);
    let mut inserted_standalone_block = false;

    for (idx, global_idx, key, is_pending_assistant) in entry_keys {
        let msg = &visible_messages[idx];
        if !inserted_standalone_block
            && standalone_insert_before == Some(global_idx)
            && let Some(block) = standalone_block.as_ref()
        {
            pending_blocks.push(PendingAssembledBlock {
                message_id: None,
                block: Arc::clone(block),
            });
            inserted_standalone_block = true;
        }

        let cached_block = if is_pending_assistant {
            if let Some((cached_key, block)) = cache.active_pending_block.as_ref()
                && *cached_key == key
            {
                Some(Arc::clone(block))
            } else {
                None
            }
        } else {
            cache.get_settled(key)
        };

        let block = if let Some(hit) = cached_block {
            hit
        } else {
            let mut rendered = render_message_lines(app, msg, global_idx);
            let pending_image_block = if app.inline_mode {
                None
            } else {
                msg.tool_block.as_ref().and_then(|tool| {
                    let nested = tool.parent_tool_call_id.is_some();
                    let mut image_block = pending_image_block_for_tool(tool, max_width)?;
                    image_block.line_offset_in_block = rendered.len();
                    rendered.extend(render_tool_image_placeholder_lines(
                        image_block.reserved_rows,
                        nested,
                    ));
                    Some(image_block)
                })
            };
            let (wrapped_lines, plain_rows, logical_line_offsets) =
                crate::conversation_select::flatten_wrapped_history_with_offsets(
                    &rendered, wrap_width,
                );
            let built = Arc::new(CachedWrappedBlock {
                logical_line_count: rendered.len(),
                wrapped_lines,
                plain_rows,
                logical_line_offsets,
                pending_image_block,
                tool_call_id: msg
                    .tool_block
                    .as_ref()
                    .and_then(|tool| tool.tool_call_id.clone()),
                parent_tool_call_id: msg
                    .tool_block
                    .as_ref()
                    .and_then(|tool| tool.parent_tool_call_id.clone()),
            });
            if is_pending_assistant {
                cache.active_pending_block = Some((key, Arc::clone(&built)));
            } else {
                #[cfg(test)]
                {
                    cache.settled_block_builds += 1;
                }
                cache.insert_settled(key, Arc::clone(&built));
            }
            built
        };

        if block.logical_line_count > 0 {
            pending_blocks.push(PendingAssembledBlock {
                message_id: Some(global_idx + 1),
                block,
            });
        }
    }

    if !inserted_standalone_block && let Some(block) = standalone_block {
        pending_blocks.push(PendingAssembledBlock {
            message_id: None,
            block,
        });
    }

    let grouped = group_pending_assembled_blocks(pending_blocks);
    let mut segments: Vec<WrappedHistorySegment> = Vec::with_capacity(grouped.len() + 1);
    let mut message_ranges = Vec::with_capacity(grouped.len());
    let mut image_blocks = Vec::new();
    let mut visual_cursor = 0usize;
    let mut logical_cursor = 0usize;

    if skipped > 0 {
        let skipped_line = Line::from(vec![
            Span::styled("… ", Style::default().fg(Color::DarkGray)),
            Span::styled(
                t!("ui.history.skipped_messages", count = skipped).into_owned(),
                Style::default()
                    .fg(Color::DarkGray)
                    .add_modifier(Modifier::ITALIC),
            ),
        ]);
        let (wrapped_lines, plain_rows, logical_line_offsets) =
            crate::conversation_select::flatten_wrapped_history_with_offsets(
                &[skipped_line],
                wrap_width,
            );
        let visual_len = wrapped_lines.len();
        segments.push(WrappedHistorySegment {
            visual_start: visual_cursor,
            visual_len,
            has_trailing_blank: false,
            block: Arc::new(CachedWrappedBlock {
                logical_line_count: 1,
                wrapped_lines,
                plain_rows,
                logical_line_offsets,
                pending_image_block: None,
                tool_call_id: None,
                parent_tool_call_id: None,
            }),
        });
        visual_cursor += visual_len;
        logical_cursor += 1;
    }

    let rendered_count = grouped.len();
    for idx in 0..rendered_count {
        let same_group_with_next = idx + 1 < rendered_count
            && shares_assembled_execute_group(&grouped[idx], &grouped[idx + 1]);
        let has_trailing_blank = idx + 1 < rendered_count && !same_group_with_next;
        let entry = &grouped[idx];
        let start_logical = logical_cursor;
        let start_visual = visual_cursor;

        if let Some(image_block) = entry.block.pending_image_block.as_ref() {
            let local_visual = entry
                .block
                .logical_line_offsets
                .get(image_block.line_offset_in_block)
                .copied()
                .unwrap_or(entry.block.wrapped_lines.len());
            image_blocks.push(HistoryImageRenderBlock {
                path: image_block.path.clone(),
                visual_top_line: start_visual + local_visual,
                reserved_rows: image_block.reserved_rows,
                x_offset: image_block.x_offset,
            });
        }

        let block_visual_len = entry.block.wrapped_lines.len();
        let seg_visual_len = block_visual_len + usize::from(has_trailing_blank);
        segments.push(WrappedHistorySegment {
            visual_start: start_visual,
            visual_len: seg_visual_len,
            has_trailing_blank,
            block: Arc::clone(&entry.block),
        });
        visual_cursor += seg_visual_len;
        logical_cursor += entry.block.logical_line_count;

        let end_logical = logical_cursor.saturating_sub(1);
        if let Some(message_id) = entry.message_id
            && start_logical <= end_logical
        {
            message_ranges.push(ConversationMessageRenderRange {
                message_id,
                start_line: start_logical,
                end_line: end_logical,
            });
        }
        if has_trailing_blank {
            logical_cursor += 1;
        }
    }

    let assembled = CachedWrappedHistory {
        segments: Arc::new(segments),
        total_visual_lines: visual_cursor,
        message_ranges: Arc::new(message_ranges),
        image_blocks: Arc::new(image_blocks),
    };
    cache.last_assembly_key = Some(assembly_key);
    cache.last_assembled = Some(assembled.clone());
    assembled
}

#[cfg(test)]
struct RenderedHistoryBlock {
    lines: Vec<Line<'static>>,
    tool_call_id: Option<String>,
    parent_tool_call_id: Option<String>,
}

/// Inner tool cards arrive in event order, so a backgrounded execute's inner calls can land after
/// later messages; move each one directly after its parent execute and earlier siblings.
#[cfg(test)]
fn group_inner_blocks_under_parent(blocks: Vec<RenderedHistoryBlock>) -> Vec<RenderedHistoryBlock> {
    let mut grouped: Vec<RenderedHistoryBlock> = Vec::with_capacity(blocks.len());
    for block in blocks {
        let insert_at = block.parent_tool_call_id.as_deref().and_then(|parent| {
            let parent_idx = grouped
                .iter()
                .rposition(|entry| entry.tool_call_id.as_deref() == Some(parent))?;
            let mut idx = parent_idx + 1;
            while idx < grouped.len() && grouped[idx].parent_tool_call_id.as_deref() == Some(parent)
            {
                idx += 1;
            }
            Some(idx)
        });
        match insert_at {
            Some(idx) => grouped.insert(idx, block),
            None => grouped.push(block),
        }
    }
    grouped
}

#[cfg(test)]
fn shares_execute_group(prev: &RenderedHistoryBlock, next: &RenderedHistoryBlock) -> bool {
    let Some(next_parent) = next.parent_tool_call_id.as_deref() else {
        return false;
    };
    prev.tool_call_id.as_deref() == Some(next_parent)
        || prev.parent_tool_call_id.as_deref() == Some(next_parent)
}

pub(in crate::ui) fn conversation_norm_for_paint(
    app: &TuiViewModel<'_>,
    total_lines: usize,
) -> Option<NormRange> {
    let (Some(a), Some(b)) = (app.conversation_sel_anchor, app.conversation_sel_head) else {
        return None;
    };
    let max_line = total_lines.saturating_sub(1);
    let a = CellPointer {
        line: a.0.min(max_line),
        col: a.1,
    };
    let b = CellPointer {
        line: b.0.min(max_line),
        col: b.1,
    };
    Some(normalize_selection(a, b))
}

#[cfg(test)]
pub(in crate::ui) fn build_history_lines(
    app: &TuiViewModel<'_>,
    max_width: usize,
) -> Vec<Line<'static>> {
    build_history_render_result(app, max_width).lines
}

#[cfg(test)]
pub(in crate::ui) fn build_history_render_result(
    app: &TuiViewModel<'_>,
    max_width: usize,
) -> HistoryRenderResult {
    let (visible_messages, skipped, start_index) = visible_messages(app);
    let effective_standalone_pending_aux = effective_standalone_pending_aux(app);
    let render_standalone_pending_aux =
        should_render_standalone_pending_aux(app, start_index, visible_messages.len());
    let standalone_insert_before = standalone_pending_aux_insert_before_message_index(
        app,
        start_index,
        visible_messages.len(),
    );
    let standalone_block = if render_standalone_pending_aux {
        effective_standalone_pending_aux.map(|pending_aux| {
            let animate = app
                .pending_aux
                .as_ref()
                .is_some_and(|live| std::ptr::eq(live, pending_aux));
            render_standalone_pending_aux_lines(
                pending_aux,
                app.show_aux_details,
                app.thinking_spinner_index,
                animate,
            )
        })
    } else {
        None
    };
    let mut rendered_blocks: Vec<RenderedHistoryBlock> = Vec::new();
    let mut inserted_standalone_block = false;

    let mut lines = Vec::new();

    if skipped > 0 {
        lines.push(Line::from(vec![
            Span::styled("… ", Style::default().fg(Color::DarkGray)),
            Span::styled(
                t!("ui.history.skipped_messages", count = skipped).into_owned(),
                Style::default()
                    .fg(Color::DarkGray)
                    .add_modifier(Modifier::ITALIC),
            ),
        ]));
    }

    for (idx, msg) in visible_messages.iter().enumerate() {
        let global_idx = start_index + idx;
        if should_hide_pending_assistant_placeholder(
            app,
            msg,
            idx,
            global_idx,
            visible_messages.len(),
        ) {
            continue;
        }
        if !inserted_standalone_block
            && standalone_insert_before == Some(global_idx)
            && standalone_block.is_some()
        {
            rendered_blocks.push(RenderedHistoryBlock {
                lines: standalone_block.clone().unwrap_or_default(),
                tool_call_id: None,
                parent_tool_call_id: None,
            });
            inserted_standalone_block = true;
        }
        let mut rendered = render_message_lines(app, msg, global_idx);
        if !app.inline_mode
            && let Some(tool) = msg.tool_block.as_ref()
            && let Some(image_block) = pending_image_block_for_tool(tool, max_width)
        {
            let nested = tool.parent_tool_call_id.is_some();
            rendered.extend(render_tool_image_placeholder_lines(
                image_block.reserved_rows,
                nested,
            ));
        }
        if !rendered.is_empty() {
            rendered_blocks.push(RenderedHistoryBlock {
                lines: rendered,
                tool_call_id: msg
                    .tool_block
                    .as_ref()
                    .and_then(|tool| tool.tool_call_id.clone()),
                parent_tool_call_id: msg
                    .tool_block
                    .as_ref()
                    .and_then(|tool| tool.parent_tool_call_id.clone()),
            });
        }
    }

    if !inserted_standalone_block && let Some(standalone_block) = standalone_block {
        rendered_blocks.push(RenderedHistoryBlock {
            lines: standalone_block,
            tool_call_id: None,
            parent_tool_call_id: None,
        });
    }
    let mut rendered_blocks = group_inner_blocks_under_parent(rendered_blocks);

    let rendered_count = rendered_blocks.len();
    for idx in 0..rendered_count {
        let same_group_with_next = idx + 1 < rendered_count
            && shares_execute_group(&rendered_blocks[idx], &rendered_blocks[idx + 1]);
        lines.extend(std::mem::take(&mut rendered_blocks[idx].lines));
        if idx + 1 < rendered_count && !same_group_with_next {
            lines.push(Line::from(""));
        }
    }

    HistoryRenderResult { lines }
}

fn pending_image_block_for_tool(
    tool: &ToolUiBlock,
    max_width: usize,
) -> Option<PendingHistoryImageRenderBlock> {
    if tool.phase != ToolUiPhase::Succeeded {
        return None;
    }

    let path = tool
        .image_paths
        .iter()
        .find(|path| !path.trim().is_empty())?
        .clone();
    let nested = tool.parent_tool_call_id.is_some();
    let reserved_rows = tool_image_reserved_rows(max_width, nested)?;

    Some(PendingHistoryImageRenderBlock {
        path,
        line_offset_in_block: 0,
        reserved_rows,
        x_offset: tool_image_x_offset(nested),
    })
}

fn tool_image_reserved_rows(max_width: usize, nested: bool) -> Option<u16> {
    let available_width = max_width.saturating_sub(tool_image_x_offset(nested) as usize);
    if available_width < 16 {
        None
    } else if available_width < 24 {
        Some(TOOL_IMAGE_MIN_ROWS)
    } else if available_width < 40 {
        Some(TOOL_IMAGE_MEDIUM_ROWS)
    } else {
        Some(TOOL_IMAGE_MAX_ROWS)
    }
}

fn tool_image_x_offset(nested: bool) -> u16 {
    let base = UnicodeWidthStr::width(
        format!("{}{}", message_gutter_padding(), TOOL_CARD_RAIL_SYMBOL).as_str(),
    );
    let extra = if nested {
        UnicodeWidthStr::width(INNER_TOOL_CARD_GUTTER)
    } else {
        0
    };
    (base + extra) as u16
}

fn render_tool_image_placeholder_lines(rows: u16, nested: bool) -> Vec<Line<'static>> {
    let rail = patch_style_foreground(
        Style::default().fg(Color::Rgb(96, 110, 130)),
        cli_ui_border_color(CliUiHookSlot::MessageTool)
            .or(cli_ui_accent_color(CliUiHookSlot::MessageTool)),
    );
    let indent = message_gutter_padding();

    (0..rows)
        .map(|_| {
            let mut spans = Vec::with_capacity(4);
            if nested {
                spans.push(Span::raw("  "));
                spans.push(Span::styled("│ ", rail));
            }
            spans.push(Span::raw(indent));
            spans.push(Span::styled(TOOL_CARD_RAIL_SYMBOL, rail));
            Line::from(spans)
        })
        .collect()
}

pub(in crate::ui) fn should_prefer_persisted_subagent_status(app: &TuiViewModel<'_>) -> bool {
    let persisted_has_named_subagent_status = app
        .persisted_standalone_pending_aux
        .as_ref()
        .and_then(|aux| parse_pending_subagent_status_text(&aux.status_text))
        .is_some();
    let live_has_named_subagent_status = app
        .pending_aux_state()
        .and_then(|aux| parse_pending_subagent_status_text(&aux.status_text))
        .is_some();

    persisted_has_named_subagent_status && !live_has_named_subagent_status
}

pub(in crate::ui) fn effective_standalone_pending_aux<'a>(
    app: &'a TuiViewModel<'_>,
) -> Option<&'a PendingAssistantAux> {
    if should_prefer_persisted_subagent_status(app) {
        return app.persisted_standalone_pending_aux.as_deref();
    }

    app.pending_aux_state()
        .or(app.persisted_standalone_pending_aux.as_deref())
}

pub(in crate::ui) fn standalone_pending_aux_insert_before_message_index(
    app: &TuiViewModel<'_>,
    start_index: usize,
    visible_message_count: usize,
) -> Option<usize> {
    if !should_prefer_persisted_subagent_status(app) {
        return None;
    }

    if let Some(index) = app
        .persisted_standalone_pending_aux_anchor
        .or(app.pending_assistant_msg_index)
    {
        if index < start_index || index >= start_index.saturating_add(visible_message_count) {
            return None;
        }

        return Some(index);
    }

    if visible_message_count == 0 {
        return None;
    }

    Some(start_index + visible_message_count - 1)
}

pub(in crate::ui) fn should_render_standalone_pending_aux(
    app: &TuiViewModel<'_>,
    start_index: usize,
    visible_message_count: usize,
) -> bool {
    if effective_standalone_pending_aux(app).is_none() {
        return false;
    }

    if has_active_subagent_tool_in_messages(&app.messages) {
        return false;
    }

    if should_prefer_persisted_subagent_status(app) {
        return match app.persisted_standalone_pending_aux_anchor {
            Some(index) => {
                index >= start_index && index < start_index.saturating_add(visible_message_count)
            }
            None => true,
        };
    }

    if app.pending_aux_state().is_none() {
        return true;
    }

    match app.pending_assistant_msg_index {
        Some(index) => {
            index < start_index || index >= start_index.saturating_add(visible_message_count)
        }
        None => true,
    }
}

pub(in crate::ui) fn should_hide_pending_assistant_placeholder(
    app: &TuiViewModel<'_>,
    msg: &ThreadMessage,
    idx: usize,
    global_idx: usize,
    total: usize,
) -> bool {
    let has_finish_notice = app
        .assistant_aux_for_message(global_idx)
        .and_then(|aux| aux.finish_task_notice.as_deref())
        .is_some_and(|value| !value.trim().is_empty());
    app.pending_response_active
        && idx + 1 == total
        && msg.role == MessageRole::Agent
        && msg.tool_block.is_none()
        && msg.content.trim().is_empty()
        && app.pending_aux_state().is_none()
        && !has_finish_notice
}

pub(in crate::ui) fn user_message_prefix_text() -> &'static str {
    "❯\u{00a0}"
}

pub(in crate::ui) fn message_gutter_padding() -> &'static str {
    "  "
}

pub(in crate::ui) fn assistant_message_prefix_style() -> Style {
    patch_style_foreground(
        Style::default()
            .fg(Color::Cyan)
            .add_modifier(Modifier::BOLD),
        cli_ui_accent_color(CliUiHookSlot::MessageAssistant),
    )
}

const THINKING_SPINNER_FRAMES: [&str; 4] = ["|", "/", "-", "\\"];

pub(in crate::ui) fn thinking_spinner_frame(index: u8) -> &'static str {
    THINKING_SPINNER_FRAMES[index as usize % 4]
}

pub(in crate::ui) fn pending_aux_status_label(
    pending_aux: &PendingAssistantAux,
    spinner_index: u8,
    animate: bool,
) -> String {
    let stripped = strip_subagent_spinner_prefix(&pending_aux.status_text);
    let body = if stripped.is_empty() || stripped == "Thinking…" || stripped == "Compacting…" {
        match pending_aux.kind {
            AssistantAuxKind::Compacting => "Compacting…".to_string(),
            AssistantAuxKind::Thinking => "Thinking…".to_string(),
        }
    } else {
        stripped
    };
    if animate {
        format!("{} {body}", thinking_spinner_frame(spinner_index))
    } else {
        body
    }
}

pub(in crate::ui) fn pending_aux_status_style(kind: AssistantAuxKind) -> Style {
    let base = match kind {
        AssistantAuxKind::Thinking => Style::default()
            .fg(Color::Yellow)
            .add_modifier(Modifier::ITALIC),
        AssistantAuxKind::Compacting => {
            assistant_message_prefix_style().add_modifier(Modifier::ITALIC)
        }
    };

    patch_style_foreground(
        base,
        cli_ui_foreground_color(CliUiHookSlot::AssistantThinking),
    )
}

pub(in crate::ui) fn assistant_aux_title(kind: AssistantAuxKind) -> String {
    match kind {
        AssistantAuxKind::Thinking => t!("ui.aux.thinking").into_owned(),
        AssistantAuxKind::Compacting => t!("ui.aux.compacting").into_owned(),
    }
}

pub(in crate::ui) fn assistant_aux_title_style(kind: AssistantAuxKind) -> Style {
    let base = match kind {
        AssistantAuxKind::Thinking => Style::default().fg(Color::DarkGray),
        AssistantAuxKind::Compacting => subtle_aux_text_style(),
    };

    patch_style_foreground(
        base,
        cli_ui_foreground_color(CliUiHookSlot::AssistantThinking),
    )
}

pub(in crate::ui) fn assistant_aux_body_style(kind: AssistantAuxKind) -> Style {
    let base = match kind {
        AssistantAuxKind::Thinking => Style::default().fg(Color::DarkGray),
        AssistantAuxKind::Compacting => subtle_aux_text_style(),
    };

    patch_style_foreground(
        base,
        cli_ui_foreground_color(CliUiHookSlot::AssistantThinking),
    )
}

pub(in crate::ui) fn render_aux_text_lines(
    push_message_line: &mut impl FnMut(Vec<Span<'static>>),
    kind: AssistantAuxKind,
    text: &str,
) {
    for segment in text.lines() {
        push_message_line(vec![Span::styled(
            segment.to_string(),
            assistant_aux_body_style(kind),
        )]);
    }
}

pub(in crate::ui) fn render_pending_aux_lines(
    push_message_line: &mut impl FnMut(Vec<Span<'static>>),
    pending_aux: &PendingAssistantAux,
    detail_text: Option<&str>,
    spinner_index: u8,
    animate: bool,
) {
    push_message_line(vec![Span::styled(
        pending_aux_status_label(pending_aux, spinner_index, animate),
        pending_aux_status_style(pending_aux.kind),
    )]);

    if let Some(detail_text) = detail_text {
        render_aux_text_lines(push_message_line, pending_aux.kind, detail_text);
    }
}

pub(in crate::ui) fn render_standalone_pending_aux_lines(
    pending_aux: &PendingAssistantAux,
    show_aux_details: bool,
    spinner_index: u8,
    animate: bool,
) -> Vec<Line<'static>> {
    let synthetic_subagent_status_text =
        parse_pending_subagent_status_text(&pending_aux.status_text);
    let detail_text = if synthetic_subagent_status_text.is_none() && show_aux_details {
        pending_aux.detail_text.as_deref()
    } else {
        None
    };
    let mut out = Vec::new();
    let mut push_message_line = |content_spans: Vec<Span<'static>>| {
        out.push(Line::from(content_spans));
    };

    if let Some(status_text) = synthetic_subagent_status_text {
        let mut iter = markdown_lines(&status_text).into_iter();
        if let Some(first) = iter.next() {
            push_message_line(first);
        }
        for line in iter {
            push_message_line(line);
        }
    } else {
        render_pending_aux_lines(
            &mut push_message_line,
            pending_aux,
            detail_text,
            spinner_index,
            animate,
        );
    }

    out
}

pub(in crate::ui) fn render_message_lines(
    app: &TuiViewModel<'_>,
    msg: &ThreadMessage,
    message_index: usize,
) -> Vec<Line<'static>> {
    let message_id = message_index + 1;
    let selected_rewind_user_message =
        msg.role == MessageRole::User && app.is_rewind_selected_message(message_id);
    let selected_fork_assistant_message =
        msg.role == MessageRole::Agent && app.is_fork_selected_message(message_id);
    let picker_deemphasized_message = should_picker_deemphasize_message(app, message_id);
    let message_slot = match msg.role {
        MessageRole::User => CliUiHookSlot::MessageUser,
        MessageRole::Agent => CliUiHookSlot::MessageAssistant,
    };
    let prefix_style = match msg.role {
        MessageRole::User if selected_rewind_user_message => Style::default().fg(Color::White),
        MessageRole::User => patch_style_foreground(
            conversation_body_text_style(),
            cli_ui_accent_color(CliUiHookSlot::MessageUser),
        ),
        MessageRole::Agent if selected_fork_assistant_message => Style::default().fg(Color::White),
        MessageRole::Agent => assistant_message_prefix_style(),
    };

    if let Some(ref tool) = msg.tool_block {
        return maybe_picker_deemphasize_lines(
            render_tool_card_lines(prefix_style, tool, app.show_aux_details),
            picker_deemphasized_message,
        );
    }

    let is_pending_assistant =
        msg.role == MessageRole::Agent && app.is_pending_assistant_message(message_index);

    let (message_body, embedded_thinking) = match msg.role {
        MessageRole::Agent => split_embedded_thinking_content(&msg.content),
        MessageRole::User => (msg.content.clone(), None),
    };

    let mut pending_aux = if is_pending_assistant {
        app.pending_aux_state()
    } else {
        None
    };
    let raw_pending_aux_status_text = pending_aux.map(|aux| aux.status_text.as_str());
    let synthetic_subagent_status_text = if message_body.trim().is_empty() {
        raw_pending_aux_status_text.and_then(parse_pending_subagent_status_text)
    } else {
        None
    };
    if synthetic_subagent_status_text.is_some() {
        pending_aux = None;
    }

    let effective_message_body = if !message_body.trim().is_empty() {
        message_body.clone()
    } else {
        synthetic_subagent_status_text.clone().unwrap_or_default()
    };
    let has_message_body = !effective_message_body.trim().is_empty();
    let content_lines = if has_message_body {
        match msg.role {
            MessageRole::User if selected_rewind_user_message => patch_lines_foreground(
                plain_text_lines(&effective_message_body),
                Some(Color::White),
            ),
            MessageRole::User => patch_lines_foreground(
                plain_text_lines(&effective_message_body),
                cli_ui_foreground_color(CliUiHookSlot::MessageUser),
            ),
            MessageRole::Agent if selected_fork_assistant_message => markdown_lines_with_style(
                &effective_message_body,
                markdown_message_body_style(CliUiHookSlot::MessageAssistant, Some(Color::White)),
            ),
            MessageRole::Agent => markdown_lines_with_style(
                &effective_message_body,
                markdown_message_body_style(CliUiHookSlot::MessageAssistant, None),
            ),
        }
    } else {
        Vec::new()
    };

    let mut out = Vec::new();
    let stored_aux = if synthetic_subagent_status_text.is_none()
        && msg.role == MessageRole::Agent
        && app.show_aux_details
    {
        app.assistant_aux_for_message(message_index)
    } else {
        None
    };
    let stored_compaction_text = stored_aux
        .and_then(|aux| aux.compaction.as_deref())
        .filter(|value| !value.trim().is_empty())
        .filter(|_| !matches!(pending_aux, Some(aux) if aux.kind == AssistantAuxKind::Compacting));
    let embedded_thinking_text = if msg.role == MessageRole::Agent && app.show_aux_details {
        embedded_thinking
            .as_deref()
            .filter(|value| !value.trim().is_empty())
    } else {
        None
    };
    let stored_thinking_text = if pending_aux.is_none() {
        stored_aux
            .and_then(|aux| aux.thinking.as_deref())
            .filter(|value| !value.trim().is_empty())
            .or(embedded_thinking_text)
    } else {
        None
    };
    let pending_aux_detail_text =
        if synthetic_subagent_status_text.is_none() && app.show_aux_details {
            pending_aux.and_then(|aux| aux.detail_text.as_deref())
        } else {
            None
        };
    let slot_prefix = cli_ui_prefix(message_slot);
    let slot_suffix = cli_ui_suffix(message_slot);

    let mut has_rendered_visible_line = false;
    let mut push_message_line = |content_spans: Vec<Span<'static>>| {
        let mut spans = if msg.role == MessageRole::User {
            if has_rendered_visible_line {
                vec![Span::raw(message_gutter_padding())]
            } else {
                has_rendered_visible_line = true;
                vec![Span::styled(user_message_prefix_text(), prefix_style)]
            }
        } else {
            has_rendered_visible_line = true;
            Vec::new()
        };
        if let Some(prefix) = slot_prefix.as_ref() {
            spans.push(Span::styled(prefix.clone(), prefix_style));
            spans.push(Span::raw(" "));
        }
        spans.extend(content_spans);
        if let Some(suffix) = slot_suffix.as_ref() {
            spans.push(Span::raw(" "));
            spans.push(Span::styled(suffix.clone(), prefix_style));
        }
        out.push(Line::from(spans));
    };

    if let Some(compaction_text) = stored_compaction_text {
        push_message_line(vec![Span::styled(
            assistant_aux_title(AssistantAuxKind::Compacting),
            assistant_aux_title_style(AssistantAuxKind::Compacting),
        )]);
        render_aux_text_lines(
            &mut push_message_line,
            AssistantAuxKind::Compacting,
            compaction_text,
        );
    }

    if let Some(thinking_text) = stored_thinking_text {
        if stored_compaction_text.is_some() {
            push_message_line(vec![Span::styled(
                assistant_aux_title(AssistantAuxKind::Thinking),
                assistant_aux_title_style(AssistantAuxKind::Thinking),
            )]);
        }
        render_aux_text_lines(
            &mut push_message_line,
            AssistantAuxKind::Thinking,
            thinking_text,
        );
    }

    if let Some(pending_aux) = pending_aux {
        render_pending_aux_lines(
            &mut push_message_line,
            pending_aux,
            pending_aux_detail_text,
            app.thinking_spinner_index,
            true,
        );
    }

    let finish_task_notice =
        if synthetic_subagent_status_text.is_none() && msg.role == MessageRole::Agent {
            app.assistant_aux_for_message(message_index)
                .and_then(|aux| aux.finish_task_notice.as_deref())
                .map(str::trim)
                .filter(|value| !value.is_empty())
        } else {
            None
        };

    let mut iter = content_lines.into_iter();
    if let Some(first) = iter.next() {
        push_message_line(first);
    } else if msg.role == MessageRole::User {
        push_message_line(vec![Span::styled(
            t!("tui.user.empty_message").into_owned(),
            Style::default().fg(Color::DarkGray),
        )]);
    }

    for line in iter {
        push_message_line(line);
    }

    if let Some(notice) = finish_task_notice {
        for segment in notice.lines() {
            push_message_line(vec![Span::styled(
                segment.to_string(),
                subtle_aux_text_style(),
            )]);
        }
    }

    maybe_picker_deemphasize_lines(out, picker_deemphasized_message)
}

pub(in crate::ui) fn should_picker_deemphasize_message(
    app: &TuiViewModel<'_>,
    message_id: usize,
) -> bool {
    if app.rewind_picker.is_some() {
        return !app.is_rewind_selected_message(message_id)
            && !app.is_rewind_selectable_message(message_id);
    }
    if app.fork_picker.is_some() {
        return !app.is_fork_selected_message(message_id)
            && !app.is_fork_selectable_message(message_id);
    }
    false
}

pub(in crate::ui) fn maybe_picker_deemphasize_lines(
    lines: Vec<Line<'static>>,
    enabled: bool,
) -> Vec<Line<'static>> {
    if !enabled {
        return lines;
    }

    patch_lines_style(lines, |style| style.add_modifier(Modifier::DIM))
}

pub(in crate::ui) fn parse_pending_subagent_status_text(text: &str) -> Option<String> {
    parse_subagent_status_text(text)
}

pub(in crate::ui) fn split_embedded_thinking_content(text: &str) -> (String, Option<String>) {
    let trimmed = text.trim_start();
    let Some(after_open) = trimmed.strip_prefix("<think>") else {
        return (text.to_string(), None);
    };

    let (thinking_raw, body_raw) = if let Some(close_idx) = after_open.find("</think>") {
        let body_start = close_idx + "</think>".len();
        (&after_open[..close_idx], &after_open[body_start..])
    } else {
        (after_open, "")
    };

    let thinking = thinking_raw.trim();
    let body = body_raw.trim_start_matches(['\r', '\n']);

    (
        body.to_string(),
        if thinking.is_empty() {
            None
        } else {
            Some(thinking.to_string())
        },
    )
}

pub(in crate::ui) fn tool_phase_label(phase: ToolUiPhase) -> (String, Color) {
    match phase {
        ToolUiPhase::Preview => (t!("ui.tool.phase.preview").into_owned(), Color::DarkGray),
        ToolUiPhase::PendingApproval => (
            t!("ui.tool.phase.pending_approval").into_owned(),
            Color::Yellow,
        ),
        ToolUiPhase::Running => (t!("ui.tool.phase.running").into_owned(), Color::Yellow),
        ToolUiPhase::Succeeded => (t!("ui.tool.phase.succeeded").into_owned(), Color::Green),
        ToolUiPhase::Failed => (t!("ui.tool.phase.failed").into_owned(), Color::Red),
    }
}

pub(in crate::ui) fn render_tool_card_lines(
    prefix_style: Style,
    tool: &ToolUiBlock,
    show_aux_details: bool,
) -> Vec<Line<'static>> {
    let (phase_label, phase_color) = tool_phase_label(tool.phase);
    let rail = patch_style_foreground(
        Style::default().fg(Color::Rgb(96, 110, 130)),
        cli_ui_border_color(CliUiHookSlot::MessageTool)
            .or(cli_ui_accent_color(CliUiHookSlot::MessageTool)),
    );
    let rail_sym = "▌ ";
    let indent = message_gutter_padding();
    let expand_details = !tool.suppress_expand.unwrap_or(false)
        && (show_aux_details
            || matches!(
                tool.phase,
                ToolUiPhase::Preview | ToolUiPhase::PendingApproval | ToolUiPhase::Failed
            ));

    let mut out = Vec::new();

    let shell_pending_reason = if tool.tool_name == "shell"
        && tool.phase == ToolUiPhase::PendingApproval
        && !tool.headline.trim().is_empty()
        && tool.headline != t!("tui.tool.approval.headline").as_ref()
    {
        Some(tool.headline.clone())
    } else {
        None
    };

    let display_name = tool
        .provider_tool_label
        .as_deref()
        .map(str::trim)
        .filter(|label| !label.is_empty())
        .unwrap_or(&tool.tool_name);

    let mut title_spans = vec![
        Span::styled(
            "[tool] ",
            patch_style_foreground(
                Style::default()
                    .fg(Color::Magenta)
                    .add_modifier(Modifier::BOLD),
                cli_ui_accent_color(CliUiHookSlot::MessageTool),
            ),
        ),
        Span::styled(
            display_name.to_string(),
            patch_style_foreground(
                Style::default()
                    .fg(Color::Rgb(170, 170, 170))
                    .add_modifier(Modifier::BOLD),
                cli_ui_foreground_color(CliUiHookSlot::MessageTool),
            ),
        ),
        Span::raw(" · "),
        Span::styled(
            phase_label.to_string(),
            patch_style_foreground(
                Style::default()
                    .fg(phase_color)
                    .add_modifier(Modifier::BOLD),
                cli_ui_accent_color(CliUiHookSlot::MessageTool),
            ),
        ),
    ];
    if let Some(prefix) = cli_ui_prefix(CliUiHookSlot::MessageTool) {
        title_spans.push(Span::raw(" "));
        title_spans.push(Span::styled(prefix, prefix_style));
    }
    if let Some(suffix) = cli_ui_suffix(CliUiHookSlot::MessageTool) {
        title_spans.push(Span::raw(" "));
        title_spans.push(Span::styled(suffix, prefix_style));
    }
    if let Some(reason) = shell_pending_reason.as_ref() {
        title_spans.push(Span::raw(" "));
        title_spans.push(Span::styled(
            reason.clone(),
            patch_style_foreground(
                Style::default()
                    .fg(Color::Rgb(170, 170, 170))
                    .add_modifier(Modifier::BOLD),
                cli_ui_foreground_color(CliUiHookSlot::MessageTool),
            ),
        ));
    } else if let Some(ref id) = tool
        .tool_call_id
        .as_ref()
        .filter(|id| !manual_shell::is_local_tool_call_id(id))
    {
        let short = if id.chars().count() > 14 {
            let mut t = id.chars().take(14).collect::<String>();
            t.push('…');
            t
        } else {
            id.to_string()
        };
        title_spans.push(Span::raw(" "));
        title_spans.push(Span::styled(
            format!("({})", short),
            Style::default().fg(Color::DarkGray),
        ));
    }
    out.push(Line::from(title_spans));

    if shell_pending_reason.is_none() {
        out.push(Line::from(vec![
            Span::raw(indent),
            Span::styled(rail_sym, rail),
            Span::styled(
                tool.headline.clone(),
                patch_style_foreground(
                    Style::default()
                        .fg(Color::Rgb(170, 170, 170))
                        .add_modifier(Modifier::BOLD),
                    cli_ui_foreground_color(CliUiHookSlot::MessageTool),
                ),
            ),
        ]));
    }

    for line in &tool.detail_lines {
        if line.is_empty() {
            continue;
        }
        out.push(Line::from(vec![
            Span::raw(indent),
            Span::styled(rail_sym, rail),
            Span::styled(
                line.clone(),
                patch_style_foreground(
                    Style::default().fg(Color::Rgb(190, 195, 205)),
                    cli_ui_foreground_color(CliUiHookSlot::MessageTool),
                ),
            ),
        ]));
    }

    for path in tool
        .image_paths
        .iter()
        .chain(tool.video_paths.iter())
        .filter(|value| !value.trim().is_empty())
    {
        let prefixed = t!("tui.tool.detail.path", path = path).into_owned();
        if tool.detail_lines.iter().any(|line| line.trim() == prefixed) {
            continue;
        }
        out.push(Line::from(vec![
            Span::raw(indent),
            Span::styled(rail_sym, rail),
            Span::styled(
                prefixed,
                patch_style_foreground(
                    Style::default().fg(Color::Rgb(190, 195, 205)),
                    cli_ui_foreground_color(CliUiHookSlot::MessageTool),
                ),
            ),
        ]));
    }

    if expand_details
        && let Some(ref args) = tool.args_excerpt
        && !args.trim().is_empty()
    {
        out.push(Line::from(vec![
            Span::raw(indent),
            Span::styled(rail_sym, rail),
            Span::styled(
                t!("ui.tool.args_json").into_owned(),
                Style::default().fg(Color::DarkGray),
            ),
        ]));
        for seg in args.lines() {
            out.push(Line::from(vec![
                Span::raw(indent),
                Span::raw("  "),
                Span::styled(rail_sym, rail),
                Span::styled(seg.to_string(), Style::default().fg(Color::Cyan)),
            ]));
        }
    }

    if expand_details
        && let Some(ref output) = tool.output_excerpt
        && !output.trim().is_empty()
    {
        out.push(Line::from(vec![
            Span::raw(indent),
            Span::styled(rail_sym, rail),
            Span::styled(
                t!("ui.tool.output").into_owned(),
                Style::default().fg(Color::DarkGray),
            ),
        ]));
        let lines: Vec<&str> = output.lines().take(48).collect();
        for seg in lines.iter() {
            out.push(Line::from(vec![
                Span::raw(indent),
                Span::raw("  "),
                Span::styled(rail_sym, rail),
                Span::styled((*seg).to_string(), conversation_body_text_style()),
            ]));
        }
        let total_ln = output.lines().count();
        if total_ln > 48 {
            out.push(Line::from(vec![
                Span::raw(indent),
                Span::raw("  "),
                Span::styled(
                    t!(
                        "ui.tool.more_lines_hidden",
                        count = total_ln.saturating_sub(48)
                    )
                    .into_owned(),
                    Style::default()
                        .fg(Color::DarkGray)
                        .add_modifier(Modifier::ITALIC),
                ),
            ]));
        }
    }

    if tool.parent_tool_call_id.is_some() {
        for line in &mut out {
            let mut nested_spans = Vec::with_capacity(line.spans.len() + 2);
            nested_spans.push(Span::raw("  "));
            nested_spans.push(Span::styled("│ ", rail));
            nested_spans.append(&mut line.spans);
            line.spans = nested_spans;
        }
    }

    out
}

pub(in crate::ui) fn plain_text_lines(text: &str) -> Vec<Vec<Span<'static>>> {
    let mut lines = Vec::new();
    for part in text.split('\n') {
        lines.push(vec![Span::styled(
            part.to_string(),
            conversation_body_text_style(),
        )]);
    }
    if lines.is_empty() {
        vec![vec![]]
    } else {
        lines
    }
}

pub(in crate::ui) fn visible_messages<'a>(
    app: &'a TuiViewModel<'_>,
) -> (&'a [ThreadMessage], usize, usize) {
    (
        app.messages.as_ref(),
        app.history_truncated_before,
        app.history_truncated_before,
    )
}
