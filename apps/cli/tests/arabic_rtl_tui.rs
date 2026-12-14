use std::borrow::Cow;
use std::collections::HashMap;

use ratatui::{Terminal, backend::TestBackend};
use spirit::{
    ask_questions::{AskQuestionsOptionSpec, AskQuestionsQuestionSpec, AskQuestionsRequest},
    locale::{TextDirection, current_ui_direction, language_display_name, supported_ui_locales},
    model_registry::{AppConfig, ModelRef},
    ports::ApprovalLevel,
    ui::{UiRuntimeState, draw_ui},
    view::{
        AskQuestionsInputFieldView, AskQuestionsOptionView, AskQuestionsQuestionView,
        BottomFormFieldEditorView, BottomFormFieldView, BottomFormKind, BottomFormView,
        ContextUsageView, MainInputMode, MessageRole, ThreadMessage, ToolUiBlock, ToolUiPhase,
        TuiViewModel,
    },
};

fn build_arabic_view_model(messages: Vec<ThreadMessage>) -> TuiViewModel<'static> {
    let config = AppConfig {
        ui_locale: Some("ar".to_string()),
        active_model: ModelRef {
            provider_id: "demo-provider".to_string(),
            name: "demo-model".to_string(),
        },
        ..Default::default()
    };

    TuiViewModel {
        input: Cow::Borrowed(""),
        input_cursor: 0,
        input_mode: MainInputMode::Agent,
        shell_mode_active: false,
        pending_image_paths: Cow::Owned(Vec::new()),
        pending_mcp_resources: Cow::Owned(Vec::new()),
        loop_enabled: false,
        approval_level: ApprovalLevel::Default,
        history_truncated_before: 0,
        messages: Cow::Owned(messages),
        assistant_aux_by_message: Cow::Owned(HashMap::new()),
        config: Cow::Owned(config),
        show_aux_details: true,
        input_suggestion_kind: None,
        input_suggestion_loading: false,
        slash_suggestions: Cow::Owned(Vec::new()),
        selected_suggestion: 0,
        rewind_picker: None,
        fork_picker: None,
        model_picker_active: false,
        model_picker_index: 0,
        model_picker_items: Cow::Owned(Vec::new()),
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
        thread_picker_sessions: Cow::Owned(Vec::new()),
        subagent_picker_active: false,
        subagent_picker_index: 0,
        subagent_sessions: Vec::new(),
        subagent_view: None,
        subagent_history_offset_from_bottom: 0,
        pending_subagent_approval: None,
        subagent_approval_input: None,
        image_picker_active: false,
        image_picker_index: 0,
        image_picker_files: Cow::Owned(Vec::new()),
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
        cli_ui_hooks: Cow::Owned(Vec::new()),
        todo_strip: None,
        conversation_sel_anchor: None,
        conversation_sel_head: None,
        inline_mode: false,
        committed_history_messages: 0,
        committed_trailing_standalone_aux: false,
        context_usage: Some(ContextUsageView {
            input_tokens: 1_200,
            output_tokens: 300,
            total_tokens: 1_500,
        }),
        daemon_reconnecting: false,
        direction: TextDirection::Rtl,
    }
}

fn render_rows(terminal: &Terminal<TestBackend>) -> Vec<String> {
    let buf = terminal.backend().buffer();
    (0..buf.area.height)
        .map(|y| (0..buf.area.width).map(|x| buf[(x, y)].symbol()).collect())
        .collect()
}

fn char_column(row: &str, needle: &str) -> Option<usize> {
    row.find(needle)
        .map(|byte_idx| row[..byte_idx].chars().count())
}

#[test]
fn arabic_rtl_tui_renders_footer_language_picker_conversation_markdown_and_forms() {
    rust_i18n::set_locale("ar");
    assert_eq!(current_ui_direction(), TextDirection::Rtl);
    assert_eq!(language_display_name("ar"), "العربية");

    // 1. Arabic RTL conversation, markdown (heading, blockquote, list, table, LTR code),
    //    tool card (real ar.json labels + LTR JSON/output), and RTL footer.
    let tool_block = ToolUiBlock {
        metadata: serde_json::Map::new(),
        tool_call_id: Some("call-1".to_string()),
        parent_tool_call_id: None,
        tool_name: "read_file".to_string(),
        provider_tool_label: None,
        phase: ToolUiPhase::Succeeded,
        headline: "تمت قراءة جزء الملف".to_string(),
        detail_lines: vec!["المسار: src/main.rs".to_string()],
        image_paths: Vec::new(),
        video_paths: Vec::new(),
        args_excerpt: Some("{\"path\":\"src/main.rs\"}".to_string()),
        output_excerpt: Some("fn main() {}".to_string()),
        suppress_expand: None,
    };

    let markdown_reply = "\
# ملخّص التغييرات

> اقتباس من المراجعة

- عنصر أول في القائمة

| الحقل | القيمة |
| --- | --- |
| اللغة | العربية |

```rust
let answer = 42;
```";

    let app = build_arabic_view_model(vec![
        ThreadMessage::new(MessageRole::User, "مرحبًا، راجع ملف الإعدادات"),
        ThreadMessage::with_tool_block(MessageRole::Agent, "[tool] read_file", tool_block),
        ThreadMessage::new(MessageRole::Agent, markdown_reply),
    ]);

    let mut terminal = Terminal::new(TestBackend::new(100, 32)).expect("test terminal");
    let mut runtime = UiRuntimeState::default();
    terminal
        .draw(|frame| {
            let _ = draw_ui(frame, &app, &mut runtime);
        })
        .expect("draw Arabic RTL conversation + markdown + footer");

    let rows = render_rows(&terminal);
    let screen = rows.join("\n");

    // Footer renders on the penultimate row (the last row is cleared as bottom margin)
    // with real ar.json strings and mirrors primary (right) vs secondary (left).
    let footer = &rows[rows.len() - 2];
    assert!(
        footer.contains("الوكيل"),
        "RTL footer must render Arabic Agent label: {footer:?}"
    );
    assert!(
        footer.contains("الموافقة الافتراضية"),
        "RTL footer must render Arabic Default Approval label: {footer:?}"
    );
    assert!(
        footer.contains("الحلقة متوقفة"),
        "RTL footer must render Arabic Loop Off label: {footer:?}"
    );
    assert!(
        footer.contains("demo-model"),
        "RTL footer must render active model name: {footer:?}"
    );
    let mode_col = char_column(footer, "الوكيل").expect("mode column");
    let model_col = char_column(footer, "demo-model").expect("model column");
    assert!(
        mode_col > model_col,
        "RTL footer must place primary Arabic status right of secondary model/context (mode={mode_col}, model={model_col}, footer={footer:?})"
    );

    // User message renders right-aligned with mirrored RTL marker `❮` to the right of Arabic text.
    let user_row = rows
        .iter()
        .find(|row| row.contains("مرحبًا، راجع ملف الإعدادات"))
        .expect("Arabic user message row");
    let prompt_col = char_column(user_row, "مرحبًا").expect("user prompt col");
    let marker_col = char_column(user_row, "❮").expect("RTL user marker col");
    assert!(
        marker_col > prompt_col,
        "RTL user row must render ❮ to the right of Arabic prompt: {user_row:?}"
    );

    // Markdown elements render in Arabic RTL while fenced code remains intact.
    assert!(
        screen.contains("ملخّص التغييرات"),
        "Arabic markdown heading missing:\n{screen}"
    );
    let quote_row = rows
        .iter()
        .find(|row| row.contains("اقتباس من المراجعة"))
        .expect("Arabic blockquote row");
    assert!(
        char_column(quote_row, "│") > char_column(quote_row, "اقتباس"),
        "RTL blockquote must place │ rail on the right: {quote_row:?}"
    );
    assert!(
        screen.contains("عنصر أول في القائمة"),
        "Arabic list item missing:\n{screen}"
    );
    assert!(
        screen.contains("الحقل") && screen.contains("القيمة") && screen.contains("العربية"),
        "Arabic markdown table cells missing:\n{screen}"
    );
    assert!(
        screen.contains("let answer = 42;"),
        "LTR fenced code block must stay intact in Arabic RTL view:\n{screen}"
    );

    // Tool card renders real ar.json phase/section labels and keeps JSON/code excerpts readable.
    assert!(
        screen.contains("نجح"),
        "tool card must render Arabic Succeeded phase from ar.json:\n{screen}"
    );
    assert!(
        screen.contains("وسائط JSON"),
        "tool card must render Arabic Arguments JSON header from ar.json:\n{screen}"
    );
    assert!(
        screen.contains("المخرجات"),
        "tool card must render Arabic Output header from ar.json:\n{screen}"
    );
    assert!(
        screen.contains("{\"path\":\"src/main.rs\"}") && screen.contains("fn main() {}"),
        "tool card must preserve LTR JSON args and output:\n{screen}"
    );

    // 2. Language picker shows `العربية`, Arabic `(الحالي)` suffix, RTL `❮` marker, and Arabic footer hint.
    let ar_index = supported_ui_locales()
        .iter()
        .position(|&loc| loc == "ar")
        .expect("ar in supported_ui_locales");
    let mut picker_app = build_arabic_view_model(Vec::new());
    picker_app.language_picker_active = true;
    picker_app.language_picker_index = ar_index;

    let mut picker_terminal = Terminal::new(TestBackend::new(90, 24)).expect("picker terminal");
    let mut picker_runtime = UiRuntimeState::default();
    picker_terminal
        .draw(|frame| {
            let _ = draw_ui(frame, &picker_app, &mut picker_runtime);
        })
        .expect("draw Arabic RTL language picker");

    let picker_rows = render_rows(&picker_terminal);
    let picker_screen = picker_rows.join("\n");
    let ar_row = picker_rows
        .iter()
        .find(|row| row.contains("العربية"))
        .expect("Arabic option in language picker");
    assert!(
        ar_row.contains("(الحالي)"),
        "language picker must show Arabic current suffix next to العربية: {ar_row:?}"
    );
    assert!(
        ar_row.contains('❮'),
        "RTL selected language row must use mirrored ❮ marker: {ar_row:?}"
    );
    assert!(
        picker_screen.contains("تنقّل") && picker_screen.contains("إلغاء"),
        "language picker must show Arabic footer hint from ar.json:\n{picker_screen}"
    );

    // 3. Forms: AskQuestions form renders real ar.json meta (`السؤال ...`) and submit tab (`إرسال`),
    //    and MCP Add form renders Arabic fields and RTL cursor cleanly.
    let ask_request = AskQuestionsRequest {
        title: Some("أحتاج إلى بعض التفاصيل أولًا".to_string()),
        questions: vec![
            AskQuestionsQuestionSpec {
                id: "q1".to_string(),
                title: "اختر وضع التخطيط".to_string(),
                allow_multiple: false,
                options: vec![
                    AskQuestionsOptionSpec {
                        id: "opt1".to_string(),
                        label: "ملء الشاشة".to_string(),
                        summary: Some("وضع ملء الشاشة الكامل".to_string()),
                    },
                    AskQuestionsOptionSpec {
                        id: "opt2".to_string(),
                        label: "مضمّن".to_string(),
                        summary: None,
                    },
                ],
            },
            AskQuestionsQuestionSpec {
                id: "q2".to_string(),
                title: "تأكيد الإعدادات".to_string(),
                allow_multiple: false,
                options: vec![AskQuestionsOptionSpec {
                    id: "yes".to_string(),
                    label: "نعم".to_string(),
                    summary: None,
                }],
            },
        ],
    };

    let ask_form = BottomFormView {
        kind: BottomFormKind::AskQuestions {
            request_id: Some("req-ar".to_string()),
            tool_call_id: "call-ask".to_string(),
            tool_name: "ask_questions".to_string(),
            request: ask_request,
            submit_selected: false,
            validation_message: None,
        },
        title: "أحتاج إلى بعض التفاصيل أولًا".to_string(),
        fields: vec![
            BottomFormFieldView {
                label: "اختر وضع التخطيط".to_string(),
                help: String::new(),
                editor: BottomFormFieldEditorView::AskQuestion {
                    question: AskQuestionsQuestionView {
                        id: "q1".to_string(),
                        allow_multiple: false,
                        options: vec![
                            AskQuestionsOptionView {
                                id: "opt1".to_string(),
                                label: "ملء الشاشة".to_string(),
                                summary: Some("وضع ملء الشاشة الكامل".to_string()),
                                selected: true,
                            },
                            AskQuestionsOptionView {
                                id: "opt2".to_string(),
                                label: "مضمّن".to_string(),
                                summary: None,
                                selected: false,
                            },
                        ],
                        selected_row: 0,
                        custom_input: AskQuestionsInputFieldView {
                            label: "إدخال مخصّص".to_string(),
                            placeholder: "أضف خيارًا غير مدرج في القائمة".to_string(),
                            value: String::new(),
                            cursor: 0,
                        },
                    },
                },
            },
            BottomFormFieldView {
                label: "تأكيد الإعدادات".to_string(),
                help: String::new(),
                editor: BottomFormFieldEditorView::AskQuestion {
                    question: AskQuestionsQuestionView {
                        id: "q2".to_string(),
                        allow_multiple: false,
                        options: vec![AskQuestionsOptionView {
                            id: "yes".to_string(),
                            label: "نعم".to_string(),
                            summary: None,
                            selected: false,
                        }],
                        selected_row: 0,
                        custom_input: AskQuestionsInputFieldView {
                            label: "إدخال مخصّص".to_string(),
                            placeholder: "أضف خيارًا غير مدرج في القائمة".to_string(),
                            value: String::new(),
                            cursor: 0,
                        },
                    },
                },
            },
        ],
        selected_field: 0,
        scroll_offset: 0,
        footer_hint: "↑/↓ اختيار  Enter تأكيد  Esc إلغاء".to_string(),
        error_message: None,
    };

    let mut ask_app = build_arabic_view_model(Vec::new());
    ask_app.bottom_form = Some(Cow::Owned(ask_form));

    let mut form_terminal = Terminal::new(TestBackend::new(96, 36)).expect("form terminal");
    let mut form_runtime = UiRuntimeState::default();
    form_terminal
        .draw(|frame| {
            let _ = draw_ui(frame, &ask_app, &mut form_runtime);
        })
        .expect("draw Arabic RTL AskQuestions form");

    let ask_screen = render_rows(&form_terminal).join("\n");
    assert!(
        ask_screen.contains("السؤال 1/2"),
        "AskQuestions form must render Arabic meta from ar.json:\n{ask_screen}"
    );
    assert!(
        ask_screen.contains("تمت الإجابة عن 1"),
        "AskQuestions form must render Arabic answered count from ar.json:\n{ask_screen}"
    );
    assert!(
        ask_screen.contains("إرسال"),
        "AskQuestions form must render Arabic Submit tab from ar.json:\n{ask_screen}"
    );
    assert!(
        ask_screen.contains("ملء الشاشة") && ask_screen.contains("مضمّن"),
        "AskQuestions options missing:\n{ask_screen}"
    );

    let mcp_form = BottomFormView {
        kind: BottomFormKind::McpAdd,
        title: "إضافة خادم MCP".to_string(),
        fields: vec![
            BottomFormFieldView {
                label: "الاسم".to_string(),
                help: String::new(),
                editor: BottomFormFieldEditorView::Text {
                    value: "github".to_string(),
                    placeholder: "الاسم، مثل github".to_string(),
                    cursor: 6,
                    disabled: false,
                    secret: false,
                },
            },
            BottomFormFieldView {
                label: "النطاق".to_string(),
                help: String::new(),
                editor: BottomFormFieldEditorView::Choice {
                    options: vec!["مساحة العمل".to_string(), "المستخدم".to_string()],
                    selected: 0,
                },
            },
        ],
        selected_field: 0,
        scroll_offset: 0,
        footer_hint: "↑/↓ الحقل التالي  ←/→ تحريك المؤشر أو تبديل النوع  Enter حفظ  Esc إلغاء"
            .to_string(),
        error_message: None,
    };

    let mut mcp_app = build_arabic_view_model(Vec::new());
    mcp_app.bottom_form = Some(Cow::Owned(mcp_form));
    form_terminal
        .draw(|frame| {
            let _ = draw_ui(frame, &mcp_app, &mut form_runtime);
        })
        .expect("draw Arabic RTL MCP Add form");

    let mcp_screen = render_rows(&form_terminal).join("\n");
    assert!(
        mcp_screen.contains("إضافة خادم MCP"),
        "MCP form Arabic title missing:\n{mcp_screen}"
    );
    assert!(
        mcp_screen.contains("الاسم") && mcp_screen.contains("مساحة العمل"),
        "MCP form Arabic labels missing:\n{mcp_screen}"
    );
}
