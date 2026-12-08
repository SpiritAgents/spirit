use super::*;
use crate::{model_registry::AppConfig, view::MainInputMode};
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

fn build_view_model(message: ThreadMessage) -> TuiViewModel {
    TuiViewModel {
        input: String::new(),
        input_cursor: 0,
        input_mode: MainInputMode::Agent,
        shell_mode_active: false,
        pending_image_paths: vec![],
        pending_mcp_resources: vec![],
        loop_enabled: false,
        approval_level: "default".to_string(),
        history_truncated_before: 0,
        messages: vec![message],
        assistant_aux_by_message: HashMap::new(),
        config: AppConfig::default(),
        show_aux_details: true,
        input_suggestion_kind: None,
        input_suggestion_loading: false,
        slash_suggestions: vec![],
        selected_suggestion: 0,
        rewind_picker: None,
        fork_picker: None,
        model_picker_active: false,
        model_picker_index: 0,
        model_picker_items: vec![],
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
        thread_picker_sessions: vec![],
        subagent_picker_active: false,
        subagent_picker_index: 0,
        subagent_sessions: vec![],
        subagent_view: None,
        subagent_history_offset_from_bottom: 0,
        pending_subagent_approval: None,
        subagent_approval_input: None,
        image_picker_active: false,
        image_picker_index: 0,
        image_picker_files: vec![],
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
        cli_ui_hooks: vec![],
        todo_strip: None,
        conversation_sel_anchor: None,
        conversation_sel_head: None,
        inline_mode: false,
        committed_history_lines: 0,
    }
}

#[test]
fn input_cursor_matches_wrapped_render_for_exact_width_line_before_newline() {
    let mut app = build_view_model(ThreadMessage::new(MessageRole::Agent, "welcome"));
    app.input = "你好你好\nA".to_string();
    app.input_cursor = app.input.chars().count();

    let lines = render_text_lines(build_input_lines(&app, 8, false));
    let (row, col) = input_cursor_position(&app, 8);

    assert_eq!(lines, vec!["你好你好", "A"]);
    assert_eq!((row, col), (1, 1));
}

#[test]
fn input_cursor_moves_to_trailing_empty_row_when_last_line_fills_width() {
    let mut app = build_view_model(ThreadMessage::new(MessageRole::Agent, "welcome"));
    app.input = "你好你好".to_string();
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
    app.messages.push(ThreadMessage::new(
        MessageRole::Agent,
        "Later assistant reply".to_string(),
    ));
    crate::host_runtime::upsert_tool_message(
        &mut app.messages,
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
    let lines = render_text_lines(build_history_lines(&app, 80));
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
