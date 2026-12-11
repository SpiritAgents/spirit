//! Cross-platform OS openers for HTTP(S) URLs and local filesystem paths.

use anyhow::{Context, Result, anyhow};
use std::{path::Path, process::Command};

fn validate_http_url(url: &str) -> Result<&str> {
    let trimmed = url.trim();
    if !(trimmed.starts_with("https://") || trimmed.starts_with("http://")) {
        return Err(anyhow!("unsupported authorization URL scheme"));
    }
    if trimmed
        .chars()
        .any(|ch| ch.is_control() || ch.is_whitespace() || ch == '"')
    {
        return Err(anyhow!("authorization URL contains unsupported characters"));
    }
    Ok(trimmed)
}

#[cfg(any(target_os = "windows", test))]
fn windows_open_url_command(url: &str) -> (&'static str, [&str; 2]) {
    // Invoke `rundll32.exe url.dll,FileProtocolHandler <url>` instead of
    // `cmd /C start "" <url>` so shell metacharacters like `&` in OAuth query
    // strings are never interpreted by `cmd.exe`.
    ("rundll32.exe", ["url.dll,FileProtocolHandler", url])
}

/// Best-effort local browser open for `open-url` authorization steps.
pub(crate) fn open_url_in_os(url: &str) -> Result<()> {
    let trimmed = validate_http_url(url)?;

    #[cfg(target_os = "windows")]
    {
        let (program, args) = windows_open_url_command(trimmed);
        Command::new(program).args(args).spawn()?;
        Ok(())
    }

    #[cfg(target_os = "macos")]
    {
        Command::new("open").arg(trimmed).spawn()?;
        Ok(())
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        Command::new("xdg-open").arg(trimmed).spawn()?;
        Ok(())
    }

    #[cfg(not(any(target_os = "windows", unix)))]
    {
        let _ = trimmed;
        Err(anyhow!("opening URLs is not supported on this platform"))
    }
}

/// Opens a local file or directory with the OS default handler.
pub(crate) fn open_path_in_os(path: &Path) -> Result<()> {
    let open_failed = || {
        #[cfg(feature = "tui")]
        {
            rust_i18n::t!("tui.log.system_open_failed", path = path.display()).into_owned()
        }
        #[cfg(not(feature = "tui"))]
        {
            format!("Failed to open path: {}", path.display())
        }
    };

    #[cfg(target_os = "windows")]
    {
        Command::new("explorer.exe")
            .arg(path.as_os_str())
            .spawn()
            .with_context(open_failed)?;
        Ok(())
    }

    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(path)
            .spawn()
            .with_context(open_failed)?;
        Ok(())
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        Command::new("xdg-open")
            .arg(path)
            .spawn()
            .with_context(open_failed)?;
        Ok(())
    }

    #[cfg(not(any(target_os = "windows", unix)))]
    {
        let _ = open_failed;
        #[cfg(feature = "tui")]
        {
            Err(anyhow!(
                rust_i18n::t!("tui.platform.open_log_unsupported", path = path.display())
                    .into_owned()
            ))
        }
        #[cfg(not(feature = "tui"))]
        {
            Err(anyhow!(
                "opening paths is not supported on this platform: {}",
                path.display()
            ))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{validate_http_url, windows_open_url_command};

    #[test]
    fn validate_http_url_accepts_oauth_query_strings_with_ampersands() {
        let url = "https://auth.example.test/authorize?client_id=abc&redirect_uri=http%3A%2F%2F127.0.0.1%3A8080%2Fcb&state=xyz&scope=read+write";
        assert_eq!(validate_http_url(&format!("  {url}  ")).unwrap(), url);
        assert_eq!(
            validate_http_url("http://127.0.0.1:4321/callback?a=1&b=2").unwrap(),
            "http://127.0.0.1:4321/callback?a=1&b=2"
        );
    }

    #[test]
    fn validate_http_url_rejects_unsafe_schemes_and_control_characters() {
        assert!(validate_http_url("file:///etc/passwd").is_err());
        assert!(validate_http_url("javascript:alert(1)").is_err());
        assert!(validate_http_url("https://example.test/a b").is_err());
        assert!(validate_http_url("https://example.test/a\nb").is_err());
        assert!(validate_http_url("https://example.test/\"calc\"").is_err());
    }

    #[test]
    fn windows_open_url_command_bypasses_cmd_and_preserves_ampersands() {
        let url = "https://auth.example.test/oauth?response_type=code&client_id=test&state=123";
        let (program, args) = windows_open_url_command(url);
        assert_eq!(program, "rundll32.exe");
        assert!(!program.eq_ignore_ascii_case("cmd"));
        assert!(!program.eq_ignore_ascii_case("cmd.exe"));
        assert_eq!(args, ["url.dll,FileProtocolHandler", url]);
    }
}
