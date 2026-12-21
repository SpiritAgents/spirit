//! Paste-replay state machine for terminals that replay clipboard text as raw key events.

use crossterm::event::{Event, KeyCode, KeyEvent, KeyEventKind, KeyModifiers};
use std::{
    collections::VecDeque,
    time::{Duration, Instant},
};

use crate::logging;

use super::{
    TuiShell,
    clipboard::{load_multiline_clipboard_text, normalize_pasted_text},
};

const IMPLICIT_PASTE_MAX_GAP: Duration = Duration::from_millis(180);
const EXPLICIT_PASTE_REPLAY_MAX_GAP: Duration = Duration::from_millis(750);
const MAX_RECENT_BURST_CHARS: usize = 4096;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PasteTarget {
    MainInput,
    BottomFormSingleLine,
    BottomFormMultiline,
}

impl PasteTarget {
    pub fn newline_text(self) -> &'static str {
        match self {
            Self::MainInput => "\n",
            Self::BottomFormSingleLine => " ",
            Self::BottomFormMultiline => "\n",
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::MainInput => "main-input",
            Self::BottomFormSingleLine => "bottom-form-single-line",
            Self::BottomFormMultiline => "bottom-form-multiline",
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum PasteKeyHandling {
    Passthrough,
    InsertText(String),
    Suppress,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum PasteTrackingMode {
    ImplicitReplay,
    ExplicitReplaySuppression,
}

#[derive(Debug)]
struct PasteTrackingState {
    mode: PasteTrackingMode,
    source_text: Vec<char>,
    cursor: usize,
    first_seen_at: Instant,
    last_seen_at: Instant,
    target: PasteTarget,
    logged: bool,
}

#[derive(Debug)]
struct RecentBurst {
    target: PasteTarget,
    chars: VecDeque<char>,
    first_seen_at: Instant,
    last_seen_at: Instant,
}

#[derive(Debug, Default)]
pub struct PasteReplayTracker {
    state: Option<PasteTrackingState>,
    recent_burst: Option<RecentBurst>,
}

impl PasteReplayTracker {
    pub fn expire_if_idle(&mut self, now: Instant) {
        if let Some(state) = self.state.as_ref() {
            let max_gap = match state.mode {
                PasteTrackingMode::ImplicitReplay => IMPLICIT_PASTE_MAX_GAP,
                PasteTrackingMode::ExplicitReplaySuppression => EXPLICIT_PASTE_REPLAY_MAX_GAP,
            };
            if now.duration_since(state.last_seen_at) > max_gap {
                self.state = None;
            }
        }
        if let Some(burst) = self.recent_burst.as_ref()
            && now.duration_since(burst.last_seen_at) > IMPLICIT_PASTE_MAX_GAP
        {
            self.recent_burst = None;
        }
    }

    pub fn prime_explicit_replay_suppression(
        &mut self,
        text: &str,
        target: PasteTarget,
        now: Instant,
    ) {
        self.recent_burst = None;
        let normalized = normalize_pasted_text(text);
        if normalized.is_empty() {
            self.state = None;
            return;
        }

        logging::log_event(&format!(
            "[paste] primed explicit replay suppression chars={} lines={}",
            normalized.chars().count(),
            normalized.lines().count().max(1)
        ));

        self.state = Some(PasteTrackingState {
            mode: PasteTrackingMode::ExplicitReplaySuppression,
            source_text: normalized.chars().collect(),
            cursor: 0,
            first_seen_at: now,
            last_seen_at: now,
            target,
            logged: false,
        });
    }

    fn record_burst_char(&mut self, ch: char, target: PasteTarget, now: Instant) {
        match self.recent_burst.as_mut() {
            Some(burst)
                if burst.target == target
                    && now.duration_since(burst.last_seen_at) <= IMPLICIT_PASTE_MAX_GAP =>
            {
                if burst.chars.len() >= MAX_RECENT_BURST_CHARS {
                    burst.chars.pop_front();
                }
                burst.chars.push_back(ch);
                burst.last_seen_at = now;
            }
            _ => {
                let mut chars = VecDeque::with_capacity(16);
                chars.push_back(ch);
                self.recent_burst = Some(RecentBurst {
                    target,
                    chars,
                    first_seen_at: now,
                    last_seen_at: now,
                });
            }
        }
    }

    pub fn intercept_key(
        &mut self,
        key: &KeyEvent,
        target: Option<PasteTarget>,
        now: Instant,
        next_batch_unit: Option<char>,
    ) -> PasteKeyHandling {
        self.intercept_key_with(
            key,
            target,
            now,
            next_batch_unit,
            load_multiline_clipboard_text,
        )
    }

    pub(crate) fn intercept_key_with<F>(
        &mut self,
        key: &KeyEvent,
        target: Option<PasteTarget>,
        now: Instant,
        next_batch_unit: Option<char>,
        load_multiline_clipboard: F,
    ) -> PasteKeyHandling
    where
        F: FnOnce() -> Option<String>,
    {
        self.expire_if_idle(now);

        let Some(unit) = key_to_paste_unit(key) else {
            if matches!(key.code, KeyCode::Esc) {
                self.state = None;
            }
            self.recent_burst = None;
            return PasteKeyHandling::Passthrough;
        };

        if self.advance_existing_state(unit, target, now) {
            self.recent_burst = None;
            return self.resolve_existing_state(unit, now);
        }

        let Some(target) = target else {
            self.recent_burst = None;
            return PasteKeyHandling::Passthrough;
        };

        // Defer clipboard reads until Enter and a plausible paste burst. A second key in
        // the same batch can identify a paste even when the first line is short or empty.
        if unit != '\n' {
            self.record_burst_char(unit, target, now);
            return PasteKeyHandling::Passthrough;
        }

        let burst = self.recent_burst.take();
        let rapid_multi_char_burst = burst.as_ref().is_some_and(|b| {
            b.target == target
                && b.chars.len() >= 2
                && now.duration_since(b.first_seen_at) <= IMPLICIT_PASTE_MAX_GAP
        });
        let short_first_line_with_continuation = next_batch_unit.is_some()
            && burst.as_ref().is_none_or(|b| {
                b.target == target && now.duration_since(b.first_seen_at) <= IMPLICIT_PASTE_MAX_GAP
            });
        if !rapid_multi_char_burst && !short_first_line_with_continuation {
            return PasteKeyHandling::Passthrough;
        }

        let Some(clipboard_text) = load_multiline_clipboard() else {
            return PasteKeyHandling::Passthrough;
        };
        let normalized = normalize_pasted_text(&clipboard_text);
        if !normalized.contains('\n') {
            return PasteKeyHandling::Passthrough;
        }
        let clipboard_chars: Vec<char> = normalized.chars().collect();
        let Some(first_newline_idx) = clipboard_chars.iter().position(|&c| c == '\n') else {
            return PasteKeyHandling::Passthrough;
        };
        let first_line = &clipboard_chars[..first_newline_idx];
        if !burst_ends_with(burst.as_ref(), first_line) {
            return PasteKeyHandling::Passthrough;
        }
        if first_line.len() < 2
            && (next_batch_unit.is_none()
                || clipboard_chars.get(first_newline_idx + 1).copied() != next_batch_unit)
        {
            return PasteKeyHandling::Passthrough;
        }

        let first_seen_at = burst.as_ref().map_or(now, |b| b.first_seen_at);
        let cursor_after_newline = first_newline_idx + 1;
        logging::log_event(&format!(
            "[paste] translated replayed newline target={} elapsed_ms={} matched_chars={}",
            target.as_str(),
            now.duration_since(first_seen_at).as_millis(),
            first_line.len()
        ));

        if cursor_after_newline < clipboard_chars.len() {
            self.state = Some(PasteTrackingState {
                mode: PasteTrackingMode::ImplicitReplay,
                source_text: clipboard_chars,
                cursor: cursor_after_newline,
                first_seen_at,
                last_seen_at: now,
                target,
                logged: false,
            });
        }

        PasteKeyHandling::InsertText(target.newline_text().to_string())
    }

    fn advance_existing_state(
        &mut self,
        unit: char,
        target: Option<PasteTarget>,
        now: Instant,
    ) -> bool {
        let Some(state) = self.state.as_mut() else {
            return false;
        };

        if state.mode == PasteTrackingMode::ImplicitReplay && Some(state.target) != target {
            self.state = None;
            return false;
        }

        if state.source_text.get(state.cursor).copied() != Some(unit) {
            self.state = None;
            return false;
        }

        state.cursor += 1;
        state.last_seen_at = now;
        true
    }

    fn resolve_existing_state(&mut self, unit: char, now: Instant) -> PasteKeyHandling {
        let Some(state) = self.state.as_mut() else {
            return PasteKeyHandling::Passthrough;
        };

        let handling = match state.mode {
            PasteTrackingMode::ExplicitReplaySuppression => {
                if !state.logged {
                    logging::log_event(
                        "[paste] suppressed replayed key stream after explicit clipboard paste",
                    );
                    state.logged = true;
                }
                PasteKeyHandling::Suppress
            }
            PasteTrackingMode::ImplicitReplay => {
                if unit == '\n' && now.duration_since(state.first_seen_at) <= IMPLICIT_PASTE_MAX_GAP
                {
                    logging::log_event(&format!(
                        "[paste] translated replayed newline target={} elapsed_ms={} matched_chars={}",
                        state.target.as_str(),
                        now.duration_since(state.first_seen_at).as_millis(),
                        state.cursor.saturating_sub(1)
                    ));
                    PasteKeyHandling::InsertText(state.target.newline_text().to_string())
                } else if unit == '\n' {
                    self.state = None;
                    return PasteKeyHandling::Passthrough;
                } else {
                    PasteKeyHandling::InsertText(unit.to_string())
                }
            }
        };

        let should_clear = state.cursor >= state.source_text.len();
        if should_clear {
            self.state = None;
        }
        handling
    }
}

pub fn paste_target(shell: &TuiShell) -> Option<PasteTarget> {
    if shell.has_active_overlay() || shell.is_marketplace_view_active() {
        None
    } else if shell.is_bottom_form_active() {
        Some(if shell.bottom_form_preserves_newline() {
            PasteTarget::BottomFormMultiline
        } else {
            PasteTarget::BottomFormSingleLine
        })
    } else {
        Some(PasteTarget::MainInput)
    }
}

pub fn key_to_paste_unit(key: &KeyEvent) -> Option<char> {
    if key.modifiers.intersects(
        KeyModifiers::CONTROL
            | KeyModifiers::ALT
            | KeyModifiers::SUPER
            | KeyModifiers::HYPER
            | KeyModifiers::META,
    ) {
        return None;
    }

    match key.code {
        KeyCode::Char(ch) => Some(ch),
        KeyCode::Enter => Some('\n'),
        _ => None,
    }
}

fn burst_ends_with(burst: Option<&RecentBurst>, suffix: &[char]) -> bool {
    if suffix.is_empty() {
        return true;
    }
    let Some(burst) = burst else {
        return false;
    };
    burst.chars.len() >= suffix.len()
        && burst
            .chars
            .iter()
            .rev()
            .zip(suffix.iter().rev())
            .all(|(left, right)| left == right)
}

pub fn next_paste_units_in_batch(events: &[Event]) -> Vec<Option<char>> {
    let mut next_units = vec![None; events.len()];
    let mut next_unit = None;
    for (slot, evt) in next_units.iter_mut().zip(events.iter()).rev() {
        *slot = next_unit;
        if let Event::Key(key) = evt
            && matches!(key.kind, KeyEventKind::Press | KeyEventKind::Repeat)
            && let Some(unit) = key_to_paste_unit(key)
        {
            next_unit = Some(unit);
        }
    }
    next_units
}

pub fn next_paste_unit_in_batch(remaining: &[Event]) -> Option<char> {
    remaining.iter().find_map(|evt| match evt {
        Event::Key(key) if matches!(key.kind, KeyEventKind::Press | KeyEventKind::Repeat) => {
            key_to_paste_unit(key)
        }
        _ => None,
    })
}

pub fn maybe_log_event_batch(shell: &TuiShell, events: &[Event]) {
    let mut key_events = 0usize;
    let mut char_keys = 0usize;
    let mut enter_keys = 0usize;
    let mut paste_events = 0usize;

    for event in events {
        match event {
            Event::Paste(_) => paste_events += 1,
            Event::Key(key) if matches!(key.kind, KeyEventKind::Press | KeyEventKind::Repeat) => {
                key_events += 1;
                match key.code {
                    KeyCode::Char(_) => char_keys += 1,
                    KeyCode::Enter => enter_keys += 1,
                    _ => {}
                }
            }
            _ => {}
        }
    }

    if paste_events == 0 && !(enter_keys > 0 && char_keys >= 4) {
        return;
    }

    logging::log_event(&format!(
        "[input-batch] target={} events={} keys={} chars={} enters={} paste_events={} busy={} bottom_form={}",
        paste_target(shell)
            .map(PasteTarget::as_str)
            .unwrap_or("picker"),
        events.len(),
        key_events,
        char_keys,
        enter_keys,
        paste_events,
        shell.is_pending_response_active(),
        shell.is_bottom_form_active()
    ));
}

#[cfg(test)]
mod tests {
    use super::*;
    use crossterm::event::{KeyCode, KeyEvent, KeyEventKind, KeyEventState, KeyModifiers};

    fn key(code: KeyCode) -> KeyEvent {
        KeyEvent {
            code,
            modifiers: KeyModifiers::NONE,
            kind: KeyEventKind::Press,
            state: KeyEventState::NONE,
        }
    }

    fn ctrl_v() -> KeyEvent {
        KeyEvent {
            code: KeyCode::Char('v'),
            modifiers: KeyModifiers::CONTROL,
            kind: KeyEventKind::Press,
            state: KeyEventState::NONE,
        }
    }

    #[test]
    fn ordinary_typing_never_reads_os_clipboard() {
        let mut tracker = PasteReplayTracker::default();
        let start = Instant::now();
        let mut clipboard_reads = 0usize;

        for (index, ch) in "Hello world, typing normally".chars().enumerate() {
            let handling = tracker.intercept_key_with(
                &key(KeyCode::Char(ch)),
                Some(PasteTarget::MainInput),
                start + Duration::from_millis(index as u64 * 40),
                None,
                || {
                    clipboard_reads += 1;
                    Some("Hello\nWorld".to_string())
                },
            );
            assert_eq!(handling, PasteKeyHandling::Passthrough);
        }
        assert_eq!(clipboard_reads, 0);

        let enter_handling = tracker.intercept_key_with(
            &key(KeyCode::Enter),
            Some(PasteTarget::MainInput),
            start + Duration::from_millis(28 * 40 + 50),
            None,
            || {
                clipboard_reads += 1;
                Some("Hello\nWorld".to_string())
            },
        );
        assert_eq!(enter_handling, PasteKeyHandling::Passthrough);
        assert_eq!(clipboard_reads, 0);

        assert_eq!(
            tracker.intercept_key_with(
                &key(KeyCode::Enter),
                Some(PasteTarget::MainInput),
                start + Duration::from_millis(2000),
                None,
                || {
                    clipboard_reads += 1;
                    Some("\nWorld".to_string())
                },
            ),
            PasteKeyHandling::Passthrough
        );
        assert_eq!(
            tracker.intercept_key_with(
                &key(KeyCode::Char('y')),
                Some(PasteTarget::MainInput),
                start + Duration::from_millis(2500),
                None,
                || {
                    clipboard_reads += 1;
                    Some("y\nWorld".to_string())
                },
            ),
            PasteKeyHandling::Passthrough
        );
        assert_eq!(
            tracker.intercept_key_with(
                &key(KeyCode::Enter),
                Some(PasteTarget::MainInput),
                start + Duration::from_millis(2505),
                None,
                || {
                    clipboard_reads += 1;
                    Some("y\nWorld".to_string())
                },
            ),
            PasteKeyHandling::Passthrough
        );
        assert_eq!(clipboard_reads, 0);
    }

    #[test]
    fn implicit_multiline_replay_handles_single_char_and_blank_first_lines_in_batch() {
        let start = Instant::now();

        let mut tracker = PasteReplayTracker::default();
        let json_clipboard = "{\n  \"a\": 1\n}";
        let mut clipboard_reads = 0usize;
        assert_eq!(
            tracker.intercept_key_with(
                &key(KeyCode::Char('{')),
                Some(PasteTarget::MainInput),
                start,
                Some('\n'),
                || {
                    clipboard_reads += 1;
                    Some(json_clipboard.to_string())
                }
            ),
            PasteKeyHandling::Passthrough
        );
        assert_eq!(clipboard_reads, 0);
        assert_eq!(
            tracker.intercept_key_with(
                &key(KeyCode::Enter),
                Some(PasteTarget::MainInput),
                start + Duration::from_millis(2),
                Some(' '),
                || {
                    clipboard_reads += 1;
                    Some(json_clipboard.to_string())
                }
            ),
            PasteKeyHandling::InsertText("\n".to_string())
        );
        assert_eq!(clipboard_reads, 1);

        let mut blank_tracker = PasteReplayTracker::default();
        let blank_clipboard = "\n\nline3";
        let mut blank_reads = 0usize;
        assert_eq!(
            blank_tracker.intercept_key_with(
                &key(KeyCode::Enter),
                Some(PasteTarget::MainInput),
                start,
                Some('\n'),
                || {
                    blank_reads += 1;
                    Some(blank_clipboard.to_string())
                }
            ),
            PasteKeyHandling::InsertText("\n".to_string())
        );
        assert_eq!(blank_reads, 1);
        assert_eq!(
            blank_tracker.intercept_key_with(
                &key(KeyCode::Enter),
                Some(PasteTarget::MainInput),
                start + Duration::from_millis(2),
                Some('l'),
                || {
                    blank_reads += 1;
                    Some(blank_clipboard.to_string())
                }
            ),
            PasteKeyHandling::InsertText("\n".to_string())
        );
        assert_eq!(blank_reads, 1);
    }

    #[test]
    fn implicit_multiline_replay_inserts_newline_and_reads_clipboard_once() {
        let mut tracker = PasteReplayTracker::default();
        let clipboard = "Hello\nThis is a test\nbro";
        let start = Instant::now();
        let mut clipboard_reads = 0usize;

        for (ch, offset) in [('H', 0), ('e', 5), ('l', 10), ('l', 15), ('o', 20)] {
            assert_eq!(
                tracker.intercept_key_with(
                    &key(KeyCode::Char(ch)),
                    Some(PasteTarget::MainInput),
                    start + Duration::from_millis(offset),
                    None,
                    || {
                        clipboard_reads += 1;
                        Some(clipboard.to_string())
                    }
                ),
                PasteKeyHandling::Passthrough
            );
        }
        assert_eq!(clipboard_reads, 0);

        assert_eq!(
            tracker.intercept_key_with(
                &key(KeyCode::Enter),
                Some(PasteTarget::MainInput),
                start + Duration::from_millis(25),
                None,
                || {
                    clipboard_reads += 1;
                    Some(clipboard.to_string())
                }
            ),
            PasteKeyHandling::InsertText("\n".to_string())
        );
        assert_eq!(clipboard_reads, 1);

        let mut offset = 30u64;
        for ch in "This is a test".chars() {
            assert_eq!(
                tracker.intercept_key_with(
                    &key(KeyCode::Char(ch)),
                    Some(PasteTarget::MainInput),
                    start + Duration::from_millis(offset),
                    None,
                    || {
                        clipboard_reads += 1;
                        Some(clipboard.to_string())
                    }
                ),
                PasteKeyHandling::InsertText(ch.to_string())
            );
            offset += 2;
        }
        assert_eq!(
            tracker.intercept_key_with(
                &key(KeyCode::Enter),
                Some(PasteTarget::MainInput),
                start + Duration::from_millis(offset),
                None,
                || {
                    clipboard_reads += 1;
                    Some(clipboard.to_string())
                }
            ),
            PasteKeyHandling::InsertText("\n".to_string())
        );
        assert_eq!(clipboard_reads, 1);
    }

    #[test]
    fn implicit_multiline_replay_normalizes_newline_in_single_line_bottom_form() {
        let mut tracker = PasteReplayTracker::default();
        let clipboard = "Header\nBearer";
        let start = Instant::now();
        let mut clipboard_reads = 0usize;

        for (index, ch) in ['H', 'e', 'a', 'd', 'e', 'r'].into_iter().enumerate() {
            assert_eq!(
                tracker.intercept_key_with(
                    &key(KeyCode::Char(ch)),
                    Some(PasteTarget::BottomFormSingleLine),
                    start + Duration::from_millis(index as u64 * 5),
                    None,
                    || {
                        clipboard_reads += 1;
                        Some(clipboard.to_string())
                    }
                ),
                PasteKeyHandling::Passthrough
            );
        }

        assert_eq!(
            tracker.intercept_key_with(
                &key(KeyCode::Enter),
                Some(PasteTarget::BottomFormSingleLine),
                start + Duration::from_millis(35),
                None,
                || {
                    clipboard_reads += 1;
                    Some(clipboard.to_string())
                }
            ),
            PasteKeyHandling::InsertText(" ".to_string())
        );
        assert_eq!(clipboard_reads, 1);
    }

    #[test]
    fn implicit_multiline_replay_preserves_newline_in_multiline_bottom_form() {
        let mut tracker = PasteReplayTracker::default();
        let clipboard = "line1\nline2";
        let start = Instant::now();
        let mut clipboard_reads = 0usize;

        for (index, ch) in ['l', 'i', 'n', 'e', '1'].into_iter().enumerate() {
            assert_eq!(
                tracker.intercept_key_with(
                    &key(KeyCode::Char(ch)),
                    Some(PasteTarget::BottomFormMultiline),
                    start + Duration::from_millis(index as u64 * 5),
                    None,
                    || {
                        clipboard_reads += 1;
                        Some(clipboard.to_string())
                    }
                ),
                PasteKeyHandling::Passthrough
            );
        }

        assert_eq!(
            tracker.intercept_key_with(
                &key(KeyCode::Enter),
                Some(PasteTarget::BottomFormMultiline),
                start + Duration::from_millis(30),
                None,
                || {
                    clipboard_reads += 1;
                    Some(clipboard.to_string())
                }
            ),
            PasteKeyHandling::InsertText("\n".to_string())
        );
        assert_eq!(clipboard_reads, 1);
    }

    #[test]
    fn explicit_paste_suppresses_following_replay() {
        let mut tracker = PasteReplayTracker::default();
        let start = Instant::now();
        tracker.prime_explicit_replay_suppression("Hello\nWorld", PasteTarget::MainInput, start);

        assert_eq!(
            tracker.intercept_key(&ctrl_v(), Some(PasteTarget::MainInput), start, None),
            PasteKeyHandling::Passthrough
        );
        assert_eq!(
            tracker.intercept_key(
                &key(KeyCode::Char('H')),
                Some(PasteTarget::MainInput),
                start + Duration::from_millis(5),
                None
            ),
            PasteKeyHandling::Suppress
        );
        for (index, ch) in ['e', 'l', 'l', 'o'].into_iter().enumerate() {
            assert_eq!(
                tracker.intercept_key(
                    &key(KeyCode::Char(ch)),
                    Some(PasteTarget::MainInput),
                    start + Duration::from_millis(10 + index as u64 * 5),
                    None
                ),
                PasteKeyHandling::Suppress
            );
        }
        assert_eq!(
            tracker.intercept_key(
                &key(KeyCode::Enter),
                Some(PasteTarget::MainInput),
                start + Duration::from_millis(35),
                None
            ),
            PasteKeyHandling::Suppress
        );
    }

    #[test]
    fn key_to_paste_unit_ignores_super_alt_and_control_chords() {
        assert_eq!(
            key_to_paste_unit(&KeyEvent::new(KeyCode::Char('b'), KeyModifiers::NONE)),
            Some('b')
        );
        assert_eq!(
            key_to_paste_unit(&KeyEvent::new(KeyCode::Char('B'), KeyModifiers::SHIFT)),
            Some('B')
        );
        for modifiers in [
            KeyModifiers::CONTROL,
            KeyModifiers::ALT,
            KeyModifiers::SUPER,
            KeyModifiers::HYPER,
            KeyModifiers::META,
        ] {
            assert_eq!(
                key_to_paste_unit(&KeyEvent::new(KeyCode::Char('b'), modifiers)),
                None
            );
            assert_eq!(
                key_to_paste_unit(&KeyEvent::new(KeyCode::Enter, modifiers)),
                None
            );
        }
    }

    #[test]
    fn next_paste_units_in_batch_matches_linear_suffix_scan() {
        let events = vec![
            Event::FocusGained,
            Event::Key(KeyEvent {
                code: KeyCode::Char('a'),
                modifiers: KeyModifiers::NONE,
                kind: KeyEventKind::Press,
                state: KeyEventState::NONE,
            }),
            Event::Key(KeyEvent {
                code: KeyCode::Char('a'),
                modifiers: KeyModifiers::NONE,
                kind: KeyEventKind::Release,
                state: KeyEventState::NONE,
            }),
            Event::Key(ctrl_v()),
            Event::Resize(80, 24),
            Event::Key(KeyEvent {
                code: KeyCode::Enter,
                modifiers: KeyModifiers::NONE,
                kind: KeyEventKind::Repeat,
                state: KeyEventState::NONE,
            }),
            Event::Key(KeyEvent {
                code: KeyCode::Char('b'),
                modifiers: KeyModifiers::NONE,
                kind: KeyEventKind::Press,
                state: KeyEventState::NONE,
            }),
        ];
        let precomputed = next_paste_units_in_batch(&events);
        let expected: Vec<Option<char>> = (0..events.len())
            .map(|idx| next_paste_unit_in_batch(&events[idx + 1..]))
            .collect();
        assert_eq!(precomputed, expected);
    }

    #[test]
    fn recent_burst_evicts_oldest_chars_at_capacity_and_matches_tail() {
        let mut tracker = PasteReplayTracker::default();
        let now = Instant::now();
        for _ in 0..(MAX_RECENT_BURST_CHARS + 32) {
            tracker.record_burst_char('x', PasteTarget::MainInput, now);
        }
        tracker.record_burst_char('a', PasteTarget::MainInput, now);
        tracker.record_burst_char('b', PasteTarget::MainInput, now);
        let burst = tracker.recent_burst.as_ref().expect("active burst");
        assert_eq!(burst.chars.len(), MAX_RECENT_BURST_CHARS);
        assert!(burst_ends_with(Some(burst), &['a', 'b']));
        assert!(!burst_ends_with(Some(burst), &['a', 'c']));
    }
}
