use ratatui::{
    style::{Color, Style},
    text::{Line, Span},
};
use std::{cell::RefCell, sync::OnceLock};

use crate::view::{
    CliUiHookSlot, CliUiHookTokenRole, CliUiHookTokensView, CliUiHookVariant, CliUiHookView,
};

thread_local! {
    static ACTIVE_CLI_UI_HOOKS: RefCell<Vec<CliUiHookView>> = const { RefCell::new(Vec::new()) };
}

pub(in crate::ui) fn set_active_cli_ui_hooks(hooks: Vec<CliUiHookView>) {
    ACTIVE_CLI_UI_HOOKS.with(|active| {
        *active.borrow_mut() = hooks;
    });
}

pub(in crate::ui) fn clear_active_cli_ui_hooks() {
    ACTIVE_CLI_UI_HOOKS.with(|hooks| hooks.borrow_mut().clear());
}

static NO_COLOR_ENABLED: OnceLock<bool> = OnceLock::new();

#[cfg(test)]
thread_local! {
    static NO_COLOR_TEST_OVERRIDE: RefCell<Option<bool>> = const { RefCell::new(None) };
}

/// Honors the NO_COLOR specification (https://no-color.org/): any non-empty `NO_COLOR` env var
/// disables foreground/background ANSI colors while preserving structural text modifiers.
pub(crate) fn no_color_enabled() -> bool {
    #[cfg(test)]
    if let Some(override_value) = NO_COLOR_TEST_OVERRIDE.with(|cell| *cell.borrow()) {
        return override_value;
    }
    *NO_COLOR_ENABLED
        .get_or_init(|| std::env::var_os("NO_COLOR").is_some_and(|value| !value.is_empty()))
}

#[cfg(test)]
pub(crate) fn set_no_color_test_override(value: Option<bool>) {
    NO_COLOR_TEST_OVERRIDE.with(|cell| {
        *cell.borrow_mut() = value;
    });
}

pub(crate) fn apply_no_color_if_enabled(buf: &mut ratatui::buffer::Buffer) {
    if !no_color_enabled() {
        return;
    }
    for cell in &mut buf.content {
        cell.set_fg(Color::Reset);
        cell.set_bg(Color::Reset);
    }
}

pub(in crate::ui) fn primary_text_style() -> Style {
    Style::default().fg(Color::Reset)
}

pub(in crate::ui) fn subtle_aux_text_style() -> Style {
    Style::default().fg(Color::Rgb(128, 128, 128))
}

pub(in crate::ui) fn conversation_body_text_style() -> Style {
    Style::default().fg(Color::Reset)
}

fn with_active_cli_ui_hook<R>(
    slot: CliUiHookSlot,
    f: impl FnOnce(&CliUiHookView) -> R,
) -> Option<R> {
    ACTIVE_CLI_UI_HOOKS.with(|hooks| {
        hooks
            .borrow()
            .iter()
            .rev()
            .find(|hook| hook.slot == slot)
            .map(f)
    })
}

fn cli_ui_token_color(role: CliUiHookTokenRole) -> Option<Color> {
    match role {
        CliUiHookTokenRole::Default => None,
        CliUiHookTokenRole::Primary => Some(Color::Cyan),
        CliUiHookTokenRole::Secondary => Some(Color::DarkGray),
        CliUiHookTokenRole::Muted => Some(Color::DarkGray),
        CliUiHookTokenRole::Accent => Some(Color::Magenta),
        CliUiHookTokenRole::Success => Some(Color::Green),
        CliUiHookTokenRole::Warning => Some(Color::Yellow),
        CliUiHookTokenRole::Danger => Some(Color::Red),
    }
}

fn cli_ui_variant_colors(variant: CliUiHookVariant) -> CliUiHookTokensView {
    match variant {
        CliUiHookVariant::Default => CliUiHookTokensView::default(),
        CliUiHookVariant::Accented => CliUiHookTokensView {
            border: Some(CliUiHookTokenRole::Accent),
            accent: Some(CliUiHookTokenRole::Accent),
            ..CliUiHookTokensView::default()
        },
        CliUiHookVariant::Muted => CliUiHookTokensView {
            foreground: Some(CliUiHookTokenRole::Muted),
            border: Some(CliUiHookTokenRole::Muted),
            ..CliUiHookTokensView::default()
        },
        CliUiHookVariant::Warning => CliUiHookTokensView {
            foreground: Some(CliUiHookTokenRole::Warning),
            border: Some(CliUiHookTokenRole::Warning),
            accent: Some(CliUiHookTokenRole::Warning),
        },
        CliUiHookVariant::Success => CliUiHookTokensView {
            foreground: Some(CliUiHookTokenRole::Success),
            border: Some(CliUiHookTokenRole::Success),
            accent: Some(CliUiHookTokenRole::Success),
        },
        CliUiHookVariant::Danger => CliUiHookTokensView {
            foreground: Some(CliUiHookTokenRole::Danger),
            border: Some(CliUiHookTokenRole::Danger),
            accent: Some(CliUiHookTokenRole::Danger),
        },
    }
}

fn cli_ui_token_role(
    hook: &CliUiHookView,
    selector: impl Fn(&CliUiHookTokensView) -> Option<CliUiHookTokenRole>,
) -> Option<CliUiHookTokenRole> {
    selector(&hook.tokens).or_else(|| {
        hook.variant
            .and_then(|variant| selector(&cli_ui_variant_colors(variant)))
    })
}

pub(in crate::ui) fn cli_ui_foreground_color(slot: CliUiHookSlot) -> Option<Color> {
    with_active_cli_ui_hook(slot, |hook| {
        cli_ui_token_role(hook, |tokens| tokens.foreground)
    })
    .flatten()
    .and_then(cli_ui_token_color)
}

pub(in crate::ui) fn cli_ui_border_color(slot: CliUiHookSlot) -> Option<Color> {
    with_active_cli_ui_hook(slot, |hook| cli_ui_token_role(hook, |tokens| tokens.border))
        .flatten()
        .and_then(cli_ui_token_color)
}

pub(in crate::ui) fn cli_ui_accent_color(slot: CliUiHookSlot) -> Option<Color> {
    with_active_cli_ui_hook(slot, |hook| cli_ui_token_role(hook, |tokens| tokens.accent))
        .flatten()
        .and_then(cli_ui_token_color)
}

pub(in crate::ui) fn cli_ui_prefix(slot: CliUiHookSlot) -> Option<String> {
    with_active_cli_ui_hook(slot, |hook| hook.prefix.clone()).flatten()
}

pub(in crate::ui) fn cli_ui_suffix(slot: CliUiHookSlot) -> Option<String> {
    with_active_cli_ui_hook(slot, |hook| hook.suffix.clone()).flatten()
}

pub(in crate::ui) fn patch_style_foreground(style: Style, color: Option<Color>) -> Style {
    match color {
        Some(color) => style.fg(color),
        None => style,
    }
}

pub(in crate::ui) fn patch_style_border(style: Style, color: Option<Color>) -> Style {
    match color {
        Some(color) => style.fg(color),
        None => style,
    }
}

pub(in crate::ui) fn patch_lines_foreground(
    lines: Vec<Vec<Span<'static>>>,
    color: Option<Color>,
) -> Vec<Vec<Span<'static>>> {
    let Some(color) = color else {
        return lines;
    };

    lines
        .into_iter()
        .map(|line| {
            line.into_iter()
                .map(|span| Span::styled(span.content, span.style.fg(color)))
                .collect()
        })
        .collect()
}

pub(in crate::ui) fn markdown_message_body_style(
    slot: CliUiHookSlot,
    selected_override: Option<Color>,
) -> Style {
    if let Some(color) = selected_override {
        return conversation_body_text_style().fg(color);
    }

    cli_ui_foreground_color(slot)
        .map(|color| conversation_body_text_style().fg(color))
        .unwrap_or_else(conversation_body_text_style)
}

pub(in crate::ui) fn patch_line_foreground(
    line: Line<'static>,
    color: Option<Color>,
) -> Line<'static> {
    let Some(color) = color else {
        return line;
    };

    let alignment = line.alignment;
    let spans: Vec<Span<'static>> = line
        .spans
        .into_iter()
        .map(|span| Span::styled(span.content, span.style.fg(color)))
        .collect();
    let mut out = Line::from(spans);
    if let Some(align) = alignment {
        out = out.alignment(align);
    }
    out
}

pub(in crate::ui) fn patch_line_style(
    line: Line<'static>,
    map: impl Fn(Style) -> Style + Copy,
) -> Line<'static> {
    let alignment = line.alignment;
    let spans: Vec<Span<'static>> = line
        .spans
        .into_iter()
        .map(|span| Span::styled(span.content, map(span.style)))
        .collect();
    let mut out = Line::from(spans);
    if let Some(align) = alignment {
        out = out.alignment(align);
    }
    out
}

pub(in crate::ui) fn patch_lines_style(
    lines: Vec<Line<'static>>,
    map: impl Fn(Style) -> Style + Copy,
) -> Vec<Line<'static>> {
    lines
        .into_iter()
        .map(|line| patch_line_style(line, map))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cli_ui_hook_color_and_affix_lookups_use_last_matching_slot() {
        set_active_cli_ui_hooks(vec![
            CliUiHookView {
                slot: CliUiHookSlot::MessageTool,
                variant: Some(CliUiHookVariant::Warning),
                tokens: CliUiHookTokensView::default(),
                prefix: Some("first".to_string()),
                suffix: None,
            },
            CliUiHookView {
                slot: CliUiHookSlot::MessageTool,
                variant: Some(CliUiHookVariant::Accented),
                tokens: CliUiHookTokensView {
                    foreground: Some(CliUiHookTokenRole::Success),
                    border: None,
                    accent: None,
                },
                prefix: Some("second".to_string()),
                suffix: Some("tail".to_string()),
            },
        ]);

        assert_eq!(
            cli_ui_foreground_color(CliUiHookSlot::MessageTool),
            Some(Color::Green)
        );
        assert_eq!(
            cli_ui_border_color(CliUiHookSlot::MessageTool),
            Some(Color::Magenta)
        );
        assert_eq!(
            cli_ui_accent_color(CliUiHookSlot::MessageTool),
            Some(Color::Magenta)
        );
        assert_eq!(
            cli_ui_prefix(CliUiHookSlot::MessageTool).as_deref(),
            Some("second")
        );
        assert_eq!(
            cli_ui_suffix(CliUiHookSlot::MessageTool).as_deref(),
            Some("tail")
        );
        assert_eq!(cli_ui_foreground_color(CliUiHookSlot::InputFrame), None);

        clear_active_cli_ui_hooks();
    }
}
