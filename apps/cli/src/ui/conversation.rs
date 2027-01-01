use super::*;
use crate::{
    bidi,
    conversation_select::{
        LogicalHistoryLine, LogicalLineMeta, WrappedRowMeta, apply_selection_to_wrapped_lines,
        flatten_wrapped_history_with_meta, slice_history_row_by_meta,
    },
    locale::TextDirection,
    subagent_display::{
        has_active_subagent_tool_in_messages,
        parse_pending_subagent_status_text as parse_subagent_status_text,
        strip_subagent_spinner_prefix,
    },
    view::AssistantAuxData,
};
use ratatui::layout::Alignment;
use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::sync::Arc;
use unicode_segmentation::UnicodeSegmentation;

const TOOL_CARD_RAIL_SYMBOL: &str = "▌ ";
const TOOL_CARD_RAIL_SYMBOL_RTL: &str = " ▐";
const INNER_TOOL_CARD_GUTTER: &str = "  │ ";
const TOOL_IMAGE_MAX_ROWS: u16 = 12;
const TOOL_IMAGE_MEDIUM_ROWS: u16 = 8;
const TOOL_IMAGE_MIN_ROWS: u16 = 6;

// The outline mark at 18 × 20 dots, grouped into 2 × 4 Braille cells.
#[rustfmt::skip]
pub(in crate::ui) const EMPTY_STATE_GLYPH_LINES: &[&str] = &[
    "⡟⠲⢤⣀",
    "⢳  ⠈⠙⠲⢤⣀",
    "⢸  ⡠⠴⠒⠒⠚⠋",
    "⠸⡄⡼⠁",
    " ⡿⠁",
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
    row_metas: Vec<WrappedRowMeta>,
    logical_line_offsets: Vec<usize>,
    pending_image_blocks: Vec<PendingHistoryImageRenderBlock>,
    tool_call_id: Option<String>,
    parent_tool_call_id: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum WrappedSegmentOrigin {
    SkippedBanner,
    Message(usize),
    StandalonePendingAux,
}

#[derive(Clone, Debug)]
struct WrappedHistorySegment {
    visual_start: usize,
    visual_len: usize,
    has_trailing_blank: bool,
    origin: WrappedSegmentOrigin,
    block: Arc<CachedWrappedBlock>,
}

/// Zero-copy shareable view over wrapped plain-text rows for mouse selection copy.
#[derive(Clone, Debug, Default)]
pub struct PlainHistoryRows {
    segments: Arc<Vec<WrappedHistorySegment>>,
    total_lines: usize,
    wrap_width: u16,
}

impl PlainHistoryRows {
    pub fn len(&self) -> usize {
        self.total_lines
    }

    pub fn is_empty(&self) -> bool {
        self.total_lines == 0
    }

    fn get_row_with_meta(&self, line_idx: usize) -> Option<(&str, WrappedRowMeta)> {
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
            let meta = seg.block.row_metas.get(local).copied().unwrap_or_default();
            seg.block
                .plain_rows
                .get(local)
                .map(|row| (row.as_str(), meta))
        } else if seg.has_trailing_blank && local == seg.block.plain_rows.len() {
            Some(("", WrappedRowMeta::default()))
        } else {
            None
        }
    }

    pub fn get_row(&self, line_idx: usize) -> Option<&str> {
        self.get_row_with_meta(line_idx).map(|(row, _)| row)
    }

    pub fn selection_plain_text(&self, sel: NormRange) -> String {
        if self.total_lines == 0 || sel.line_start >= self.total_lines {
            return String::new();
        }
        let end = sel.line_end.min(self.total_lines.saturating_sub(1));
        let mut chunks: Vec<String> = Vec::with_capacity(end.saturating_sub(sel.line_start) + 1);
        for line_idx in sel.line_start..=end {
            let Some((row, meta)) = self.get_row_with_meta(line_idx) else {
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
            chunks.push(slice_history_row_by_meta(
                row,
                meta,
                self.wrap_width,
                cs,
                ce,
            ));
        }
        chunks.join("\n")
    }
}

#[derive(Clone, Debug)]
pub(in crate::ui) struct CachedWrappedHistory {
    segments: Arc<Vec<WrappedHistorySegment>>,
    pub(in crate::ui) total_visual_lines: usize,
    pub(in crate::ui) wrap_width: u16,
    pub(in crate::ui) message_ranges: Arc<Vec<ConversationMessageRenderRange>>,
    pub(in crate::ui) image_blocks: Arc<Vec<HistoryImageRenderBlock>>,
}

impl CachedWrappedHistory {
    pub(in crate::ui) fn plain_rows(&self) -> PlainHistoryRows {
        PlainHistoryRows {
            segments: Arc::clone(&self.segments),
            total_lines: self.total_visual_lines,
            wrap_width: self.wrap_width,
        }
    }

    pub(in crate::ui) fn has_trailing_standalone_aux(&self) -> bool {
        matches!(
            self.segments.last().map(|seg| seg.origin),
            Some(WrappedSegmentOrigin::StandalonePendingAux)
        )
    }

    pub(in crate::ui) fn visual_line_end_for_committed(
        &self,
        committed_messages: usize,
        committed_trailing_standalone_aux: bool,
    ) -> usize {
        if committed_messages == 0 && !committed_trailing_standalone_aux {
            return 0;
        }
        let mut seen_uncommitted_message = false;
        let mut last_committed: Option<usize> = None;
        for (idx, seg) in self.segments.iter().enumerate() {
            let committed =
                match seg.origin {
                    WrappedSegmentOrigin::SkippedBanner => committed_messages > 0,
                    WrappedSegmentOrigin::Message(message_id) => {
                        if message_id <= committed_messages {
                            true
                        } else {
                            seen_uncommitted_message = true;
                            false
                        }
                    }
                    WrappedSegmentOrigin::StandalonePendingAux => !seen_uncommitted_message
                        && (committed_trailing_standalone_aux
                            || self.segments[idx + 1..].iter().any(|next| {
                                matches!(
                                    next.origin,
                                    WrappedSegmentOrigin::Message(id) if id <= committed_messages
                                )
                            })),
                };
            if committed {
                last_committed = Some(idx);
            }
        }
        let Some(last_idx) = last_committed else {
            return 0;
        };
        if last_idx + 1 == self.segments.len() {
            self.total_visual_lines
        } else {
            let seg = &self.segments[last_idx];
            seg.visual_start + seg.block.wrapped_lines.len()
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
        let mut out_metas = Vec::with_capacity(end - start);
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
                out_metas.extend(
                    seg.block.row_metas[local_start..content_end]
                        .iter()
                        .copied(),
                );
            }
            if seg.has_trailing_blank && local_end > content_len && local_start <= content_len {
                out.push(Line::from(""));
                out_metas.push(WrappedRowMeta::default());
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
                apply_selection_to_wrapped_lines(&mut out, &out_metas, shifted, self.wrap_width);
            }
        }
        out
    }
}

struct WrappedBlockPart {
    logical_line_count: usize,
    wrapped_lines: Vec<Line<'static>>,
    plain_rows: Vec<String>,
    row_metas: Vec<WrappedRowMeta>,
    logical_line_offsets: Vec<usize>,
}

impl WrappedBlockPart {
    fn from_logical(lines: &[LogicalHistoryLine], wrap_width: u16) -> Self {
        if lines.is_empty() {
            return Self {
                logical_line_count: 0,
                wrapped_lines: Vec::new(),
                plain_rows: Vec::new(),
                row_metas: Vec::new(),
                logical_line_offsets: Vec::new(),
            };
        }
        let (wrapped_lines, plain_rows, row_metas, logical_line_offsets) =
            flatten_wrapped_history_with_meta(lines, wrap_width);
        Self {
            logical_line_count: lines.len(),
            wrapped_lines,
            plain_rows,
            row_metas,
            logical_line_offsets,
        }
    }
}

fn combine_pending_block_parts(
    before: &WrappedBlockPart,
    spinner: &WrappedBlockPart,
    after: &WrappedBlockPart,
) -> CachedWrappedBlock {
    let total_logical =
        before.logical_line_count + spinner.logical_line_count + after.logical_line_count;
    let total_visual =
        before.wrapped_lines.len() + spinner.wrapped_lines.len() + after.wrapped_lines.len();
    let mut wrapped_lines = Vec::with_capacity(total_visual);
    let mut plain_rows = Vec::with_capacity(total_visual);
    let mut row_metas = Vec::with_capacity(total_visual);
    let mut logical_line_offsets = Vec::with_capacity(total_logical);

    wrapped_lines.extend(before.wrapped_lines.iter().cloned());
    plain_rows.extend(before.plain_rows.iter().cloned());
    row_metas.extend(before.row_metas.iter().copied());
    logical_line_offsets.extend(before.logical_line_offsets.iter().copied());

    let spinner_base = before.wrapped_lines.len();
    wrapped_lines.extend(spinner.wrapped_lines.iter().cloned());
    plain_rows.extend(spinner.plain_rows.iter().cloned());
    row_metas.extend(spinner.row_metas.iter().copied());
    logical_line_offsets.extend(
        spinner
            .logical_line_offsets
            .iter()
            .map(|&off| off + spinner_base),
    );

    let after_base = spinner_base + spinner.wrapped_lines.len();
    wrapped_lines.extend(after.wrapped_lines.iter().cloned());
    plain_rows.extend(after.plain_rows.iter().cloned());
    row_metas.extend(after.row_metas.iter().copied());
    logical_line_offsets.extend(
        after
            .logical_line_offsets
            .iter()
            .map(|&off| off + after_base),
    );

    CachedWrappedBlock {
        logical_line_count: total_logical,
        wrapped_lines,
        plain_rows,
        row_metas,
        logical_line_offsets,
        pending_image_blocks: Vec::new(),
        tool_call_id: None,
        parent_tool_call_id: None,
    }
}

struct ActivePendingCache {
    base_key: u64,
    has_animated_spinner: bool,
    before_spinner: WrappedBlockPart,
    after_spinner: WrappedBlockPart,
    last_spinner_index: Option<u8>,
    last_block: Option<Arc<CachedWrappedBlock>>,
}

#[derive(Default)]
pub(in crate::ui) struct ConversationRenderCache {
    blocks: HashMap<u64, (u64, Arc<CachedWrappedBlock>)>,
    clock: u64,
    active_pending: Option<ActivePendingCache>,
    last_standalone: Option<(u64, Arc<CachedWrappedBlock>)>,
    last_assembly_key: Option<u64>,
    last_assembled: Option<CachedWrappedHistory>,
    #[cfg(test)]
    pub(in crate::ui) settled_block_builds: usize,
    #[cfg(test)]
    pub(in crate::ui) pending_body_builds: usize,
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
    let n = blocks.len();
    if n <= 1
        || !blocks
            .iter()
            .any(|entry| entry.block.parent_tool_call_id.is_some())
    {
        return blocks;
    }

    let mut latest_by_tool_id: HashMap<&str, usize> = HashMap::new();
    let mut first_child: Vec<Option<usize>> = vec![None; n];
    let mut last_child: Vec<Option<usize>> = vec![None; n];
    let mut next_sibling: Vec<Option<usize>> = vec![None; n];
    let mut attached: Vec<bool> = vec![false; n];

    for (i, entry) in blocks.iter().enumerate() {
        if let Some(parent_id) = entry.block.parent_tool_call_id.as_deref()
            && let Some(&parent_idx) = latest_by_tool_id.get(parent_id)
        {
            if let Some(prev_last) = last_child[parent_idx] {
                next_sibling[prev_last] = Some(i);
            } else {
                first_child[parent_idx] = Some(i);
            }
            last_child[parent_idx] = Some(i);
            attached[i] = true;
        }
        if let Some(tool_id) = entry.block.tool_call_id.as_deref() {
            latest_by_tool_id.insert(tool_id, i);
        }
    }
    drop(latest_by_tool_id);

    let mut slots: Vec<Option<PendingAssembledBlock>> = blocks.into_iter().map(Some).collect();
    let mut grouped: Vec<PendingAssembledBlock> = Vec::with_capacity(n);
    let mut stack: Vec<Option<usize>> = Vec::new();

    for i in 0..n {
        if attached[i] {
            continue;
        }
        if let Some(entry) = slots[i].take() {
            grouped.push(entry);
        }
        if let Some(child) = first_child[i] {
            stack.push(Some(child));
            while let Some(top) = stack.last_mut() {
                if let Some(curr) = *top {
                    *top = next_sibling[curr];
                    if let Some(entry) = slots[curr].take() {
                        grouped.push(entry);
                    }
                    if let Some(grandchild) = first_child[curr] {
                        stack.push(Some(grandchild));
                    }
                } else {
                    stack.pop();
                }
            }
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
fn compute_frame_env_hash(
    wrap_width: u16,
    max_width: usize,
    inline_mode: bool,
    show_aux_details: bool,
    hooks_hash: u64,
    locale_str: &str,
    direction: TextDirection,
    bidi_mode: bidi::BidiDisplayMode,
    workspace_root: Option<&std::path::Path>,
) -> u64 {
    let mut h = DefaultHasher::new();
    wrap_width.hash(&mut h);
    max_width.hash(&mut h);
    inline_mode.hash(&mut h);
    show_aux_details.hash(&mut h);
    hooks_hash.hash(&mut h);
    locale_str.hash(&mut h);
    direction.hash(&mut h);
    bidi_mode.hash(&mut h);
    workspace_root.hash(&mut h);
    h.finish()
}

// History pickers expose the entire conversation. Index the targets once per frame
// so planning and rendering each row need no further scans of the target list.
fn picker_deemphasis(app: &TuiViewModel<'_>, start_index: usize, len: usize) -> Vec<bool> {
    let (selected, targets) = if let Some(picker) = &app.rewind_picker {
        (
            picker.selected_message_id,
            picker.selectable_message_ids.as_ref(),
        )
    } else if let Some(picker) = &app.fork_picker {
        (
            picker.selected_message_id,
            picker.selectable_message_ids.as_ref(),
        )
    } else {
        return Vec::new();
    };
    let mut dimmed = vec![true; len];
    for &id in targets.iter().chain(std::iter::once(&selected)) {
        if let Some(offset) = id.checked_sub(start_index + 1)
            && let Some(dim) = dimmed.get_mut(offset)
        {
            *dim = false;
        }
    }
    dimmed
}

#[inline]
fn compute_picker_flags(
    app: &TuiViewModel<'_>,
    msg: &ThreadMessage,
    global_idx: usize,
    deemphasized: bool,
) -> u8 {
    if app.rewind_picker.is_none() && app.fork_picker.is_none() {
        return 0;
    }
    let message_id = global_idx + 1;
    let selected_rewind =
        msg.role == MessageRole::User && app.is_rewind_selected_message(message_id);
    let selected_fork = msg.role == MessageRole::Agent && app.is_fork_selected_message(message_id);
    u8::from(selected_rewind) | (u8::from(selected_fork) << 1) | (u8::from(deemphasized) << 2)
}

#[allow(clippy::too_many_arguments)]
fn compute_message_block_base_key(
    env_hash: u64,
    picker_flags: u8,
    msg: &ThreadMessage,
    aux: Option<&AssistantAuxData>,
    is_pending_assistant: bool,
    pending_aux: Option<&PendingAssistantAux>,
) -> u64 {
    let mut h = DefaultHasher::new();
    env_hash.hash(&mut h);
    picker_flags.hash(&mut h);

    (msg.role as u8).hash(&mut h);
    msg.content.hash(&mut h);
    msg.sender.hash(&mut h);

    if let Some(tool) = &msg.tool_block {
        true.hash(&mut h);
        tool.tool_call_id.hash(&mut h);
        tool.parent_tool_call_id.hash(&mut h);
        tool.tool_name.hash(&mut h);
        tool.tool_card_headlines.hash(&mut h);
        tool.artifact.hash(&mut h);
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
        if let Some(aux) = aux {
            true.hash(&mut h);
            aux.thinking.hash(&mut h);
            aux.compaction.hash(&mut h);
        } else {
            false.hash(&mut h);
        }
    }

    is_pending_assistant.hash(&mut h);
    if is_pending_assistant {
        if let Some(pending_aux) = pending_aux {
            true.hash(&mut h);
            hash_pending_aux(pending_aux, &mut h);
        } else {
            false.hash(&mut h);
        }
    }

    h.finish()
}

fn combine_key_with_spinner(base_key: u64, spinner_index: u8) -> u64 {
    let mut h = DefaultHasher::new();
    base_key.hash(&mut h);
    spinner_index.hash(&mut h);
    h.finish()
}

struct PlannedEntry {
    idx: usize,
    global_idx: usize,
    base_key: u64,
    key: u64,
    is_pending_assistant: bool,
    dimmed: bool,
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
    let bidi_mode = bidi::bidi_display_mode();
    let env_hash = compute_frame_env_hash(
        wrap_width,
        max_width,
        app.inline_mode,
        app.show_aux_details,
        hooks_hash,
        locale_str,
        app.direction,
        bidi_mode,
        app.workspace_root,
    );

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
    env_hash.hash(&mut assembly_hasher);
    skipped.hash(&mut assembly_hasher);
    start_index.hash(&mut assembly_hasher);
    standalone_insert_before.hash(&mut assembly_hasher);

    let standalone_animate = render_standalone_pending_aux
        && effective_standalone_pending_aux.is_some_and(|pending_aux| {
            app.pending_aux
                .as_ref()
                .is_some_and(|live| std::ptr::eq(live, pending_aux))
        });
    let standalone_key = if render_standalone_pending_aux
        && let Some(pending_aux) = effective_standalone_pending_aux
    {
        let mut sh = DefaultHasher::new();
        env_hash.hash(&mut sh);
        hash_pending_aux(pending_aux, &mut sh);
        standalone_animate.hash(&mut sh);
        if standalone_animate {
            app.thinking_spinner_index.hash(&mut sh);
        }
        let sk = sh.finish();
        true.hash(&mut assembly_hasher);
        sk.hash(&mut assembly_hasher);
        Some(sk)
    } else {
        false.hash(&mut assembly_hasher);
        None
    };

    let mut planned: Vec<PlannedEntry> = Vec::with_capacity(visible_messages.len());
    let picker_dims = picker_deemphasis(app, start_index, visible_messages.len());

    for (idx, msg) in visible_messages.iter().enumerate() {
        let global_idx = start_index + idx;
        if msg.is_internal()
            || should_hide_pending_assistant_placeholder(app, msg, idx, visible_messages.len())
        {
            continue;
        }
        let is_pending_assistant =
            msg.role == MessageRole::Agent && app.is_pending_assistant_message(global_idx);
        let dimmed = picker_dims.get(idx).copied().unwrap_or(false);
        let picker_flags = compute_picker_flags(app, msg, global_idx, dimmed);
        let aux = if msg.role == MessageRole::Agent && app.show_aux_details {
            app.assistant_aux_for_message(global_idx)
        } else {
            None
        };

        if !is_pending_assistant {
            let key = compute_message_block_base_key(env_hash, picker_flags, msg, aux, false, None);
            global_idx.hash(&mut assembly_hasher);
            key.hash(&mut assembly_hasher);
            planned.push(PlannedEntry {
                idx,
                global_idx,
                base_key: key,
                key,
                is_pending_assistant: false,
                dimmed,
            });
        } else {
            let pending_aux = app.pending_aux_state();
            let base_key =
                compute_message_block_base_key(env_hash, picker_flags, msg, aux, true, pending_aux);
            let key = if pending_aux.is_some() {
                combine_key_with_spinner(base_key, app.thinking_spinner_index)
            } else {
                base_key
            };
            global_idx.hash(&mut assembly_hasher);
            key.hash(&mut assembly_hasher);
            planned.push(PlannedEntry {
                idx,
                global_idx,
                base_key,
                key,
                is_pending_assistant: true,
                dimmed,
            });
        }
    }

    let assembly_key = assembly_hasher.finish();
    if cache.last_assembly_key == Some(assembly_key)
        && let Some(assembled) = cache.last_assembled.as_ref()
    {
        return assembled.clone();
    }

    let standalone_block: Option<Arc<CachedWrappedBlock>> =
        if let (Some(sk), Some(pending_aux)) = (standalone_key, effective_standalone_pending_aux) {
            if let Some((cached_sk, cached_block)) = cache.last_standalone.as_ref()
                && *cached_sk == sk
            {
                Some(Arc::clone(cached_block))
            } else {
                let rendered = render_standalone_pending_aux_history_lines(
                    pending_aux,
                    app.show_aux_details,
                    app.thinking_spinner_index,
                    standalone_animate,
                    Some(wrap_width as usize),
                    app.direction,
                );
                let (wrapped_lines, plain_rows, row_metas, logical_line_offsets) =
                    flatten_wrapped_history_with_meta(&rendered, wrap_width);
                let built = Arc::new(CachedWrappedBlock {
                    logical_line_count: rendered.len(),
                    wrapped_lines,
                    plain_rows,
                    row_metas,
                    logical_line_offsets,
                    pending_image_blocks: Vec::new(),
                    tool_call_id: None,
                    parent_tool_call_id: None,
                });
                cache.last_standalone = Some((sk, Arc::clone(&built)));
                Some(built)
            }
        } else {
            None
        };

    let mut pending_blocks: Vec<PendingAssembledBlock> = Vec::with_capacity(planned.len() + 2);
    let mut inserted_standalone_block = false;

    for entry in planned {
        let msg = &visible_messages[entry.idx];
        if !inserted_standalone_block
            && standalone_insert_before == Some(entry.global_idx)
            && let Some(block) = standalone_block.as_ref()
        {
            pending_blocks.push(PendingAssembledBlock {
                message_id: None,
                block: Arc::clone(block),
            });
            inserted_standalone_block = true;
        }

        let block = if entry.is_pending_assistant {
            build_or_reuse_pending_block(app, msg, &entry, wrap_width, max_width, cache)
        } else if let Some(hit) = cache.get_settled(entry.key) {
            hit
        } else {
            let mut rendered = render_message_history_lines_with_width_inner(
                app,
                msg,
                entry.global_idx,
                Some(wrap_width as usize),
                entry.dimmed,
            );
            let pending_image_blocks =
                append_tool_image_placeholders(app, msg, max_width, &mut rendered);
            let (wrapped_lines, plain_rows, row_metas, logical_line_offsets) =
                flatten_wrapped_history_with_meta(&rendered, wrap_width);
            let built = Arc::new(CachedWrappedBlock {
                logical_line_count: rendered.len(),
                wrapped_lines,
                plain_rows,
                row_metas,
                logical_line_offsets,
                pending_image_blocks,
                tool_call_id: msg
                    .tool_block
                    .as_ref()
                    .and_then(|tool| tool.tool_call_id.clone()),
                parent_tool_call_id: msg
                    .tool_block
                    .as_ref()
                    .and_then(|tool| tool.parent_tool_call_id.clone()),
            });
            #[cfg(test)]
            {
                cache.settled_block_builds += 1;
            }
            cache.insert_settled(entry.key, Arc::clone(&built));
            built
        };

        if block.logical_line_count > 0 {
            pending_blocks.push(PendingAssembledBlock {
                message_id: Some(entry.global_idx + 1),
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

    if skipped > 0 {
        let skipped_text = t!("ui.history.skipped_messages", count = skipped).into_owned();
        let skipped_line = if app.direction.is_rtl() {
            LogicalHistoryLine::with_rtl_chrome(
                Line::from(vec![
                    Span::styled(
                        skipped_text,
                        Style::default()
                            .fg(Color::DarkGray)
                            .add_modifier(Modifier::ITALIC),
                    ),
                    Span::styled(" …", Style::default().fg(Color::DarkGray)),
                ])
                .alignment(Alignment::Right),
                2,
            )
        } else {
            LogicalHistoryLine::plain(Line::from(vec![
                Span::styled("… ", Style::default().fg(Color::DarkGray)),
                Span::styled(
                    skipped_text,
                    Style::default()
                        .fg(Color::DarkGray)
                        .add_modifier(Modifier::ITALIC),
                ),
            ]))
        };
        let (wrapped_lines, plain_rows, row_metas, logical_line_offsets) =
            flatten_wrapped_history_with_meta(&[skipped_line], wrap_width);
        let visual_len = wrapped_lines.len();
        segments.push(WrappedHistorySegment {
            visual_start: visual_cursor,
            visual_len,
            has_trailing_blank: false,
            origin: WrappedSegmentOrigin::SkippedBanner,
            block: Arc::new(CachedWrappedBlock {
                logical_line_count: 1,
                wrapped_lines,
                plain_rows,
                row_metas,
                logical_line_offsets,
                pending_image_blocks: Vec::new(),
                tool_call_id: None,
                parent_tool_call_id: None,
            }),
        });
        visual_cursor += visual_len;
    }

    let rendered_count = grouped.len();
    for idx in 0..rendered_count {
        let same_group_with_next = idx + 1 < rendered_count
            && shares_assembled_execute_group(&grouped[idx], &grouped[idx + 1]);
        let has_trailing_blank = idx + 1 < rendered_count && !same_group_with_next;
        let entry = &grouped[idx];
        let start_visual = visual_cursor;

        for image_block in &entry.block.pending_image_blocks {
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
        let origin = match entry.message_id {
            Some(message_id) => WrappedSegmentOrigin::Message(message_id),
            None => WrappedSegmentOrigin::StandalonePendingAux,
        };
        segments.push(WrappedHistorySegment {
            visual_start: start_visual,
            visual_len: seg_visual_len,
            has_trailing_blank,
            origin,
            block: Arc::clone(&entry.block),
        });
        visual_cursor += seg_visual_len;

        if let Some(message_id) = entry.message_id
            && block_visual_len > 0
        {
            message_ranges.push(ConversationMessageRenderRange {
                message_id,
                start_line: start_visual,
                end_line: start_visual + block_visual_len - 1,
            });
        }
    }

    let assembled = CachedWrappedHistory {
        segments: Arc::new(segments),
        total_visual_lines: visual_cursor,
        wrap_width,
        message_ranges: Arc::new(message_ranges),
        image_blocks: Arc::new(image_blocks),
    };
    cache.last_assembly_key = Some(assembly_key);
    cache.last_assembled = Some(assembled.clone());
    assembled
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

fn append_tool_image_placeholders(
    app: &TuiViewModel<'_>,
    message: &ThreadMessage,
    max_width: usize,
    rendered: &mut Vec<LogicalHistoryLine>,
) -> Vec<PendingHistoryImageRenderBlock> {
    let Some(tool) = message.tool_block.as_ref() else {
        return Vec::new();
    };
    if app.inline_mode || tool.phase != ToolUiPhase::Succeeded || tool.image_paths.is_empty() {
        return Vec::new();
    }
    let nested = tool.parent_tool_call_id.is_some();
    let Some(reserved_rows) = tool_image_reserved_rows(max_width, nested) else {
        return Vec::new();
    };
    let mut blocks = Vec::new();
    for path in tool
        .image_paths
        .iter()
        .filter(|path| !path.trim().is_empty())
    {
        blocks.push(PendingHistoryImageRenderBlock {
            path: path.clone(),
            line_offset_in_block: rendered.len(),
            reserved_rows,
            x_offset: tool_image_x_offset(nested),
        });
        rendered.extend(render_tool_image_placeholder_history_lines(
            reserved_rows,
            nested,
            app.direction,
        ));
    }
    blocks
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

fn render_tool_image_placeholder_history_lines(
    rows: u16,
    nested: bool,
    direction: TextDirection,
) -> Vec<LogicalHistoryLine> {
    let rail = patch_style_foreground(
        Style::default().fg(Color::Rgb(96, 110, 130)),
        cli_ui_border_color(CliUiHookSlot::MessageTool)
            .or(cli_ui_accent_color(CliUiHookSlot::MessageTool)),
    );
    let indent = message_gutter_padding();

    (0..rows)
        .map(|_| {
            let mut spans = Vec::with_capacity(4);
            if direction.is_rtl() {
                spans.push(Span::styled(TOOL_CARD_RAIL_SYMBOL_RTL, rail));
                spans.push(Span::raw(indent));
                if nested {
                    spans.push(Span::styled(" │", rail));
                    spans.push(Span::raw("  "));
                }
                LogicalHistoryLine::with_rtl_chrome(
                    Line::from(spans).alignment(Alignment::Right),
                    if nested { 8 } else { 4 },
                )
            } else {
                if nested {
                    spans.push(Span::raw("  "));
                    spans.push(Span::styled("│ ", rail));
                }
                spans.push(Span::raw(indent));
                spans.push(Span::styled(TOOL_CARD_RAIL_SYMBOL, rail));
                LogicalHistoryLine::plain(Line::from(spans))
            }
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
    total: usize,
) -> bool {
    app.pending_response_active
        && idx + 1 == total
        && msg.role == MessageRole::Agent
        && msg.tool_block.is_none()
        && msg.content.trim().is_empty()
        && app.pending_aux_state().is_none()
}

pub(in crate::ui) fn user_message_prefix_text() -> &'static str {
    "❯\u{00a0}"
}

pub(in crate::ui) fn user_message_prefix_text_for_dir(direction: TextDirection) -> &'static str {
    if direction.is_rtl() {
        "\u{00a0}❮"
    } else {
        "❯\u{00a0}"
    }
}

pub(in crate::ui) fn message_sender_line(
    msg: &ThreadMessage,
    direction: TextDirection,
) -> Option<LogicalHistoryLine> {
    let Some(MessageSender::Thread(thread)) = &msg.sender else {
        return None;
    };
    let title = thread.title.as_ref().unwrap_or(&thread.thread_id);
    let text = t!("ui.message.sent_from_thread", title = title).into_owned();
    let line = Line::from(Span::styled(text, Style::default().fg(Color::DarkGray)));
    Some(LogicalHistoryLine::plain(if direction.is_rtl() {
        line.alignment(Alignment::Right)
    } else {
        line
    }))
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
            AssistantAuxKind::Compacting => t!("ui.aux.compacting_pending").into_owned(),
            AssistantAuxKind::Thinking => t!("ui.aux.thinking_pending").into_owned(),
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

pub(in crate::ui) fn render_standalone_pending_aux_history_lines(
    pending_aux: &PendingAssistantAux,
    show_aux_details: bool,
    spinner_index: u8,
    animate: bool,
    wrap_width: Option<usize>,
    direction: TextDirection,
) -> Vec<LogicalHistoryLine> {
    let synthetic_subagent_status_text =
        parse_pending_subagent_status_text(&pending_aux.status_text);
    let detail_text = if synthetic_subagent_status_text.is_none() && show_aux_details {
        pending_aux.detail_text.as_deref()
    } else {
        None
    };
    let mut out = Vec::new();
    let mut push_message_line = |content_spans: Vec<Span<'static>>| {
        let mut line = Line::from(content_spans);
        if direction.is_rtl() {
            line = line.alignment(Alignment::Right);
        }
        out.push(LogicalHistoryLine::plain(line));
    };

    if let Some(status_text) = synthetic_subagent_status_text {
        out.extend(markdown_history_lines_with_width_and_direction(
            &status_text,
            wrap_width,
            direction,
        ));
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

#[cfg(test)]
pub(in crate::ui) fn render_message_lines(
    app: &TuiViewModel<'_>,
    msg: &ThreadMessage,
    message_index: usize,
) -> Vec<Line<'static>> {
    render_message_history_lines_with_width(app, msg, message_index, None)
        .into_iter()
        .map(|entry| entry.line)
        .collect()
}

#[cfg(test)]
pub(in crate::ui) fn render_message_history_lines_with_width(
    app: &TuiViewModel<'_>,
    msg: &ThreadMessage,
    message_index: usize,
    wrap_width: Option<usize>,
) -> Vec<LogicalHistoryLine> {
    let dimmed = picker_deemphasis(app, message_index, 1)
        .first()
        .copied()
        .unwrap_or(false);
    render_message_history_lines_with_width_inner(app, msg, message_index, wrap_width, dimmed)
}

fn render_pending_assistant_spinner_line(
    app: &TuiViewModel<'_>,
    message_index: usize,
    pending_aux: &PendingAssistantAux,
    picker_deemphasized_message: bool,
) -> LogicalHistoryLine {
    let message_id = message_index + 1;
    let selected_fork_assistant_message = app.is_fork_selected_message(message_id);
    let prefix_style = if selected_fork_assistant_message {
        primary_text_style().add_modifier(Modifier::BOLD)
    } else {
        assistant_message_prefix_style()
    };
    let slot_prefix = cli_ui_prefix(CliUiHookSlot::MessageAssistant);
    let slot_suffix = cli_ui_suffix(CliUiHookSlot::MessageAssistant);
    let status_span = Span::styled(
        pending_aux_status_label(pending_aux, app.thinking_spinner_index, true),
        pending_aux_status_style(pending_aux.kind),
    );
    let mut spans = Vec::with_capacity(5);
    let entry = if app.direction.is_rtl() {
        if let Some(suffix) = slot_suffix.as_ref() {
            spans.push(Span::styled(suffix.clone(), prefix_style));
            spans.push(Span::raw(" "));
        }
        spans.push(status_span);
        let mut chrome_graphemes = 0usize;
        if let Some(prefix) = slot_prefix.as_ref() {
            spans.push(Span::raw(" "));
            spans.push(Span::styled(prefix.clone(), prefix_style));
            chrome_graphemes = chrome_graphemes.saturating_add(1 + prefix.graphemes(true).count());
        }
        let line = Line::from(spans).alignment(Alignment::Right);
        if chrome_graphemes > 0 {
            LogicalHistoryLine::with_rtl_chrome(line, chrome_graphemes)
        } else {
            LogicalHistoryLine::plain(line)
        }
    } else {
        if let Some(prefix) = slot_prefix.as_ref() {
            spans.push(Span::styled(prefix.clone(), prefix_style));
            spans.push(Span::raw(" "));
        }
        spans.push(status_span);
        if let Some(suffix) = slot_suffix.as_ref() {
            spans.push(Span::raw(" "));
            spans.push(Span::styled(suffix.clone(), prefix_style));
        }
        LogicalHistoryLine::plain(Line::from(spans))
    };
    maybe_picker_deemphasize_history_lines(vec![entry], picker_deemphasized_message)
        .into_iter()
        .next()
        .expect("single spinner line")
}

fn build_or_reuse_pending_block(
    app: &TuiViewModel<'_>,
    msg: &ThreadMessage,
    entry: &PlannedEntry,
    wrap_width: u16,
    max_width: usize,
    cache: &mut ConversationRenderCache,
) -> Arc<CachedWrappedBlock> {
    let global_idx = entry.global_idx;
    let base_key = entry.base_key;
    if let Some(pending) = cache.active_pending.as_mut()
        && pending.base_key == base_key
    {
        if (!pending.has_animated_spinner
            || pending.last_spinner_index == Some(app.thinking_spinner_index))
            && let Some(block) = pending.last_block.as_ref()
        {
            return Arc::clone(block);
        }
        if pending.has_animated_spinner
            && let Some(pending_aux) = app.pending_aux_state()
        {
            let spinner_line =
                render_pending_assistant_spinner_line(app, global_idx, pending_aux, entry.dimmed);
            let spinner_part = WrappedBlockPart::from_logical(&[spinner_line], wrap_width);
            let built = Arc::new(combine_pending_block_parts(
                &pending.before_spinner,
                &spinner_part,
                &pending.after_spinner,
            ));
            pending.last_spinner_index = Some(app.thinking_spinner_index);
            pending.last_block = Some(Arc::clone(&built));
            return built;
        }
    }

    #[cfg(test)]
    {
        cache.pending_body_builds += 1;
    }

    let (rendered, spinner_logical_idx) = render_message_history_lines_split_spinner(
        app,
        msg,
        global_idx,
        Some(wrap_width as usize),
        true,
        entry.dimmed,
    );

    if let Some(spinner_idx) = spinner_logical_idx {
        let before = WrappedBlockPart::from_logical(&rendered[..spinner_idx], wrap_width);
        let spinner =
            WrappedBlockPart::from_logical(&rendered[spinner_idx..spinner_idx + 1], wrap_width);
        let after = WrappedBlockPart::from_logical(&rendered[spinner_idx + 1..], wrap_width);
        let built = Arc::new(combine_pending_block_parts(&before, &spinner, &after));
        cache.active_pending = Some(ActivePendingCache {
            base_key,
            has_animated_spinner: true,
            before_spinner: before,
            after_spinner: after,
            last_spinner_index: Some(app.thinking_spinner_index),
            last_block: Some(Arc::clone(&built)),
        });
        return built;
    }

    let mut rendered = rendered;
    let pending_image_blocks = append_tool_image_placeholders(app, msg, max_width, &mut rendered);
    let (wrapped_lines, plain_rows, row_metas, logical_line_offsets) =
        flatten_wrapped_history_with_meta(&rendered, wrap_width);
    let built = Arc::new(CachedWrappedBlock {
        logical_line_count: rendered.len(),
        wrapped_lines,
        plain_rows,
        row_metas,
        logical_line_offsets,
        pending_image_blocks,
        tool_call_id: msg
            .tool_block
            .as_ref()
            .and_then(|tool| tool.tool_call_id.clone()),
        parent_tool_call_id: msg
            .tool_block
            .as_ref()
            .and_then(|tool| tool.parent_tool_call_id.clone()),
    });
    cache.active_pending = Some(ActivePendingCache {
        base_key,
        has_animated_spinner: false,
        before_spinner: WrappedBlockPart::from_logical(&[], wrap_width),
        after_spinner: WrappedBlockPart::from_logical(&[], wrap_width),
        last_spinner_index: None,
        last_block: Some(Arc::clone(&built)),
    });
    built
}

fn render_message_history_lines_with_width_inner(
    app: &TuiViewModel<'_>,
    msg: &ThreadMessage,
    message_index: usize,
    wrap_width: Option<usize>,
    picker_deemphasized_message: bool,
) -> Vec<LogicalHistoryLine> {
    render_message_history_lines_split_spinner(
        app,
        msg,
        message_index,
        wrap_width,
        false,
        picker_deemphasized_message,
    )
    .0
}

fn render_message_history_lines_split_spinner(
    app: &TuiViewModel<'_>,
    msg: &ThreadMessage,
    message_index: usize,
    wrap_width: Option<usize>,
    bypass_markdown_tail_cache: bool,
    picker_deemphasized_message: bool,
) -> (Vec<LogicalHistoryLine>, Option<usize>) {
    let message_id = message_index + 1;
    let selected_rewind_user_message =
        msg.role == MessageRole::User && app.is_rewind_selected_message(message_id);
    let selected_fork_assistant_message =
        msg.role == MessageRole::Agent && app.is_fork_selected_message(message_id);
    let message_slot = match msg.role {
        MessageRole::User => CliUiHookSlot::MessageUser,
        MessageRole::Agent => CliUiHookSlot::MessageAssistant,
    };
    let prefix_style = match msg.role {
        MessageRole::User if selected_rewind_user_message => {
            primary_text_style().add_modifier(Modifier::BOLD)
        }
        MessageRole::User => patch_style_foreground(
            conversation_body_text_style(),
            cli_ui_accent_color(CliUiHookSlot::MessageUser),
        ),
        MessageRole::Agent if selected_fork_assistant_message => {
            primary_text_style().add_modifier(Modifier::BOLD)
        }
        MessageRole::Agent => assistant_message_prefix_style(),
    };

    if let Some(ref tool) = msg.tool_block {
        return (
            maybe_picker_deemphasize_history_lines(
                render_tool_card_history_lines_with_dir(
                    prefix_style,
                    tool,
                    app.show_aux_details,
                    app.direction,
                    app.workspace_root,
                ),
                picker_deemphasized_message,
            ),
            None,
        );
    }

    let is_pending_assistant =
        msg.role == MessageRole::Agent && app.is_pending_assistant_message(message_index);

    let (message_body, embedded_thinking) = match msg.role {
        MessageRole::Agent => split_embedded_thinking_slices(&msg.content),
        MessageRole::User => (msg.content.as_str(), None),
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

    let slot_prefix = cli_ui_prefix(message_slot);
    let slot_suffix = cli_ui_suffix(message_slot);
    let hook_width_overhead = slot_prefix
        .as_deref()
        .map(|prefix| UnicodeWidthStr::width(prefix) + 1)
        .unwrap_or(0)
        + slot_suffix
            .as_deref()
            .map(|suffix| UnicodeWidthStr::width(suffix) + 1)
            .unwrap_or(0);
    let markdown_wrap_width = wrap_width.map(|w| w.saturating_sub(hook_width_overhead).max(1));

    let effective_message_body: &str = if !message_body.trim().is_empty() {
        message_body
    } else {
        synthetic_subagent_status_text.as_deref().unwrap_or("")
    };
    let has_message_body = !effective_message_body.trim().is_empty();
    let render_md = |text: &str, style: Style| {
        if bypass_markdown_tail_cache || is_pending_assistant {
            markdown_history_lines_for_direction_streaming(
                text,
                style,
                markdown_wrap_width,
                app.direction,
            )
        } else {
            markdown_history_lines_for_direction(text, style, markdown_wrap_width, app.direction)
        }
    };
    let content_lines: Vec<LogicalHistoryLine> = if has_message_body {
        match msg.role {
            MessageRole::User if selected_rewind_user_message => {
                patch_lines_foreground(plain_text_lines(effective_message_body), Some(Color::Reset))
                    .into_iter()
                    .map(|spans| {
                        let mut line = Line::from(spans);
                        if app.direction.is_rtl() {
                            line = line.alignment(Alignment::Right);
                        }
                        LogicalHistoryLine::plain(line)
                    })
                    .collect()
            }
            MessageRole::User => patch_lines_foreground(
                plain_text_lines(effective_message_body),
                cli_ui_foreground_color(CliUiHookSlot::MessageUser),
            )
            .into_iter()
            .map(|spans| {
                let mut line = Line::from(spans);
                if app.direction.is_rtl() {
                    line = line.alignment(Alignment::Right);
                }
                LogicalHistoryLine::plain(line)
            })
            .collect(),
            MessageRole::Agent if selected_fork_assistant_message => render_md(
                effective_message_body,
                markdown_message_body_style(CliUiHookSlot::MessageAssistant, Some(Color::Reset))
                    .add_modifier(Modifier::BOLD),
            ),
            MessageRole::Agent => render_md(
                effective_message_body,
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
        embedded_thinking.filter(|value| !value.trim().is_empty())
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
    let ui_dir = app.direction;
    let mut has_rendered_visible_line = false;
    let mut push_aligned_line = |out: &mut Vec<LogicalHistoryLine>,
                                 content_spans: Vec<Span<'static>>,
                                 explicit_alignment: Option<Alignment>,
                                 content_meta: LogicalLineMeta| {
        let line_is_rtl = match explicit_alignment {
            Some(Alignment::Left) => false,
            Some(Alignment::Right) => true,
            _ => ui_dir.is_rtl(),
        };
        let mut spans = Vec::new();
        if line_is_rtl {
            if let Some(suffix) = slot_suffix.as_ref() {
                spans.push(Span::styled(suffix.clone(), prefix_style));
                spans.push(Span::raw(" "));
            }
            spans.extend(content_spans);
            let mut chrome_graphemes = content_meta.rtl_trailing_chrome_graphemes.unwrap_or(0);
            if let Some(prefix) = slot_prefix.as_ref() {
                spans.push(Span::raw(" "));
                spans.push(Span::styled(prefix.clone(), prefix_style));
                chrome_graphemes =
                    chrome_graphemes.saturating_add(1 + prefix.graphemes(true).count());
            }
            if msg.role == MessageRole::User {
                if has_rendered_visible_line {
                    let gutter = message_gutter_padding();
                    spans.push(Span::raw(gutter));
                    chrome_graphemes =
                        chrome_graphemes.saturating_add(gutter.graphemes(true).count());
                } else {
                    has_rendered_visible_line = true;
                    let prefix_text = user_message_prefix_text_for_dir(TextDirection::Rtl);
                    spans.push(Span::styled(prefix_text, prefix_style));
                    chrome_graphemes =
                        chrome_graphemes.saturating_add(prefix_text.graphemes(true).count());
                }
            } else {
                has_rendered_visible_line = true;
            }
            let line = Line::from(spans).alignment(Alignment::Right);
            let entry = if content_meta.preordered {
                LogicalHistoryLine::preordered(line)
            } else if chrome_graphemes > 0 {
                LogicalHistoryLine::with_rtl_chrome(line, chrome_graphemes)
            } else {
                LogicalHistoryLine::plain(line)
            };
            out.push(entry);
        } else {
            if msg.role == MessageRole::User {
                if has_rendered_visible_line {
                    spans.push(Span::raw(message_gutter_padding()));
                } else {
                    has_rendered_visible_line = true;
                    spans.push(Span::styled(user_message_prefix_text(), prefix_style));
                }
            } else {
                has_rendered_visible_line = true;
            }
            if let Some(prefix) = slot_prefix.as_ref() {
                spans.push(Span::styled(prefix.clone(), prefix_style));
                spans.push(Span::raw(" "));
            }
            spans.extend(content_spans);
            if let Some(suffix) = slot_suffix.as_ref() {
                spans.push(Span::raw(" "));
                spans.push(Span::styled(suffix.clone(), prefix_style));
            }
            let mut line = Line::from(spans);
            if let Some(align) = explicit_alignment {
                line = line.alignment(align);
            }
            out.push(LogicalHistoryLine {
                line,
                meta: LogicalLineMeta {
                    preordered: content_meta.preordered,
                    rtl_trailing_chrome_graphemes: None,
                },
            });
        }
    };

    if let Some(compaction_text) = stored_compaction_text {
        push_aligned_line(
            &mut out,
            vec![Span::styled(
                assistant_aux_title(AssistantAuxKind::Compacting),
                assistant_aux_title_style(AssistantAuxKind::Compacting),
            )],
            None,
            LogicalLineMeta::default(),
        );
        render_aux_text_lines(
            &mut |spans| push_aligned_line(&mut out, spans, None, LogicalLineMeta::default()),
            AssistantAuxKind::Compacting,
            compaction_text,
        );
    }

    if let Some(thinking_text) = stored_thinking_text {
        if stored_compaction_text.is_some() {
            push_aligned_line(
                &mut out,
                vec![Span::styled(
                    assistant_aux_title(AssistantAuxKind::Thinking),
                    assistant_aux_title_style(AssistantAuxKind::Thinking),
                )],
                None,
                LogicalLineMeta::default(),
            );
        }
        render_aux_text_lines(
            &mut |spans| push_aligned_line(&mut out, spans, None, LogicalLineMeta::default()),
            AssistantAuxKind::Thinking,
            thinking_text,
        );
    }

    let mut spinner_logical_idx = None;
    if let Some(pending_aux) = pending_aux {
        spinner_logical_idx = Some(out.len());
        render_pending_aux_lines(
            &mut |spans| push_aligned_line(&mut out, spans, None, LogicalLineMeta::default()),
            pending_aux,
            pending_aux_detail_text,
            app.thinking_spinner_index,
            true,
        );
    }

    let mut iter = content_lines.into_iter();
    if let Some(first) = iter.next() {
        push_aligned_line(&mut out, first.line.spans, first.line.alignment, first.meta);
    } else if msg.role == MessageRole::User {
        push_aligned_line(
            &mut out,
            vec![Span::styled(
                t!("tui.user.empty_message").into_owned(),
                Style::default().fg(Color::DarkGray),
            )],
            None,
            LogicalLineMeta::default(),
        );
    }

    for entry in iter {
        push_aligned_line(&mut out, entry.line.spans, entry.line.alignment, entry.meta);
    }
    if let Some(line) = message_sender_line(msg, app.direction) {
        out.insert(0, line);
    }

    (
        maybe_picker_deemphasize_history_lines(out, picker_deemphasized_message),
        spinner_logical_idx,
    )
}

fn maybe_picker_deemphasize_history_lines(
    lines: Vec<LogicalHistoryLine>,
    enabled: bool,
) -> Vec<LogicalHistoryLine> {
    if !enabled {
        return lines;
    }

    lines
        .into_iter()
        .map(|entry| {
            let line =
                patch_lines_style(vec![entry.line], |style| style.add_modifier(Modifier::DIM))
                    .into_iter()
                    .next()
                    .unwrap_or_default();
            LogicalHistoryLine {
                line,
                meta: entry.meta,
            }
        })
        .collect()
}

pub(in crate::ui) fn parse_pending_subagent_status_text(text: &str) -> Option<String> {
    parse_subagent_status_text(text)
}

fn split_embedded_thinking_slices(text: &str) -> (&str, Option<&str>) {
    let trimmed = text.trim_start();
    let Some(after_open) = trimmed.strip_prefix("<think>") else {
        return (text, None);
    };

    let (thinking_raw, body_raw) = if let Some(close_idx) = after_open.find("</think>") {
        let body_start = close_idx + "</think>".len();
        (&after_open[..close_idx], &after_open[body_start..])
    } else {
        (after_open, "")
    };

    let thinking = thinking_raw.trim();
    let body = body_raw.trim_start_matches(['\r', '\n']);

    (body, (!thinking.is_empty()).then_some(thinking))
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

fn reorder_slot_for_visual(
    text: String,
    style: Style,
    fallback_dir: TextDirection,
) -> Vec<Span<'static>> {
    let mode = bidi::bidi_display_mode();
    if mode == bidi::BidiDisplayMode::Logical {
        return vec![Span::styled(text, style)];
    }
    let dir = bidi::detect_paragraph_direction(&text, fallback_dir);
    bidi::reorder_spans_for_display(vec![Span::styled(text, style)], dir, mode)
}

#[cfg(test)]
pub(in crate::ui) fn render_tool_card_lines(
    prefix_style: Style,
    tool: &ToolUiBlock,
    show_aux_details: bool,
) -> Vec<Line<'static>> {
    render_tool_card_history_lines_with_dir(
        prefix_style,
        tool,
        show_aux_details,
        TextDirection::Ltr,
        None,
    )
    .into_iter()
    .map(|entry| entry.line)
    .collect()
}

// Keep the full request in the shared timeline. Only compact cards whose
// structured summary already includes the file, never approval or error details.
fn summarized_file_path(tool: &ToolUiBlock) -> Option<String> {
    if !matches!(
        tool.tool_name.as_str(),
        "read_file" | "ls" | "create_file" | "edit_file" | "delete_file"
    ) || matches!(
        tool.phase,
        ToolUiPhase::PendingApproval | ToolUiPhase::Failed
    ) {
        return None;
    }
    let args: serde_json::Value = serde_json::from_str(tool.args_excerpt.as_deref()?).ok()?;
    let path = args
        .get("path")
        .or_else(|| args.get("filePath"))?
        .as_str()?;
    (!path.is_empty()
        && (tool.headline.ends_with(path)
            || tool.detail_lines.iter().any(|line| line.ends_with(path))))
    .then(|| path.to_owned())
}

pub(in crate::ui) fn render_tool_card_history_lines_with_dir(
    prefix_style: Style,
    tool: &ToolUiBlock,
    show_aux_details: bool,
    direction: TextDirection,
    workspace_root: Option<&std::path::Path>,
) -> Vec<LogicalHistoryLine> {
    let file = summarized_file_path(tool);
    let display = |line: &str| {
        if let (Some(path), Some(root)) = (file.as_deref(), workspace_root)
            && let Some(prefix) = line.strip_suffix(path)
            && let Ok(relative) = std::path::Path::new(path).strip_prefix(root)
            && let Some(relative) = relative.to_str()
        {
            return format!(
                "{prefix}{}",
                if relative.is_empty() { "." } else { relative }
            );
        }
        line.to_owned()
    };
    let is_rtl = direction.is_rtl();
    let (phase_label, phase_color) = tool_phase_label(tool.phase);
    let rail = patch_style_foreground(
        Style::default().fg(Color::Rgb(96, 110, 130)),
        cli_ui_border_color(CliUiHookSlot::MessageTool)
            .or(cli_ui_accent_color(CliUiHookSlot::MessageTool)),
    );
    let rail_sym = TOOL_CARD_RAIL_SYMBOL;
    let rail_sym_rtl = TOOL_CARD_RAIL_SYMBOL_RTL;
    let indent = message_gutter_padding();
    let expand_details = !tool.suppress_expand.unwrap_or(false)
        && (show_aux_details
            || matches!(
                tool.phase,
                ToolUiPhase::Preview | ToolUiPhase::PendingApproval | ToolUiPhase::Failed
            ));

    let mut out: Vec<LogicalHistoryLine> = Vec::new();

    let shell_pending_reason = if tool.tool_name == "shell"
        && tool.phase == ToolUiPhase::PendingApproval
        && !tool.headline.trim().is_empty()
        && tool.headline != t!("tui.tool.approval.headline").as_ref()
    {
        Some(tool.headline.clone())
    } else {
        None
    };

    let locale = rust_i18n::locale();
    let display_name = tool
        .tool_card_headlines
        .as_ref()
        .and_then(|headlines| {
            crate::view::resolve_tool_card_headline(headlines, locale.as_ref(), tool.phase)
        })
        .map(str::trim)
        .filter(|label| !label.is_empty())
        .unwrap_or(&tool.tool_name);

    let tool_badge_style = patch_style_foreground(
        Style::default()
            .fg(Color::Magenta)
            .add_modifier(Modifier::BOLD),
        cli_ui_accent_color(CliUiHookSlot::MessageTool),
    );
    let tool_name_style = patch_style_foreground(
        conversation_body_text_style().add_modifier(Modifier::BOLD),
        cli_ui_foreground_color(CliUiHookSlot::MessageTool),
    );
    let phase_style = patch_style_foreground(
        Style::default()
            .fg(phase_color)
            .add_modifier(Modifier::BOLD),
        cli_ui_accent_color(CliUiHookSlot::MessageTool),
    );
    let short_call_id = tool
        .tool_call_id
        .as_ref()
        .filter(|id| !manual_shell::is_local_tool_call_id(id))
        .map(|id| {
            let (prefix, truncated) = bidi::truncate_graphemes(id, 14);
            if truncated {
                format!("{prefix}…")
            } else {
                id.to_string()
            }
        });

    if is_rtl {
        let mut title_spans = Vec::new();
        if let Some(reason) = shell_pending_reason.as_ref() {
            title_spans.extend(reorder_slot_for_visual(
                reason.clone(),
                tool_name_style,
                direction,
            ));
            title_spans.push(Span::raw(" "));
        } else if let Some(short) = short_call_id.as_ref() {
            title_spans.push(Span::styled(
                format!("({short})"),
                Style::default().fg(Color::DarkGray),
            ));
            title_spans.push(Span::raw(" "));
        }
        if let Some(suffix) = cli_ui_suffix(CliUiHookSlot::MessageTool) {
            title_spans.extend(reorder_slot_for_visual(suffix, prefix_style, direction));
            title_spans.push(Span::raw(" "));
        }
        if let Some(prefix) = cli_ui_prefix(CliUiHookSlot::MessageTool) {
            title_spans.extend(reorder_slot_for_visual(prefix, prefix_style, direction));
            title_spans.push(Span::raw(" "));
        }
        title_spans.extend(reorder_slot_for_visual(
            phase_label.to_string(),
            phase_style,
            direction,
        ));
        title_spans.push(Span::raw(" · "));
        title_spans.extend(reorder_slot_for_visual(
            display_name.to_string(),
            tool_name_style,
            direction,
        ));
        title_spans.push(Span::styled(" [tool]", tool_badge_style));
        out.push(LogicalHistoryLine::preordered(
            Line::from(title_spans).alignment(Alignment::Right),
        ));
    } else {
        let mut title_spans = vec![
            Span::styled("[tool] ", tool_badge_style),
            Span::styled(display_name.to_string(), tool_name_style),
            Span::raw(" · "),
            Span::styled(phase_label.to_string(), phase_style),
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
            title_spans.push(Span::styled(reason.clone(), tool_name_style));
        } else if let Some(short) = short_call_id.as_ref() {
            title_spans.push(Span::raw(" "));
            title_spans.push(Span::styled(
                format!("({short})"),
                Style::default().fg(Color::DarkGray),
            ));
        }
        out.push(LogicalHistoryLine::plain(Line::from(title_spans)));
    }

    let rtl_rail_graphemes = rail_sym_rtl.graphemes(true).count() + indent.graphemes(true).count();
    let push_chrome_row = |out: &mut Vec<LogicalHistoryLine>, content: Span<'static>| {
        if is_rtl {
            out.push(LogicalHistoryLine::with_rtl_chrome(
                Line::from(vec![
                    content,
                    Span::styled(rail_sym_rtl, rail),
                    Span::raw(indent),
                ])
                .alignment(Alignment::Right),
                rtl_rail_graphemes,
            ));
        } else {
            out.push(LogicalHistoryLine::plain(Line::from(vec![
                Span::raw(indent),
                Span::styled(rail_sym, rail),
                content,
            ])));
        }
    };

    if shell_pending_reason.is_none()
        && (tool.artifact.is_none() || tool.tool_card_headlines.is_none())
    {
        push_chrome_row(
            &mut out,
            Span::styled(display(&tool.headline), tool_name_style),
        );
    }

    for line in &tool.detail_lines {
        if line.is_empty() {
            continue;
        }
        push_chrome_row(
            &mut out,
            Span::styled(
                display(line),
                patch_style_foreground(
                    conversation_body_text_style(),
                    cli_ui_foreground_color(CliUiHookSlot::MessageTool),
                ),
            ),
        );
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
        push_chrome_row(
            &mut out,
            Span::styled(
                prefixed,
                patch_style_foreground(
                    conversation_body_text_style(),
                    cli_ui_foreground_color(CliUiHookSlot::MessageTool),
                ),
            ),
        );
    }

    // Args JSON and command/tool output stay strictly LTR even inside an RTL UI.
    if expand_details
        && file.is_none()
        && let Some(ref args) = tool.args_excerpt
        && !args.trim().is_empty()
    {
        push_chrome_row(
            &mut out,
            Span::styled(
                t!("ui.tool.args_json").into_owned(),
                Style::default().fg(Color::DarkGray),
            ),
        );
        for seg in args.lines() {
            let mut line = Line::from(vec![
                Span::raw(indent),
                Span::raw("  "),
                Span::styled(rail_sym, rail),
                Span::styled(seg.to_string(), Style::default().fg(Color::Cyan)),
            ]);
            if is_rtl {
                line = line.alignment(Alignment::Left);
            }
            out.push(LogicalHistoryLine::plain(line));
        }
    }

    let show_output = !tool.suppress_expand.unwrap_or(false)
        && (expand_details || tool.phase == ToolUiPhase::Running);
    if show_output
        && let Some(ref output) = tool.output_excerpt
        && !output.trim().is_empty()
    {
        push_chrome_row(
            &mut out,
            Span::styled(
                t!("ui.tool.output").into_owned(),
                Style::default().fg(Color::DarkGray),
            ),
        );
        let lines: Vec<&str> = output.lines().take(48).collect();
        for seg in lines.iter() {
            let mut line = Line::from(vec![
                Span::raw(indent),
                Span::raw("  "),
                Span::styled(rail_sym, rail),
                Span::styled((*seg).to_string(), conversation_body_text_style()),
            ]);
            if is_rtl {
                line = line.alignment(Alignment::Left);
            }
            out.push(LogicalHistoryLine::plain(line));
        }
        let total_ln = output.lines().count();
        if total_ln > 48 {
            let more_span = Span::styled(
                t!(
                    "ui.tool.more_lines_hidden",
                    count = total_ln.saturating_sub(48)
                )
                .into_owned(),
                Style::default()
                    .fg(Color::DarkGray)
                    .add_modifier(Modifier::ITALIC),
            );
            if is_rtl {
                out.push(LogicalHistoryLine::with_rtl_chrome(
                    Line::from(vec![more_span, Span::raw("  "), Span::raw(indent)])
                        .alignment(Alignment::Right),
                    2 + indent.graphemes(true).count(),
                ));
            } else {
                out.push(LogicalHistoryLine::plain(Line::from(vec![
                    Span::raw(indent),
                    Span::raw("  "),
                    more_span,
                ])));
            }
        }
    }

    if tool.parent_tool_call_id.is_some() {
        for entry in &mut out {
            if entry.line.alignment == Some(Alignment::Right) {
                entry.line.spans.push(Span::styled(" │", rail));
                entry.line.spans.push(Span::raw("  "));
                if !entry.meta.preordered {
                    entry.meta.rtl_trailing_chrome_graphemes = Some(
                        entry
                            .meta
                            .rtl_trailing_chrome_graphemes
                            .unwrap_or(0)
                            .saturating_add(4),
                    );
                }
            } else {
                let mut nested_spans = Vec::with_capacity(entry.line.spans.len() + 2);
                nested_spans.push(Span::raw("  "));
                nested_spans.push(Span::styled("│ ", rail));
                nested_spans.append(&mut entry.line.spans);
                entry.line.spans = nested_spans;
            }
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

#[cfg(test)]
mod conversation_perf_tests {
    use super::*;
    use crate::model_registry::AppConfig;
    use std::borrow::Cow;
    use std::collections::HashMap;

    fn test_view_model(messages: Vec<ThreadMessage>) -> TuiViewModel<'static> {
        TuiViewModel {
            workspace_root: None,
            model_effort: None,
            input: Cow::Owned(String::new()),
            input_cursor: 0,
            composer_prediction_hint: None,
            shell_mode_active: false,
            pending_image_paths: Cow::Owned(vec![]),
            pending_mcp_resources: Cow::Owned(vec![]),
            approval_level: crate::ports::ApprovalLevel::Default,
            history_truncated_before: 0,
            messages: Cow::Owned(messages),
            assistant_aux_by_message: Cow::Owned(HashMap::new()),
            config: Cow::Owned(AppConfig::default()),
            show_aux_details: false,
            input_suggestion_kind: None,
            input_suggestion_loading: false,
            slash_suggestions: Cow::Owned(vec![]),
            selected_suggestion: 0,
            rewind_picker: None,
            fork_picker: None,
            model_picker_active: false,
            model_picker_index: 0,
            model_picker_items: Cow::Owned(vec![]),
            language_picker_active: false,
            language_picker_index: 0,
            approval_picker_active: false,
            approval_picker_index: 0,
            tui_picker_active: false,
            tui_picker_index: 0,
            thread_picker_active: false,
            thread_picker_index: 0,
            thread_picker_sessions: Cow::Owned(vec![]),
            subagent_picker_active: false,
            subagent_picker_index: 0,
            subagent_sessions: vec![],
            subagent_view: None,
            subagent_history_offset_from_bottom: 0,
            pending_subagent_approval: None,
            subagent_approval_input: None,
            image_picker_active: false,
            image_picker_index: 0,
            image_picker_files: Cow::Owned(vec![]),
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
            cli_ui_hooks: Cow::Owned(vec![]),
            todo_strip: None,
            conversation_sel_anchor: None,
            conversation_sel_head: None,
            inline_mode: false,
            committed_history_messages: 0,
            committed_trailing_standalone_aux: false,
            context_usage: None,
            daemon_reconnecting: false,
            direction: TextDirection::Ltr,
        }
    }

    fn naive_group_pending_assembled_blocks(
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

    fn make_dummy_block(
        msg_id: usize,
        tool_call_id: Option<&str>,
        parent_tool_call_id: Option<&str>,
    ) -> PendingAssembledBlock {
        PendingAssembledBlock {
            message_id: Some(msg_id),
            block: Arc::new(CachedWrappedBlock {
                logical_line_count: 1,
                wrapped_lines: vec![],
                plain_rows: vec![],
                row_metas: vec![],
                logical_line_offsets: vec![],
                pending_image_blocks: Vec::new(),
                tool_call_id: tool_call_id.map(str::to_string),
                parent_tool_call_id: parent_tool_call_id.map(str::to_string),
            }),
        }
    }

    #[test]
    fn group_pending_assembled_blocks_matches_naive_oracle() {
        let specs: Vec<(usize, Option<&str>, Option<&str>)> = vec![
            (1, None, None),
            (2, Some("orphan-child"), Some("missing-parent")),
            (3, Some("exec-1"), None),
            (4, None, None),
            (5, Some("c-1a"), Some("exec-1")),
            (6, Some("exec-2"), None),
            (7, Some("c-1b"), Some("exec-1")),
            (8, Some("c-2a"), Some("exec-2")),
            // Duplicate tool_call_id: later children attach to the latest parent.
            (9, Some("exec-1"), None),
            (10, Some("c-1c"), Some("exec-1")),
            // Self-referencing parent stays unattached to itself (matches prior exec-1 or stays).
            (11, Some("self-id"), Some("self-id")),
            (12, Some("child-before"), Some("later-parent")),
            (13, Some("later-parent"), None),
        ];
        let input_fast: Vec<_> = specs
            .iter()
            .map(|&(id, tc, p)| make_dummy_block(id, tc, p))
            .collect();
        let input_naive: Vec<_> = specs
            .iter()
            .map(|&(id, tc, p)| make_dummy_block(id, tc, p))
            .collect();

        let fast_ids: Vec<_> = group_pending_assembled_blocks(input_fast)
            .into_iter()
            .map(|b| b.message_id)
            .collect();
        let naive_ids: Vec<_> = naive_group_pending_assembled_blocks(input_naive)
            .into_iter()
            .map(|b| b.message_id)
            .collect();
        assert_eq!(fast_ids, naive_ids);
    }

    #[test]
    fn history_picker_updates_dimmed_rows_across_view_offsets_and_target_changes() {
        let mut app = test_view_model(
            (3..=8)
                .map(|id| {
                    ThreadMessage::new(
                        if id % 2 == 1 {
                            MessageRole::User
                        } else {
                            MessageRole::Agent
                        },
                        "Same text",
                    )
                })
                .collect(),
        );
        app.history_truncated_before = 2;
        let mut cache = ConversationRenderCache::default();
        let mut check = |app: &TuiViewModel<'_>| {
            let history = build_wrapped_history_cached(app, 60, &mut cache);
            assert_eq!(history.message_ranges.len(), 6);
            for segment in history.segments.iter() {
                let WrappedSegmentOrigin::Message(id) = segment.origin else {
                    continue;
                };
                let highlighted = app.is_fork_selected_message(id)
                    || app.is_fork_selectable_message(id)
                    || app.is_rewind_selected_message(id)
                    || app.is_rewind_selectable_message(id);
                let style = segment.block.wrapped_lines[0].spans[0].style;
                assert_eq!(
                    style.add_modifier.contains(Modifier::DIM),
                    !highlighted,
                    "message {id}"
                );
            }
        };
        app.fork_picker = Some(crate::view::ForkPickerView {
            selected_message_id: 6,
            selectable_message_ids: Cow::Borrowed(&[8, 4, 4, 2, 10]),
        });
        check(&app);
        app.fork_picker.as_mut().unwrap().selectable_message_ids = Cow::Borrowed(&[4]);
        check(&app);
        app.fork_picker = None;
        app.rewind_picker = Some(crate::view::RewindPickerView {
            selected_message_id: 3,
            selectable_message_ids: Cow::Borrowed(&[7, 3]),
        });
        check(&app);
    }

    #[test]
    fn spinner_tick_updates_status_without_rebuilding_pending_markdown_body() {
        let mut app = test_view_model(vec![
            ThreadMessage::new(MessageRole::User, "Explain caching"),
            ThreadMessage::new(
                MessageRole::Agent,
                "# Heading\n\nBody paragraph with **bold** and `code`.",
            ),
        ]);
        app.pending_response_active = true;
        app.pending_assistant_msg_index = Some(1);
        app.pending_aux = Some(PendingAssistantAux {
            kind: AssistantAuxKind::Thinking,
            status_text: "Thinking…".to_string(),
            detail_text: Some("Detail line 1\nDetail line 2".to_string()),
        });
        app.show_aux_details = true;

        let mut cache = ConversationRenderCache::default();
        for step in 0..8u8 {
            app.thinking_spinner_index = step;
            let cached = build_wrapped_history_cached(&app, 60, &mut cache);
            let mut fresh_cache = ConversationRenderCache::default();
            let fresh = build_wrapped_history_cached(&app, 60, &mut fresh_cache);

            assert_eq!(cached.total_visual_lines, fresh.total_visual_lines);
            assert_eq!(
                cached.slice_visual_lines(0, cached.total_visual_lines, None),
                fresh.slice_visual_lines(0, fresh.total_visual_lines, None),
                "spinner step {step} must match uncached render exactly"
            );
        }
        assert_eq!(
            cache.pending_body_builds, 1,
            "spinner ticks must not rebuild the pending markdown body"
        );
    }

    #[test]
    fn settled_prefix_cache_invalidates_on_in_place_content_edit() {
        let mut app = test_view_model(vec![
            ThreadMessage::new(MessageRole::User, "Short message"),
            ThreadMessage::new(MessageRole::Agent, "a".repeat(200)),
        ]);
        let mut cache = ConversationRenderCache::default();
        let first = build_wrapped_history_cached(&app, 80, &mut cache);
        assert_eq!(cache.settled_block_builds, 2);

        // Mutate short settled string in place with identical len/cap.
        {
            let s = &mut app.messages.to_mut()[0].content;
            s.replace_range(6..13, "XXXXXXX");
        }
        let after_short = build_wrapped_history_cached(&app, 80, &mut cache);
        assert_eq!(cache.settled_block_builds, 3);
        let row0 = after_short.plain_rows().get_row(0).unwrap().to_string();
        assert!(row0.contains("XXXXXXX"), "got {row0:?}");

        // Mutate long settled string at interior bytes (50..60) with identical len/cap.
        {
            let s = &mut app.messages.to_mut()[1].content;
            s.replace_range(50..60, "YYYYYYYYYY");
        }
        let after_long_mid = build_wrapped_history_cached(&app, 80, &mut cache);
        assert_eq!(cache.settled_block_builds, 4);
        let mid_rows = after_long_mid.plain_rows();
        let mid_plain: String = (0..after_long_mid.total_visual_lines)
            .filter_map(|i| mid_rows.get_row(i))
            .collect();
        assert!(mid_plain.contains("YYYYYYYYYY"), "got {mid_plain:?}");

        // Mutate long settled string at tail with identical len/cap.
        {
            let s = &mut app.messages.to_mut()[1].content;
            s.replace_range(190..200, "ZZZZZZZZZZ");
        }
        let after_long = build_wrapped_history_cached(&app, 80, &mut cache);
        assert_eq!(cache.settled_block_builds, 5);
        assert_ne!(
            first.plain_rows().get_row(first.total_visual_lines - 1),
            after_long
                .plain_rows()
                .get_row(after_long.total_visual_lines - 1)
        );
    }
}
