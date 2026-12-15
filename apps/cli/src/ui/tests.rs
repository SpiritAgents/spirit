use super::*;
use crate::{model_registry::AppConfig, view::MainInputMode};
use std::borrow::Cow;
use std::collections::HashMap;

fn render_text_lines(lines: Vec<Line<'static>>) -> Vec<String> {
    lines
        .into_iter()
        .map(|line| {
            line.spans
                .into_iter()
                .map(|span| span.content.into_owned().replace('\u{00a0}', " "))
                .collect::<String>()
        })
        .collect()
}

fn build_view_model(message: ThreadMessage) -> TuiViewModel<'static> {
    TuiViewModel {
        input: Cow::Owned(String::new()),
        input_cursor: 0,
        input_mode: MainInputMode::Agent,
        shell_mode_active: false,
        pending_image_paths: Cow::Owned(vec![]),
        pending_mcp_resources: Cow::Owned(vec![]),
        loop_enabled: false,
        approval_level: crate::ports::ApprovalLevel::Default,
        history_truncated_before: 0,
        messages: Cow::Owned(vec![message]),
        assistant_aux_by_message: Cow::Owned(HashMap::new()),
        config: Cow::Owned(AppConfig::default()),
        show_aux_details: true,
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
        mode_picker_active: false,
        mode_picker_index: 0,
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
        direction: crate::locale::TextDirection::Ltr,
    }
}

#[test]
fn input_cursor_matches_wrapped_render_for_exact_width_line_before_newline() {
    let mut app = build_view_model(ThreadMessage::new(MessageRole::Agent, "welcome"));
    app.input = Cow::Borrowed("你好你好\nA");
    app.input_cursor = app.input.chars().count();

    let lines = render_text_lines(build_input_lines(&app, 8, false));
    let (row, col) = input_cursor_position(&app, 8);

    assert_eq!(lines, vec!["你好你好", "A"]);
    assert_eq!((row, col), (1, 1));
}

#[test]
fn input_cursor_moves_to_trailing_empty_row_when_last_line_fills_width() {
    let mut app = build_view_model(ThreadMessage::new(MessageRole::Agent, "welcome"));
    app.input = Cow::Borrowed("你好你好");
    app.input_cursor = app.input.chars().count();

    let lines = render_text_lines(build_input_lines(&app, 8, false));
    let (row, col) = input_cursor_position(&app, 8);

    assert_eq!(lines, vec!["你好你好", ""]);
    assert_eq!((row, col), (1, 0));
}

#[test]
fn slice_styled_runs_from_display_column_skips_and_limits_width() {
    use ratatui::style::Style;
    let runs = vec![
        ("abc".to_string(), Style::default()),
        ("   ".to_string(), Style::default()),
        ("def".to_string(), Style::default()),
    ];
    let spans = slice_styled_runs_from_display_column(&runs, 2, 4);
    let text: String = spans.iter().map(|span| span.content.as_ref()).collect();
    assert_eq!(text, "c   ");
}

#[test]
fn bottom_form_wrap_preserves_zero_width_combining_marks() {
    let lines = bottom_form_wrap_logical_line("e\u{301}", 1);

    assert_eq!(lines, vec!["e\u{301}".to_string(), String::new()]);
}

#[test]
fn bottom_form_wrap_skips_glyphs_wider_than_available_width() {
    let lines = bottom_form_wrap_logical_line("你A", 1);

    assert_eq!(lines, vec!["A".to_string(), String::new()]);
}

#[test]
fn truncate_from_left_keeps_combining_marks_on_tail() {
    assert_eq!(truncate_from_left_to_width("abce\u{301}", 3), "…ce\u{301}");
}

#[test]
fn embedded_thinking_renders_in_aux_details_without_raw_tags() {
    let app = build_view_model(ThreadMessage::new(
        MessageRole::Agent,
        "<think>Let me review the project structure first.</think>\n\nI've finished reviewing the main modules.",
    ));

    let lines = render_text_lines(render_message_lines(&app, &app.messages[0], 0));
    let thinking_idx = lines
        .iter()
        .position(|line| line.contains("Let me review the project structure first."))
        .expect("embedded thinking line exists");
    let body_idx = lines
        .iter()
        .position(|line| line.contains("I've finished reviewing the main modules."))
        .expect("body line exists");

    assert!(thinking_idx < body_idx);
    assert!(lines.iter().all(|line| !line.contains("<think>")));
    assert!(lines.iter().all(|line| !line.contains("</think>")));
}

fn render_cached_history_lines(app: &TuiViewModel<'_>, width: u16) -> Vec<String> {
    let mut cache = ConversationRenderCache::default();
    let cached = build_wrapped_history_cached(app, width, &mut cache);
    render_text_lines(cached.slice_visual_lines(0, cached.total_visual_lines, None))
}

#[test]
fn late_inner_tool_card_appends_but_renders_under_its_execute() {
    let tool_block = |tool_call_id: &str, parent: Option<&str>, tool_name: &str| ToolUiBlock {
        parent_tool_call_id: parent.map(str::to_string),
        provider_tool_label: None,
        tool_call_id: Some(tool_call_id.to_string()),
        tool_name: tool_name.to_string(),
        phase: ToolUiPhase::Succeeded,
        headline: "Done".to_string(),
        detail_lines: Vec::new(),
        image_paths: Vec::new(),
        video_paths: Vec::new(),
        args_excerpt: None,
        output_excerpt: None,
        metadata: Default::default(),
        suppress_expand: None,
    };
    let mut app = build_view_model(ThreadMessage::with_tool_block(
        MessageRole::Agent,
        String::new(),
        tool_block("exec-1", None, "execute"),
    ));
    app.messages.to_mut().push(ThreadMessage::new(
        MessageRole::Agent,
        "Later assistant reply".to_string(),
    ));
    crate::host_runtime::upsert_tool_message(
        app.messages.to_mut(),
        ThreadMessage::with_tool_block(
            MessageRole::Agent,
            String::new(),
            tool_block("exec-1#cm1", Some("exec-1"), "read_file"),
        ),
        true,
    );

    assert_eq!(
        app.messages[1].content, "Later assistant reply",
        "inner card must not shift later message indices"
    );
    let lines = render_cached_history_lines(&app, 80);
    let inner_row = lines
        .iter()
        .position(|line| line.starts_with("  │ [tool] read_file"))
        .expect("inner card renders nested");
    let reply_row = lines
        .iter()
        .position(|line| line.contains("Later assistant reply"))
        .expect("later reply renders");
    assert!(
        inner_row < reply_row,
        "inner card should render under its execute: {lines:#?}"
    );
}

#[test]
fn shell_tool_cards_render_parsed_multiline_output_without_raw_json() {
    let failed_json = serde_json::json!({
        "terminal": "zsh",
        "workspace": "/repo",
        "command": "cargo test",
        "exitCode": 101,
        "output": "error: missing field\n  --> src/main.rs:42\n",
        "truncated": true,
    })
    .to_string();
    let failed_req = crate::host_runtime::ToolUiRequest::new(
        "shell",
        serde_json::json!({ "command": "cargo test" }),
    );
    let failed_block = crate::host_runtime::tool_failed_block(
        "shell",
        Some("sh-fail"),
        Some(&failed_req),
        "Tool execution failed",
        &failed_json,
    );

    let failed_app = build_view_model(ThreadMessage::with_tool_block(
        MessageRole::Agent,
        crate::host_runtime::format_tool_failed_message("shell", &failed_json),
        failed_block,
    ));
    // Failed cards auto-expand even when show_aux_details is false.
    let failed_lines = render_cached_history_lines(&failed_app, 100);
    assert!(
        failed_lines
            .iter()
            .any(|line| line.contains("Command: cargo test")),
        "missing command detail: {failed_lines:#?}"
    );
    assert!(
        failed_lines
            .iter()
            .any(|line| line.contains("Exit code: 101")),
        "missing exit code detail: {failed_lines:#?}"
    );
    assert!(
        failed_lines
            .iter()
            .any(|line| line.contains("Output was truncated.")),
        "missing truncation detail: {failed_lines:#?}"
    );
    assert!(
        failed_lines
            .iter()
            .any(|line| line.contains("error: missing field")),
        "missing first output line: {failed_lines:#?}"
    );
    assert!(
        failed_lines
            .iter()
            .any(|line| line.contains("--> src/main.rs:42")),
        "missing second output line: {failed_lines:#?}"
    );
    assert!(
        failed_lines
            .iter()
            .all(|line| !line.contains("\"terminal\"") && !line.contains("\"exitCode\"")),
        "raw ShellToolResult JSON leaked into failed card: {failed_lines:#?}"
    );

    let ok_json = serde_json::json!({
        "terminal": "zsh",
        "workspace": "/repo",
        "command": "printf 'one\\ntwo\\n'",
        "exitCode": 0,
        "output": "one\ntwo\n",
    })
    .to_string();
    let ok_req = crate::host_runtime::ToolUiRequest::new(
        "shell",
        serde_json::json!({ "command": "printf 'one\\ntwo\\n'" }),
    );
    let ok_block =
        crate::host_runtime::build_tool_result_block(&ok_req, "shell", Some("sh-ok"), &ok_json);
    let mut ok_app = build_view_model(ThreadMessage::with_tool_block(
        MessageRole::Agent,
        crate::host_runtime::format_tool_ui_message(&ok_req, "shell", &ok_json),
        ok_block,
    ));
    ok_app.show_aux_details = true;
    let ok_lines = render_cached_history_lines(&ok_app, 100);
    assert!(
        ok_lines.iter().any(|line| line.trim_end().ends_with("one")),
        "missing first succeeded output line: {ok_lines:#?}"
    );
    assert!(
        ok_lines.iter().any(|line| line.trim_end().ends_with("two")),
        "missing second succeeded output line: {ok_lines:#?}"
    );
    assert!(
        ok_lines
            .iter()
            .all(|line| !line.contains("\"terminal\"") && !line.contains("\"workspace\"")),
        "raw ShellToolResult JSON leaked into succeeded card: {ok_lines:#?}"
    );
}

#[test]
fn conversation_render_cache_reuses_settled_messages_while_tail_streams() {
    let mut app = build_view_model(ThreadMessage::new(MessageRole::User, "Question 1"));
    app.messages
        .to_mut()
        .push(ThreadMessage::new(MessageRole::Agent, "Settled answer 1"));
    app.messages
        .to_mut()
        .push(ThreadMessage::new(MessageRole::User, "Question 2"));
    app.messages
        .to_mut()
        .push(ThreadMessage::new(MessageRole::Agent, "Streaming"));
    app.pending_response_active = true;
    app.pending_assistant_msg_index = Some(3);

    let mut cache = ConversationRenderCache::default();
    let first = build_wrapped_history_cached(&app, 80, &mut cache);
    assert_eq!(
        cache.settled_block_builds, 3,
        "initial render builds 3 settled blocks"
    );
    assert!(first.total_visual_lines >= 4);

    for step in 1..=5 {
        app.messages.to_mut()[3]
            .content
            .push_str(&format!(" delta-{step}"));
        let updated = build_wrapped_history_cached(&app, 80, &mut cache);
        assert!(updated.total_visual_lines >= first.total_visual_lines);
    }

    assert_eq!(
        cache.settled_block_builds, 3,
        "settled messages must not be rebuilt during streaming tail updates"
    );
}

#[test]
fn plain_history_rows_selection_matches_visual_lines() {
    let mut app = build_view_model(ThreadMessage::new(MessageRole::User, "Hello world"));
    app.messages.to_mut().push(ThreadMessage::new(
        MessageRole::Agent,
        "Second message with **bold** text",
    ));
    let mut cache = ConversationRenderCache::default();
    let cached = build_wrapped_history_cached(&app, 40, &mut cache);
    let rendered_plain =
        render_text_lines(cached.slice_visual_lines(0, cached.total_visual_lines, None));
    let plain_rows = cached.plain_rows();
    assert_eq!(plain_rows.len(), rendered_plain.len());
    for (idx, expected) in rendered_plain.iter().enumerate() {
        assert_eq!(plain_rows.get_row(idx), Some(expected.as_str()));
    }
    let sel = normalize_selection(
        CellPointer { line: 0, col: 2 },
        CellPointer {
            line: rendered_plain.len().saturating_sub(1),
            col: 8,
        },
    );
    assert_eq!(
        plain_rows.selection_plain_text(sel),
        crate::conversation_select::selection_plain_text(&rendered_plain, sel)
    );
}

#[test]
fn draw_ui_renders_wrapped_continuation_lines_without_right_edge_clipping() {
    use ratatui::{Terminal, backend::TestBackend};

    let long_prompt = "alpha beta gamma delta epsilon zeta tailtoken";
    let app = build_view_model(ThreadMessage::new(MessageRole::User, long_prompt));
    let mut runtime = UiRuntimeState::default();
    let mut terminal = Terminal::new(TestBackend::new(22, 14)).expect("test terminal");
    let mut feedback = UiRenderFeedback::default();

    terminal
        .draw(|frame| {
            feedback = draw_ui(frame, &app, &mut runtime);
        })
        .expect("draw_ui succeeds");

    let panel = feedback
        .conversation_panel
        .expect("conversation panel feedback");
    let buf = terminal.backend().buffer();
    let mut rendered_rows = Vec::new();
    for y in panel.hit.y..panel.hit.y.saturating_add(panel.hit.h) {
        let mut row = String::new();
        for x in panel.hit.x..panel.hit.x.saturating_add(panel.hit.w) {
            row.push_str(buf[(x, y)].symbol());
        }
        rendered_rows.push(row.replace('\u{00a0}', " ").trim_end().to_string());
    }

    assert!(
        panel.plain_rows.len() >= 2,
        "expected prompt to wrap onto continuation lines: {:?}",
        (0..panel.plain_rows.len())
            .filter_map(|i| panel.plain_rows.get_row(i))
            .collect::<Vec<_>>()
    );
    for idx in 0..panel.plain_rows.len() {
        let plain = panel.plain_rows.get_row(idx).unwrap();
        assert!(
            UnicodeWidthStr::width(plain) <= usize::from(panel.hit.w),
            "plain row {idx} overflowed panel width {}: {plain:?}",
            panel.hit.w
        );
        if idx >= panel.hit.scroll && idx < panel.hit.scroll + usize::from(panel.hit.h) {
            let screen_row = &rendered_rows[idx - panel.hit.scroll];
            assert_eq!(
                screen_row,
                plain.trim_end(),
                "rendered buffer row {idx} clipped or diverged from wrapped plain row"
            );
        }
    }
    assert!(
        rendered_rows.iter().any(|row| row.contains("tailtoken")),
        "trailing token was clipped from rendered buffer: {rendered_rows:#?}"
    );
}

fn test_marketplace_view() -> MarketplaceViewModel {
    MarketplaceViewModel {
        step: crate::view::MarketplaceFlowStep::CatalogPicker,
        error: None,
        sources: vec![],
        active_source_index: 0,
        detail: None,
        slash: crate::view::SlashFlowView {
            search: None,
            empty_text: "No marketplace entries".to_string(),
            selected_index: 0,
            items: vec![],
            compact_items: false,
        },
    }
}

fn buffer_rows(buf: &ratatui::buffer::Buffer) -> Vec<String> {
    (0..buf.area.height)
        .map(|y| {
            (0..buf.area.width)
                .map(|x| buf[(x, y)].symbol())
                .collect::<String>()
        })
        .collect()
}

#[test]
fn fullscreen_fork_picker_suppresses_suggestions_and_shows_fork_footer() {
    let mut app = build_view_model(ThreadMessage::new(MessageRole::Agent, "Assistant reply"));
    app.fork_picker = Some(crate::view::ForkPickerView {
        selected_message_id: 1,
        selectable_message_ids: vec![1],
    });
    app.input_suggestion_kind = Some(InputSuggestionKind::Slash);
    app.slash_suggestions = Cow::Owned(vec![InputSuggestion::simple("/unique-stale-suggestion")]);

    let backend = ratatui::backend::TestBackend::new(120, 20);
    let mut terminal = ratatui::Terminal::new(backend).expect("test terminal");
    let mut runtime = UiRuntimeState::placeholder();
    terminal
        .draw(|frame| {
            draw_ui(frame, &app, &mut runtime);
        })
        .expect("draw fullscreen fork picker");

    let rows = buffer_rows(terminal.backend().buffer());
    assert!(
        rows.iter()
            .all(|row| !row.contains("/unique-stale-suggestion")),
        "suggestions must stay hidden while /fork picker is active: {rows:#?}"
    );
    let fork_hint = rust_i18n::t!("ui.footer.fork_hint").into_owned();
    assert!(
        rows.iter().any(|row| row.contains(&fork_hint)),
        "expected fork footer hint {fork_hint:?} to remain visible: {rows:#?}"
    );
}

#[test]
fn narrow_history_renders_markdown_table_without_splitting_borders() {
    let table = "| Tool | Description |\n| --- | --- |\n| **shell** | Executes workspace commands with `stdio` capture |";
    let app = build_view_model(ThreadMessage::new(MessageRole::Agent, table));
    let lines = render_cached_history_lines(&app, 38);

    let top_borders: Vec<&String> = lines.iter().filter(|l| l.contains('┌')).collect();
    let bottom_borders: Vec<&String> = lines.iter().filter(|l| l.contains('└')).collect();
    assert_eq!(
        top_borders.len(),
        1,
        "expected 1 intact top border: {lines:#?}"
    );
    assert_eq!(
        bottom_borders.len(),
        1,
        "expected 1 intact bottom border: {lines:#?}"
    );
    assert!(
        top_borders[0].trim_end().ends_with('┐'),
        "top border was shattered by WordWrapper: {lines:#?}"
    );
    assert!(
        bottom_borders[0].trim_end().ends_with('┘'),
        "bottom border was shattered by WordWrapper: {lines:#?}"
    );
    for line in &lines {
        assert!(
            UnicodeWidthStr::width(line.as_str()) <= 38,
            "visual line exceeded viewport width 38: {line:?}"
        );
    }
}

#[test]
fn message_ranges_record_visual_row_bounds_for_wrapped_history() {
    let mut app = build_view_model(ThreadMessage::new(
        MessageRole::User,
        "First prompt that wraps across multiple visual rows on a narrow viewport",
    ));
    app.history_truncated_before = 3;
    app.messages.to_mut().push(ThreadMessage::new(
        MessageRole::Agent,
        "Long assistant response alpha beta gamma delta epsilon zeta eta theta iota kappa lambda",
    ));
    app.messages.to_mut().push(ThreadMessage::new(
        MessageRole::User,
        "Second user target marker",
    ));

    let mut cache = ConversationRenderCache::default();
    let wrapped = build_wrapped_history_cached(&app, 24, &mut cache);
    let plain_rows = wrapped.plain_rows();

    assert_eq!(wrapped.message_ranges.len(), 3);
    let first = wrapped.message_ranges[0];
    let second = wrapped.message_ranges[1];
    let third = wrapped.message_ranges[2];

    assert_eq!(first.message_id, 4);
    assert_eq!(second.message_id, 5);
    assert_eq!(third.message_id, 6);

    // Every range must cover multiple visual rows when wrapped and align exactly with plain_rows.
    assert!(
        first.end_line > first.start_line,
        "first message wrapped across multiple visual rows: {first:?}"
    );
    assert!(
        second.end_line > second.start_line,
        "second message wrapped across multiple visual rows: {second:?}"
    );
    assert_eq!(
        third.start_line,
        second.end_line + 2,
        "third message must start after wrapped second message and blank separator: {second:?} -> {third:?}"
    );
    assert!(
        third.end_line < wrapped.total_visual_lines,
        "third range must stay within total visual lines"
    );

    let first_start = plain_rows.get_row(first.start_line).unwrap();
    assert!(
        first_start.contains("First prompt"),
        "expected first message at visual row {}, got {first_start:?}",
        first.start_line
    );
    let third_start = plain_rows.get_row(third.start_line).unwrap();
    assert!(
        third_start.contains("Second user"),
        "expected third message at visual row {}, got {third_start:?}",
        third.start_line
    );
}

#[test]
fn fullscreen_marketplace_clears_bottom_row_and_hides_footer_and_suggestions() {
    let mut app = build_view_model(ThreadMessage::new(MessageRole::Agent, "Hello"));
    app.marketplace_view = Some(test_marketplace_view());
    app.input_suggestion_kind = Some(InputSuggestionKind::Slash);
    app.slash_suggestions = Cow::Owned(vec![InputSuggestion::simple("/stale-cmd")]);

    let backend = ratatui::backend::TestBackend::new(80, 20);
    let mut terminal = ratatui::Terminal::new(backend).expect("test terminal");
    let mut runtime = UiRuntimeState::placeholder();
    terminal
        .draw(|frame| {
            // Pre-fill the bottom row to simulate stale cells from a previous frame.
            let bottom = Rect::new(0, 19, 80, 1);
            frame.render_widget(Paragraph::new("STALE_BOTTOM_ARTIFACT"), bottom);
            draw_ui(frame, &app, &mut runtime);
        })
        .expect("draw fullscreen marketplace");

    let rows = buffer_rows(terminal.backend().buffer());
    assert!(
        !rows[19].contains("STALE_BOTTOM_ARTIFACT"),
        "bottom row must not retain stale uncleared cells under marketplace: {:?}",
        rows[19]
    );
    assert!(
        rows.iter().all(|row| !row.contains("/stale-cmd")),
        "suggestions must stay hidden under marketplace: {rows:#?}"
    );
    assert!(
        rows.iter()
            .any(|row| row.contains("No marketplace entries")),
        "marketplace content should render: {rows:#?}"
    );
}

#[test]
fn inline_marketplace_hides_footer_and_suggestions_consistently_with_fullscreen() {
    let mut app = build_view_model(ThreadMessage::new(MessageRole::Agent, "Hello"));
    app.inline_mode = true;
    app.marketplace_view = Some(test_marketplace_view());
    app.input_suggestion_kind = Some(InputSuggestionKind::Slash);
    app.slash_suggestions = Cow::Owned(vec![InputSuggestion::simple("/stale-inline")]);

    let flags = SurfaceFlags::from_view_model(&app);
    assert!(flags.show_marketplace);
    assert!(!flags.show_suggestions);
    assert!(!flags.show_footer());

    let layout = measure_inline_chrome(&app, 80, 20, 1, &flags);
    assert_eq!(layout.footer_h, 0, "inline marketplace must hide footer");
    assert!(
        layout.overlay_h > 0,
        "inline marketplace must reserve overlay height"
    );

    let backend = ratatui::backend::TestBackend::new(80, 20);
    let mut terminal = ratatui::Terminal::new(backend).expect("test terminal");
    let mut runtime = UiRuntimeState::placeholder();
    terminal
        .draw(|frame| {
            draw_ui(frame, &app, &mut runtime);
        })
        .expect("draw inline marketplace");

    let rows = buffer_rows(terminal.backend().buffer());
    let mode_label = rust_i18n::t!("ui.footer.mode.agent").into_owned();
    assert!(
        rows.iter().all(|row| !row.contains(&mode_label)),
        "inline marketplace should not render footer mode label: {rows:#?}"
    );
    assert!(
        rows.iter().all(|row| !row.contains("/stale-inline")),
        "inline marketplace should not render suggestions: {rows:#?}"
    );
}

#[test]
fn input_block_height_caps_tall_multiline_input_to_viewport_and_max() {
    let mut app = build_view_model(ThreadMessage::new(MessageRole::Agent, "welcome"));
    let tall_prompt = (0..30)
        .map(|idx| format!("line-{idx:02}"))
        .collect::<Vec<_>>()
        .join("\n");
    app.input = Cow::Owned(tall_prompt);

    assert_eq!(input_block_height(&app, 40, 40), MAX_INPUT_BLOCK_HEIGHT);
    assert_eq!(input_block_height(&app, 40, 16), 8);
    assert_eq!(input_block_height(&app, 40, 5), 3);
    assert_eq!(input_block_height(&app, 40, 2), 2);
    assert_eq!(input_block_height(&app, 40, 0), 0);
}

#[test]
fn draw_ui_scrolls_capped_multiline_input_and_clamps_cursor_within_box() {
    use ratatui::{Terminal, backend::TestBackend};

    let tall_prompt = (0..30)
        .map(|idx| format!("line-{idx:02}"))
        .collect::<Vec<_>>()
        .join("\n");
    let mut app = build_view_model(ThreadMessage::new(MessageRole::Agent, "HISTORY_VISIBLE"));
    app.input = Cow::Owned(tall_prompt);
    app.input_cursor = app.input.chars().count();

    let mut runtime = UiRuntimeState::default();
    let mut terminal = Terminal::new(TestBackend::new(40, 24)).expect("test terminal");
    let mut feedback = UiRenderFeedback::default();

    terminal
        .draw(|frame| {
            feedback = draw_ui(frame, &app, &mut runtime);
        })
        .expect("draw_ui succeeds");

    let panel_hit = feedback
        .conversation_panel
        .as_ref()
        .expect("conversation panel must stay visible")
        .hit;
    assert!(
        panel_hit.h >= 8,
        "capped input must leave viewport space for conversation history, got h={}",
        panel_hit.h
    );

    let buf_text = |terminal: &Terminal<TestBackend>| -> String {
        let buf = terminal.backend().buffer();
        let mut out = String::new();
        for y in 0..buf.area.height {
            for x in 0..buf.area.width {
                out.push_str(buf[(x, y)].symbol());
            }
            out.push('\n');
        }
        out
    };

    let screen = buf_text(&terminal);
    assert!(
        screen.contains("HISTORY_VISIBLE"),
        "conversation history missing:\n{screen}"
    );
    assert!(
        screen.contains("line-29"),
        "active cursor line should be scrolled into view:\n{screen}"
    );
    assert!(
        !screen.contains("line-00"),
        "scrolled input should hide earliest lines when cursor is at bottom:\n{screen}"
    );

    let cursor_end = terminal.get_cursor_position().expect("cursor position set");
    assert!(
        cursor_end.y > panel_hit.y + panel_hit.h && cursor_end.y < 24 - 1,
        "cursor y must stay inside input inner bounds, got {cursor_end:?} with panel={panel_hit:?}"
    );
    assert!(
        cursor_end.x >= 1 && cursor_end.x < 39,
        "cursor x must stay inside input inner bounds, got {cursor_end:?}"
    );

    // Move cursor to top line and ensure input scrolls back up.
    app.input_cursor = 0;
    terminal
        .draw(|frame| {
            feedback = draw_ui(frame, &app, &mut runtime);
        })
        .expect("draw_ui at top succeeds");
    let top_screen = buf_text(&terminal);
    assert!(
        top_screen.contains("line-00"),
        "top line should be visible when cursor returns to start:\n{top_screen}"
    );
    let cursor_top = terminal
        .get_cursor_position()
        .expect("top cursor position set");
    assert!(
        cursor_top.y < cursor_end.y,
        "cursor at top ({cursor_top:?}) should be above bottom cursor ({cursor_end:?})"
    );

    // Degenerate 2-row terminal must not panic or place cursor out of bounds.
    let mut tiny = Terminal::new(TestBackend::new(40, 2)).expect("tiny terminal");
    tiny.draw(|frame| {
        let _ = draw_ui(frame, &app, &mut runtime);
    })
    .expect("tiny draw_ui succeeds");
}

#[test]
fn inline_mode_caps_tall_input_without_crushing_overlay() {
    use ratatui::{Terminal, backend::TestBackend};

    let tall_prompt = (0..30)
        .map(|idx| format!("line-{idx:02}"))
        .collect::<Vec<_>>()
        .join("\n");
    let mut app = build_view_model(ThreadMessage::new(MessageRole::Agent, "welcome"));
    app.inline_mode = true;
    app.input = Cow::Owned(tall_prompt);
    app.input_cursor = app.input.chars().count();
    app.input_suggestion_kind = Some(InputSuggestionKind::Slash);
    app.slash_suggestions = Cow::Owned(vec![InputSuggestion {
        label: "/help".to_string(),
        replacement: "/help".to_string(),
        summary: "Show available commands".to_string(),
        details: Vec::new(),
    }]);

    let flags = SurfaceFlags::from_view_model(&app);
    let layout = measure_inline_chrome(&app, 40, 16, 0, &flags);
    assert!(
        layout.input_height <= 8,
        "inline input height should stay capped on 16-row viewport, got {}",
        layout.input_height
    );
    assert!(
        layout.overlay_h > 0,
        "inline overlay must not be crushed to 0 rows by tall input, got {}",
        layout.overlay_h
    );

    let mut runtime = UiRuntimeState::default();
    let needed = inline_needed_viewport_height(&app, 40, 16, &mut runtime);
    assert!(needed <= 16);
    let redrawn = measure_inline_chrome(&app, 40, needed, 0, &flags);
    assert_eq!(
        redrawn.input_height, layout.input_height,
        "inline layout must be idempotent at needed height"
    );
    assert_eq!(redrawn.overlay_h, layout.overlay_h);

    let mut terminal = Terminal::new(TestBackend::new(40, needed)).expect("inline terminal");
    terminal
        .draw(|frame| {
            let _ = draw_ui(frame, &app, &mut runtime);
        })
        .expect("inline draw_ui succeeds");

    let buf = terminal.backend().buffer();
    let mut screen = String::new();
    for y in 0..buf.area.height {
        for x in 0..buf.area.width {
            screen.push_str(buf[(x, y)].symbol());
        }
        screen.push('\n');
    }
    assert!(
        screen.contains("line-29"),
        "active cursor line must be visible in inline mode:\n{screen}"
    );
    assert!(
        screen.contains("/help"),
        "suggestion overlay must remain visible in inline mode:\n{screen}"
    );
    let cursor = terminal
        .get_cursor_position()
        .expect("inline cursor position set");
    assert!(
        cursor.y < needed && cursor.x >= 1 && cursor.x < 39,
        "inline cursor out of bounds: {cursor:?} in 40x{needed}"
    );
}

#[test]
fn input_cursor_diagnostics_log_only_metadata_without_plaintext_preview() {
    let line = format_input_cursor_diagnostics(64, 32, 80, 2, 10, 3);
    assert!(line.contains("chars=64"));
    assert!(line.contains("cursor=32"));
    assert!(line.contains("width=80"));
    assert!(line.contains("row=2"));
    assert!(line.contains("col=10"));
    assert!(line.contains("visual_lines=3"));
    assert!(!line.contains("preview="));
}

#[test]
fn slice_styled_runs_skips_combining_marks_and_pads_split_wide_cells() {
    use ratatui::style::Style;

    let combining = vec![("ae\u{0301}bc".to_string(), Style::default())];
    let sliced = slice_styled_runs_from_display_column(&combining, 2, 2);
    let text: String = sliced.iter().map(|s| s.content.as_ref()).collect();
    assert_eq!(text, "bc");

    let cjk = vec![("你好ab".to_string(), Style::default())];
    let split = slice_styled_runs_from_display_column(&cjk, 1, 4);
    let split_text: String = split.iter().map(|s| s.content.as_ref()).collect();
    assert_eq!(split_text, " 好a");
    assert_eq!(UnicodeWidthStr::width(split_text.as_str()), 4);

    let family = "\u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}";
    let zwj = vec![(format!("{family}xy"), Style::default())];
    let split_zwj = slice_styled_runs_from_display_column(&zwj, 1, 3);
    let split_zwj_text: String = split_zwj.iter().map(|s| s.content.as_ref()).collect();
    assert_eq!(split_zwj_text, " xy");
}

#[test]
fn truncate_helpers_preserve_combining_marks_and_zwj_graphemes() {
    let family = "\u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}";
    // Combining mark belonging to a dropped base char must not attach to the ellipsis.
    assert_eq!(truncate_from_left_to_width("ae\u{0301}bc", 3), "…bc");
    assert_eq!(
        truncate_from_left_to_width(&format!("ab{family}y"), 4),
        format!("…{family}y")
    );
    assert_eq!(truncate_from_left_to_width(&format!("x{family}y"), 3), "…y");
    assert_eq!(
        truncate_to_width(&format!("{family}abc"), 3),
        format!("{family}…")
    );
    assert_eq!(truncate_to_width(&format!("{family}abc"), 2), "…");
}

#[test]
fn wrap_editor_text_lines_syncs_zwj_vs16_and_keeps_wide_chars_at_width_one() {
    let family = "\u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}";
    let warn = "\u{26A0}\u{FE0F}";

    let zwj_text = format!("{family}ab");
    assert_eq!(
        wrap_editor_text_lines(&zwj_text, 4),
        vec![format!("{family}ab"), String::new()]
    );
    assert_eq!(wrapped_text_cursor_position(&zwj_text, 4), (1, 0));

    let vs16_text = format!("{warn}{warn}{warn}");
    assert_eq!(
        wrap_editor_text_lines(&vs16_text, 4),
        vec![format!("{warn}{warn}"), warn.to_string()]
    );
    assert_eq!(wrapped_text_cursor_position(&vs16_text, 4), (1, 2));

    // At width 1, wide characters must not be silently dropped.
    assert_eq!(
        wrap_editor_text_lines("你A", 1),
        vec!["你".to_string(), "A".to_string(), String::new()]
    );
}

#[test]
fn slice_row_by_display_cols_keeps_trailing_combining_marks_and_matches_zwj_selection() {
    let family = "\u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}";

    assert_eq!(
        crate::conversation_select::slice_row_by_display_cols("cafe\u{0301}", 0, 4),
        "cafe\u{0301}"
    );
    assert_eq!(
        crate::conversation_select::slice_row_by_display_cols(&format!("{family}ab"), 2, 4),
        "ab"
    );
    assert_eq!(
        crate::conversation_select::slice_row_by_display_cols(&format!("{family}ab"), 1, 3),
        format!("{family}a")
    );

    // End-to-end parity: highlighted graphemes in wrapped lines match copied plain text.
    let sample = format!("{family} cafe\u{0301} 你好");
    let sel = normalize_selection(
        CellPointer { line: 0, col: 3 },
        CellPointer { line: 0, col: 9 },
    );
    let (highlighted, plain_rows) =
        flatten_wrapped_history(vec![Line::from(sample)], 40, Some(sel));
    let reversed_text: String = highlighted[0]
        .spans
        .iter()
        .filter(|span| span.style.add_modifier.contains(Modifier::REVERSED))
        .map(|span| span.content.as_ref())
        .collect();
    let copied = crate::conversation_select::selection_plain_text(&plain_rows, sel);
    assert_eq!(copied, reversed_text);
    assert!(copied.contains("cafe\u{0301}"));
}

#[test]
fn todo_strip_line_count_and_cursor_align_for_expanded_collapsed_and_empty_states() {
    use crate::view::{TodoStripItemView, TodoStripView};
    use ratatui::{Terminal, backend::TestBackend};

    let mut app = build_view_model(ThreadMessage::new(MessageRole::Agent, "welcome"));
    app.input = Cow::Borrowed("typed-here");
    app.input_cursor = app.input.chars().count();

    // Empty todo strip (both collapsed and expanded) emits 0 strip lines.
    for expanded in [false, true] {
        app.todo_strip = Some(TodoStripView {
            items: Vec::new(),
            completed_count: 0,
            expanded,
        });
        let lines = render_text_lines(build_input_lines(&app, 40, false));
        assert_eq!(lines, vec!["typed-here"]);
        assert_eq!(input_block_height(&app, 40, 24), 3);
        assert_eq!(input_cursor_position(&app, 40), (0, 10));
    }

    // Expanded todo strip with 2 items emits 2 strip lines + 1 input line = 3 content lines (height 5).
    app.todo_strip = Some(TodoStripView {
        items: vec![
            TodoStripItemView {
                title: "First finished task".to_string(),
                status: "completed".to_string(),
            },
            TodoStripItemView {
                title: "Current active task".to_string(),
                status: "in_progress".to_string(),
            },
        ],
        completed_count: 1,
        expanded: true,
    });
    let expanded_lines = render_text_lines(build_input_lines(&app, 40, false));
    assert_eq!(expanded_lines.len(), 3);
    assert_eq!(input_block_height(&app, 40, 24), 5);
    assert_eq!(input_cursor_position(&app, 40), (2, 10));

    // Verify rendered cursor lands directly on the row displaying "typed-here", not on the border.
    let mut runtime = UiRuntimeState::default();
    let mut terminal = Terminal::new(TestBackend::new(40, 14)).expect("test terminal");
    terminal
        .draw(|frame| {
            let _ = draw_ui(frame, &app, &mut runtime);
        })
        .expect("draw_ui succeeds");
    let cursor = terminal.get_cursor_position().expect("cursor position set");
    let buf = terminal.backend().buffer();
    let mut cursor_row_text = String::new();
    for x in 0..buf.area.width {
        cursor_row_text.push_str(buf[(x, cursor.y)].symbol());
    }
    assert!(
        cursor_row_text.contains("typed-here"),
        "cursor row {} should display input text, got {cursor_row_text:?}",
        cursor.y
    );

    // Collapsed todo strip shows first non-completed item with localized label.
    app.todo_strip.as_mut().unwrap().expanded = false;
    let collapsed_lines = render_text_lines(build_input_lines(&app, 40, false));
    assert_eq!(collapsed_lines.len(), 2);
    assert_eq!(input_block_height(&app, 40, 24), 4);
    assert_eq!(input_cursor_position(&app, 40), (1, 10));
    assert!(
        collapsed_lines[0].contains("Current active task"),
        "collapsed strip should show first non-completed item, got {:?}",
        collapsed_lines[0]
    );
    assert!(
        !collapsed_lines[0].contains("First finished task"),
        "collapsed strip should not show stale completed item: {:?}",
        collapsed_lines[0]
    );
    assert!(collapsed_lines[0].ends_with("1/2"));
    assert_eq!(t!("ui.input.todo_label", locale = "en-US"), "TODO");
    assert_eq!(t!("ui.input.todo_label", locale = "zh-Hans-CN"), "待办");

    // When all items are completed, collapsed strip falls back to the last item.
    app.todo_strip = Some(TodoStripView {
        items: vec![
            TodoStripItemView {
                title: "Step one".to_string(),
                status: "completed".to_string(),
            },
            TodoStripItemView {
                title: "Step two".to_string(),
                status: "completed".to_string(),
            },
        ],
        completed_count: 2,
        expanded: false,
    });
    let all_done_lines = render_text_lines(build_input_lines(&app, 40, false));
    assert_eq!(all_done_lines.len(), 2);
    assert!(all_done_lines[0].contains("Step two"));
    assert!(all_done_lines[0].ends_with("2/2"));
}

#[test]
fn primary_and_body_styles_use_terminal_default_color_for_light_terminals() {
    assert_eq!(conversation_body_text_style().fg, Some(Color::Reset));
    assert_eq!(
        input_text_style(false, MainInputMode::Agent, false).fg,
        Some(Color::Reset)
    );
    assert_eq!(inline_picker_text_style(true).fg, Some(Color::Reset));
    assert!(
        inline_picker_text_style(true)
            .add_modifier
            .contains(Modifier::BOLD)
    );
    assert_eq!(bottom_form_field_style(true).fg, Some(Color::Reset));
}

#[test]
fn no_color_strips_cell_colors_while_preserving_structural_modifiers() {
    struct NoColorGuard;
    impl Drop for NoColorGuard {
        fn drop(&mut self) {
            set_no_color_test_override(None);
        }
    }

    let mut app = build_view_model(ThreadMessage::new(
        MessageRole::Agent,
        "# Heading\n\nBody with `code` and **bold**.",
    ));
    app.approval_level = crate::ports::ApprovalLevel::BypassApproval;
    app.input = Cow::Borrowed("prompt");
    app.input_cursor = app.input.chars().count();

    set_no_color_test_override(Some(true));
    let _guard = NoColorGuard;

    let backend = ratatui::backend::TestBackend::new(80, 12);
    let mut terminal = ratatui::Terminal::new(backend).expect("test terminal");
    let mut runtime = UiRuntimeState::placeholder();
    terminal
        .draw(|frame| {
            draw_ui(frame, &app, &mut runtime);
        })
        .expect("draw with NO_COLOR");

    let buf = terminal.backend().buffer();
    for cell in &buf.content {
        assert_eq!(cell.fg, Color::Reset, "fg must be Reset under NO_COLOR");
        assert_eq!(cell.bg, Color::Reset, "bg must be Reset under NO_COLOR");
    }
    assert!(
        buf.content
            .iter()
            .any(|cell| cell.modifier.contains(Modifier::BOLD)),
        "structural BOLD modifier should remain under NO_COLOR"
    );
}

#[test]
fn narrow_footer_prioritizes_mode_and_approval_with_accent_over_long_model_name() {
    let mut app = build_view_model(ThreadMessage::new(MessageRole::Agent, "hi"));
    app.approval_level = crate::ports::ApprovalLevel::BypassApproval;
    let long_model = "provider/extremely-long-custom-model-identifier-2026";
    app.config.to_mut().active_model = crate::model_registry::ModelRef {
        provider_id: "custom".to_string(),
        name: long_model.to_string(),
    };

    let expected_accent = approval_level_accent_color(app.approval_level);
    assert!(
        expected_accent.is_some(),
        "BypassApproval should carry a distinct accent color"
    );

    // Width where full left + full right cannot both fit, but left + truncated model can.
    let mid_line = build_footer_line(&app, 48);
    let mid_text: String = mid_line.spans.iter().map(|s| s.content.as_ref()).collect();
    let mode_label = rust_i18n::t!("ui.footer.mode.agent").into_owned();
    let approval_label = approval_level_label(app.approval_level);
    assert!(
        mid_text.contains(&mode_label),
        "mode must remain visible at width 48: {mid_text:?}"
    );
    assert!(
        mid_text.contains(&approval_label),
        "approval must remain visible at width 48: {mid_text:?}"
    );
    assert!(
        mid_line
            .spans
            .iter()
            .any(|s| s.content.contains(&approval_label) && s.style.fg == expected_accent),
        "approval accent color must survive right-side truncation: {mid_line:?}"
    );
    assert!(
        UnicodeWidthStr::width(mid_text.as_str()) <= 48,
        "footer exceeded width 48: {mid_text:?}"
    );

    // Very narrow width where left itself truncates: mode/approval still shown and accented.
    let narrow_line = build_footer_line(&app, 28);
    let narrow_text: String = narrow_line
        .spans
        .iter()
        .map(|s| s.content.as_ref())
        .collect();
    assert!(
        narrow_text.contains(&mode_label),
        "mode must remain visible at width 28: {narrow_text:?}"
    );
    assert!(
        narrow_line
            .spans
            .iter()
            .any(|s| s.style.fg == expected_accent),
        "approval accent color must survive left truncation: {narrow_line:?}"
    );
    assert!(
        UnicodeWidthStr::width(narrow_text.as_str()) <= 28,
        "footer exceeded width 28: {narrow_text:?}"
    );
}

#[test]
fn pending_aux_status_label_uses_localized_keys_for_default_thinking_and_compacting() {
    let thinking = PendingAssistantAux {
        kind: AssistantAuxKind::Thinking,
        status_text: "Thinking…".to_string(),
        detail_text: None,
    };
    let compacting = PendingAssistantAux {
        kind: AssistantAuxKind::Compacting,
        status_text: String::new(),
        detail_text: None,
    };

    assert_eq!(
        pending_aux_status_label(&thinking, 0, false),
        rust_i18n::t!("ui.aux.thinking_pending").into_owned()
    );
    assert_eq!(
        pending_aux_status_label(&compacting, 0, false),
        rust_i18n::t!("ui.aux.compacting_pending").into_owned()
    );
    assert_eq!(
        rust_i18n::t!("ui.aux.thinking_pending", locale = "zh-Hans-CN").as_ref(),
        "思考中…"
    );
    assert_eq!(
        rust_i18n::t!("ui.aux.compacting_pending", locale = "zh-Hans-CN").as_ref(),
        "压缩中…"
    );
}

#[test]
fn marketplace_catalog_renders_search_cursor_and_red_error_style() {
    use crate::view::{
        MarketplaceFlowStep, MarketplaceSourceTabView, MarketplaceViewModel, SlashFlowItemView,
        SlashFlowSearchView, SlashFlowView,
    };
    use ratatui::{Terminal, backend::TestBackend};

    let mut app = build_view_model(ThreadMessage::new(MessageRole::Agent, "welcome"));
    app.marketplace_view = Some(MarketplaceViewModel {
        step: MarketplaceFlowStep::CatalogPicker,
        error: Some("Failed to load catalog".to_string()),
        sources: vec![MarketplaceSourceTabView {
            label: "All".to_string(),
        }],
        active_source_index: 0,
        detail: None,
        slash: SlashFlowView {
            search: Some(SlashFlowSearchView {
                value: "demo".to_string(),
                placeholder: "Type to filter".to_string(),
            }),
            empty_text: "No extensions".to_string(),
            selected_index: 0,
            items: vec![SlashFlowItemView {
                label: "demo-ext".to_string(),
                summary: "Demo extension".to_string(),
                details: Vec::new(),
                disabled: false,
                muted: false,
            }],
            compact_items: false,
        },
    });

    let mut runtime = UiRuntimeState::default();
    let mut terminal = Terminal::new(TestBackend::new(60, 18)).expect("test terminal");
    terminal
        .draw(|frame| {
            let _ = draw_ui(frame, &app, &mut runtime);
        })
        .expect("draw_ui succeeds");

    let cursor = terminal
        .get_cursor_position()
        .expect("marketplace search cursor must be set");
    let buf = terminal.backend().buffer();
    let mut cursor_row = String::new();
    for x in 0..buf.area.width {
        cursor_row.push_str(buf[(x, cursor.y)].symbol());
    }
    assert!(
        cursor_row.contains("demo"),
        "cursor row {} should be the search line, got {cursor_row:?}",
        cursor.y
    );
    let demo_end_x = cursor_row
        .find("demo")
        .map(|byte_idx| UnicodeWidthStr::width(&cursor_row[..byte_idx]) + 4)
        .expect("demo offset") as u16;
    assert_eq!(cursor.x, demo_end_x, "cursor should sit right after query");

    // Verify error text is rendered with Color::Red foreground.
    let mut found_red_error = false;
    for y in 0..buf.area.height {
        let mut row = String::new();
        for x in 0..buf.area.width {
            row.push_str(buf[(x, y)].symbol());
        }
        if let Some(byte_idx) = row.find("Failed to load catalog") {
            let col = UnicodeWidthStr::width(&row[..byte_idx]) as u16;
            assert_eq!(
                buf[(col, y)].fg,
                Color::Red,
                "marketplace error should use Color::Red foreground"
            );
            found_red_error = true;
            break;
        }
    }
    assert!(found_red_error, "marketplace error line was not rendered");
}

#[test]
fn subagent_viewer_scrolls_approval_editor_clamps_cursor_wraps_footer_and_localizes_status() {
    use crate::view::{
        PendingSubagentApprovalView, SubagentApprovalInputView, SubagentSessionDetailView,
        SubagentSessionSummaryView,
    };
    use ratatui::{Terminal, backend::TestBackend};

    let view = SubagentSessionDetailView {
        summary: SubagentSessionSummaryView {
            session_id: "sub-1".to_string(),
            title: "Worker".to_string(),
            status: SubagentSessionStatus::Blocked,
            latest_message: Some("Waiting for approval".to_string()),
        },
        messages: vec![
            ThreadMessage::new(MessageRole::Agent, "history-line-1"),
            ThreadMessage::new(MessageRole::Agent, "history-line-2"),
            ThreadMessage::new(MessageRole::Agent, "history-line-3"),
            ThreadMessage::new(MessageRole::Agent, "history-line-4"),
            ThreadMessage::new(MessageRole::Agent, "history-line-5"),
            ThreadMessage::new(MessageRole::Agent, "history-line-6"),
            ThreadMessage::new(MessageRole::Agent, "history-line-7"),
        ],
        pending_aux: None,
        final_output: None,
        error: None,
    };
    let approval = PendingSubagentApprovalView {
        session_id: "sub-1".to_string(),
        session_title: "Worker".to_string(),
        tool_name: "shell".to_string(),
        prompt: "Run command?".to_string(),
    };
    let multiline_feedback = (0..10)
        .map(|i| format!("fb-{i:02}"))
        .collect::<Vec<_>>()
        .join("\n");
    let approval_input = SubagentApprovalInputView {
        cursor: multiline_feedback.chars().count(),
        value: multiline_feedback,
    };

    // 1. Multiline approval editor scrolls active cursor line into view and clamps cursor inside editor box.
    let mut terminal = Terminal::new(TestBackend::new(42, 18)).expect("test terminal");
    terminal
        .draw(|frame| {
            let _ = draw_subagent_viewer(
                frame,
                frame.area(),
                &view,
                0,
                false,
                Some(&approval),
                Some(&approval_input),
                0,
                crate::locale::TextDirection::Ltr,
            );
        })
        .expect("draw_subagent_viewer succeeds");

    let cursor = terminal
        .get_cursor_position()
        .expect("approval editor cursor set");
    let buf = terminal.backend().buffer();
    let mut screen = String::new();
    for y in 0..buf.area.height {
        for x in 0..buf.area.width {
            screen.push_str(buf[(x, y)].symbol());
        }
        screen.push('\n');
    }
    assert!(
        screen.contains("fb-09"),
        "active approval feedback line should be scrolled into view:\n{screen}"
    );
    // Footer occupies inner bottom 2 rows (y = 15..16) plus outer border (y = 17).
    // Approval editor border is at y = 14, so cursor.y must be <= 13 (strictly inside editor).
    assert!(
        cursor.y <= 13 && cursor.x >= 2 && cursor.x <= 39,
        "approval cursor overflowed into border/footer: {cursor:?}\n{screen}"
    );
    let mut cursor_row = String::new();
    for x in 0..buf.area.width {
        cursor_row.push_str(buf[(x, cursor.y)].symbol());
    }
    assert!(
        cursor_row.contains("fb-09"),
        "cursor row {} should match scrolled line fb-09, got {cursor_row:?}",
        cursor.y
    );

    // Footer wraps onto row 2 on narrow terminals so trailing hints remain visible.
    let footer_row_2: String = (0..buf.area.width).map(|x| buf[(x, 16)].symbol()).collect();
    assert!(
        !footer_row_2.trim().is_empty(),
        "narrow footer should wrap onto second footer row:\n{screen}"
    );

    // 2. When active approval clears while stale approval_input is passed, no blank approval gap is reserved.
    let mut no_approval_terminal = Terminal::new(TestBackend::new(42, 14)).expect("test terminal");
    no_approval_terminal
        .draw(|frame| {
            let _ = draw_subagent_viewer(
                frame,
                frame.area(),
                &view,
                0,
                false,
                None,
                Some(&approval_input),
                0,
                crate::locale::TextDirection::Ltr,
            );
        })
        .expect("draw_subagent_viewer without active approval succeeds");
    let no_app_buf = no_approval_terminal.backend().buffer();
    let mut no_app_screen = String::new();
    for y in 0..no_app_buf.area.height {
        for x in 0..no_app_buf.area.width {
            no_app_screen.push_str(no_app_buf[(x, y)].symbol());
        }
        no_app_screen.push('\n');
    }
    assert!(
        no_app_screen.contains("history-line-4") && no_app_screen.contains("history-line-7"),
        "history should reclaim approval editor space when active_approval is None:\n{no_app_screen}"
    );
    let row_above_footer: String = (0..no_app_buf.area.width)
        .map(|x| no_app_buf[(x, 10)].symbol())
        .collect();
    assert!(
        row_above_footer.contains("history-line-7"),
        "latest history row should sit directly above footer with no blank approval gap, got {row_above_footer:?}\n{no_app_screen}"
    );
    assert!(
        !no_app_screen.contains("fb-09"),
        "stale approval input must not render when active_approval is None"
    );

    // 3. Status badges are localized via CLI locale resources.
    assert_eq!(
        t!("tui.subagents.status.running", locale = "en-US"),
        "Running"
    );
    assert_eq!(
        t!("tui.subagents.status.completed", locale = "en-US"),
        "Completed"
    );
    assert_eq!(
        t!("tui.subagents.status.failed", locale = "en-US"),
        "Failed"
    );
    assert_eq!(
        t!("tui.subagents.status.blocked", locale = "en-US"),
        "Blocked"
    );
    assert_eq!(
        t!("tui.subagents.status.running", locale = "zh-Hans-CN"),
        "运行中"
    );
    assert_eq!(
        t!("tui.subagents.status.blocked", locale = "zh-Hans-CN"),
        "已阻塞"
    );
}

#[test]
fn running_tool_card_renders_streaming_output_even_when_aux_details_collapsed() {
    let block = ToolUiBlock {
        metadata: serde_json::Map::new(),
        tool_call_id: Some("shell-stream-1".to_string()),
        parent_tool_call_id: None,
        tool_name: "shell".to_string(),
        provider_tool_label: None,
        phase: ToolUiPhase::Running,
        headline: "Running shell".to_string(),
        detail_lines: vec!["cargo test".to_string()],
        image_paths: Vec::new(),
        video_paths: Vec::new(),
        args_excerpt: Some("{\"command\":\"cargo test\"}".to_string()),
        output_excerpt: Some("…\nrunning 3 tests\ntest ok".to_string()),
        suppress_expand: None,
    };
    let rendered = render_text_lines(render_tool_card_lines(Style::default(), &block, false));
    assert!(
        rendered.iter().any(|line| line.contains("running 3 tests")),
        "expected streaming shell output on running card, got: {rendered:?}"
    );
    assert!(
        !rendered.iter().any(|line| line.contains("\"command\"")),
        "args_excerpt should remain collapsed when show_aux_details is false"
    );
}

#[test]
fn footer_renders_context_usage_with_and_without_context_length() {
    let mut app = build_view_model(ThreadMessage::new(MessageRole::Agent, "hi"));
    let mut cfg = AppConfig {
        active_model: crate::model_registry::ModelRef {
            provider_id: "p1".to_string(),
            name: "demo-model".to_string(),
        },
        ..Default::default()
    };
    app.config = Cow::Owned(cfg.clone());
    app.context_usage = Some(crate::view::ContextUsageView {
        input_tokens: 12_300,
        output_tokens: 450,
        total_tokens: 12_750,
    });

    let without_limit = render_text_lines(vec![build_footer_line(&app, 100)]);
    assert!(
        without_limit[0].contains("ctx 12.3k  |  demo-model"),
        "unexpected footer without contextLength: {:?}",
        without_limit[0]
    );

    cfg.providers.push(crate::model_registry::ProviderEntry {
        id: "p1".to_string(),
        manual_models: vec![crate::model_registry::ManualModelEntry {
            name: "demo-model".to_string(),
            profile: Some(serde_json::json!({ "contextLength": 128_000 })),
            ..Default::default()
        }],
        ..Default::default()
    });
    app.config = Cow::Owned(cfg);
    let baseline_line = build_footer_line(&app, 100);
    let baseline_ctx_style = baseline_line
        .spans
        .iter()
        .find(|span| span.content.contains("ctx "))
        .expect("expected baseline context usage span in footer")
        .style;
    let with_limit = render_text_lines(vec![baseline_line]);
    assert!(
        with_limit[0].contains("ctx 12.3k/128k (10%)  |  demo-model"),
        "unexpected footer with contextLength: {:?}",
        with_limit[0]
    );

    // High context usage (85% and 98%) must remain neutral footer gray without yellow/red styling.
    for input_tokens in [108_800_u64, 125_440_u64] {
        app.context_usage = Some(crate::view::ContextUsageView {
            input_tokens,
            output_tokens: 450,
            total_tokens: input_tokens + 450,
        });
        let line = build_footer_line(&app, 100);
        let ctx_span = line
            .spans
            .iter()
            .find(|span| span.content.contains("ctx "))
            .expect("expected context usage span in footer");
        assert_eq!(
            ctx_span.style, baseline_ctx_style,
            "context usage badge should stay neutral footer gray at {input_tokens} tokens"
        );
    }

    // Narrow terminals must truncate without panicking.
    let narrow = render_text_lines(vec![build_footer_line(&app, 20)]);
    assert!(!narrow[0].is_empty());
}

#[test]
fn footer_shows_reconnecting_indicator_when_daemon_disconnected() {
    let mut app = build_view_model(ThreadMessage::new(MessageRole::Agent, "hi"));
    app.daemon_reconnecting = true;
    let footer = render_text_lines(vec![build_footer_line(&app, 100)]);
    assert!(
        footer[0].contains("Reconnecting…"),
        "expected reconnecting status in footer, got: {:?}",
        footer[0]
    );
}

#[test]
fn rtl_footer_mirrors_primary_and_secondary_slots_and_truncates_gracefully() {
    use ratatui::{Terminal, backend::TestBackend};
    rust_i18n::set_locale("en-US");
    let mut app = build_view_model(ThreadMessage::new(MessageRole::Agent, "hi"));
    app.direction = crate::locale::TextDirection::Rtl;
    let cfg = AppConfig {
        active_model: crate::model_registry::ModelRef {
            provider_id: "p1".to_string(),
            name: "demo-model".to_string(),
        },
        ..Default::default()
    };
    app.config = Cow::Owned(cfg);
    app.context_usage = Some(crate::view::ContextUsageView {
        input_tokens: 12_300,
        output_tokens: 450,
        total_tokens: 12_750,
    });

    let mut terminal = Terminal::new(TestBackend::new(100, 1)).expect("test terminal");
    terminal
        .draw(|frame| {
            let line = build_footer_line(&app, 100);
            frame.render_widget(ratatui::widgets::Paragraph::new(line), frame.area());
        })
        .expect("draw RTL footer");

    let buf = terminal.backend().buffer();
    let row: String = (0..100).map(|x| buf[(x, 0)].symbol()).collect();
    let ctx_x = row.find("ctx 12.3k").expect("ctx in RTL footer");
    let model_x = row.find("demo-model").expect("model in RTL footer");
    let loop_x = row.find("Loop Off").expect("loop in RTL footer");
    let mode_x = row.find("Agent").expect("mode in RTL footer");
    assert!(
        ctx_x < 10 && model_x < 30 && loop_x > 40 && mode_x > loop_x && mode_x > 80,
        "RTL footer must place secondary (ctx | model) on physical left and reversed primary (Loop | Approval | Agent) on physical right: {row:?}"
    );

    // Narrow width keeps primary mode intact without panicking.
    let narrow = render_text_lines(vec![build_footer_line(&app, 20)]);
    assert!(
        narrow[0].contains("Agent"),
        "narrow RTL footer should prioritize primary mode badge: {:?}",
        narrow[0]
    );
}

#[test]
fn rtl_conversation_and_tool_cards_mirror_chrome_while_keeping_code_and_json_ltr() {
    use ratatui::{Terminal, backend::TestBackend};
    rust_i18n::set_locale("en-US");
    let user_msg = ThreadMessage::new(MessageRole::User, "مرحبا بالعالم");
    let tool_req = crate::host_runtime::ToolUiRequest::new(
        "shell",
        serde_json::json!({ "command": "ls -la" }),
    );
    let tool_json = serde_json::json!({
        "terminal": "zsh",
        "workspace": "/repo",
        "command": "ls -la",
        "exitCode": 0,
        "output": "src/main.rs\nCargo.toml\n",
    })
    .to_string();
    let tool_block = crate::host_runtime::build_tool_result_block(
        &tool_req,
        "shell",
        Some("sh-rtl"),
        &tool_json,
    );
    let tool_msg = ThreadMessage::with_tool_block(
        MessageRole::Agent,
        crate::host_runtime::format_tool_ui_message(&tool_req, "shell", &tool_json),
        tool_block,
    );

    let mut app = build_view_model(user_msg);
    app.messages.to_mut().push(tool_msg);
    app.show_aux_details = true;
    app.direction = crate::locale::TextDirection::Rtl;

    let mut terminal = Terminal::new(TestBackend::new(60, 20)).expect("test terminal");
    let mut runtime = UiRuntimeState::default();
    let mut feedback = UiRenderFeedback::default();
    terminal
        .draw(|frame| {
            feedback = draw_ui(frame, &app, &mut runtime);
        })
        .expect("draw RTL conversation UI");

    let buf = terminal.backend().buffer();
    let mut screen_rows = Vec::new();
    for y in 0..buf.area.height {
        let row: String = (0..buf.area.width).map(|x| buf[(x, y)].symbol()).collect();
        screen_rows.push(row);
    }
    let screen = screen_rows.join("\n");

    // User message has `❮` on the physical right edge (not `❯` on the left).
    let user_row = screen_rows
        .iter()
        .find(|r| r.contains("مرحبا بالعالم"))
        .expect("RTL user message row");
    assert!(
        user_row.trim_end().ends_with('❮'),
        "RTL user message should end with ❮ on physical right: {user_row:?}\n{screen}"
    );

    // Tool card title uses right-edge rail `▐`.
    let tool_title_row = screen_rows
        .iter()
        .find(|r| r.contains("▐"))
        .expect("RTL tool rail row");
    assert!(
        tool_title_row.trim_end().ends_with('▐'),
        "RTL tool card should place rail ▐ on right edge: {tool_title_row:?}\n{screen}"
    );

    // Tool args JSON and shell output remain strictly left-aligned (LTR) inside RTL UI.
    let args_row = screen_rows
        .iter()
        .find(|r| r.contains("\"command\""))
        .expect("tool args JSON row");
    let args_x = args_row.find("\"command\"").expect("JSON field start");
    assert!(
        args_x <= 12,
        "tool args JSON must stay left-aligned in RTL UI (x={args_x}): {args_row:?}\n{screen}"
    );
    let output_row = screen_rows
        .iter()
        .find(|r| r.contains("src/main.rs"))
        .expect("tool output row");
    let output_x = output_row.find("src/main.rs").expect("output start");
    assert!(
        output_x <= 10,
        "tool output must stay left-aligned in RTL UI (x={output_x}): {output_row:?}\n{screen}"
    );

    // Selection on right-aligned RTL user message returns clean logical text without leading padding.
    let panel = feedback
        .conversation_panel
        .as_ref()
        .expect("conversation panel");
    let user_plain_idx = (0..panel.plain_rows.len())
        .find(|&i| {
            panel
                .plain_rows
                .get_row(i)
                .is_some_and(|r| r.contains("مرحبا بالعالم"))
        })
        .expect("plain user row");
    let sel = normalize_selection(
        CellPointer {
            line: user_plain_idx,
            col: 0,
        },
        CellPointer {
            line: user_plain_idx,
            col: 59,
        },
    );
    let copied = panel.plain_rows.selection_plain_text(sel);
    assert!(
        copied.contains("مرحبا بالعالم") && !copied.starts_with("   "),
        "RTL selection should copy clean logical text without leading padding: {copied:?}"
    );
}

#[test]
fn rtl_input_box_cursor_anchors_right_moves_left_and_keeps_shell_mode_ltr() {
    use ratatui::{Terminal, backend::TestBackend};
    rust_i18n::set_locale("en-US");
    let mut app = build_view_model(ThreadMessage::new(MessageRole::Agent, "hi"));
    app.direction = crate::locale::TextDirection::Rtl;

    // 1. Empty RTL input anchors cursor at right edge of inner input area.
    let mut terminal = Terminal::new(TestBackend::new(60, 14)).expect("test terminal");
    let mut runtime = UiRuntimeState::default();
    terminal
        .draw(|frame| {
            let _ = draw_ui(frame, &app, &mut runtime);
        })
        .expect("draw empty RTL input");
    let empty_cursor = terminal.get_cursor_position().expect("empty RTL cursor");
    assert!(
        empty_cursor.x >= 55,
        "empty RTL input cursor should anchor at right edge (got {empty_cursor:?})"
    );

    // 2. Typing 5 Arabic chars moves cursor 5 columns to the left.
    app.input = Cow::Borrowed("مرحبا");
    app.input_cursor = 5;
    terminal
        .draw(|frame| {
            let _ = draw_ui(frame, &app, &mut runtime);
        })
        .expect("draw Arabic RTL input");
    let typed_cursor = terminal.get_cursor_position().expect("typed RTL cursor");
    assert_eq!(
        empty_cursor.x.saturating_sub(typed_cursor.x),
        5,
        "RTL cursor should move 5 columns leftward for 5 Arabic chars (empty={empty_cursor:?}, typed={typed_cursor:?})"
    );

    // 3. Shell mode `!` forces LTR even when UI direction is RTL.
    app.shell_mode_active = true;
    app.input = Cow::Borrowed("ls -la");
    app.input_cursor = 6;
    terminal
        .draw(|frame| {
            let _ = draw_ui(frame, &app, &mut runtime);
        })
        .expect("draw shell mode in RTL UI");
    let shell_cursor = terminal.get_cursor_position().expect("shell mode cursor");
    assert!(
        shell_cursor.x <= 15,
        "shell mode cursor must stay LTR near left edge (got {shell_cursor:?})"
    );
}

#[test]
fn visual_bidi_display_mode_reorders_rtl_conversation_runs_deterministically() {
    use ratatui::{Terminal, backend::TestBackend};
    struct ResetBidiModeGuard;
    impl Drop for ResetBidiModeGuard {
        fn drop(&mut self) {
            crate::bidi::set_bidi_display_mode_test_override(None);
        }
    }

    let _guard = ResetBidiModeGuard;
    crate::bidi::set_bidi_display_mode_test_override(Some(crate::bidi::BidiDisplayMode::Visual));

    let mut app = build_view_model(ThreadMessage::new(MessageRole::Agent, "أب (hi)"));
    app.direction = crate::locale::TextDirection::Rtl;

    let mut terminal = Terminal::new(TestBackend::new(40, 12)).expect("test terminal");
    let mut runtime = UiRuntimeState::default();
    terminal
        .draw(|frame| {
            let _ = draw_ui(frame, &app, &mut runtime);
        })
        .expect("draw visual BiDi mode");

    let buf = terminal.backend().buffer();
    let mut screen = String::new();
    for y in 0..buf.area.height {
        for x in 0..buf.area.width {
            screen.push_str(buf[(x, y)].symbol());
        }
        screen.push('\n');
    }
    assert!(
        screen.contains("(hi) بأ"),
        "Visual BiDi mode should render reordered RTL run `(hi) بأ`:\n{screen}"
    );
}

#[test]
fn visual_bidi_mode_preserves_rtl_tables_tool_headers_and_list_markers() {
    use ratatui::{Terminal, backend::TestBackend};
    struct ResetBidiModeGuard;
    impl Drop for ResetBidiModeGuard {
        fn drop(&mut self) {
            crate::bidi::set_bidi_display_mode_test_override(None);
        }
    }

    let _guard = ResetBidiModeGuard;
    rust_i18n::set_locale("en-US");
    crate::bidi::set_bidi_display_mode_test_override(Some(crate::bidi::BidiDisplayMode::Visual));

    let doc = "- عنصر قائمة\n\
1. عنصر مرتب\n\
- [x] مهمة منجزة\n\n\
| أول | ثاني |\n\
| --- | --- |\n\
| أ | ب |";
    let tool_req =
        crate::host_runtime::ToolUiRequest::new("shell", serde_json::json!({ "command": "ls" }));
    let tool_json = serde_json::json!({
        "terminal": "zsh",
        "workspace": "/repo",
        "command": "ls",
        "exitCode": 0,
        "output": "ok\n",
    })
    .to_string();
    let tool_block = crate::host_runtime::build_tool_result_block(
        &tool_req,
        "shell",
        Some("sh-rtl"),
        &tool_json,
    );
    let tool_msg = ThreadMessage::with_tool_block(
        MessageRole::Agent,
        crate::host_runtime::format_tool_ui_message(&tool_req, "shell", &tool_json),
        tool_block,
    );

    let mut app = build_view_model(ThreadMessage::new(MessageRole::Agent, doc));
    app.messages.to_mut().push(tool_msg);
    app.direction = crate::locale::TextDirection::Rtl;

    let mut terminal = Terminal::new(TestBackend::new(60, 32)).expect("test terminal");
    let mut runtime = UiRuntimeState::default();
    terminal
        .draw(|frame| {
            let _ = draw_ui(frame, &app, &mut runtime);
        })
        .expect("draw Visual RTL history");

    let buf = terminal.backend().buffer();
    let rows: Vec<String> = (0..buf.area.height)
        .map(|y| (0..buf.area.width).map(|x| buf[(x, y)].symbol()).collect())
        .collect();
    let screen = rows.join("\n");

    // 1. Bordered table horizontal rules keep exact ┌...┬...┐ orientation (not reversed ┐...┌).
    let top_border = rows
        .iter()
        .find(|r| r.contains('┌') && r.contains('┐'))
        .unwrap_or_else(|| panic!("top table border missing:\n{screen}"));
    assert!(
        top_border.find('┌').unwrap() < top_border.find('┐').unwrap(),
        "top table border must not be reversed in Visual mode: {top_border:?}\n{screen}"
    );

    // Table header row reorders cells per-cell ("يناث" left of "لوأ") without doubling right border.
    let header_row = rows
        .iter()
        .find(|r| r.contains("يناث") && r.contains("لوأ"))
        .unwrap_or_else(|| {
            panic!("Visual per-cell reordered RTL table header row missing:\n{screen}")
        });
    assert!(
        header_row.find("يناث").unwrap() < header_row.find("لوأ").unwrap(),
        "Visual RTL table must keep col 1 left of col 0: {header_row:?}\n{screen}"
    );
    assert!(
        !header_row.contains("│ │"),
        "Visual RTL table must not strip/double trailing border │: {header_row:?}\n{screen}"
    );
    assert_eq!(
        header_row.matches('│').count(),
        3,
        "2-column bordered table row must have exactly 3 │ borders: {header_row:?}\n{screen}"
    );

    // 2. Pre-mirrored RTL tool card header stays un-double-mirrored with intact brackets.
    let tool_header = rows
        .iter()
        .find(|r| r.contains("[tool]") && r.contains("shell"))
        .unwrap_or_else(|| panic!("RTL tool header row missing:\n{screen}"));
    assert!(
        tool_header.find("(sh-rtl)").unwrap() < tool_header.find("shell").unwrap()
            && tool_header.find("shell").unwrap() < tool_header.find("[tool]").unwrap(),
        "Visual RTL tool card header must keep (id) ... shell [tool] order: {tool_header:?}\n{screen}"
    );

    // 3. Trailing list/ordered/task markers stay on the physical right edge (un-mirrored).
    let bullet_row = rows
        .iter()
        .find(|r| r.contains("ةمئاق"))
        .unwrap_or_else(|| panic!("Visual RTL bullet row missing:\n{screen}"));
    assert!(
        bullet_row.trim_end().ends_with(" -"),
        "Visual RTL bullet marker must stay trailing on right: {bullet_row:?}\n{screen}"
    );
    let ordered_row = rows
        .iter()
        .find(|r| r.contains("بترم"))
        .unwrap_or_else(|| panic!("Visual RTL ordered row missing:\n{screen}"));
    assert!(
        ordered_row.trim_end().ends_with(" .1"),
        "Visual RTL ordered marker must stay trailing on right: {ordered_row:?}\n{screen}"
    );
    let task_row = rows
        .iter()
        .find(|r| r.contains("ةزجنم"))
        .unwrap_or_else(|| panic!("Visual RTL task row missing:\n{screen}"));
    assert!(
        task_row.trim_end().ends_with(" [x] -"),
        "Visual RTL task checkbox must stay trailing and un-mirrored on right: {task_row:?}\n{screen}"
    );

    // 4. Switching back to Logical mode must not serve Visual-cached table cells.
    crate::bidi::set_bidi_display_mode_test_override(Some(crate::bidi::BidiDisplayMode::Logical));
    let logical_lines = super::markdown::markdown_lines_with_width_and_direction(
        doc,
        Some(50),
        crate::locale::TextDirection::Rtl,
    );
    let logical_plain: Vec<String> = logical_lines
        .iter()
        .map(|l| l.spans.iter().map(|s| s.content.as_ref()).collect())
        .collect();
    assert!(
        logical_plain
            .iter()
            .any(|r| r.contains("ثاني") && r.contains("أول")),
        "Logical markdown cache must stay separate from Visual table cells: {logical_plain:?}"
    );
}

#[test]
fn rtl_selection_highlight_and_copy_align_on_chrome_tables_and_logical_vs_visual_modes() {
    struct ResetBidiModeGuard;
    impl Drop for ResetBidiModeGuard {
        fn drop(&mut self) {
            crate::bidi::set_bidi_display_mode_test_override(None);
        }
    }

    let _guard = ResetBidiModeGuard;
    rust_i18n::set_locale("en-US");

    for mode in [
        crate::bidi::BidiDisplayMode::Logical,
        crate::bidi::BidiDisplayMode::Visual,
    ] {
        crate::bidi::set_bidi_display_mode_test_override(Some(mode));

        let mut app = build_view_model(ThreadMessage::new(MessageRole::User, "مرحبا"));
        app.messages.to_mut().push(ThreadMessage::new(
            MessageRole::Agent,
            "> اقتباس\n\n| أول | ثاني |\n| --- | --- |\n| أ | ب |",
        ));
        app.direction = crate::locale::TextDirection::Rtl;

        let width: u16 = 40;
        let mut cache = ConversationRenderCache::default();
        let cached = build_wrapped_history_cached(&app, width, &mut cache);
        let plain_rows = cached.plain_rows();

        // 1. User message `"مرحبا ❮"` (width 7 -> align_offset = 33; body at 33..38, suffix " ❮" at 38..40).
        let user_row_idx = (0..plain_rows.len())
            .find(|&i| plain_rows.get_row(i).is_some_and(|r| r.contains("مرحبا")))
            .expect("RTL user row");

        // Selecting ONLY trailing " ❮" (cols 38..40) must copy " ❮" (not "مر") and highlight only " ❮".
        let sel_chrome = normalize_selection(
            CellPointer {
                line: user_row_idx,
                col: 38,
            },
            CellPointer {
                line: user_row_idx,
                col: 39,
            },
        );
        assert_eq!(
            plain_rows.selection_plain_text(sel_chrome),
            " ❮",
            "mode={mode:?}: selecting trailing ❮ must copy chrome, not shifted body"
        );

        // Selecting visual right 2 cols of "مرحبا" (cols 36..38 -> 'م' at 37, 'ر' at 36)
        // must copy logical "مر" AND highlight 'م' and 'ر' in BOTH Logical and Visual modes.
        let sel_head = normalize_selection(
            CellPointer {
                line: user_row_idx,
                col: 36,
            },
            CellPointer {
                line: user_row_idx,
                col: 37,
            },
        );
        assert_eq!(
            plain_rows.selection_plain_text(sel_head),
            "مر",
            "mode={mode:?}: visual right half of مرحبا must copy logical مر"
        );
        let highlighted_line = &cached.slice_visual_lines(user_row_idx, 1, Some(sel_head))[0];
        let highlighted_chars: String = highlighted_line
            .spans
            .iter()
            .filter(|s| s.style.add_modifier.contains(Modifier::REVERSED))
            .map(|s| s.content.as_ref())
            .collect();
        let expected_highlight = match mode {
            crate::bidi::BidiDisplayMode::Logical => "مر",
            crate::bidi::BidiDisplayMode::Visual => "رم",
        };
        assert_eq!(
            highlighted_chars, expected_highlight,
            "mode={mode:?}: REVERSED highlight must cover the exact same characters ('م' and 'ر') as copied text"
        );

        // 2. Blockquote `"اقتباس │"` (width 8 -> align_offset = 32; body at 32..38, suffix " │" at 38..40).
        let quote_row_idx = (0..plain_rows.len())
            .find(|&i| plain_rows.get_row(i).is_some_and(|r| r.contains("اقتباس")))
            .expect("RTL blockquote row");
        let sel_quote_head = normalize_selection(
            CellPointer {
                line: quote_row_idx,
                col: 36,
            },
            CellPointer {
                line: quote_row_idx,
                col: 37,
            },
        );
        assert_eq!(
            plain_rows.selection_plain_text(sel_quote_head),
            "اق",
            "mode={mode:?}: blockquote body selection must not shift by trailing │"
        );

        // 3. Bordered RTL table header row: left column ("ثاني"/"يناث") must not swap to right column ("أول"/"لوأ").
        let table_row_idx = (0..plain_rows.len())
            .find(|&i| {
                plain_rows
                    .get_row(i)
                    .is_some_and(|r| r.contains('│') && (r.contains("ثاني") || r.contains("يناث")))
            })
            .expect("RTL table header row");
        let table_row = plain_rows.get_row(table_row_idx).unwrap();
        let row_w = UnicodeWidthStr::width(table_row);
        let align_offset = usize::from(width).saturating_sub(row_w);
        // Left column text sits at `align_offset + 2 .. align_offset + 6` ("│ " + 4-col word).
        let sel_left_col = normalize_selection(
            CellPointer {
                line: table_row_idx,
                col: align_offset + 2,
            },
            CellPointer {
                line: table_row_idx,
                col: align_offset + 5,
            },
        );
        let copied_left = plain_rows.selection_plain_text(sel_left_col);
        let expected_left = match mode {
            crate::bidi::BidiDisplayMode::Logical => "ثاني",
            crate::bidi::BidiDisplayMode::Visual => "يناث",
        };
        assert_eq!(
            copied_left, expected_left,
            "mode={mode:?}: selecting RTL table left column must not swap to right column"
        );
    }
}

#[test]
fn rtl_workspace_trust_and_expanded_todos_preserve_trailing_markers_under_narrow_width() {
    use ratatui::{Terminal, backend::TestBackend};
    rust_i18n::set_locale("en-US");

    // 1. Workspace trust form under narrow width preserves trailing ` ❮` on selected option.
    let trust_req = crate::host_protocol::WorkspaceCapabilityTrustRequest {
        workspace_root: "/very/long/workspace/path".to_string(),
        content_hash: "abc123".to_string(),
        hash_changed: false,
        hooks: Vec::new(),
        mcp: None,
    };
    let form = crate::shell::workspace_trust::new_form("trust-1", &trust_req);
    let mut terminal = Terminal::new(TestBackend::new(24, 14)).expect("test terminal");
    terminal
        .draw(|frame| {
            let _ = draw_bottom_form_with_dir(
                frame,
                frame.area(),
                &form,
                crate::locale::TextDirection::Rtl,
            );
        })
        .expect("draw narrow RTL workspace trust form");
    let buf = terminal.backend().buffer();
    let rows: Vec<String> = (0..buf.area.height)
        .map(|y| (0..buf.area.width).map(|x| buf[(x, y)].symbol()).collect())
        .collect();
    assert!(
        rows.iter().any(|r| r.contains('❮')),
        "narrow RTL workspace trust form must preserve selected ❮ marker:\n{}",
        rows.join("\n")
    );

    // 2. Expanded todo items under narrow width preserve trailing status markers (`✓`, `◐`, `○`).
    let mut app = build_view_model(ThreadMessage::new(MessageRole::Agent, "hi"));
    app.direction = crate::locale::TextDirection::Rtl;
    app.todo_strip = Some(crate::view::TodoStripView {
        expanded: true,
        completed_count: 1,
        items: vec![
            crate::view::TodoStripItemView {
                title: "A very long completed task title that overflows width".to_string(),
                status: "completed".to_string(),
            },
            crate::view::TodoStripItemView {
                title: "A very long active task title that overflows width".to_string(),
                status: "in_progress".to_string(),
            },
            crate::view::TodoStripItemView {
                title: "A very long pending task title that overflows width".to_string(),
                status: "pending".to_string(),
            },
        ],
    });
    let lines = render_text_lines(build_input_lines(&app, 18, false));
    assert!(
        lines[0].ends_with(" ✓") && UnicodeWidthStr::width(lines[0].as_str()) <= 18,
        "RTL expanded completed todo must preserve trailing ✓: {:?}",
        lines[0]
    );
    assert!(
        lines[1].ends_with(" ◐") && UnicodeWidthStr::width(lines[1].as_str()) <= 18,
        "RTL expanded active todo must preserve trailing ◐: {:?}",
        lines[1]
    );
    assert!(
        lines[2].ends_with(" ○") && UnicodeWidthStr::width(lines[2].as_str()) <= 18,
        "RTL expanded pending todo must preserve trailing ○: {:?}",
        lines[2]
    );
}

#[test]
fn rtl_editor_direction_matches_cursor_for_shell_slash_wrapped_paragraphs_and_visual_ltr() {
    use ratatui::layout::Alignment;
    struct ResetBidiModeGuard;
    impl Drop for ResetBidiModeGuard {
        fn drop(&mut self) {
            crate::bidi::set_bidi_display_mode_test_override(None);
        }
    }
    let _guard = ResetBidiModeGuard;

    // 1. Shell mode and `/` slash commands force LTR cursor even when Arabic follows a newline.
    let mut app = build_view_model(ThreadMessage::new(MessageRole::Agent, "hi"));
    app.direction = crate::locale::TextDirection::Rtl;
    app.shell_mode_active = true;
    app.input = Cow::Borrowed("echo\nمرحبا");
    app.input_cursor = app.input.chars().count();
    let shell_lines = build_input_lines(&app, 40, false);
    assert_eq!(shell_lines[1].alignment, Some(Alignment::Left));
    let (shell_row, shell_col) = input_cursor_position(&app, 40);
    assert_eq!(shell_row, 1);
    assert!(
        shell_col <= 10,
        "shell mode Arabic line cursor must stay left-aligned LTR (got col={shell_col})"
    );

    app.shell_mode_active = false;
    app.input = Cow::Borrowed("/cmd\nمرحبا");
    app.input_cursor = app.input.chars().count();
    let slash_lines = build_input_lines(&app, 40, false);
    assert_eq!(slash_lines[1].alignment, Some(Alignment::Left));
    let (slash_row, slash_col) = input_cursor_position(&app, 40);
    assert_eq!(slash_row, 1);
    assert!(
        slash_col <= 10,
        "slash command Arabic line cursor must stay left-aligned LTR (got col={slash_col})"
    );

    // 2. Wrapped Arabic paragraph ending in an English word keeps RTL alignment on wrapped row 1.
    app.input = Cow::Borrowed("مرحبا بالعالم hello");
    app.input_cursor = app.input.chars().count();
    let wrapped_lines = build_input_lines(&app, 14, false);
    assert!(
        wrapped_lines.len() >= 2,
        "expected wrapping at width 14: {wrapped_lines:?}"
    );
    assert_eq!(wrapped_lines[0].alignment, Some(Alignment::Right));
    assert_eq!(
        wrapped_lines[1].alignment,
        Some(Alignment::Right),
        "continuation row of RTL paragraph must inherit RTL direction even when containing only Latin words"
    );
    let row1_plain: String = wrapped_lines[1]
        .spans
        .iter()
        .map(|s| s.content.as_ref())
        .collect();
    let row1_w = UnicodeWidthStr::width(row1_plain.as_str());
    let expected_align_offset = 14usize.saturating_sub(row1_w);
    // Start of "hello" on right-aligned row 1 sits at `expected_align_offset` (col 9).
    app.input_cursor = app
        .input
        .chars()
        .count()
        .saturating_sub(row1_plain.chars().count());
    let (row1_start_row, row1_start_col) = input_cursor_position(&app, 14);
    assert_eq!(row1_start_row, 1);
    assert_eq!(
        usize::from(row1_start_col),
        expected_align_offset,
        "RTL paragraph continuation row start must align with right-aligned LTR run"
    );
    // Logical end after trailing LTR run "hello" sits at the run's visual right edge (clamped to width - 1).
    app.input_cursor = app.input.chars().count();
    let (wrap_row, wrap_col) = input_cursor_position(&app, 14);
    assert_eq!(wrap_row, 1);
    assert_eq!(
        usize::from(wrap_col),
        expected_align_offset
            .saturating_add(row1_w)
            .min(14usize.saturating_sub(1)),
        "RTL paragraph continuation cursor must sit at the visual right edge of trailing LTR run"
    );

    // 3. Visual mode reorders LTR editor lines that contain embedded RTL characters.
    crate::bidi::set_bidi_display_mode_test_override(Some(crate::bidi::BidiDisplayMode::Visual));
    app.direction = crate::locale::TextDirection::Ltr;
    app.input = Cow::Borrowed("hello أب");
    let visual_ltr_lines = render_text_lines(build_input_lines(&app, 40, false));
    assert_eq!(
        visual_ltr_lines[0], "hello بأ",
        "Visual mode must reorder embedded RTL inside LTR editor lines"
    );
}

#[test]
fn wrapped_text_cursor_position_with_dir_handles_crlf_and_width_one_wide_chars() {
    use crate::{bidi::ParagraphDirectionMode, locale::TextDirection};

    // CRLF breaks onto row 1 and cursor at char 4 ('ج') maps cleanly to row 1 right edge.
    let crlf = "أب\r\nجد";
    assert_eq!(
        wrap_editor_text_lines(crlf, 10),
        vec!["أب".to_string(), "جد".to_string()]
    );
    let (row, col) = wrapped_text_cursor_position_with_dir(
        crlf,
        4,
        10,
        ParagraphDirectionMode::Auto(TextDirection::Rtl),
    );
    assert_eq!((row, col), (1, 9));

    // Width-1 editor with wide CJK char stays in sync with `wrap_editor_text_lines`.
    let wide = "你A";
    assert_eq!(wrap_editor_text_lines(wide, 1).len(), 3);
    let (end_row, end_col) = wrapped_text_cursor_position_with_dir(
        wide,
        wide.chars().count(),
        1,
        ParagraphDirectionMode::Auto(TextDirection::Rtl),
    );
    assert_eq!((end_row, end_col), (2, 0));
}

#[test]
fn rtl_marketplace_search_bar_spaces_label_aligns_cursor_and_reorders_visual_mode() {
    use ratatui::{Terminal, backend::TestBackend};
    struct ResetBidiModeGuard;
    impl Drop for ResetBidiModeGuard {
        fn drop(&mut self) {
            crate::bidi::set_bidi_display_mode_test_override(None);
        }
    }

    let _guard = ResetBidiModeGuard;
    rust_i18n::set_locale("en-US");

    let mut flow = crate::view::SlashFlowView {
        search: Some(crate::view::SlashFlowSearchView {
            placeholder: "Filter plugins".to_string(),
            value: String::new(),
        }),
        empty_text: "Empty".to_string(),
        selected_index: 0,
        items: Vec::new(),
        compact_items: false,
    };

    // 1. Empty RTL search bar: label renders " Search" flush at right border with separating space,
    // and cursor sits left of that space (not glued onto 'S').
    let mut terminal = Terminal::new(TestBackend::new(40, 6)).expect("test terminal");
    terminal
        .draw(|frame| {
            draw_slash_flow_body(
                frame,
                frame.area(),
                &flow,
                None,
                crate::locale::TextDirection::Rtl,
            );
        })
        .expect("draw empty RTL marketplace search");
    let buf = terminal.backend().buffer();
    let row0: String = (0..40).map(|x| buf[(x, 0)].symbol()).collect();
    assert!(
        row0.ends_with(" Search"),
        "RTL marketplace search label must be flush right with leading space separator: {row0:?}"
    );
    assert!(
        row0.contains("Filter plugins Search"),
        "placeholder and label must be separated by a space: {row0:?}"
    );
    let cursor = terminal.get_cursor_position().expect("search cursor");
    let s_x = row0.find("Search").expect("Search label x") as u16;
    assert_eq!(
        cursor.x,
        s_x.saturating_sub(2),
        "empty RTL search cursor must leave 1-cell space before 'Search' (cursor={cursor:?}, s_x={s_x}, row={row0:?})"
    );

    // 2. Non-empty RTL query in Visual mode reorders query runs and separates from label.
    crate::bidi::set_bidi_display_mode_test_override(Some(crate::bidi::BidiDisplayMode::Visual));
    flow.search.as_mut().unwrap().value = "أب (hi)".to_string();
    terminal
        .draw(|frame| {
            draw_slash_flow_body(
                frame,
                frame.area(),
                &flow,
                None,
                crate::locale::TextDirection::Rtl,
            );
        })
        .expect("draw visual RTL marketplace search");
    let buf = terminal.backend().buffer();
    let visual_row0: String = (0..40).map(|x| buf[(x, 0)].symbol()).collect();
    assert!(
        visual_row0.ends_with("(hi) بأ Search"),
        "Visual RTL marketplace search bar must reorder query and keep space before Search: {visual_row0:?}"
    );
}
