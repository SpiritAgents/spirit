use anyhow::{Context, Result, anyhow};
use clap::Parser;
use rust_i18n::t;
use serde_json::{Value, json};
use std::{
    fs,
    io::Write,
    path::Path,
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

use crate::{
    RemoteCommand,
    daemon::{
        DaemonRuntime,
        entry::{resolve_node_path, resolve_workbench_entry},
    },
    mcp::spirit_data_dir,
};

pub(crate) const DEFAULT_REMOTE_HOST: &str = "127.0.0.1";
pub(crate) const DEFAULT_REMOTE_PORT: u16 = 7788;

#[derive(Parser)]
#[command(name = "/remote", no_binary_name = true)]
struct RemoteSlashCli {
    #[command(subcommand)]
    command: RemoteCommand,
}

fn parse_valid_port(raw: &str) -> Result<u16> {
    let port = raw
        .parse::<u16>()
        .map_err(|_| anyhow!("invalid port `{raw}`: expected an integer between 1 and 65535"))?;
    if port == 0 {
        return Err(anyhow!(
            "invalid port `{raw}`: expected an integer between 1 and 65535"
        ));
    }
    Ok(port)
}

fn is_remote_pair_flag(arg: &str) -> bool {
    matches!(arg, "--name" | "--origin" | "-h" | "--help")
        || arg.starts_with("--name=")
        || arg.starts_with("--origin=")
}

fn parse_remote_via_clap(args: &[&str]) -> Result<RemoteCommand> {
    let parsed = RemoteSlashCli::try_parse_from(args)
        .map_err(|err| anyhow!("{}", err.to_string().trim()))?;
    if let RemoteCommand::Enable { port: Some(0), .. }
    | RemoteCommand::Config { port: Some(0), .. } = parsed.command
    {
        return Err(anyhow!(
            "invalid port `0`: expected an integer between 1 and 65535"
        ));
    }
    Ok(parsed.command)
}

/// Parses `/remote` slash arguments using the same `RemoteCommand` enum as `spirit remote`,
/// while also accepting slash positional shorthands (`host <h>`, `port <p>`, `<host> <port>`,
/// `pair <name>`, `rename <id> <name words...>`). Invalid ports are rejected with an error.
pub(crate) fn parse_remote_slash_args(args: &[&str]) -> Result<RemoteCommand> {
    match args {
        [] => Ok(RemoteCommand::Status),
        ["enable", rest @ ..] => {
            if rest.iter().any(|arg| arg.starts_with('-')) {
                parse_remote_via_clap(args)
            } else {
                let (host, port) = parse_host_port_shorthand(rest)?;
                Ok(RemoteCommand::Enable { host, port })
            }
        }
        ["config", rest @ ..] => {
            if rest.iter().any(|arg| arg.starts_with('-')) {
                parse_remote_via_clap(args)
            } else {
                let (host, port) = parse_host_port_shorthand(rest)?;
                Ok(RemoteCommand::Config { host, port })
            }
        }
        ["pair"] => Ok(RemoteCommand::Pair {
            name: None,
            origin: None,
        }),
        ["pair", rest @ ..] => {
            if rest.iter().any(|arg| is_remote_pair_flag(arg)) {
                parse_remote_via_clap(args)
            } else {
                Ok(RemoteCommand::Pair {
                    name: Some(rest.join(" ")),
                    origin: None,
                })
            }
        }
        ["rename", device_id, name @ ..] if !name.is_empty() => Ok(RemoteCommand::Rename {
            device_id: (*device_id).to_string(),
            name: name.join(" "),
        }),
        ["rename", ..] => Err(anyhow!("usage: /remote rename <device_id> <name>")),
        ["revoke", device_id] => Ok(RemoteCommand::Revoke {
            device_id: (*device_id).to_string(),
        }),
        ["revoke", ..] => Err(anyhow!("usage: /remote revoke <device_id>")),
        ["disable"] | ["status"] | ["list"] => parse_remote_via_clap(args),
        _ => Err(anyhow!("{}", t!("tui.help.remote"))),
    }
}

fn parse_host_port_shorthand(args: &[&str]) -> Result<(Option<String>, Option<u16>)> {
    match args {
        [] => Ok((None, None)),
        ["host", host] => Ok((Some((*host).to_string()), None)),
        ["port", port] => Ok((None, Some(parse_valid_port(port)?))),
        ["host", host, "port", port] | ["port", port, "host", host] => {
            Ok((Some((*host).to_string()), Some(parse_valid_port(port)?)))
        }
        [host] => Ok((Some((*host).to_string()), None)),
        [host, port] => Ok((Some((*host).to_string()), Some(parse_valid_port(port)?))),
        _ => Err(anyhow!(
            "usage: /remote enable|config [--host <host>] [--port <port>] | [host <host>] [port <port>] | [<host> <port>]"
        )),
    }
}

pub(crate) fn remote_configure_params(host: Option<&str>, port: Option<u16>) -> Value {
    let mut params = json!({});
    if let Some(host) = host {
        params["host"] = json!(host);
    }
    if let Some(port) = port {
        params["port"] = json!(port);
    }
    params
}

fn apply_workbench_data_dir(command: &mut Command, data_dir: &Path) {
    command
        .env("SPIRIT_DATA_DIR", data_dir)
        .env("SPIRIT_SERVER_DATA_DIR", data_dir);
}

pub fn handle_remote_cli(command: RemoteCommand) -> Result<()> {
    let workspace = std::env::current_dir()?;
    let mut runtime = DaemonRuntime::new_host_only(workspace)?;
    match command {
        RemoteCommand::Enable { host, port } => {
            configure(&mut runtime, host, port)?;
            let state = enable_remote_control(&mut runtime)?;
            print_state(&state);
        }
        RemoteCommand::Disable => {
            let state = call(&mut runtime, "remote.disable", json!({}))?;
            print_state(&state);
        }
        RemoteCommand::Status => print_state(&call(&mut runtime, "remote.getState", json!({}))?),
        RemoteCommand::Config { host, port } => {
            configure(&mut runtime, host, port)?;
            print_state(&call(&mut runtime, "remote.getState", json!({}))?);
        }
        RemoteCommand::List => print_state(&call(&mut runtime, "remote.getState", json!({}))?),
        RemoteCommand::Rename { device_id, name } => {
            let state = call(
                &mut runtime,
                "remote.renameDevice",
                json!({ "deviceId": device_id, "name": name }),
            )?;
            print_state(&state);
        }
        RemoteCommand::Revoke { device_id } => {
            let state = call(
                &mut runtime,
                "remote.revokeDevice",
                json!({ "deviceId": device_id }),
            )?;
            print_state(&state);
        }
        RemoteCommand::Pair { name, origin } => pair_interactive(&mut runtime, name, origin)?,
    }
    Ok(())
}

fn configure(runtime: &mut DaemonRuntime, host: Option<String>, port: Option<u16>) -> Result<()> {
    if host.is_none() && port.is_none() {
        return Ok(());
    }
    if port == Some(0) {
        return Err(anyhow!(
            "invalid port `0`: expected an integer between 1 and 65535"
        ));
    }
    let params = remote_configure_params(host.as_deref(), port);
    call(runtime, "remote.configure", params)?;
    Ok(())
}

fn call(runtime: &mut DaemonRuntime, method: &str, params: Value) -> Result<Value> {
    runtime.call_daemon(method, Some(params))
}

pub(crate) fn enable_remote_control(runtime: &mut DaemonRuntime) -> Result<Value> {
    let was_enabled =
        call(runtime, "remote.getState", json!({}))?["enabled"].as_bool() == Some(true);
    let state = call(runtime, "remote.enable", json!({}))?;
    if let Err(error) = ensure_remote_host(runtime) {
        if !was_enabled {
            let _ = call(runtime, "remote.disable", json!({}));
        }
        return Err(error);
    }
    Ok(state)
}

pub(crate) fn format_remote_state(state: &Value) -> String {
    let status = if state["enabled"].as_bool() == Some(true) {
        t!("cli.remote.status_enabled").into_owned()
    } else {
        t!("cli.remote.status_disabled").into_owned()
    };
    let host = state["host"].as_str().unwrap_or(DEFAULT_REMOTE_HOST);
    let port = state["port"]
        .as_u64()
        .unwrap_or(u64::from(DEFAULT_REMOTE_PORT));
    let mut lines = vec![
        t!(
            "cli.remote.status_header",
            status = status,
            host = host,
            port = port
        )
        .into_owned(),
    ];
    let devices = state["devices"].as_array().cloned().unwrap_or_default();
    lines.push(t!("cli.remote.devices_count", count = devices.len()).into_owned());
    let unknown = t!("cli.remote.unknown").into_owned();
    let unnamed = t!("cli.remote.unnamed_device").into_owned();
    let never = t!("cli.remote.never").into_owned();
    for device in devices {
        lines.push(
            t!(
                "cli.remote.device_line",
                id = device["id"].as_str().unwrap_or(&unknown),
                name = device["name"].as_str().unwrap_or(&unnamed),
                created = device["createdAt"].as_str().unwrap_or(&unknown),
                last = device["lastConnectedAt"].as_str().unwrap_or(&never),
                ip = device["lastIp"].as_str().unwrap_or(&unknown),
                ua = device["lastUserAgent"].as_str().unwrap_or(&unknown),
            )
            .into_owned(),
        );
    }
    lines.join("\n")
}

fn print_state(state: &Value) {
    println!("{}", format_remote_state(state));
}

fn pair_interactive(
    runtime: &mut DaemonRuntime,
    name: Option<String>,
    origin: Option<String>,
) -> Result<()> {
    use std::io::IsTerminal;
    if !std::io::stdin().is_terminal() || !std::io::stdout().is_terminal() {
        return Err(anyhow!("{}", t!("cli.remote.pair_requires_tty")));
    }
    let state = call(runtime, "remote.getState", json!({}))?;
    if state["enabled"].as_bool() == Some(true) {
        ensure_remote_host(runtime)?;
    }
    let origin = origin.unwrap_or_else(|| {
        format!(
            "http://{}:{}",
            state["host"].as_str().unwrap_or(DEFAULT_REMOTE_HOST),
            state["port"]
                .as_u64()
                .unwrap_or(u64::from(DEFAULT_REMOTE_PORT))
        )
    });
    let owner = format!("cli-{}", std::process::id());
    let mut params = json!({
        "ownerClientId": owner,
        "origin": origin,
        "output": "terminal",
    });
    if let Some(name) = name {
        params["name"] = json!(name);
    }
    let mut enrollment = call(runtime, "remote.pair", params)?;
    print_enrollment(&enrollment);
    loop {
        let state = call(runtime, "remote.getState", json!({}))?;
        let pending = &state["pendingPairing"];
        if pending["id"].as_str() != enrollment["pairingId"].as_str() {
            return Err(anyhow!("{}", t!("cli.remote.pair_cancelled")));
        }
        if pending["request"].is_object() {
            let unknown = t!("cli.remote.unknown").into_owned();
            println!(
                "{}",
                t!(
                    "cli.remote.pair_access_request",
                    ua = pending["request"]["userAgent"].as_str().unwrap_or(&unknown),
                    ip = pending["request"]["ip"].as_str().unwrap_or(&unknown),
                )
            );
            print!("{}", t!("cli.remote.pair_confirm_prompt"));
            std::io::stdout().flush()?;
            let mut answer = String::new();
            std::io::stdin().read_line(&mut answer)?;
            if answer.trim().eq_ignore_ascii_case("y") {
                call(
                    runtime,
                    "remote.approvePairing",
                    json!({ "pairingId": enrollment["pairingId"], "ownerClientId": owner }),
                )?;
                println!("{}", t!("cli.remote.pair_approved"));
                return Ok(());
            }
            enrollment = call(
                runtime,
                "remote.rejectPairing",
                json!({
                    "pairingId": enrollment["pairingId"],
                    "ownerClientId": owner,
                    "output": "terminal",
                }),
            )?;
            print_enrollment(&enrollment);
            continue;
        }
        std::thread::sleep(Duration::from_millis(500));
    }
}

pub(crate) fn ensure_remote_host(runtime: &mut DaemonRuntime) -> Result<()> {
    let state = call(runtime, "remote.getState", json!({}))?;
    if state["hostAvailable"].as_bool() == Some(true) {
        return Ok(());
    }
    let entry = resolve_workbench_entry(&runtime.workspace_root)?;
    let node = resolve_node_path();
    let data_dir = std::env::var("SPIRIT_SERVER_DATA_DIR")
        .ok()
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
        .map(std::path::PathBuf::from)
        .unwrap_or_else(spirit_data_dir);
    let log_dir = data_dir.join("server");
    fs::create_dir_all(&log_dir)?;
    let log_path = log_dir.join("workbench.log");
    let log_file = fs::File::create(&log_path)?;
    let log_err = log_file.try_clone()?;
    let mut command = Command::new(node);
    apply_workbench_data_dir(&mut command, &data_dir);
    command
        .arg(entry)
        .arg("serve")
        .env(
            "SPIRIT_WEB_HOST",
            state["host"].as_str().unwrap_or(DEFAULT_REMOTE_HOST),
        )
        .env(
            "SPIRIT_WEB_PORT",
            state["port"]
                .as_u64()
                .unwrap_or(u64::from(DEFAULT_REMOTE_PORT))
                .to_string(),
        )
        .stdin(Stdio::null())
        .stdout(Stdio::from(log_file))
        .stderr(Stdio::from(log_err));
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        const DETACHED_PROCESS: u32 = 0x0000_0008;
        command.creation_flags(CREATE_NEW_PROCESS_GROUP | DETACHED_PROCESS);
    }
    let mut child = command.spawn().context("spawn Spirit Workbench Host")?;

    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        let current = call(runtime, "remote.getState", json!({}))?;
        if current["hostAvailable"].as_bool() == Some(true) {
            return Ok(());
        }
        if let Some(status) = child
            .try_wait()
            .context("poll Spirit Workbench Host status")?
        {
            let recheck = call(runtime, "remote.getState", json!({}))?;
            if recheck["hostAvailable"].as_bool() == Some(true) {
                return Ok(());
            }
            return Err(anyhow!(
                "Workbench Host exited during startup ({status}).{}",
                crate::daemon::format_log_tail_suffix(&log_path)
            ));
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Err(anyhow!(
                "Workbench Host startup timed out.{}",
                crate::daemon::format_log_tail_suffix(&log_path)
            ));
        }
        thread::sleep(Duration::from_millis(100));
    }
}

fn print_enrollment(enrollment: &Value) {
    if let Some(qr) = enrollment["qrCodeTerminal"].as_str() {
        println!("{qr}");
    }
    if let Some(url) = enrollment["url"].as_str() {
        println!("{}: {url}", t!("form.remote.url"));
    }
}

#[cfg(test)]
mod tests {
    use super::{DEFAULT_REMOTE_PORT, format_remote_state, parse_remote_slash_args};
    use crate::RemoteCommand;
    use serde_json::json;

    #[test]
    fn parse_remote_slash_args_supports_cli_flags_and_shorthands() {
        assert_eq!(parse_remote_slash_args(&[]).unwrap(), RemoteCommand::Status);
        assert_eq!(
            parse_remote_slash_args(&["enable", "--host", "0.0.0.0", "--port", "9000"]).unwrap(),
            RemoteCommand::Enable {
                host: Some("0.0.0.0".to_string()),
                port: Some(9000),
            }
        );
        assert_eq!(
            parse_remote_slash_args(&["config", "port", "8899"]).unwrap(),
            RemoteCommand::Config {
                host: None,
                port: Some(8899),
            }
        );
        assert_eq!(
            parse_remote_slash_args(&["enable", "127.0.0.1", "8080"]).unwrap(),
            RemoteCommand::Enable {
                host: Some("127.0.0.1".to_string()),
                port: Some(8080),
            }
        );
        assert_eq!(
            parse_remote_slash_args(&["rename", "dev-1", "My", "Laptop"]).unwrap(),
            RemoteCommand::Rename {
                device_id: "dev-1".to_string(),
                name: "My Laptop".to_string(),
            }
        );
        assert_eq!(
            parse_remote_slash_args(&["rename", "dev-1", "Work", "-", "Laptop"]).unwrap(),
            RemoteCommand::Rename {
                device_id: "dev-1".to_string(),
                name: "Work - Laptop".to_string(),
            }
        );
        assert_eq!(
            parse_remote_slash_args(&["pair", "-lab"]).unwrap(),
            RemoteCommand::Pair {
                name: Some("-lab".to_string()),
                origin: None,
            }
        );
        assert_eq!(
            parse_remote_slash_args(&[
                "pair",
                "--name",
                "Phone",
                "--origin",
                "https://example.test"
            ])
            .unwrap(),
            RemoteCommand::Pair {
                name: Some("Phone".to_string()),
                origin: Some("https://example.test".to_string()),
            }
        );
        assert_eq!(
            parse_remote_slash_args(&["config", "host", "0.0.0.0", "port", "8899"]).unwrap(),
            RemoteCommand::Config {
                host: Some("0.0.0.0".to_string()),
                port: Some(8899),
            }
        );
        assert_eq!(
            parse_remote_slash_args(&["enable", "port", "9000", "host", "127.0.0.1"]).unwrap(),
            RemoteCommand::Enable {
                host: Some("127.0.0.1".to_string()),
                port: Some(9000),
            }
        );
    }

    #[test]
    fn parse_remote_slash_args_rejects_invalid_and_zero_ports() {
        let err = parse_remote_slash_args(&["config", "port", "not-a-port"]).unwrap_err();
        assert!(err.to_string().contains("invalid port"));

        let err = parse_remote_slash_args(&["enable", "127.0.0.1", "abc"]).unwrap_err();
        assert!(err.to_string().contains("invalid port"));

        let err = parse_remote_slash_args(&["config", "port", "0"]).unwrap_err();
        assert!(err.to_string().contains("invalid port"));

        let err = parse_remote_slash_args(&["config", "--port", "0"]).unwrap_err();
        assert!(err.to_string().contains("invalid port"));
    }

    #[test]
    fn format_remote_state_uses_shared_defaults() {
        let formatted = format_remote_state(&json!({ "enabled": true, "devices": [] }));
        assert!(formatted.contains(&format!("127.0.0.1:{DEFAULT_REMOTE_PORT}")));
        assert!(formatted.contains("Devices: 0"));
    }
}
