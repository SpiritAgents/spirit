//! Daemon discovery: read the instance registry, attach to a live daemon,
//! or spawn one. The registry lives under `{spiritDataDir}/server/instances/`
//! and is owned by the daemon itself (it prunes on exit; clients only read).

use anyhow::{Context, Result, anyhow};
use serde::Deserialize;
use std::{
    fs,
    net::TcpStream,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

use crate::daemon::entry::{resolve_node_path, resolve_server_entry};
use crate::mcp::spirit_data_dir;

const SPAWN_TIMEOUT: Duration = Duration::from_secs(15);
const INITIAL_SPAWN_POLL_INTERVAL: Duration = Duration::from_millis(10);
const MAX_SPAWN_POLL_INTERVAL: Duration = Duration::from_millis(100);
const CONNECT_PROBE_TIMEOUT: Duration = Duration::from_millis(300);

pub(crate) fn is_loopback_host(host: &str) -> bool {
    matches!(host, "127.0.0.1" | "localhost" | "::1")
}

/// Fast exponential backoff while waiting for a freshly spawned daemon to bind:
/// `10ms -> 25ms -> 50ms -> 100ms` (capped).
fn next_spawn_poll_interval(current: Duration) -> Duration {
    match current.as_millis() {
        0..=10 => Duration::from_millis(25),
        11..=25 => Duration::from_millis(50),
        _ => MAX_SPAWN_POLL_INTERVAL,
    }
}

#[cfg(unix)]
pub(crate) fn is_process_alive(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    // Reject values that would wrap to negative pid_t (which signals process groups).
    let Ok(raw_pid) = libc::pid_t::try_from(pid) else {
        return false;
    };
    // SAFETY: `kill(pid, 0)` performs only an existence/permission check without delivering a signal.
    let rc = unsafe { libc::kill(raw_pid, 0) };
    if rc == 0 {
        return true;
    }
    matches!(
        std::io::Error::last_os_error().raw_os_error(),
        Some(libc::EPERM)
    )
}

#[cfg(windows)]
pub(crate) fn is_process_alive(pid: u32) -> bool {
    use windows_sys::Win32::Foundation::{CloseHandle, ERROR_ACCESS_DENIED, GetLastError};
    use windows_sys::Win32::System::Threading::{
        GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
    };

    const STILL_ACTIVE: u32 = 259;

    if pid == 0 {
        return false;
    }
    // SAFETY: Win32 OpenProcess/GetExitCodeProcess/CloseHandle on a numeric PID.
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return GetLastError() == ERROR_ACCESS_DENIED;
        }
        let mut exit_code: u32 = 0;
        let ok = GetExitCodeProcess(handle, &mut exit_code);
        CloseHandle(handle);
        ok != 0 && exit_code == STILL_ACTIVE
    }
}

#[cfg(not(any(unix, windows)))]
pub(crate) fn is_process_alive(pid: u32) -> bool {
    pid != 0
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DaemonInstance {
    pub(crate) instance_id: String,
    pub(crate) pid: u32,
    pub(crate) host: String,
    pub(crate) port: u16,
    pub(crate) started_at: String,
}

fn instances_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("server").join("instances")
}

fn read_instances(data_dir: &Path) -> Vec<DaemonInstance> {
    let dir = instances_dir(data_dir);
    let Ok(entries) = fs::read_dir(&dir) else {
        return Vec::new();
    };
    let mut instances = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|ext| ext.to_str()) != Some("json") {
            continue;
        }
        let Ok(raw) = fs::read_to_string(&path) else {
            continue;
        };
        if let Ok(instance) = serde_json::from_str::<DaemonInstance>(&raw)
            && is_process_alive(instance.pid)
        {
            instances.push(instance);
        }
    }
    instances.sort_by(|a, b| a.started_at.cmp(&b.started_at));
    instances
}

/// A registry record counts as live when its TCP port accepts a connection —
/// stronger than pid liveness (a reused pid would not speak WS anyway).
fn probe(instance: &DaemonInstance) -> bool {
    TcpStream::connect_timeout(
        &std::net::SocketAddr::new(
            instance
                .host
                .parse()
                .unwrap_or(std::net::IpAddr::from([127, 0, 0, 1])),
            instance.port,
        ),
        CONNECT_PROBE_TIMEOUT,
    )
    .is_ok()
}

pub(crate) fn find_live_instance(data_dir: &Path) -> Option<DaemonInstance> {
    read_instances(data_dir)
        .into_iter()
        .filter(|instance| is_loopback_host(&instance.host))
        .find(probe)
}

pub(crate) fn read_server_token(data_dir: &Path) -> Result<String> {
    let path = data_dir.join("server.token");
    let token = fs::read_to_string(&path)
        .with_context(|| format!("Failed to read daemon token: {}", path.display()))?;
    let token = token.trim().to_string();
    if token.is_empty() {
        return Err(anyhow!("daemon token file is empty: {}", path.display()));
    }
    Ok(token)
}

pub(crate) fn resolve_server_data_dir() -> PathBuf {
    std::env::var("SPIRIT_SERVER_DATA_DIR")
        .ok()
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(spirit_data_dir)
}

const LOG_TAIL_MAX_LINES: usize = 12;
const LOG_TAIL_MAX_BYTES: usize = 2048;

/// Reads the trailing non-empty lines of a startup log file (bounded by line count and UTF-8 bytes).
pub(crate) fn read_log_tail(path: &Path, max_lines: usize, max_bytes: usize) -> Option<String> {
    let contents = fs::read_to_string(path).ok()?;
    let trimmed = contents.trim();
    if trimmed.is_empty() {
        return None;
    }
    let lines: Vec<&str> = trimmed
        .lines()
        .map(str::trim_end)
        .filter(|line| !line.trim().is_empty())
        .collect();
    if lines.is_empty() {
        return None;
    }
    let start = lines.len().saturating_sub(max_lines);
    let mut tail = lines[start..].join("\n");
    if tail.len() > max_bytes {
        let mut cut = tail.len().saturating_sub(max_bytes);
        while cut < tail.len() && !tail.is_char_boundary(cut) {
            cut += 1;
        }
        tail = format!("…{}", &tail[cut..]);
    }
    Some(tail)
}

pub(crate) fn format_log_tail_suffix(path: &Path) -> String {
    match read_log_tail(path, LOG_TAIL_MAX_LINES, LOG_TAIL_MAX_BYTES) {
        Some(tail) => format!("\nLast log output ({}):\n{tail}", path.display()),
        None => format!(" Log: {}", path.display()),
    }
}

/// Attaches to a running daemon or spawns one (`node entry.js serve`,
/// detached, stderr → `{dataDir}/server/daemon.log`).
pub(crate) fn ensure_daemon(workspace_root: &Path) -> Result<(DaemonInstance, String)> {
    let data_dir = resolve_server_data_dir();
    if let Some(instance) = find_live_instance(&data_dir) {
        return Ok((instance, read_server_token(&data_dir)?));
    }

    let entry = resolve_server_entry(workspace_root)?;
    let node = resolve_node_path();
    let log_dir = data_dir.join("server");
    fs::create_dir_all(&log_dir)?;
    let log_path = log_dir.join("daemon.log");
    let log_file = fs::File::create(&log_path)?;
    let log_err = log_file.try_clone()?;

    let mut command = Command::new(node);
    command
        .arg(entry)
        .arg("serve")
        .env("SPIRIT_SERVER_DATA_DIR", &data_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::from(log_file))
        .stderr(Stdio::from(log_err));
    // Detach from the CLI's process group so the daemon survives the client
    // (terminal close / SIGHUP to the group must not take the daemon down).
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
    let mut child = command.spawn().context("spawn spirit-server daemon")?;
    let child_pid = child.id();

    // Hold `child` only during the startup wait so `try_wait()` can detect immediate
    // crashes and reap the exited process; on success, dropping `child` leaves the
    // detached daemon running after the CLI exits.
    let instance = wait_for_daemon_startup(&mut child, &log_path, SPAWN_TIMEOUT, || {
        read_instances(&data_dir)
            .into_iter()
            .find(|instance| instance.pid == child_pid)
            .filter(probe)
            .or_else(|| find_live_instance(&data_dir))
    })?;
    Ok((instance, read_server_token(&data_dir)?))
}

fn wait_for_daemon_startup<T, F>(
    child: &mut std::process::Child,
    log_path: &Path,
    timeout: Duration,
    mut probe_ready: F,
) -> Result<T>
where
    F: FnMut() -> Option<T>,
{
    let deadline = Instant::now() + timeout;
    let mut poll_interval = INITIAL_SPAWN_POLL_INTERVAL;
    loop {
        if let Some(ready) = probe_ready() {
            return Ok(ready);
        }
        if let Some(status) = child
            .try_wait()
            .context("poll spirit-server daemon status")?
        {
            if let Some(ready) = probe_ready() {
                return Ok(ready);
            }
            return Err(anyhow!(
                "daemon exited during startup ({status}).{}",
                format_log_tail_suffix(log_path)
            ));
        }
        if Instant::now() > deadline {
            return Err(anyhow!(
                "daemon startup timed out ({}s).{}",
                timeout.as_secs(),
                format_log_tail_suffix(log_path)
            ));
        }
        thread::sleep(poll_interval);
        poll_interval = next_spawn_poll_interval(poll_interval);
    }
}

#[cfg(test)]
mod tests {
    use super::{
        INITIAL_SPAWN_POLL_INTERVAL, MAX_SPAWN_POLL_INTERVAL, is_process_alive,
        next_spawn_poll_interval, read_log_tail, wait_for_daemon_startup,
    };
    use std::{
        fs,
        path::PathBuf,
        process::{Command, Stdio},
        sync::atomic::{AtomicU64, Ordering},
        time::{Duration, Instant},
    };

    struct TestDir(PathBuf);

    impl TestDir {
        fn new(label: &str) -> Self {
            static COUNTER: AtomicU64 = AtomicU64::new(0);
            let n = COUNTER.fetch_add(1, Ordering::Relaxed);
            let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("../../target")
                .join(format!(
                    "spirit-resolve-test-{label}-{}-{n}",
                    std::process::id()
                ));
            fs::create_dir_all(&path).expect("create test dir");
            Self(path)
        }
    }

    impl Drop for TestDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn is_process_alive_detects_current_process_and_rejects_zero() {
        assert!(is_process_alive(std::process::id()));
        assert!(!is_process_alive(0));
        assert!(!is_process_alive(u32::MAX));
    }

    #[test]
    fn spawn_poll_interval_uses_fast_exponential_backoff() {
        let p0 = INITIAL_SPAWN_POLL_INTERVAL;
        assert_eq!(p0, Duration::from_millis(10));
        let p1 = next_spawn_poll_interval(p0);
        assert_eq!(p1, Duration::from_millis(25));
        let p2 = next_spawn_poll_interval(p1);
        assert_eq!(p2, Duration::from_millis(50));
        let p3 = next_spawn_poll_interval(p2);
        assert_eq!(p3, MAX_SPAWN_POLL_INTERVAL);
        assert_eq!(next_spawn_poll_interval(p3), MAX_SPAWN_POLL_INTERVAL);
    }

    #[test]
    fn read_log_tail_bounds_lines_and_utf8_bytes() {
        let dir = TestDir::new("log-tail");
        let log_path = dir.0.join("daemon.log");
        fs::write(&log_path, "line1\n\nline2\nline3\n中文结束\n").expect("write log");

        let tail = read_log_tail(&log_path, 2, 1024).expect("non-empty tail");
        assert_eq!(tail, "line3\n中文结束");

        let byte_capped = read_log_tail(&log_path, 10, 8).expect("byte-capped tail");
        assert!(byte_capped.starts_with('…'));
        assert!(byte_capped.ends_with("结束"));
    }

    #[test]
    fn wait_for_daemon_startup_fails_fast_on_immediate_exit_with_log_tail() {
        let dir = TestDir::new("fail-fast");
        let log_path = dir.0.join("daemon.log");
        fs::write(&log_path, "fatal: missing config\n").expect("write log");

        #[cfg(unix)]
        let mut child = Command::new("sh")
            .args(["-c", "exit 42"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn failing child");
        #[cfg(windows)]
        let mut child = Command::new("cmd")
            .args(["/C", "exit 42"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn failing child");

        let started = Instant::now();
        let err = wait_for_daemon_startup::<(), _>(
            &mut child,
            &log_path,
            Duration::from_secs(15),
            || None,
        )
        .expect_err("exited child must fail startup");
        assert!(
            started.elapsed() < Duration::from_secs(3),
            "expected fail-fast startup, took {:?}",
            started.elapsed()
        );
        let msg = err.to_string();
        assert!(
            msg.contains("daemon exited during startup"),
            "unexpected error: {msg}"
        );
        assert!(
            msg.contains("fatal: missing config"),
            "expected log tail in error: {msg}"
        );
    }
}
