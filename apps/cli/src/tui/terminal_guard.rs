use anyhow::{Result, anyhow};
use crossterm::{
    cursor::{MoveTo, Show},
    event::{
        DisableBracketedPaste, DisableMouseCapture, EnableBracketedPaste, EnableMouseCapture,
        KeyboardEnhancementFlags, PopKeyboardEnhancementFlags, PushKeyboardEnhancementFlags,
    },
    execute, queue,
    terminal::{
        Clear, ClearType, DisableLineWrap, EnableLineWrap, EnterAlternateScreen,
        LeaveAlternateScreen, disable_raw_mode, enable_raw_mode, supports_keyboard_enhancement,
    },
};
use ratatui::{Terminal, TerminalOptions, Viewport};
use std::{
    io::{self, Write},
    sync::{
        Once,
        atomic::{AtomicBool, Ordering},
    },
};

pub(super) const BEGIN_SYNCHRONIZED_UPDATE: &[u8] = b"\x1b[?2026h";
pub(super) const END_SYNCHRONIZED_UPDATE: &[u8] = b"\x1b[?2026l";

use super::inline::{INLINE_BOOTSTRAP_HEIGHT, InlineBackend};
use crate::logging;

#[cfg(unix)]
use std::sync::Arc;

struct TerminalRestoreFlags {
    synchronized_update: AtomicBool,
    raw_mode: AtomicBool,
    alternate_screen: AtomicBool,
    line_wrap_disabled: AtomicBool,
    keyboard_enhancement: AtomicBool,
    bracketed_paste: AtomicBool,
    mouse_capture: AtomicBool,
    cursor_hidden: AtomicBool,
}

impl TerminalRestoreFlags {
    const fn new() -> Self {
        Self {
            synchronized_update: AtomicBool::new(false),
            raw_mode: AtomicBool::new(false),
            alternate_screen: AtomicBool::new(false),
            line_wrap_disabled: AtomicBool::new(false),
            keyboard_enhancement: AtomicBool::new(false),
            bracketed_paste: AtomicBool::new(false),
            mouse_capture: AtomicBool::new(false),
            cursor_hidden: AtomicBool::new(false),
        }
    }

    fn restore_with<W: io::Write>(&self, out: &mut W, disable_raw: fn() -> io::Result<()>) {
        let mut wrote = false;
        if self.synchronized_update.swap(false, Ordering::SeqCst) {
            let _ = out.write_all(END_SYNCHRONIZED_UPDATE);
            wrote = true;
        }
        if self.keyboard_enhancement.swap(false, Ordering::SeqCst) {
            let _ = queue!(out, PopKeyboardEnhancementFlags);
            wrote = true;
        }
        if self.bracketed_paste.swap(false, Ordering::SeqCst) {
            let _ = queue!(out, DisableBracketedPaste);
            wrote = true;
        }
        if self.mouse_capture.swap(false, Ordering::SeqCst) {
            let _ = queue!(out, DisableMouseCapture);
            wrote = true;
        }
        if self.alternate_screen.swap(false, Ordering::SeqCst) {
            let _ = queue!(out, LeaveAlternateScreen);
            wrote = true;
        }
        if self.line_wrap_disabled.swap(false, Ordering::SeqCst) {
            let _ = queue!(out, EnableLineWrap);
            wrote = true;
        }
        if self.cursor_hidden.swap(false, Ordering::SeqCst) {
            let _ = queue!(out, Show);
            wrote = true;
        }
        if wrote {
            let _ = out.flush();
        }
        if self.raw_mode.swap(false, Ordering::SeqCst) {
            let _ = disable_raw();
        }
    }
}

static TERMINAL_RESTORE_FLAGS: TerminalRestoreFlags = TerminalRestoreFlags::new();
static PANIC_HOOK_INSTALLED: Once = Once::new();

pub(super) fn set_synchronized_update_active(active: bool) {
    TERMINAL_RESTORE_FLAGS
        .synchronized_update
        .store(active, Ordering::SeqCst);
}

pub(crate) fn restore_global_terminal_state() {
    let mut stdout = io::stdout();
    TERMINAL_RESTORE_FLAGS.restore_with(&mut stdout, disable_raw_mode);
}

fn install_panic_hook() {
    PANIC_HOOK_INSTALLED.call_once(|| {
        let previous = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |panic_info| {
            restore_global_terminal_state();
            previous(panic_info);
        }));
    });
}

#[cfg(unix)]
struct SignalExitGuard {
    term_requested: Arc<AtomicBool>,
    signal_ids: Vec<signal_hook::SigId>,
}

#[cfg(unix)]
impl SignalExitGuard {
    fn install() -> Result<Self> {
        use signal_hook::consts::signal::{SIGHUP, SIGINT, SIGTERM};

        let term_requested = Arc::new(AtomicBool::new(false));
        let mut signal_ids = Vec::with_capacity(3);
        for signal in [SIGTERM, SIGHUP, SIGINT] {
            let flag = Arc::clone(&term_requested);
            // Single atomic handler: the first signal sets the exit flag so the event
            // loop exits and drops TerminalGuard; a second signal restores the OS
            // default disposition so a wedged process can still be killed immediately.
            // SAFETY: Only calls async-signal-safe `AtomicBool::swap` and
            // `signal_hook::low_level::emulate_default_handler`.
            let id = unsafe {
                signal_hook::low_level::register(signal, move || {
                    if flag.swap(true, Ordering::SeqCst) {
                        let _ = signal_hook::low_level::emulate_default_handler(signal);
                    }
                })?
            };
            signal_ids.push(id);
        }
        Ok(Self {
            term_requested,
            signal_ids,
        })
    }

    fn termination_requested(&self) -> bool {
        self.term_requested.load(Ordering::Relaxed)
    }
}

#[cfg(unix)]
impl Drop for SignalExitGuard {
    fn drop(&mut self) {
        for id in self.signal_ids.drain(..) {
            signal_hook::low_level::unregister(id);
        }
    }
}

#[cfg(windows)]
static WINDOWS_TERM_REQUESTED: AtomicBool = AtomicBool::new(false);

#[cfg(windows)]
static WINDOWS_TERMINAL_RESTORED: AtomicBool = AtomicBool::new(false);

#[cfg(windows)]
unsafe extern "system" fn windows_console_ctrl_handler(ctrl_type: u32) -> i32 {
    use windows_sys::Win32::System::Console::{
        CTRL_BREAK_EVENT, CTRL_C_EVENT, CTRL_CLOSE_EVENT, CTRL_LOGOFF_EVENT, CTRL_SHUTDOWN_EVENT,
    };

    // Never acquire stdout locks from the Windows OS control thread (the main thread
    // may hold stdout during terminal.draw). Signal the event loop to exit and, for
    // teardown events where Windows kills the process upon handler return, wait
    // briefly for the main thread to finish TerminalGuard::drop.
    match ctrl_type {
        CTRL_C_EVENT | CTRL_BREAK_EVENT => {
            WINDOWS_TERM_REQUESTED.store(true, Ordering::SeqCst);
            1
        }
        CTRL_CLOSE_EVENT | CTRL_LOGOFF_EVENT | CTRL_SHUTDOWN_EVENT => {
            WINDOWS_TERM_REQUESTED.store(true, Ordering::SeqCst);
            for _ in 0..50 {
                if WINDOWS_TERMINAL_RESTORED.load(Ordering::Acquire) {
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
            1
        }
        _ => 0,
    }
}

#[cfg(windows)]
struct SignalExitGuard {
    registered: bool,
}

#[cfg(windows)]
impl SignalExitGuard {
    fn install() -> Result<Self> {
        use windows_sys::Win32::System::Console::SetConsoleCtrlHandler;

        WINDOWS_TERM_REQUESTED.store(false, Ordering::SeqCst);
        WINDOWS_TERMINAL_RESTORED.store(false, Ordering::SeqCst);
        let ok = unsafe { SetConsoleCtrlHandler(Some(windows_console_ctrl_handler), 1) };
        if ok == 0 {
            return Err(anyhow!(
                "failed to register Windows console control handler: {}",
                io::Error::last_os_error()
            ));
        }
        Ok(Self { registered: true })
    }

    fn termination_requested(&self) -> bool {
        WINDOWS_TERM_REQUESTED.load(Ordering::Relaxed)
    }
}

#[cfg(windows)]
impl Drop for SignalExitGuard {
    fn drop(&mut self) {
        use windows_sys::Win32::System::Console::SetConsoleCtrlHandler;

        if self.registered {
            let _ = unsafe { SetConsoleCtrlHandler(Some(windows_console_ctrl_handler), 0) };
            self.registered = false;
        }
    }
}

#[cfg(not(any(unix, windows)))]
struct SignalExitGuard;

#[cfg(not(any(unix, windows)))]
impl SignalExitGuard {
    fn install() -> Result<Self> {
        Ok(Self)
    }

    fn termination_requested(&self) -> bool {
        false
    }
}

/// Record successful terminal mode changes so partial initialization, panics and
/// termination signals can restore exactly the modes that changed.
pub struct TerminalGuard {
    signal_guard: SignalExitGuard,
}

impl TerminalGuard {
    pub fn enter(inline: bool) -> Result<(Self, Terminal<InlineBackend>)> {
        install_panic_hook();
        let signal_guard = SignalExitGuard::install()?;
        let mut guard = Self { signal_guard };

        enable_raw_mode()?;
        TERMINAL_RESTORE_FLAGS
            .raw_mode
            .store(true, Ordering::SeqCst);

        let mut terminal = guard.create_viewport_terminal(inline)?;
        TERMINAL_RESTORE_FLAGS
            .cursor_hidden
            .store(true, Ordering::SeqCst);

        let supports_keyboard_enhancement = matches!(supports_keyboard_enhancement(), Ok(true));
        logging::log_event(&format!(
            "[tui] mode={} supports_keyboard_enhancement={supports_keyboard_enhancement}",
            if inline { "inline" } else { "fullscreen" }
        ));

        if supports_keyboard_enhancement {
            execute!(
                terminal.backend_mut(),
                PushKeyboardEnhancementFlags(
                    KeyboardEnhancementFlags::DISAMBIGUATE_ESCAPE_CODES
                        | KeyboardEnhancementFlags::REPORT_ALL_KEYS_AS_ESCAPE_CODES
                        | KeyboardEnhancementFlags::REPORT_ALTERNATE_KEYS
                        | KeyboardEnhancementFlags::REPORT_EVENT_TYPES
                )
            )?;
            TERMINAL_RESTORE_FLAGS
                .keyboard_enhancement
                .store(true, Ordering::SeqCst);
        }

        execute!(terminal.backend_mut(), EnableBracketedPaste)?;
        TERMINAL_RESTORE_FLAGS
            .bracketed_paste
            .store(true, Ordering::SeqCst);

        Ok((guard, terminal))
    }

    pub fn termination_requested(&self) -> bool {
        self.signal_guard.termination_requested()
    }

    pub fn enable_mouse_capture<W: io::Write>(&mut self, out: &mut W) -> Result<()> {
        execute!(out, EnableMouseCapture)?;
        TERMINAL_RESTORE_FLAGS
            .mouse_capture
            .store(true, Ordering::SeqCst);
        Ok(())
    }

    pub fn create_viewport_terminal(&mut self, inline: bool) -> Result<Terminal<InlineBackend>> {
        if inline {
            execute!(io::stdout(), DisableLineWrap)?;
            TERMINAL_RESTORE_FLAGS
                .line_wrap_disabled
                .store(true, Ordering::SeqCst);
            Terminal::with_options(
                InlineBackend::new(),
                TerminalOptions {
                    viewport: Viewport::Inline(INLINE_BOOTSTRAP_HEIGHT),
                },
            )
            .map_err(|err| anyhow!("{err}"))
        } else {
            execute!(io::stdout(), EnterAlternateScreen)?;
            TERMINAL_RESTORE_FLAGS
                .alternate_screen
                .store(true, Ordering::SeqCst);
            Terminal::new(InlineBackend::new()).map_err(|err| anyhow!("{err}"))
        }
    }

    pub fn teardown_viewport(
        &mut self,
        terminal: &mut Terminal<InlineBackend>,
        inline: bool,
        last_inline_viewport: ratatui::layout::Rect,
    ) -> Result<()> {
        if inline {
            let _ = terminal.backend_mut().flush();
            // When leaving fullscreen, we cannot leave_inline_prompt: that only moves the cursor below the box, while the live chrome stays on the main screen.
            // EnterAlternateScreen saves that main screen; on return, the input box and picker would overlap the newly created inline UI.
            let origin_y = if last_inline_viewport.height > 0 {
                last_inline_viewport.y
            } else {
                crossterm::cursor::position().map(|(_, y)| y).unwrap_or(0)
            };
            execute!(
                io::stdout(),
                MoveTo(0, origin_y),
                Clear(ClearType::FromCursorDown),
                EnableLineWrap
            )?;
            TERMINAL_RESTORE_FLAGS
                .line_wrap_disabled
                .store(false, Ordering::SeqCst);
        } else {
            execute!(
                terminal.backend_mut(),
                DisableMouseCapture,
                LeaveAlternateScreen
            )?;
            TERMINAL_RESTORE_FLAGS
                .mouse_capture
                .store(false, Ordering::SeqCst);
            TERMINAL_RESTORE_FLAGS
                .alternate_screen
                .store(false, Ordering::SeqCst);
        }
        Ok(())
    }
}

impl Drop for TerminalGuard {
    fn drop(&mut self) {
        restore_global_terminal_state();
        #[cfg(windows)]
        WINDOWS_TERMINAL_RESTORED.store(true, Ordering::Release);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;

    #[test]
    fn restore_emits_escape_sequences_and_is_idempotent() {
        static DISABLE_CALLS: AtomicUsize = AtomicUsize::new(0);
        fn fake_disable_raw() -> io::Result<()> {
            DISABLE_CALLS.fetch_add(1, Ordering::SeqCst);
            Ok(())
        }

        let flags = TerminalRestoreFlags::new();
        flags.raw_mode.store(true, Ordering::SeqCst);
        flags.alternate_screen.store(true, Ordering::SeqCst);
        flags.line_wrap_disabled.store(true, Ordering::SeqCst);
        flags.keyboard_enhancement.store(true, Ordering::SeqCst);
        flags.bracketed_paste.store(true, Ordering::SeqCst);
        flags.mouse_capture.store(true, Ordering::SeqCst);
        flags.cursor_hidden.store(true, Ordering::SeqCst);

        let mut first_out = Vec::new();
        flags.restore_with(&mut first_out, fake_disable_raw);
        let mut expected = Vec::new();
        queue!(
            expected,
            PopKeyboardEnhancementFlags,
            DisableBracketedPaste,
            DisableMouseCapture,
            LeaveAlternateScreen,
            EnableLineWrap,
            Show
        )
        .unwrap();
        assert_eq!(first_out, expected);
        assert_eq!(DISABLE_CALLS.load(Ordering::SeqCst), 1);

        let mut second_out = Vec::new();
        flags.restore_with(&mut second_out, fake_disable_raw);
        assert!(second_out.is_empty());
        assert_eq!(DISABLE_CALLS.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn restore_emits_esu_first_when_synchronized_update_was_active() {
        fn noop_disable_raw() -> io::Result<()> {
            Ok(())
        }

        let flags = TerminalRestoreFlags::new();
        flags.synchronized_update.store(true, Ordering::SeqCst);
        flags.cursor_hidden.store(true, Ordering::SeqCst);

        let mut out = Vec::new();
        flags.restore_with(&mut out, noop_disable_raw);
        assert!(
            out.starts_with(END_SYNCHRONIZED_UPDATE),
            "ESU must be emitted first during terminal restore"
        );

        let mut second_out = Vec::new();
        flags.restore_with(&mut second_out, noop_disable_raw);
        assert!(second_out.is_empty(), "ESU restore must be idempotent");
    }

    #[test]
    fn partial_init_restores_only_enabled_flags() {
        static DISABLE_CALLS: AtomicUsize = AtomicUsize::new(0);
        fn fake_disable_raw() -> io::Result<()> {
            DISABLE_CALLS.fetch_add(1, Ordering::SeqCst);
            Ok(())
        }

        let flags = TerminalRestoreFlags::new();
        flags.raw_mode.store(true, Ordering::SeqCst);
        flags.line_wrap_disabled.store(true, Ordering::SeqCst);

        let mut out = Vec::new();
        flags.restore_with(&mut out, fake_disable_raw);

        let mut expected = Vec::new();
        queue!(expected, EnableLineWrap).unwrap();
        assert_eq!(out, expected);
        assert_eq!(DISABLE_CALLS.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn panic_hook_clears_active_terminal_flags_before_unwind() {
        install_panic_hook();
        TERMINAL_RESTORE_FLAGS
            .bracketed_paste
            .store(true, Ordering::SeqCst);
        TERMINAL_RESTORE_FLAGS
            .cursor_hidden
            .store(true, Ordering::SeqCst);

        let result = std::panic::catch_unwind(|| {
            panic!("intentional test panic");
        });
        assert!(result.is_err());
        assert!(
            !TERMINAL_RESTORE_FLAGS
                .bracketed_paste
                .load(Ordering::SeqCst)
        );
        assert!(!TERMINAL_RESTORE_FLAGS.cursor_hidden.load(Ordering::SeqCst));
    }

    #[cfg(unix)]
    #[test]
    fn unix_signal_guard_sets_termination_flag_on_sigterm() {
        let guard = SignalExitGuard::install().expect("install signal guard");
        assert!(!guard.termination_requested());
        signal_hook::low_level::raise(signal_hook::consts::signal::SIGTERM).expect("raise SIGTERM");
        assert!(guard.termination_requested());
        drop(guard);
    }
}
