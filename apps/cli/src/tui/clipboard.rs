use image::{ImageBuffer, Rgba};
use std::{
    fs,
    path::{Path, PathBuf},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use crate::logging;

const CLIPBOARD_IMAGE_PREFIX: &str = "clipboard_";
const CLIPBOARD_IMAGE_EXT: &str = "png";
const CLIPBOARD_IMAGE_MAX_AGE: Duration = Duration::from_secs(24 * 60 * 60);

pub fn normalize_pasted_text(text: &str) -> String {
    text.replace("\r\n", "\n").replace('\r', "\n")
}

pub fn load_clipboard_text() -> Option<String> {
    let text = arboard::Clipboard::new().ok()?.get_text().ok()?;
    let normalized = normalize_pasted_text(&text);
    (!normalized.is_empty()).then_some(normalized)
}

pub fn load_multiline_clipboard_text() -> Option<String> {
    let normalized = load_clipboard_text()?;
    normalized.contains('\n').then_some(normalized)
}

pub(super) fn clipboard_images_dir() -> PathBuf {
    std::env::temp_dir().join("spirit").join("clipboard-images")
}

/// Best-effort cleanup of stale temporary PNGs created by earlier clipboard image pastes.
pub fn cleanup_stale_clipboard_images() {
    let dir = clipboard_images_dir();
    cleanup_stale_clipboard_images_in_with_liveness(
        &dir,
        CLIPBOARD_IMAGE_MAX_AGE,
        crate::daemon::is_process_alive,
    );
}

fn parse_clipboard_image_pid(file_name: &str) -> Option<u32> {
    let rest = file_name.strip_prefix(CLIPBOARD_IMAGE_PREFIX)?;
    let (pid_str, _) = rest.split_once('_')?;
    pid_str.parse::<u32>().ok()
}

fn cleanup_stale_clipboard_images_in_with_liveness(
    dir: &Path,
    max_age: Duration,
    is_pid_alive: impl Fn(u32) -> bool,
) -> usize {
    let Ok(entries) = fs::read_dir(dir) else {
        return 0;
    };
    let now = SystemTime::now();
    let mut removed = 0usize;
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(file_name) = path.file_name().and_then(|name| name.to_str()) else {
            continue;
        };
        if !file_name.starts_with(CLIPBOARD_IMAGE_PREFIX)
            || path.extension().and_then(|ext| ext.to_str()) != Some(CLIPBOARD_IMAGE_EXT)
        {
            continue;
        }
        if parse_clipboard_image_pid(file_name).is_some_and(&is_pid_alive) {
            continue;
        }
        let Ok(metadata) = entry.metadata() else {
            continue;
        };
        if !metadata.is_file() {
            continue;
        }
        let Ok(modified) = metadata.modified() else {
            continue;
        };
        let is_stale = now
            .duration_since(modified)
            .map(|age| age >= max_age)
            .unwrap_or(false);
        if is_stale && fs::remove_file(&path).is_ok() {
            removed += 1;
        }
    }
    removed
}

/// Saves RGBA pixel bytes (as returned by `arboard::Clipboard::get_image`) into a PNG file.
pub(super) fn save_clipboard_rgba_image(
    width: usize,
    height: usize,
    rgba_bytes: &[u8],
    dir: &Path,
) -> Option<PathBuf> {
    if let Err(err) = fs::create_dir_all(dir) {
        logging::log_event(&format!("[clipboard] cannot create temp directory: {err}"));
        return None;
    }

    let width = u32::try_from(width).ok()?;
    let height = u32::try_from(height).ok()?;
    let img = match ImageBuffer::<Rgba<u8>, _>::from_raw(width, height, rgba_bytes) {
        Some(image) => image,
        None => {
            logging::log_event("[clipboard] image format conversion failed");
            return None;
        }
    };

    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()?
        .as_nanos();
    let filename = format!(
        "{CLIPBOARD_IMAGE_PREFIX}{}_{timestamp}.{CLIPBOARD_IMAGE_EXT}",
        std::process::id()
    );
    let path = dir.join(filename);

    if let Err(err) = img.save_with_format(&path, image::ImageFormat::Png) {
        logging::log_event(&format!("[clipboard] cannot save image: {err}"));
        return None;
    }

    Some(path)
}

pub fn load_clipboard_image() -> Option<PathBuf> {
    let mut clipboard = match arboard::Clipboard::new() {
        Ok(clipboard) => clipboard,
        Err(err) => {
            logging::log_event(&format!("[clipboard] cannot access clipboard: {err}"));
            return None;
        }
    };

    let image = clipboard.get_image().ok()?;
    let temp_dir = clipboard_images_dir();
    save_clipboard_rgba_image(image.width, image.height, image.bytes.as_ref(), &temp_dir)
}

#[cfg(test)]
mod tests {
    use super::{cleanup_stale_clipboard_images_in_with_liveness, save_clipboard_rgba_image};
    use std::{fs, time::Duration};

    fn unique_test_dir(label: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "spirit-clipboard-test-{label}-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4()
        ));
        fs::create_dir_all(&dir).expect("create temp test dir");
        dir
    }

    #[test]
    fn save_clipboard_rgba_image_preserves_rgba_channel_order() {
        let dir = unique_test_dir("rgba");
        let bytes = [255u8, 0, 0, 255, 0, 0, 255, 255];
        let saved_path =
            save_clipboard_rgba_image(2, 1, &bytes, &dir).expect("clipboard PNG saved");
        let decoded = image::open(&saved_path)
            .expect("decode saved PNG")
            .to_rgba8();

        assert_eq!(decoded.dimensions(), (2, 1));
        assert_eq!(decoded.get_pixel(0, 0).0, [255, 0, 0, 255]);
        assert_eq!(decoded.get_pixel(1, 0).0, [0, 0, 255, 255]);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn save_clipboard_rgba_image_rejects_short_buffers_and_ignores_trailing_bytes() {
        let dir = unique_test_dir("bounds");
        let bytes = [8, 16, 32, 128, 255];
        assert!(save_clipboard_rgba_image(2, 1, &bytes, &dir).is_none());

        let path = save_clipboard_rgba_image(1, 1, &bytes, &dir).expect("clipboard PNG saved");
        let decoded = image::open(path).expect("decode saved PNG").to_rgba8();
        assert_eq!(decoded.dimensions(), (1, 1));
        assert_eq!(decoded.as_raw(), &bytes[..4]);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn cleanup_stale_clipboard_images_removes_dead_pid_pngs_and_keeps_live_or_unrelated_files() {
        let dir = unique_test_dir("cleanup");
        let dead_pid_png = dir.join("clipboard_42001_100.png");
        let live_pid_png = dir.join("clipboard_42002_100.png");
        let unrelated = dir.join("keep.txt");
        fs::write(&dead_pid_png, b"fake-png").expect("write stale dead-pid png");
        fs::write(&live_pid_png, b"fake-png").expect("write stale live-pid png");
        fs::write(&unrelated, b"keep").expect("write unrelated file");

        let removed =
            cleanup_stale_clipboard_images_in_with_liveness(&dir, Duration::ZERO, |pid| {
                pid == 42002
            });
        assert_eq!(removed, 1);
        assert!(!dead_pid_png.exists());
        assert!(live_pid_png.exists());
        assert!(unrelated.exists());

        // Fresh images from dead processes are still retained when max_age has not elapsed.
        let fresh_png = dir.join("clipboard_42001_200.png");
        fs::write(&fresh_png, b"fresh-png").expect("write fresh png");
        let removed_fresh = cleanup_stale_clipboard_images_in_with_liveness(
            &dir,
            Duration::from_secs(3600),
            |_| false,
        );
        assert_eq!(removed_fresh, 0);
        assert!(fresh_png.exists());

        let _ = fs::remove_dir_all(&dir);
    }
}
