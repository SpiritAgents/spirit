//! TUI manual shell mode helpers.

const LOCAL_SHELL_TOOL_CALL_PREFIX: &str = "local-shell-";

pub(crate) fn should_enter_shell_mode(
    trigger: char,
    input: &str,
    cursor: usize,
    shell_mode_active: bool,
) -> bool {
    trigger == '!' && !shell_mode_active && input.is_empty() && cursor == 0
}

pub(crate) fn should_exit_shell_mode_on_backspace(
    input: &str,
    cursor: usize,
    shell_mode_active: bool,
) -> bool {
    shell_mode_active && input.is_empty() && cursor == 0
}

pub(crate) fn is_local_tool_call_id(id: &str) -> bool {
    id.starts_with(LOCAL_SHELL_TOOL_CALL_PREFIX)
}
