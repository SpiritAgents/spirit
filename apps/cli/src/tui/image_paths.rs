use anyhow::{Context, Result};
use rust_i18n::t;
use std::{env, fs, path::Path};

pub(super) fn parse_image_path_and_prompt(input: &str) -> (&str, &str) {
    let tail = input.trim();
    if tail.is_empty() {
        return ("", "");
    }

    if let Some(quote) = tail.chars().next().filter(|c| *c == '"' || *c == '\'') {
        let rest = &tail[quote.len_utf8()..];
        if let Some(end) = rest.find(quote) {
            let path = rest[..end].trim();
            let prompt = rest[end + quote.len_utf8()..].trim();
            return (path, prompt);
        }
    }

    for (idx, ch) in tail.char_indices() {
        if !ch.is_whitespace() {
            continue;
        }
        let candidate = tail[..idx].trim();
        if is_supported_image_path(candidate) {
            return (candidate, tail[idx..].trim());
        }
    }

    (tail, "")
}

pub(super) fn trim_wrapped_quotes(input: &str) -> &str {
    let trimmed = input.trim();
    if trimmed.len() >= 2 {
        let bytes = trimmed.as_bytes();
        if (bytes[0] == b'"' && bytes[trimmed.len() - 1] == b'"')
            || (bytes[0] == b'\'' && bytes[trimmed.len() - 1] == b'\'')
        {
            return &trimmed[1..trimmed.len() - 1];
        }
    }
    trimmed
}

pub(super) fn is_supported_image_path(path: &str) -> bool {
    let ext = Path::new(path)
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase());

    matches!(
        ext.as_deref(),
        Some("png") | Some("jpg") | Some("jpeg") | Some("webp") | Some("gif") | Some("bmp")
    )
}

pub(super) fn list_local_image_files() -> Result<Vec<String>> {
    let cwd = env::current_dir().context(t!("tui.image.read_cwd_failed").into_owned())?;
    list_image_files_in(&cwd)
}

fn list_image_files_in(cwd: &Path) -> Result<Vec<String>> {
    let mut files = Vec::new();

    for entry in fs::read_dir(cwd).context(t!("tui.image.read_dir_failed").into_owned())? {
        let entry = entry.context(t!("tui.image.read_dir_entry_failed").into_owned())?;
        let path = entry.path();
        let Some(path_str) = path.to_str() else {
            continue;
        };
        if !is_supported_image_path(path_str) || !path.is_file() {
            continue;
        }
        let display = path
            .strip_prefix(cwd)
            .ok()
            .and_then(|p| p.to_str())
            .unwrap_or(path_str)
            .to_string();
        files.push(display);
    }

    files.sort_by_key(|s| s.to_ascii_lowercase());
    Ok(files)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    #[test]
    fn image_picker_follows_file_links_and_skips_directories_and_broken_links() -> Result<()> {
        let dir = env::temp_dir().join(format!("spirit-image-picker-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&dir)?;
        fs::write(dir.join("source"), [])?;
        fs::write(dir.join("Z.JPG"), [])?;
        fs::create_dir(dir.join("folder.png"))?;
        symlink("source", dir.join("alias.WebP"))?;
        symlink("folder.png", dir.join("nested.gif"))?;
        symlink("missing", dir.join("missing.bmp"))?;

        let files = list_image_files_in(&dir);
        fs::remove_dir_all(dir)?;
        assert_eq!(files?, ["alias.WebP", "Z.JPG"]);
        Ok(())
    }
}
