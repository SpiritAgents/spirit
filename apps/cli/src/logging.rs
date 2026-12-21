#[cfg(test)]
use std::cell::RefCell;
use std::{
    env,
    fs::{self, OpenOptions},
    io::{self, Write},
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
    time::{SystemTime, UNIX_EPOCH},
};

#[cfg(unix)]
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};

const LOG_DIR_NAME: &str = "logs";
const LOG_FILE_NAME: &str = "cli.log";
const MAX_LOG_FILE_BYTES: u64 = 5 * 1024 * 1024;
const ENV_DEBUG_INPUT: &str = "SPIRIT_DEBUG_INPUT";

static LOG_WRITER: OnceLock<Mutex<LogWriter>> = OnceLock::new();
static INPUT_DEBUG_LOGGING_ENABLED: OnceLock<bool> = OnceLock::new();

#[cfg(test)]
thread_local! {
    static INPUT_DEBUG_LOGGING_TEST_OVERRIDE: RefCell<Option<bool>> = const { RefCell::new(None) };
}

#[cfg(test)]
pub(crate) fn set_input_debug_logging_test_override(value: Option<bool>) {
    INPUT_DEBUG_LOGGING_TEST_OVERRIDE.with(|cell| {
        *cell.borrow_mut() = value;
    });
}

pub fn log_file_path() -> PathBuf {
    log_file_path_in(&crate::mcp::spirit_data_dir())
}

fn log_file_path_in(data_dir: &Path) -> PathBuf {
    data_dir.join(LOG_DIR_NAME).join(LOG_FILE_NAME)
}

pub fn input_debug_logging_enabled() -> bool {
    #[cfg(test)]
    if let Some(override_value) = INPUT_DEBUG_LOGGING_TEST_OVERRIDE.with(|cell| *cell.borrow()) {
        return override_value;
    }

    *INPUT_DEBUG_LOGGING_ENABLED.get_or_init(|| {
        env::var(ENV_DEBUG_INPUT)
            .ok()
            .is_some_and(|value| is_truthy_flag(&value))
    })
}

fn is_truthy_flag(value: &str) -> bool {
    matches!(
        value.trim().to_ascii_lowercase().as_str(),
        "1" | "true" | "yes" | "on"
    )
}

fn rotated_log_path(path: &Path) -> PathBuf {
    let mut rotated = path.as_os_str().to_os_string();
    rotated.push(".1");
    PathBuf::from(rotated)
}

fn ensure_private_parent_dir(path: &Path) -> io::Result<()> {
    let Some(parent) = path.parent() else {
        return Ok(());
    };
    if parent.as_os_str().is_empty() {
        return Ok(());
    }
    #[cfg(unix)]
    {
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(parent)?;
        let _ = fs::set_permissions(parent, fs::Permissions::from_mode(0o700));
    }
    #[cfg(not(unix))]
    {
        fs::create_dir_all(parent)?;
    }
    Ok(())
}

pub(crate) fn open_private_log_file(path: &Path) -> io::Result<fs::File> {
    ensure_private_parent_dir(path)?;
    let mut options = OpenOptions::new();
    options.create(true).append(true);
    #[cfg(unix)]
    {
        options.mode(0o600);
    }
    let file = options.open(path)?;
    #[cfg(unix)]
    {
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
    }
    Ok(file)
}

fn rotate_log_if_needed(path: &Path, max_bytes: u64) -> io::Result<()> {
    if max_bytes == 0 {
        return Ok(());
    }
    let Ok(meta) = fs::metadata(path) else {
        return Ok(());
    };
    if meta.len() < max_bytes {
        return Ok(());
    }
    let backup = rotated_log_path(path);
    let _ = fs::remove_file(&backup);
    fs::rename(path, &backup)?;
    #[cfg(unix)]
    {
        let _ = fs::set_permissions(&backup, fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

struct LogWriter {
    path: PathBuf,
    file: Option<fs::File>,
    written_bytes: u64,
    max_bytes: u64,
}

impl LogWriter {
    fn open(path: PathBuf, max_bytes: u64) -> io::Result<Self> {
        let _ = rotate_log_if_needed(&path, max_bytes);
        let file = open_private_log_file(&path)?;
        let written_bytes = file.metadata().map(|m| m.len()).unwrap_or(0);
        Ok(Self {
            path,
            file: Some(file),
            written_bytes,
            max_bytes,
        })
    }

    fn write_entry(&mut self, ts_ms: u128, message: &str) {
        let line = format!("[{ts_ms}] {message}\n");
        let line_len = line.len() as u64;
        if self.max_bytes > 0
            && self.written_bytes > 0
            && self.written_bytes.saturating_add(line_len) > self.max_bytes
        {
            if let Some(mut existing) = self.file.take() {
                let _ = existing.flush();
            }
            let backup = rotated_log_path(&self.path);
            let _ = fs::remove_file(&backup);
            if fs::rename(&self.path, &backup).is_ok() {
                #[cfg(unix)]
                {
                    let _ = fs::set_permissions(&backup, fs::Permissions::from_mode(0o600));
                }
            }
            match open_private_log_file(&self.path) {
                Ok(reopened) => {
                    self.written_bytes = reopened.metadata().map(|m| m.len()).unwrap_or(0);
                    self.file = Some(reopened);
                }
                Err(_) => {
                    self.written_bytes = 0;
                    self.file = None;
                    return;
                }
            }
        }

        if let Some(file) = self.file.as_mut()
            && file.write_all(line.as_bytes()).is_ok()
        {
            let _ = file.flush();
            self.written_bytes = self.written_bytes.saturating_add(line_len);
        }
    }
}

pub fn init_logging() {
    let path = log_file_path();
    if let Ok(writer) = LogWriter::open(path, MAX_LOG_FILE_BYTES) {
        let _ = LOG_WRITER.set(Mutex::new(writer));
        log_event("logging initialized");
    }
}

pub fn log_event(message: &str) {
    let Some(lock) = LOG_WRITER.get() else {
        return;
    };

    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);

    if let Ok(mut writer) = lock.lock() {
        writer.write_entry(ts, message);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TempDirGuard(PathBuf);

    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn make_temp_dir(label: &str) -> TempDirGuard {
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = env::temp_dir().join(format!(
            "spirit-logging-test-{label}-{}-{unique}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).expect("create temp dir");
        TempDirGuard(dir)
    }

    #[test]
    fn log_writer_rotates_and_enforces_private_permissions() {
        let guard = make_temp_dir("rotate");
        let path = log_file_path_in(&guard.0);

        let mut writer = LogWriter::open(path.clone(), 64).expect("open log writer");
        writer.write_entry(1, "first-entry-payload-aaaaaaaaaaaaaaaaaaaa");
        writer.write_entry(2, "second-entry-triggers-rotation-bbbbbbbb");

        let backup = rotated_log_path(&path);
        assert!(path.exists(), "active log must exist after rotation");
        assert!(backup.exists(), "backup log must exist after rotation");

        let current_contents = fs::read_to_string(&path).expect("read active log");
        let backup_contents = fs::read_to_string(&backup).expect("read backup log");
        assert!(backup_contents.contains("first-entry-payload"));
        assert!(current_contents.contains("second-entry-triggers-rotation"));
        assert!(!current_contents.contains("first-entry-payload"));

        #[cfg(unix)]
        {
            let dir_mode = fs::metadata(path.parent().unwrap())
                .expect("logs dir metadata")
                .permissions()
                .mode()
                & 0o777;
            let file_mode = fs::metadata(&path)
                .expect("active log metadata")
                .permissions()
                .mode()
                & 0o777;
            let backup_mode = fs::metadata(&backup)
                .expect("backup log metadata")
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(dir_mode, 0o700);
            assert_eq!(file_mode, 0o600);
            assert_eq!(backup_mode, 0o600);
        }
    }

    #[test]
    fn input_debug_logging_test_override_takes_precedence() {
        struct ResetGuard;
        impl Drop for ResetGuard {
            fn drop(&mut self) {
                set_input_debug_logging_test_override(None);
            }
        }
        let _guard = ResetGuard;

        set_input_debug_logging_test_override(Some(true));
        assert!(input_debug_logging_enabled());
        set_input_debug_logging_test_override(Some(false));
        assert!(!input_debug_logging_enabled());
    }
}
