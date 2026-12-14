pub mod adapters;
pub mod ask_questions;
mod background_task_display;
pub mod bidi;
pub mod chat_archive;
pub mod cli;
pub mod cli_bootstrap;
pub mod conversation_select;
pub mod daemon;
pub mod fork;
pub mod headless;
pub mod hooks;
pub mod hooks_types;
pub mod host_protocol;
pub mod host_runtime;
pub mod locale;
pub mod logging;
pub mod mcp;
pub mod mcp_types;
pub mod model_registry;
mod move_background;
pub mod os_open;
pub mod parity_cli;
pub mod permissions;
pub mod permissions_types;
pub mod plan;
pub mod ports;
pub mod product;
pub mod relative_time;
pub mod remote;
pub mod rewind;
pub mod rules;
pub mod runtime_handle;
pub mod runtime_sync;
pub mod serve;
pub mod session;
pub mod session_cli;
pub mod shell;
pub mod skills;
pub mod subagent_display;
pub mod thread_timeline;
pub mod tool_ui;
pub mod tui;
pub mod ui;
pub mod view;
mod word_wrap;

rust_i18n::i18n!("target/i18n", fallback = "en-US");

pub use cli::{
    ConfigCommand, ExtensionCommand, ExtensionMarketplaceCommand, HookCommand, McpCommand,
    ModelAddCommand, ModelCommand, PermissionCommand, RemoteCommand, SessionCommand,
    handle_config_cli, handle_extension_cli, handle_hooks_cli, handle_mcp_cli, handle_model_cli,
    handle_permissions_cli, handle_session_cli,
};
pub use cli_bootstrap::{GlobalCliOptions, bootstrap_config, resolve_session_tui_mode};
pub use headless::run_headless_prompt;
pub use parity_cli::{
    AutomationCommand, GitCommand, SkillCommand, TaskCommand, handle_automation_cli,
    handle_git_cli, handle_skill_cli, handle_task_cli,
};
pub use serve::run_serve;
pub use tui::TuiShell;
