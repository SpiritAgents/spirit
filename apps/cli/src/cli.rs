use anyhow::{Context, Result, anyhow};
use clap::{Args, Subcommand};
use rust_i18n::t;
use serde_json::{Map, Number, Value};
use std::collections::BTreeMap;
use std::fs;
use std::io::{self, IsTerminal, Write};
use std::{env, path::PathBuf};

use crate::{
    adapters::{DaemonConfigStore, DefaultAppPaths},
    daemon::DaemonRuntime,
    host_protocol::{
        ConnectFormFieldKind, ConnectFormFieldTarget, EFFORT_TOKENS, PatchField,
        ProviderAuthBeginRequest, ProviderAuthPollRequest, ProviderAuthorizationStep,
        ProviderConnectRequest, ProviderContributionSummary, ProviderInspectedInstance,
        ProviderInspectedModel, ProviderManualModelEntry, ProviderManualModelsAddRequest,
        ProviderModelPreferencesPatch, ProviderModelsUpdatePreferencesRequest,
        ProviderUpdateInstanceRequest, SetActiveModelOption, is_connect_form_field_visible,
        normalize_effort_token,
    },
    mcp::{example_github_mcp_config, user_mcp_config_path, workspace_mcp_config_path},
    model_registry::{
        AppConfig, CredentialSlot, ModelRef, models_in_display_order,
        parse_model_ref_selector_from_instances,
    },
    ports::{AppPaths, ConfigStore},
};

#[derive(Args)]
pub struct ModelAddCommand {
    #[arg(value_name = "name")]
    pub name: String,
    /// Provider contribution ID, `extensionId::providerId`, or existing instance ID.
    #[arg(long, value_name = "provider")]
    pub provider: Option<String>,
    /// Provider connectForm option as key=value (repeatable; do not pass secrets here).
    #[arg(long = "option", value_name = "key=value")]
    pub options: Vec<String>,
    /// Bind a credential slot to an environment variable as slot=ENV_VAR (repeatable).
    #[arg(long = "credential-env", value_name = "slot=ENV_VAR")]
    pub credential_envs: Vec<String>,
    /// Unified effort token: default, none, minimal, low, medium, high, xhigh, max.
    #[arg(long, value_name = "token")]
    pub effort: Option<String>,
    /// Model capability ID (repeatable). Use languageModel, image, audio, video or a provider operation.
    #[arg(long = "capability", value_name = "id", value_parser = clap::builder::NonEmptyStringValueParser::new())]
    pub capabilities: Vec<String>,
    #[arg(long, value_name = "context_length")]
    pub context_length: Option<u64>,
}

#[derive(Subcommand)]
pub enum ModelCommand {
    /// List available models and their current knobs
    List,
    /// Connect a provider or add a manual model
    Add(Box<ModelAddCommand>),
    /// Remove a manually added model
    Remove {
        #[arg(value_name = "name")]
        name: String,
    },
    /// Switch the active model
    Use {
        #[arg(value_name = "name")]
        name: String,
    },
    /// Show the currently active model
    Current,
}

#[derive(Subcommand)]
pub enum ConfigCommand {
    /// Display the current configuration
    Show,
    /// Set the default provider base URL
    SetBase {
        #[arg(value_name = "url")]
        url: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Subcommand)]
pub enum RemoteCommand {
    /// Enable Remote Control and start the workbench host
    Enable {
        #[arg(long)]
        host: Option<String>,
        #[arg(long)]
        port: Option<u16>,
    },
    /// Disable Remote Control
    Disable,
    /// Show Remote Control status and paired devices
    Status,
    /// Update Remote Control bind host or port
    Config {
        #[arg(long)]
        host: Option<String>,
        #[arg(long)]
        port: Option<u16>,
    },
    /// Pair a new remote device interactively
    Pair {
        #[arg(long)]
        name: Option<String>,
        #[arg(long)]
        origin: Option<String>,
    },
    /// List paired Remote Control devices
    List,
    /// Rename a paired device
    Rename { device_id: String, name: String },
    /// Revoke access for a paired device
    Revoke { device_id: String },
}

#[derive(Subcommand)]
pub enum McpCommand {
    /// List configured MCP servers
    List,
    /// Show resolved MCP configuration files and entries
    Show,
    /// Initialize a workspace MCP configuration template
    Init {
        #[arg(long, default_value_t = false)]
        force: bool,
    },
    /// Enable a configured MCP server
    Enable {
        #[arg(value_name = "name")]
        name: String,
    },
    /// Disable a configured MCP server
    Disable {
        #[arg(value_name = "name")]
        name: String,
    },
    /// Inspect an MCP server's status and capabilities
    Inspect {
        #[arg(value_name = "name")]
        name: String,
    },
    /// List tools exposed by an MCP server
    Tools {
        #[arg(value_name = "name")]
        name: String,
    },
    /// Call a tool on an MCP server
    CallTool {
        #[arg(value_name = "name")]
        name: String,
        #[arg(value_name = "tool")]
        tool: String,
        #[arg(long, value_name = "args_json")]
        args_json: Option<String>,
    },
    /// List resources exposed by an MCP server
    Resources {
        #[arg(value_name = "name")]
        name: String,
    },
    /// List prompts exposed by an MCP server
    Prompts {
        #[arg(value_name = "name")]
        name: String,
    },
    /// Read a resource from an MCP server
    ReadResource {
        #[arg(value_name = "name")]
        name: String,
        #[arg(value_name = "uri")]
        uri: String,
    },
    /// Fetch a rendered prompt from an MCP server
    GetPrompt {
        #[arg(value_name = "name")]
        name: String,
        #[arg(value_name = "prompt")]
        prompt: String,
        #[arg(long, value_name = "args_json")]
        args_json: Option<String>,
    },
}

pub use crate::hooks::HookCommand;

pub fn handle_hooks_cli(action: HookCommand) -> Result<()> {
    crate::hooks::handle_hooks_cli(action)
}

pub use crate::permissions::PermissionCommand;

pub fn handle_permissions_cli(action: PermissionCommand) -> Result<()> {
    crate::permissions::handle_permissions_cli(action)
}

pub use crate::session_cli::SessionCommand;

pub fn handle_session_cli(action: SessionCommand) -> Result<()> {
    crate::session_cli::handle_session_cli(action)
}

#[derive(Subcommand)]
pub enum ExtensionCommand {
    /// List installed extensions
    List,
    /// Import an extension from a local ZIP archive
    Import {
        #[arg(value_name = "archive")]
        archive: String,
    },
    /// Remove an installed extension by ID
    Remove {
        #[arg(value_name = "id")]
        id: String,
    },
    /// Install an extension from a configured marketplace
    Install {
        #[arg(value_name = "name")]
        name: String,
        /// Marketplace source name when multiple sources provide the same extension
        #[arg(long, value_name = "marketplace")]
        marketplace: Option<String>,
    },
    /// Update an installed extension from its recorded marketplace source
    Update {
        #[arg(value_name = "name")]
        name: String,
    },
    /// Manage extension marketplaces
    Marketplace {
        #[command(subcommand)]
        action: ExtensionMarketplaceCommand,
    },
}

#[derive(Subcommand)]
pub enum ExtensionMarketplaceCommand {
    /// Add a marketplace from a local directory, a git repository, or an HTTP index URL
    Add {
        #[arg(value_name = "url|path")]
        locator: String,
        /// Git ref (tag, branch, or commit); defaults to the remote default branch
        #[arg(long, value_name = "ref")]
        git_ref: Option<String>,
    },
    /// List configured marketplaces
    List,
    /// Remove a marketplace by name
    Remove {
        #[arg(value_name = "name")]
        name: String,
    },
}

pub fn parse_key_value_option(raw: &str) -> Result<(String, String)> {
    let Some((key, value)) = raw.split_once('=') else {
        return Err(anyhow!(
            "{}",
            t!("cli.model.error.option_invalid", raw = raw)
        ));
    };
    let key = key.trim();
    if key.is_empty() {
        return Err(anyhow!(
            "{}",
            t!("cli.model.error.option_invalid", raw = raw)
        ));
    }
    Ok((key.to_string(), value.to_string()))
}

pub fn parse_credential_env_option(raw: &str) -> Result<(String, String)> {
    let Some((slot, env_var)) = raw.split_once('=') else {
        return Err(anyhow!(
            "{}",
            t!("cli.model.error.credential_env_invalid", raw = raw)
        ));
    };
    let slot = slot.trim();
    let env_var = env_var.trim();
    if slot.is_empty() || env_var.is_empty() {
        return Err(anyhow!(
            "{}",
            t!("cli.model.error.credential_env_invalid", raw = raw)
        ));
    }
    Ok((slot.to_string(), env_var.to_string()))
}

pub fn coerce_option_value(raw: &str, kind: Option<ConnectFormFieldKind>) -> Result<Value> {
    match kind {
        Some(ConnectFormFieldKind::Boolean) => match raw.trim().to_ascii_lowercase().as_str() {
            "true" | "1" | "yes" | "on" => Ok(Value::Bool(true)),
            "false" | "0" | "no" | "off" => Ok(Value::Bool(false)),
            _ => Err(anyhow!("invalid boolean option value: {raw}")),
        },
        Some(ConnectFormFieldKind::Number) => {
            let trimmed = raw.trim();
            if let Ok(i) = trimmed.parse::<i64>() {
                Ok(Value::Number(Number::from(i)))
            } else {
                let f = trimmed
                    .parse::<f64>()
                    .map_err(|_| anyhow!("invalid numeric option value: {raw}"))?;
                Number::from_f64(f)
                    .map(Value::Number)
                    .ok_or_else(|| anyhow!("invalid numeric option value: {raw}"))
            }
        }
        _ => Ok(Value::String(raw.to_string())),
    }
}

fn format_inspected_model_status(
    instance: &ProviderInspectedInstance,
    model: &ProviderInspectedModel,
) -> String {
    let mut tags = Vec::new();
    if instance.status == "unavailable" {
        let reason = instance
            .unavailable_reason
            .as_deref()
            .unwrap_or("unavailable");
        tags.push(t!("cli.model.status.unavailable", reason = reason).into_owned());
    }
    if model.profile_source == "unknown" {
        tags.push(t!("cli.model.status.unknown").into_owned());
    }
    if tags.is_empty() {
        String::new()
    } else {
        format!(" [{}]", tags.join(", "))
    }
}

fn format_inspected_model_knobs(model: &ProviderInspectedModel) -> String {
    let mut parts = Vec::new();
    if let Some(prefs) = model.preferences.as_ref() {
        if let Some(effort) = prefs.effort.as_deref() {
            parts.push(format!("effort={effort}"));
        }
        if let Some(thinking) = prefs.thinking_enabled {
            parts.push(format!("thinking={}", if thinking { "on" } else { "off" }));
        }
        if let Some(tier) = prefs.service_tier.as_deref() {
            parts.push(format!("serviceTier={tier}"));
        }
        if let Some(mode) = prefs.mode.as_deref() {
            parts.push(format!("mode={mode}"));
        }
    }
    if let Some(err) = model.knobs_error.as_deref() {
        parts.push(format!("error={err}"));
    }
    if parts.is_empty() {
        t!("cli.common.unset").into_owned()
    } else {
        parts.join(", ")
    }
}

fn validate_manual_model_capabilities(
    contribution: &ProviderContributionSummary,
    requested: &[String],
) -> Result<()> {
    let mut available = vec!["image", "audio", "video"];
    if contribution.supports_language_models() {
        available.insert(0, "languageModel");
    }
    available.extend(
        contribution
            .model_capabilities
            .iter()
            .map(|item| item.id.as_str()),
    );
    if let Some(invalid) = requested
        .iter()
        .find(|id| !available.contains(&id.as_str()))
    {
        return Err(anyhow!(
            "{}",
            t!(
                "cli.model.error.capability_invalid",
                received = invalid,
                expected = available.join(", "),
            )
        ));
    }
    Ok(())
}

fn format_inspected_model_capabilities(
    instance: &ProviderInspectedInstance,
    model: &ProviderInspectedModel,
) -> String {
    match model.profile.as_ref() {
        Some(profile) if !profile.capabilities.is_empty() => profile
            .capabilities
            .iter()
            .map(|id| {
                instance
                    .contribution
                    .as_ref()
                    .and_then(|provider| {
                        provider.model_capabilities.iter().find(|cap| &cap.id == id)
                    })
                    .map_or_else(|| id.clone(), |cap| format!("{} ({id})", cap.display_name))
            })
            .collect::<Vec<_>>()
            .join(", "),
        _ => t!("cli.model.status.unknown").into_owned(),
    }
}

fn print_inspected_instances_models(instances: &[ProviderInspectedInstance]) {
    for instance in instances {
        for model in models_in_display_order(&instance.models) {
            println!(
                "{}",
                t!(
                    "cli.model.list_entry",
                    name = model.name,
                    provider_id = instance.id,
                    status = format_inspected_model_status(instance, model),
                    knobs = format_inspected_model_knobs(model),
                    capabilities = format_inspected_model_capabilities(instance, model),
                )
            );
        }
    }
}

#[cfg(unix)]
struct StdinEchoGuard {
    fd: std::os::fd::RawFd,
    original: libc::termios,
    signal_ids: Vec<signal_hook::SigId>,
}

#[cfg(unix)]
impl StdinEchoGuard {
    fn disable_echo(fd: std::os::fd::RawFd) -> io::Result<Self> {
        use signal_hook::consts::signal::{SIGHUP, SIGINT, SIGTERM};

        let mut original = std::mem::MaybeUninit::<libc::termios>::uninit();
        // SAFETY: `tcgetattr` initializes `original` when it returns 0 on a valid TTY fd.
        if unsafe { libc::tcgetattr(fd, original.as_mut_ptr()) } != 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: `tcgetattr` succeeded, so `original` is initialized.
        let original = unsafe { original.assume_init() };
        let mut no_echo = original;
        no_echo.c_lflag &= !libc::ECHO;
        // SAFETY: `no_echo` is a valid termios struct derived from `tcgetattr`.
        if unsafe { libc::tcsetattr(fd, libc::TCSANOW, &no_echo) } != 0 {
            return Err(io::Error::last_os_error());
        }
        let mut guard = Self {
            fd,
            original,
            signal_ids: Vec::with_capacity(3),
        };
        for signal in [SIGINT, SIGTERM, SIGHUP] {
            // SAFETY: Only calls POSIX async-signal-safe `libc::tcsetattr` and
            // `signal_hook::low_level::emulate_default_handler`.
            let id = unsafe {
                signal_hook::low_level::register(signal, move || {
                    let _ = libc::tcsetattr(fd, libc::TCSANOW, &original);
                    let _ = signal_hook::low_level::emulate_default_handler(signal);
                })?
            };
            guard.signal_ids.push(id);
        }
        Ok(guard)
    }
}

#[cfg(unix)]
impl Drop for StdinEchoGuard {
    fn drop(&mut self) {
        // SAFETY: restores the original termios saved by `disable_echo`.
        let _ = unsafe { libc::tcsetattr(self.fd, libc::TCSANOW, &self.original) };
        for id in self.signal_ids.drain(..) {
            signal_hook::low_level::unregister(id);
        }
    }
}

#[cfg(windows)]
struct StdinEchoGuard {
    handle: windows_sys::Win32::Foundation::HANDLE,
    original_mode: u32,
}

#[cfg(windows)]
impl StdinEchoGuard {
    fn disable_echo() -> io::Result<Self> {
        use windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE;
        use windows_sys::Win32::System::Console::{
            ENABLE_ECHO_INPUT, GetConsoleMode, GetStdHandle, STD_INPUT_HANDLE, SetConsoleMode,
        };

        // SAFETY: Win32 console API calls on the standard input handle.
        let handle = unsafe { GetStdHandle(STD_INPUT_HANDLE) };
        if handle.is_null() || handle == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        let mut original_mode: u32 = 0;
        if unsafe { GetConsoleMode(handle, &mut original_mode) } == 0 {
            return Err(io::Error::last_os_error());
        }
        let no_echo = original_mode & !ENABLE_ECHO_INPUT;
        if unsafe { SetConsoleMode(handle, no_echo) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(Self {
            handle,
            original_mode,
        })
    }
}

#[cfg(windows)]
impl Drop for StdinEchoGuard {
    fn drop(&mut self) {
        use windows_sys::Win32::System::Console::SetConsoleMode;
        // SAFETY: restores the original console input mode.
        let _ = unsafe { SetConsoleMode(self.handle, self.original_mode) };
    }
}

fn read_secret_line_from_stdin() -> io::Result<String> {
    let stdin = io::stdin();
    let mut input = String::new();
    if !stdin.is_terminal() {
        stdin.read_line(&mut input)?;
        return Ok(input);
    }

    #[cfg(unix)]
    let _echo_guard = {
        use std::os::fd::AsRawFd;
        StdinEchoGuard::disable_echo(stdin.as_raw_fd())?
    };
    #[cfg(windows)]
    let _echo_guard = StdinEchoGuard::disable_echo()?;

    let read_result = stdin.read_line(&mut input);
    #[cfg(any(unix, windows))]
    drop(_echo_guard);
    // Echo was suppressed for Enter as well, so advance stderr to the next line.
    let _ = writeln!(io::stderr());
    read_result?;
    Ok(input)
}

fn normalize_secret_input(raw: &str, label: &str) -> Result<String> {
    let trimmed = raw.trim().to_string();
    if trimmed.is_empty() {
        return Err(anyhow!(
            "{}",
            t!("form.model.validation.field_required", label = label)
        ));
    }
    Ok(trimmed)
}

fn prompt_secret_from_stdin(label: &str) -> Result<String> {
    eprint!("{}", t!("cli.model.prompt_credential", label = label));
    io::stderr().flush()?;
    let input =
        read_secret_line_from_stdin().context(t!("cli.model.api_key_read_failed").into_owned())?;
    normalize_secret_input(&input, label)
}

fn run_cli_headless_authorization(
    runtime: &mut DaemonRuntime,
    contribution: &ProviderContributionSummary,
    config: &Map<String, Value>,
) -> Result<(String, Option<Map<String, Value>>)> {
    let begun = runtime.provider_auth_begin(&ProviderAuthBeginRequest {
        extension_id: contribution.extension_id.clone(),
        provider_id: contribution.provider_id.clone(),
        config: (!config.is_empty()).then(|| config.clone()),
        loopback_available: Some(true),
        ..ProviderAuthBeginRequest::default()
    })?;

    let session_id = begun.session_id.clone();
    let instance_id = begun.instance_id.clone();
    let mut status = begun.status;
    let mut step = begun.step;
    let mut config_patch = begun.config_patch;

    loop {
        let mut authorization_code = None;
        let mut confirm_install = None;
        if let Some(current_step) = step.as_ref() {
            match current_step {
                ProviderAuthorizationStep::InstallRequired {
                    request_id,
                    name,
                    command,
                    error,
                } => {
                    if let Some(reason) = error {
                        eprintln!("{reason}");
                    }
                    let mut answer = String::new();
                    if io::stdin().is_terminal() {
                        eprintln!(
                            "{} [y/N]",
                            t!(
                                "form.model.auth.install_prompt",
                                name = name,
                                command = command
                            )
                        );
                        if let Err(err) = io::stdin().read_line(&mut answer) {
                            let _ = runtime.provider_auth_cancel(&session_id);
                            return Err(err.into());
                        }
                    }
                    if !matches!(answer.trim().to_ascii_lowercase().as_str(), "y" | "yes") {
                        let _ = runtime.provider_auth_cancel(&session_id);
                        return Err(anyhow!("{}", t!("tui.model_add.auth_cancelled")));
                    }
                    confirm_install = Some(request_id.clone());
                }
                ProviderAuthorizationStep::Installing { name } => {
                    println!("{}", t!("form.model.auth.installing", name = name));
                }
                ProviderAuthorizationStep::Waiting { message } => {
                    if let Some(msg) = message {
                        println!("{msg}");
                    }
                }
                ProviderAuthorizationStep::OpenUrl { url, message, .. }
                | ProviderAuthorizationStep::AuthorizationCode { url, message } => {
                    if let Some(msg) = message.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                        println!("{msg}");
                    }
                    println!("{}", t!("cli.model.auth.open_url", url = url));
                    let _ = crate::os_open::open_url_in_os(url);
                    if matches!(
                        current_step,
                        ProviderAuthorizationStep::AuthorizationCode { .. }
                    ) {
                        match prompt_secret_from_stdin(&t!("form.model.auth.code")) {
                            Ok(code) => authorization_code = Some(code),
                            Err(err) => {
                                let _ = runtime.provider_auth_cancel(&session_id);
                                return Err(err);
                            }
                        }
                    }
                }
                ProviderAuthorizationStep::DeviceCode {
                    verification_url,
                    user_code,
                    message,
                    ..
                } => {
                    if let Some(msg) = message.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                        println!("{msg}");
                    }
                    println!(
                        "{}",
                        t!(
                            "cli.model.auth.device_code",
                            url = verification_url,
                            code = user_code
                        )
                    );
                }
                ProviderAuthorizationStep::Completed {
                    config_patch: step_patch,
                    ..
                } => {
                    if config_patch.is_none() {
                        config_patch = step_patch.clone();
                    }
                    return Ok((instance_id, config_patch));
                }
                ProviderAuthorizationStep::Failed { message, .. } => {
                    return Err(anyhow!("{message}"));
                }
            }
        }

        match status.as_str() {
            "completed" => return Ok((instance_id, config_patch)),
            "failed" => return Err(anyhow!("provider authorization failed")),
            "cancelled" => return Err(anyhow!("provider authorization cancelled")),
            _ => {
                if !matches!(
                    step,
                    Some(
                        ProviderAuthorizationStep::Installing { .. }
                            | ProviderAuthorizationStep::InstallRequired { .. }
                    )
                ) {
                    println!("{}", t!("cli.model.auth.waiting"));
                }
                let request = ProviderAuthPollRequest {
                    authorization_code,
                    confirm_install,
                    session_id: session_id.clone(),
                    advance: Some(true),
                };
                let polled = match crate::headless::with_interrupt_guard(|interrupted| {
                    runtime.provider_auth_poll(&request, interrupted)
                }) {
                    Ok(resp) => resp,
                    Err(err) => {
                        let _ = runtime.provider_auth_cancel(&session_id);
                        return Err(err);
                    }
                };
                status = polled.status;
                step = polled.step;
                if polled.config_patch.is_some() {
                    config_patch = polled.config_patch;
                }
            }
        }
    }
}

fn build_catalog_model_preferences_patch(
    effort_pref: Option<&str>,
    profile_override: Option<&Value>,
) -> Option<ProviderModelPreferencesPatch> {
    if effort_pref.is_none() && profile_override.is_none() {
        return None;
    }
    let mut patch = ProviderModelPreferencesPatch::default();
    if let Some(effort) = effort_pref {
        patch.effort = PatchField::Set(effort.to_string());
    }
    if let Some(profile) = profile_override {
        patch.profile = PatchField::Set(profile.clone());
    }
    Some(patch)
}

fn find_catalog_contribution<'a>(
    catalog: &'a [ProviderContributionSummary],
    selector: &str,
) -> Option<&'a ProviderContributionSummary> {
    let trimmed = selector.trim();
    if let Some((ext_id, prov_id)) = trimmed.split_once("::") {
        return catalog
            .iter()
            .find(|c| c.extension_id == ext_id.trim() && c.provider_id == prov_id.trim());
    }
    catalog
        .iter()
        .find(|c| c.provider_id == trimmed || c.extension_id == trimmed)
}

pub fn handle_model_cli(action: ModelCommand) -> Result<()> {
    let config_store = DaemonConfigStore;
    let workspace_root = env::current_dir()?;

    match action {
        ModelCommand::List => {
            let mut runtime = DaemonRuntime::new_host_only(workspace_root)?;
            let listed = runtime.provider_list_instances_warmed(None)?;
            let current_display = listed
                .active_model
                .as_ref()
                .map(|m| format!("{}::{}", m.provider_id, m.name))
                .unwrap_or_else(|| t!("cli.common.unset").into_owned());
            println!("{}", t!("cli.model.current", model = current_display));
            println!("{}", t!("cli.model.list_header"));
            print_inspected_instances_models(&listed.instances);
        }
        ModelCommand::Add(add) => {
            let ModelAddCommand {
                name,
                provider,
                options,
                credential_envs,
                effort,
                capabilities,
                context_length,
            } = *add;

            let normalized_effort = match effort.as_deref() {
                Some(raw) => Some(
                    normalize_effort_token(raw)
                        .ok_or_else(|| {
                            anyhow!(
                                "{}",
                                t!(
                                    "cli.model.error.effort_invalid",
                                    expected = EFFORT_TOKENS.join(", "),
                                    received = raw
                                )
                            )
                        })?
                        .to_string(),
                ),
                None => None,
            };

            let mut parsed_options = Vec::with_capacity(options.len());
            for raw in &options {
                parsed_options.push(parse_key_value_option(raw)?);
            }

            let mut credential_channels: BTreeMap<String, CredentialSlot> = BTreeMap::new();
            for raw in &credential_envs {
                let (slot, env_var) = parse_credential_env_option(raw)?;
                credential_channels.insert(
                    slot,
                    CredentialSlot {
                        env: Some(env_var),
                        ..CredentialSlot::default()
                    },
                );
            }

            let profile_override = if !capabilities.is_empty() || context_length.is_some() {
                let mut obj = Map::new();
                if !capabilities.is_empty() {
                    obj.insert(
                        "capabilities".to_string(),
                        Value::Array(capabilities.iter().cloned().map(Value::String).collect()),
                    );
                }
                if let Some(ctx) = context_length {
                    if ctx == 0 {
                        return Err(anyhow!("{}", t!("cli.model.error.context_length_positive")));
                    }
                    obj.insert(
                        "contextLength".to_string(),
                        Value::Number(Number::from(ctx)),
                    );
                }
                Some(Value::Object(obj))
            } else {
                None
            };

            let manual_entry = ProviderManualModelEntry {
                name: name.clone(),
                profile: profile_override.clone(),
            };
            let effort_pref = normalized_effort
                .as_deref()
                .filter(|token| *token != "default")
                .map(str::to_string);

            let mut runtime = DaemonRuntime::new_host_only(workspace_root)?;
            let instances = runtime.provider_list_instances(None)?;

            if let Some(provider_arg) = provider.as_deref()
                && parsed_options.is_empty()
                && credential_channels.is_empty()
                && let Some(instance) = instances.instances.iter().find(|i| i.id == provider_arg)
            {
                if let Some(contribution) = instance.contribution.as_ref() {
                    validate_manual_model_capabilities(contribution, &capabilities)?;
                }
                let added =
                    runtime.provider_manual_models_add(&ProviderManualModelsAddRequest {
                        instance_id: provider_arg.to_string(),
                        models: vec![manual_entry],
                        set_active_model: Some(SetActiveModelOption::Ref(ModelRef {
                            provider_id: provider_arg.to_string(),
                            name: name.clone(),
                        })),
                    })?;
                if let Some(effort) = effort_pref.as_ref() {
                    runtime.provider_models_update_preferences(
                        &ProviderModelsUpdatePreferencesRequest {
                            instance_id: provider_arg.to_string(),
                            model_name: name.clone(),
                            patch: ProviderModelPreferencesPatch {
                                effort: PatchField::Set(effort.clone()),
                                ..ProviderModelPreferencesPatch::default()
                            },
                        },
                    )?;
                }
                if added.added.is_empty() {
                    println!("{}", t!("cli.model.already_exists", name = name));
                } else {
                    println!("{}", t!("cli.model.added_and_active", name = name));
                    println!("provider: {}", added.instance.id);
                }
                return Ok(());
            }

            let catalog = runtime.provider_list_catalog(None)?.items;
            let provider_selector = provider.as_deref().unwrap_or("custom");
            let contribution =
                find_catalog_contribution(&catalog, provider_selector).ok_or_else(|| {
                    anyhow!(
                        "{}",
                        t!(
                            "cli.model.error.provider_not_found",
                            provider = provider_selector
                        )
                    )
                })?;
            validate_manual_model_capabilities(contribution, &capabilities)?;

            let mut config = Map::new();
            for field in &contribution.connect_form.fields {
                if field.target == ConnectFormFieldTarget::Config
                    && let Some(default) = field.default.as_ref()
                {
                    config.insert(field.key.clone(), default.clone());
                }
            }
            for (key, raw_val) in &parsed_options {
                let field = contribution
                    .connect_form
                    .fields
                    .iter()
                    .find(|f| f.key == *key);
                let coerced = coerce_option_value(raw_val, field.map(|f| f.kind))?;
                config.insert(key.clone(), coerced);
            }

            let mut auth_instance_id = None;
            if contribution.authorization.is_some() && credential_channels.is_empty() {
                let (inst_id, patch) =
                    run_cli_headless_authorization(&mut runtime, contribution, &config)?;
                auth_instance_id = Some(inst_id);
                if let Some(patch) = patch {
                    config.extend(patch);
                }
            }

            // Prompt for missing secrets privately so they stay out of process arguments.
            let mut credentials = BTreeMap::new();
            if auth_instance_id.is_none() {
                for field in &contribution.connect_form.fields {
                    if field.target != ConnectFormFieldTarget::Credential || !field.required {
                        continue;
                    }
                    if !is_connect_form_field_visible(field, &config) {
                        continue;
                    }
                    if credential_channels.contains_key(&field.key) {
                        continue;
                    }
                    let secret = prompt_secret_from_stdin(&field.label)?;
                    credentials.insert(field.key.clone(), secret);
                }
            }

            let manual_models = contribution.models.manual.then(|| vec![manual_entry]);
            let connected = runtime.provider_connect(&ProviderConnectRequest {
                extension_id: contribution.extension_id.clone(),
                provider_id: contribution.provider_id.clone(),
                instance_id: auth_instance_id,
                config: Some(config),
                credentials: (!credentials.is_empty()).then_some(credentials),
                credential_channels: (!credential_channels.is_empty())
                    .then_some(credential_channels),
                manual_models,
                set_active_model: Some(SetActiveModelOption::Bool(true)),
                prime_catalog: Some(contribution.models.catalog),
                ..ProviderConnectRequest::default()
            })?;

            if contribution.models.manual {
                if let Some(effort) = effort_pref.as_ref() {
                    runtime.provider_models_update_preferences(
                        &ProviderModelsUpdatePreferencesRequest {
                            instance_id: connected.instance.id.clone(),
                            model_name: name.clone(),
                            patch: ProviderModelPreferencesPatch {
                                effort: PatchField::Set(effort.clone()),
                                ..ProviderModelPreferencesPatch::default()
                            },
                        },
                    )?;
                }
                let _reloaded =
                    persist_connected_active_model(&config_store, &connected.instance.id, &name)?;

                println!("{}", t!("cli.model.added_and_active", name = name));
                println!("provider: {}", connected.instance.id);
                println!(
                    "effort: {}",
                    normalized_effort
                        .as_deref()
                        .unwrap_or(t!("cli.common.unset").as_ref())
                );
            } else {
                let mut listed = runtime.provider_models_list(&connected.instance.id)?;
                if listed.models.is_empty()
                    && let Ok(refreshed) =
                        runtime.provider_models_refresh(&connected.instance.id, false)
                {
                    listed.models = refreshed.models;
                }
                let trimmed_name = name.trim();
                if !trimmed_name.is_empty() {
                    if !listed.models.iter().any(|m| m.name == trimmed_name) {
                        let available = models_in_display_order(&listed.models)
                            .map(|m| m.name.as_str())
                            .collect::<Vec<_>>()
                            .join(", ");
                        return Err(anyhow!(
                            "{}",
                            t!(
                                "cli.model.not_found",
                                name = trimmed_name,
                                available = available
                            )
                        ));
                    }
                    if let Some(patch) = build_catalog_model_preferences_patch(
                        effort_pref.as_deref(),
                        profile_override.as_ref(),
                    ) {
                        runtime.provider_models_update_preferences(
                            &ProviderModelsUpdatePreferencesRequest {
                                instance_id: connected.instance.id.clone(),
                                model_name: trimmed_name.to_string(),
                                patch,
                            },
                        )?;
                    }
                    let _reloaded = persist_connected_active_model(
                        &config_store,
                        &connected.instance.id,
                        trimmed_name,
                    )?;
                }
                println!(
                    "{}",
                    t!(
                        "tui.model_add.connected",
                        provider = contribution.display_name,
                        count = listed.models.len()
                    )
                );
                println!("provider: {}", connected.instance.id);
            }
        }
        ModelCommand::Remove { name } => {
            let mut runtime = DaemonRuntime::new_host_only(workspace_root)?;
            let listed = runtime.provider_list_instances(None)?;
            let model_ref = parse_model_ref_selector_from_instances(&listed.instances, &name)
                .map_err(|err| anyhow!(err))?;
            let removed =
                runtime.provider_manual_models_remove(&model_ref.provider_id, &model_ref.name)?;
            if removed.removed {
                println!("{}", t!("cli.model.removed", name = name));
            } else {
                println!("{}", t!("cli.model.not_found_name", name = name));
            }
        }
        ModelCommand::Use { name } => {
            let mut cfg = config_store.load()?;
            crate::cli_bootstrap::apply_active_model(&name, &mut cfg, &config_store)?;
            println!("{}", t!("cli.model.switched", name = name));
        }
        ModelCommand::Current => {
            let cfg = config_store.load()?;
            println!(
                "{}",
                t!("cli.model.current", model = cfg.active_model_name())
            );
        }
    }

    Ok(())
}

pub fn handle_config_cli(action: ConfigCommand) -> Result<()> {
    let config_store = DaemonConfigStore;
    let app_paths = DefaultAppPaths::new();
    let workspace_root = env::current_dir()?;
    let cfg = config_store.load()?;

    match action {
        ConfigCommand::Show => {
            let mut runtime = DaemonRuntime::new_host_only(workspace_root)?;
            let listed = runtime.provider_list_instances_warmed(None)?;
            println!(
                "{}",
                t!(
                    "cli.config.file",
                    path = app_paths.config_file().display().to_string()
                )
            );
            println!(
                "{}",
                t!("cli.config.active_model", model = cfg.active_model_name())
            );
            println!("{}", t!("cli.config.models_header"));
            print_inspected_instances_models(&listed.instances);
        }
        ConfigCommand::SetBase { url } => {
            let trimmed = url.trim();
            if trimmed.is_empty() {
                return Err(anyhow!("{}", t!("cli.model.error.endpoint_empty")));
            }
            if cfg.active_model.is_empty() {
                return Err(anyhow!("{}", t!("tui.send.no_active_model")));
            }
            let instance_id = cfg.active_model.provider_id.clone();
            let mut runtime = DaemonRuntime::new_host_only(workspace_root)?;
            let listed = runtime.provider_list_instances(None)?;
            let inspected = listed
                .instances
                .iter()
                .find(|inst| inst.id == instance_id)
                .ok_or_else(|| {
                    anyhow!(
                        "Active provider instance \"{}\" was not found.",
                        instance_id
                    )
                })?;
            let existing_config = cfg
                .find_provider_entry(&instance_id)
                .and_then(|entry| entry.config.as_ref());
            let next_config = build_set_base_config(existing_config, inspected, trimmed)?;
            runtime.provider_update_instance(&ProviderUpdateInstanceRequest {
                instance_id,
                config: Some(next_config),
                ..ProviderUpdateInstanceRequest::default()
            })?;
            println!("{}", t!("cli.config.api_base_updated", url = trimmed));
        }
    }

    Ok(())
}

pub fn handle_mcp_cli(action: McpCommand) -> Result<()> {
    let app_paths = DefaultAppPaths::new();
    let workspace_root = app_paths.workspace_root();

    match action {
        McpCommand::List => {
            let mut runtime = new_mcp_cli_runtime(workspace_root.clone())?;
            let servers = runtime.list_mcp_servers()?;

            println!(
                "{}",
                t!(
                    "cli.mcp.user_config",
                    path = user_mcp_config_path().display().to_string()
                )
            );
            println!(
                "{}",
                t!(
                    "cli.mcp.workspace_config",
                    path = workspace_mcp_config_path(&workspace_root)
                        .display()
                        .to_string()
                )
            );

            if servers.is_empty() {
                print!("{}", t!("cli.mcp.empty"));
                println!("{}", t!("cli.mcp.empty_hint"));
                return Ok(());
            }

            println!("{}", t!("cli.mcp.servers_header"));
            for server in servers {
                println!(
                    "{}",
                    t!(
                        "cli.mcp.server_entry",
                        name = server.name,
                        display = server.display_name,
                        state = server.state.label(),
                        capabilities = server.capability_summary(),
                        transport = server.transport_summary(),
                    )
                );
            }
        }
        McpCommand::Show => {
            let mut runtime = new_mcp_cli_runtime(workspace_root.clone())?;
            let loaded = runtime.read_mcp_config()?;

            println!(
                "{}",
                t!(
                    "cli.mcp.user_config",
                    path = loaded.user_path.display().to_string()
                )
            );
            println!(
                "{}",
                t!(
                    "cli.mcp.workspace_config",
                    path = loaded.workspace_path.display().to_string()
                )
            );
            println!();
            println!(
                "{}",
                t!("cli.mcp.server_count", count = loaded.config.servers.len())
            );
            println!();
            println!("{}", t!("cli.mcp.config_header"));
            println!("{}", serde_json::to_string_pretty(&loaded.config)?);
        }
        McpCommand::Init { force } => {
            let mut runtime = new_mcp_cli_runtime(workspace_root)?;
            let path = runtime
                .initialize_mcp_config(force, serde_json::to_value(example_github_mcp_config())?)?;
            println!(
                "{}",
                t!("cli.mcp.init_created", path = path.display().to_string())
            );
            println!("{}", t!("cli.mcp.init_hint"));
        }
        McpCommand::Enable { name } => {
            let mut runtime = new_mcp_cli_runtime(workspace_root)?;
            let path = runtime.set_mcp_server_enabled(&name, true)?;
            println!(
                "{}",
                t!(
                    "cli.mcp.enabled",
                    name = name,
                    path = path.display().to_string()
                )
            );
        }
        McpCommand::Disable { name } => {
            let mut runtime = new_mcp_cli_runtime(workspace_root)?;
            let path = runtime.set_mcp_server_enabled(&name, false)?;
            println!(
                "{}",
                t!(
                    "cli.mcp.disabled",
                    name = name,
                    path = path.display().to_string()
                )
            );
        }
        McpCommand::Inspect { name } => {
            let mut runtime = new_mcp_cli_runtime(workspace_root)?;
            let inspection = runtime.inspect_mcp_server(&name)?;
            println!("server: {}", inspection.name);
            println!("display: {}", inspection.display_name);
            println!("protocol_version: {}", inspection.protocol_version);
            println!("peer.name: {}", inspection.server_name);
            println!("peer.version: {}", inspection.server_version);
            if let Some(title) = inspection.server_title {
                println!("peer.title: {}", title);
            }
            if let Some(description) = inspection.server_description {
                println!("peer.description: {}", description);
            }
            if let Some(instructions) = inspection.instructions {
                println!("instructions:\n{}", instructions);
            }
            println!("capabilities:");
            println!("  tools: {}", yes_no(inspection.supports_tools));
            println!("  resources: {}", yes_no(inspection.supports_resources));
            println!("  prompts: {}", yes_no(inspection.supports_prompts));
            println!("  logging: {}", yes_no(inspection.supports_logging));
            println!("  completions: {}", yes_no(inspection.supports_completions));
            println!(
                "  tools.listChanged: {}",
                yes_no(inspection.tools_list_changed)
            );
            println!(
                "  resources.listChanged: {}",
                yes_no(inspection.resources_list_changed)
            );
            println!(
                "  prompts.listChanged: {}",
                yes_no(inspection.prompts_list_changed)
            );
            println!("counts:");
            println!("  tools: {}", inspection.tools_count);
            println!("  resources: {}", inspection.resources_count);
            println!(
                "  resource_templates: {}",
                inspection.resource_templates_count
            );
            println!("  prompts: {}", inspection.prompts_count);
        }
        McpCommand::Tools { name } => {
            let mut runtime = new_mcp_cli_runtime(workspace_root)?;
            let tools = runtime.list_mcp_tools(&name)?;
            if tools.is_empty() {
                println!("{}", t!("cli.mcp.tools_empty", name = name));
            } else {
                println!("{}", t!("cli.mcp.tools_header", count = tools.len()));
                for tool in tools {
                    println!("  - {}", tool.name);
                    if let Some(title) = tool.title {
                        println!("    title: {}", title);
                    }
                    if let Some(description) = tool.description {
                        println!("    description: {}", description);
                    }
                }
            }
        }
        McpCommand::CallTool {
            name,
            tool,
            args_json,
        } => {
            let mut runtime = new_mcp_cli_runtime(workspace_root)?;
            let value = runtime.call_mcp_tool_value(&name, &tool, args_json.as_deref())?;
            println!("{}", serde_json::to_string_pretty(&value)?);
        }
        McpCommand::Resources { name } => {
            let mut runtime = new_mcp_cli_runtime(workspace_root)?;
            let resources = runtime.list_mcp_resources(&name)?;
            if resources.is_empty() {
                println!("{}", t!("cli.mcp.resources_empty", name = name));
            } else {
                println!(
                    "{}",
                    t!("cli.mcp.resources_header", count = resources.len())
                );
                for resource in resources {
                    println!("  - {}", resource.uri);
                    println!("    name: {}", resource.name);
                    if let Some(title) = resource.title {
                        println!("    title: {}", title);
                    }
                    if let Some(description) = resource.description {
                        println!("    description: {}", description);
                    }
                    if let Some(mime) = resource.mime_type {
                        println!("    mime: {}", mime);
                    }
                    if let Some(size) = resource.size {
                        println!("    size: {}", size);
                    }
                }
            }
        }
        McpCommand::Prompts { name } => {
            let mut runtime = new_mcp_cli_runtime(workspace_root)?;
            let prompts = runtime.list_mcp_prompts(&name)?;
            if prompts.is_empty() {
                println!("{}", t!("cli.mcp.prompts_empty", name = name));
            } else {
                println!("{}", t!("cli.mcp.prompts_header", count = prompts.len()));
                for prompt in prompts {
                    println!("  - {}", prompt.name);
                    if let Some(title) = prompt.title {
                        println!("    title: {}", title);
                    }
                    if let Some(description) = prompt.description {
                        println!("    description: {}", description);
                    }
                    if !prompt.arguments.is_empty() {
                        println!("    arguments:");
                        for arg in prompt.arguments {
                            println!(
                                "      - {}{}",
                                arg.name,
                                if arg.required { " (required)" } else { "" }
                            );
                            if let Some(title) = arg.title {
                                println!("        title: {}", title);
                            }
                            if let Some(description) = arg.description {
                                println!("        description: {}", description);
                            }
                        }
                    }
                }
            }
        }
        McpCommand::ReadResource { name, uri } => {
            let mut runtime = new_mcp_cli_runtime(workspace_root)?;
            let value = runtime.read_mcp_resource_value(&name, &uri)?;
            println!("{}", serde_json::to_string_pretty(&value)?);
        }
        McpCommand::GetPrompt {
            name,
            prompt,
            args_json,
        } => {
            let mut runtime = new_mcp_cli_runtime(workspace_root)?;
            let value = runtime.get_mcp_prompt_value(&name, &prompt, args_json.as_deref())?;
            println!("{}", serde_json::to_string_pretty(&value)?);
        }
    }

    Ok(())
}

pub fn handle_extension_cli(action: ExtensionCommand) -> Result<()> {
    let app_paths = DefaultAppPaths::new();
    let workspace_root = app_paths.workspace_root();

    match action {
        ExtensionCommand::List => {
            let mut runtime = new_extension_cli_runtime(workspace_root)?;
            let extensions = runtime.list_extensions()?;

            if extensions.is_empty() {
                println!("{}", t!("cli.extensions.none_installed"));
                return Ok(());
            }

            println!("{}", t!("cli.extensions.list_header"));
            for extension in extensions {
                println!(
                    "  - {}\n    id: {}\n    version: {}\n    installed_at: {}",
                    extension.display_name,
                    extension.id,
                    extension.version,
                    extension.installed_at_unix_ms,
                );
                if let Some(description) = extension.description {
                    println!("    description: {}", description);
                }
                if let Some(author) = extension.author {
                    println!("    author: {}", author.name);
                    if let Some(email) = author
                        .email
                        .as_deref()
                        .map(str::trim)
                        .filter(|value| !value.is_empty())
                    {
                        println!("    email: {}", email);
                    }
                }
                if let Some(main) = extension.main {
                    println!("    main: {}", main);
                }
                if let Some(file_name) = extension.archive_file_name {
                    println!("    source: {}", file_name);
                }
            }
        }
        ExtensionCommand::Import { archive } => {
            let archive_path = PathBuf::from(&archive);
            let archive_bytes = fs::read(&archive_path).with_context(|| {
                t!(
                    "cli.extensions.import_read_failed",
                    path = archive_path.display().to_string()
                )
                .into_owned()
            })?;
            let file_name = archive_path
                .file_name()
                .and_then(|value| value.to_str())
                .map(|value| value.to_string());

            let mut runtime = new_extension_cli_runtime(workspace_root)?;
            let extension =
                runtime.import_extension_archive(&archive_bytes, file_name.as_deref())?;
            println!(
                "{}",
                t!("cli.extensions.imported", name = extension.display_name)
            );
            println!("id: {}", extension.id);
            println!("version: {}", extension.version);
            if let Some(description) = extension.description {
                println!("description: {}", description);
            }
            if let Some(main) = extension.main {
                println!("main: {}", main);
            }
        }
        ExtensionCommand::Remove { id } => {
            let trimmed_id = id.trim();
            if trimmed_id.is_empty() {
                return Err(anyhow!("{}", t!("cli.extensions.id_empty")));
            }

            let mut runtime = new_extension_cli_runtime(workspace_root)?;
            runtime.delete_extension(trimmed_id)?;
            println!("{}", t!("cli.extensions.removed", id = trimmed_id));
        }
        ExtensionCommand::Install { name, marketplace } => {
            let trimmed = name.trim();
            if trimmed.is_empty() {
                return Err(anyhow!("{}", t!("cli.extensions.name_empty")));
            }

            let mut runtime = new_extension_cli_runtime(workspace_root)?;
            let result = runtime.install_marketplace_extension(trimmed, marketplace.as_deref())?;
            match result.status.as_str() {
                "installed" => {
                    let extension = result.extension.context("missing installed extension")?;
                    println!(
                        "{}",
                        t!("cli.marketplace.installed", name = extension.display_name)
                    );
                    println!("id: {}", extension.id);
                    println!("version: {}", extension.version);
                }
                other => return Err(anyhow!("unexpected install status: {}", other)),
            }
        }
        ExtensionCommand::Update { name } => {
            let trimmed = name.trim();
            if trimmed.is_empty() {
                return Err(anyhow!("{}", t!("cli.extensions.name_empty")));
            }

            let mut runtime = new_extension_cli_runtime(workspace_root)?;
            let extensions = runtime.list_extensions()?;
            let id = resolve_installed_extension_id(&extensions, trimmed)?;
            let result = runtime.update_extension(&id)?;
            match result.status.as_str() {
                "updated" => {
                    let extension = result.extension.context("missing updated extension")?;
                    println!(
                        "{}",
                        t!("cli.marketplace.updated", name = extension.display_name)
                    );
                    println!("id: {}", extension.id);
                    println!("version: {}", extension.version);
                }
                "up-to-date" => {
                    println!("{}", t!("cli.marketplace.up_to_date", id = id));
                }
                other => return Err(anyhow!("unexpected update status: {}", other)),
            }
        }
        ExtensionCommand::Marketplace { action } => {
            return handle_extension_marketplace_cli(action);
        }
    }

    Ok(())
}

fn handle_extension_marketplace_cli(action: ExtensionMarketplaceCommand) -> Result<()> {
    let app_paths = DefaultAppPaths::new();
    let workspace_root = app_paths.workspace_root();

    match action {
        ExtensionMarketplaceCommand::Add { locator, git_ref } => {
            let trimmed = locator.trim();
            if trimmed.is_empty() {
                return Err(anyhow!("{}", t!("cli.marketplace.locator_empty")));
            }
            // Local paths resolve client-side: the daemon's cwd differs from the user's.
            let resolved = if trimmed.contains("://") || trimmed.starts_with("git@") {
                trimmed.to_string()
            } else {
                std::fs::canonicalize(trimmed)
                    .with_context(|| t!("cli.marketplace.locator_missing").into_owned())?
                    .to_string_lossy()
                    .into_owned()
            };

            let mut runtime = new_extension_cli_runtime(workspace_root)?;
            let source = runtime.add_marketplace_source(&resolved, git_ref.as_deref())?;
            println!(
                "{}",
                t!("cli.marketplace.source_added", name = source.display_name)
            );
            println!("id: {}", source.id);
            println!("kind: {}", source.kind);
        }
        ExtensionMarketplaceCommand::List => {
            let mut runtime = new_extension_cli_runtime(workspace_root)?;
            let sources = runtime.list_marketplace_sources()?;

            println!("{}", t!("cli.marketplace.sources_header"));
            for source in sources {
                println!(
                    "  - {}\n    id: {}\n    kind: {}\n    locator: {}",
                    source.display_name, source.name, source.kind, source.locator,
                );
                if let Some(git_ref) = source.git_ref {
                    println!("    ref: {}", git_ref);
                }
            }
        }
        ExtensionMarketplaceCommand::Remove { name } => {
            let trimmed = name.trim();
            if trimmed.is_empty() {
                return Err(anyhow!("{}", t!("cli.marketplace.name_empty")));
            }

            let mut runtime = new_extension_cli_runtime(workspace_root)?;
            let removed = runtime.remove_marketplace_source(trimmed)?;
            println!(
                "{}",
                t!(
                    "cli.marketplace.source_removed",
                    name = removed.display_name
                )
            );
        }
    }

    Ok(())
}

/// Resolve an `extension update <name>` argument to a composite install id:
/// exact id match first, then the `<sourceId>/<name>` suffix form.
fn resolve_installed_extension_id(
    extensions: &[crate::host_protocol::CliExtensionEntry],
    name: &str,
) -> Result<String> {
    if let Some(entry) = extensions.iter().find(|entry| entry.id == name) {
        return Ok(entry.id.clone());
    }
    let suffix = format!("/{name}");
    let matches = extensions
        .iter()
        .filter(|entry| entry.id.ends_with(&suffix))
        .map(|entry| entry.id.clone())
        .collect::<Vec<_>>();
    match matches.as_slice() {
        [only] => Ok(only.clone()),
        [] => Err(anyhow!("{}", t!("cli.extensions.not_installed", id = name))),
        many => Err(anyhow!(
            "{}",
            t!(
                "cli.extensions.ambiguous",
                id = name,
                matches = many.join(", ")
            )
        )),
    }
}

fn new_mcp_cli_runtime(workspace_root: PathBuf) -> Result<DaemonRuntime> {
    DaemonRuntime::new_host_only(workspace_root)
}

fn new_extension_cli_runtime(workspace_root: PathBuf) -> Result<DaemonRuntime> {
    new_mcp_cli_runtime(workspace_root)
}

fn yes_no(flag: bool) -> &'static str {
    if flag { "yes" } else { "no" }
}

fn persist_connected_active_model(
    config_store: &dyn ConfigStore,
    provider_id: &str,
    model_name: &str,
) -> Result<AppConfig> {
    let mut cfg = config_store.load()?;
    let target = ModelRef {
        provider_id: provider_id.to_string(),
        name: model_name.to_string(),
    };
    if cfg.active_model != target {
        cfg.active_model = target;
        config_store.save(&cfg)?;
        return config_store.load();
    }
    Ok(cfg)
}

fn build_set_base_config(
    existing_config: Option<&Map<String, Value>>,
    instance: &ProviderInspectedInstance,
    url: &str,
) -> Result<Map<String, Value>> {
    let supports_base_url = instance
        .contribution
        .as_ref()
        .and_then(|c| c.config_schema.as_ref())
        .and_then(|schema| schema.get("properties"))
        .and_then(Value::as_object)
        .is_some_and(|props| props.contains_key("baseUrl"));
    if !supports_base_url {
        let label = instance
            .label
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .or_else(|| {
                instance
                    .contribution
                    .as_ref()
                    .map(|c| c.display_name.as_str())
            })
            .unwrap_or(instance.id.as_str());
        return Err(anyhow!(
            "Provider \"{}\" ({}) does not support configuring a base URL (`baseUrl`).",
            label,
            instance.id
        ));
    }
    let mut next_config = existing_config.cloned().unwrap_or_default();
    next_config.insert("baseUrl".to_string(), Value::String(url.to_string()));
    Ok(next_config)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn harness_only_providers_accept_language_models_for_registration_and_send() {
        let instances: Vec<ProviderInspectedInstance> = serde_json::from_value(json!([{
            "id": "local", "extensionId": "built-in/local", "provider": "local",
            "credentialsConfigured": true,
            "contribution": {
                "providerId": "local", "extensionId": "built-in/local",
                "displayName": "Local", "defaultDisplayName": "Local",
                "capabilities": ["harness"]
            },
            "models": [
                {"name": "catalog", "profile": {"name": "catalog", "capabilities": ["languageModel"]}},
                {"name": "manual", "isManual": true}
            ]
        }])).unwrap();
        let contribution = instances[0].contribution.as_ref().unwrap();
        validate_manual_model_capabilities(contribution, &["languageModel".into()]).unwrap();
        for name in ["catalog", "manual"] {
            let model = ModelRef {
                provider_id: "local".into(),
                name: name.into(),
            };
            assert!(crate::model_registry::model_ref_is_sendable_in_instances(
                &instances, &model
            ));
        }
    }

    #[test]
    fn manual_capabilities_follow_the_selected_provider() {
        use clap::FromArgMatches;

        let command = ModelAddCommand::augment_args(clap::Command::new("add"));
        let matches = command
            .try_get_matches_from(["add", "draw", "--capability", "illustration"])
            .unwrap();
        let args = ModelAddCommand::from_arg_matches(&matches).unwrap();
        let instance: ProviderInspectedInstance = serde_json::from_value(json!({
            "id": "studio",
            "extensionId": "built-in/studio",
            "provider": "studio",
            "contribution": {
                "extensionId": "built-in/studio",
                "providerId": "studio",
                "displayName": "Studio",
                "defaultDisplayName": "Studio",
                "modelCapabilities": [{ "id": "illustration", "displayName": "Draw Illustration" }]
            },
            "models": [{ "name": "draw", "profile": { "name": "draw", "capabilities": ["illustration"] } }]
        })).unwrap();
        let contribution = instance.contribution.as_ref().unwrap();
        validate_manual_model_capabilities(contribution, &args.capabilities).unwrap();
        assert!(validate_manual_model_capabilities(contribution, &["other".into()]).is_err());
        assert_eq!(
            format_inspected_model_capabilities(&instance, &instance.models[0]),
            "Draw Illustration (illustration)"
        );
    }

    #[test]
    fn parse_key_value_option_parses_and_preserves_equals_in_value() {
        rust_i18n::set_locale("en-US");
        assert_eq!(
            parse_key_value_option("apiBase=https://example.invalid/v1?x=1").unwrap(),
            (
                "apiBase".to_string(),
                "https://example.invalid/v1?x=1".to_string()
            )
        );
        assert!(parse_key_value_option("missing_equals").is_err());
        assert!(parse_key_value_option("=empty_key").is_err());
    }

    #[test]
    fn coerce_option_value_handles_boolean_number_and_string() {
        assert_eq!(
            coerce_option_value("true", Some(ConnectFormFieldKind::Boolean)).unwrap(),
            json!(true)
        );
        assert_eq!(
            coerce_option_value("off", Some(ConnectFormFieldKind::Boolean)).unwrap(),
            json!(false)
        );
        assert_eq!(
            coerce_option_value("42", Some(ConnectFormFieldKind::Number)).unwrap(),
            json!(42)
        );
        assert!(coerce_option_value("abc", Some(ConnectFormFieldKind::Number)).is_err());
        assert_eq!(
            coerce_option_value("hello", Some(ConnectFormFieldKind::String)).unwrap(),
            json!("hello")
        );
    }

    #[test]
    fn build_set_base_config_writes_base_url_and_rejects_providers_without_base_url() {
        let with_base_url = ProviderInspectedInstance {
            id: "acme".to_string(),
            extension_id: "built-in/acme".to_string(),
            provider: "acme".to_string(),
            label: Some("Acme".to_string()),
            enabled: true,
            status: "ready".to_string(),
            unavailable_reason: None,
            unavailable_detail: None,
            contribution: Some(ProviderContributionSummary {
                extension_id: "built-in/acme".to_string(),
                provider_id: "acme".to_string(),
                display_name: "Acme".to_string(),
                default_display_name: "Acme".to_string(),
                icon_data_url: None,
                icon_monochrome: false,
                featured: false,
                capabilities: vec!["chat".to_string()],
                model_capabilities: Vec::new(),
                models: Default::default(),
                credential_slots: Vec::new(),
                config_schema: Some(json!({
                    "type": "object",
                    "properties": {
                        "baseUrl": { "type": "string", "format": "url" },
                        "webSearchEnabled": { "type": "boolean" }
                    },
                    "additionalProperties": false
                })),
                connect_form: Default::default(),
                authorization: None,
                setup_view: None,
                catalog_ttl_ms: None,
            }),
            credentials_configured: true,
            config_errors: Vec::new(),
            models: Vec::new(),
            catalog: None,
        };

        let mut existing = Map::new();
        existing.insert("webSearchEnabled".to_string(), json!(true));
        let updated = build_set_base_config(
            Some(&existing),
            &with_base_url,
            "https://proxy.example.invalid/v1",
        )
        .expect("provider with baseUrl should succeed");
        assert_eq!(
            updated.get("baseUrl"),
            Some(&json!("https://proxy.example.invalid/v1"))
        );
        assert_eq!(updated.get("webSearchEnabled"), Some(&json!(true)));

        let without_base_url = ProviderInspectedInstance {
            id: "cloud-catalog".to_string(),
            contribution: Some(ProviderContributionSummary {
                config_schema: Some(json!({
                    "type": "object",
                    "properties": { "project": { "type": "string" } },
                    "additionalProperties": false
                })),
                ..with_base_url.contribution.clone().unwrap()
            }),
            ..with_base_url
        };
        let err = build_set_base_config(None, &without_base_url, "https://proxy.example.invalid")
            .expect_err("provider without baseUrl must fail");
        assert!(err.to_string().contains("baseUrl"), "got: {err}");
    }

    #[test]
    fn parse_credential_env_option_validates_slot_and_env_var() {
        rust_i18n::set_locale("en-US");
        assert_eq!(
            parse_credential_env_option("apiKey=ACME_API_KEY").unwrap(),
            ("apiKey".to_string(), "ACME_API_KEY".to_string())
        );
        assert!(parse_credential_env_option("missing_equals").is_err());
        assert!(parse_credential_env_option("=VALUE").is_err());
        assert!(parse_credential_env_option("slot=").is_err());
    }

    #[test]
    fn resolve_installed_extension_id_handles_exact_suffix_missing_and_ambiguous() {
        rust_i18n::set_locale("en-US");
        let make_entry = |id: &str| crate::host_protocol::CliExtensionEntry {
            id: id.to_string(),
            display_name: id.to_string(),
            version: "1.0.0".to_string(),
            enabled: true,
            description: None,
            author: None,
            main: None,
            supported_hosts: Vec::new(),
            activation_events: None,
            requested_capabilities: None,
            contributes: None,
            instruction_contributions: None,
            settings_schema: None,
            secret_slots: None,
            archive_file_name: None,
            installed_at_unix_ms: 0,
            installed: true,
            install_source: None,
        };
        let entries = vec![
            make_entry("official/helper"),
            make_entry("community/helper"),
            make_entry("official/unique-ext"),
        ];

        assert_eq!(
            resolve_installed_extension_id(&entries, "official/helper").unwrap(),
            "official/helper"
        );
        assert_eq!(
            resolve_installed_extension_id(&entries, "unique-ext").unwrap(),
            "official/unique-ext"
        );
        assert!(resolve_installed_extension_id(&entries, "helper").is_err());
        assert!(resolve_installed_extension_id(&entries, "nonexistent").is_err());
    }

    #[test]
    fn persist_connected_active_model_updates_only_when_target_differs() {
        use std::sync::{Arc, Mutex};

        struct MemoryStore {
            config: Arc<Mutex<AppConfig>>,
            saves: Arc<Mutex<usize>>,
        }

        impl ConfigStore for MemoryStore {
            fn load(&self) -> Result<AppConfig> {
                Ok(self.config.lock().unwrap().clone())
            }

            fn save(&self, config: &AppConfig) -> Result<()> {
                *self.config.lock().unwrap() = config.clone();
                *self.saves.lock().unwrap() += 1;
                Ok(())
            }
        }

        let store = MemoryStore {
            config: Arc::new(Mutex::new(AppConfig::default())),
            saves: Arc::new(Mutex::new(0)),
        };

        let updated = persist_connected_active_model(&store, "acme", "acme-1").unwrap();
        assert_eq!(updated.active_model.provider_id, "acme");
        assert_eq!(updated.active_model.name, "acme-1");
        assert_eq!(*store.saves.lock().unwrap(), 1);

        let unchanged = persist_connected_active_model(&store, "acme", "acme-1").unwrap();
        assert_eq!(unchanged.active_model.name, "acme-1");
        assert_eq!(*store.saves.lock().unwrap(), 1);
    }

    #[test]
    fn normalize_secret_input_trims_newline_and_rejects_empty() {
        rust_i18n::set_locale("en-US");
        assert_eq!(
            normalize_secret_input("  token-value\r\n", "API Key").unwrap(),
            "token-value"
        );
        assert!(normalize_secret_input("   \n", "API Key").is_err());
    }

    #[cfg(unix)]
    #[test]
    fn stdin_echo_guard_disables_tty_echo_and_restores_on_drop() {
        use std::os::fd::RawFd;

        // SAFETY: POSIX pseudo-terminal allocation (`posix_openpt` / `grantpt` / `unlockpt` / `ptsname`).
        let (master, slave) = unsafe {
            let master = libc::posix_openpt(libc::O_RDWR | libc::O_NOCTTY);
            assert!(master >= 0, "posix_openpt failed");
            assert_eq!(libc::grantpt(master), 0, "grantpt failed");
            assert_eq!(libc::unlockpt(master), 0, "unlockpt failed");
            let name_ptr = libc::ptsname(master);
            assert!(!name_ptr.is_null(), "ptsname failed");
            let slave = libc::open(name_ptr, libc::O_RDWR | libc::O_NOCTTY);
            assert!(slave >= 0, "open pty slave failed");
            (master, slave)
        };

        let read_lflag = |fd: RawFd| -> libc::tcflag_t {
            let mut termios = std::mem::MaybeUninit::<libc::termios>::uninit();
            // SAFETY: valid PTY slave fd.
            assert_eq!(unsafe { libc::tcgetattr(fd, termios.as_mut_ptr()) }, 0);
            // SAFETY: initialized by `tcgetattr`.
            unsafe { termios.assume_init() }.c_lflag
        };

        {
            let mut initial = std::mem::MaybeUninit::<libc::termios>::uninit();
            assert_eq!(unsafe { libc::tcgetattr(slave, initial.as_mut_ptr()) }, 0);
            let mut initial = unsafe { initial.assume_init() };
            initial.c_lflag |= libc::ECHO;
            assert_eq!(
                unsafe { libc::tcsetattr(slave, libc::TCSANOW, &initial) },
                0
            );
        }
        assert_ne!(read_lflag(slave) & libc::ECHO, 0);

        {
            let _guard = StdinEchoGuard::disable_echo(slave).expect("disable echo on PTY");
            assert_eq!(
                read_lflag(slave) & libc::ECHO,
                0,
                "ECHO must be cleared while StdinEchoGuard is held"
            );
        }

        assert_ne!(
            read_lflag(slave) & libc::ECHO,
            0,
            "ECHO must be restored when StdinEchoGuard drops"
        );

        // SAFETY: close allocated PTY descriptors.
        unsafe {
            libc::close(slave);
            libc::close(master);
        }
    }
}
