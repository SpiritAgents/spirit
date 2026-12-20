// Keep selection rows aligned with ratatui's `Paragraph` and `WordWrapper`.

use std::{collections::VecDeque, mem};

use ratatui::text::StyledGrapheme;
use unicode_width::UnicodeWidthStr;

#[inline]
fn styled_grapheme_is_whitespace(g: &StyledGrapheme<'_>) -> bool {
    const NBSP: &str = "\u{00a0}";
    const ZWSP: &str = "\u{200b}";
    let symbol = g.symbol;
    symbol == ZWSP || symbol.chars().all(char::is_whitespace) && symbol != NBSP
}

pub trait LineComposer<'a> {
    fn next_line<'lend>(&'lend mut self) -> Option<WrappedLine<'lend, 'a>>;
}

pub struct WrappedLine<'lend, 'text> {
    pub line: &'lend [StyledGrapheme<'text>],
}

const MAX_POOLED_LINES: usize = 16;

#[derive(Debug, Default, Clone)]
pub struct ReusableWordWrapper<'a> {
    wrapped_lines: VecDeque<Vec<StyledGrapheme<'a>>>,
    current_line: Vec<StyledGrapheme<'a>>,
    pending_word: Vec<StyledGrapheme<'a>>,
    pending_whitespace: VecDeque<StyledGrapheme<'a>>,
    pending_line_pool: Vec<Vec<StyledGrapheme<'a>>>,
}

impl<'a> ReusableWordWrapper<'a> {
    pub const fn new() -> Self {
        Self {
            wrapped_lines: VecDeque::new(),
            current_line: Vec::new(),
            pending_word: Vec::new(),
            pending_whitespace: VecDeque::new(),
            pending_line_pool: Vec::new(),
        }
    }

    fn recycle_line(&mut self, mut line: Vec<StyledGrapheme<'a>>) {
        if line.capacity() > 0 && self.pending_line_pool.len() < MAX_POOLED_LINES {
            line.clear();
            self.pending_line_pool.push(line);
        }
    }

    pub fn wrap_line(
        &mut self,
        line_symbols: impl IntoIterator<Item = StyledGrapheme<'a>>,
        max_line_width: u16,
        trim: bool,
    ) {
        while let Some(line) = self.wrapped_lines.pop_front() {
            self.recycle_line(line);
        }
        let prev = mem::take(&mut self.current_line);
        self.recycle_line(prev);

        if max_line_width == 0 {
            return;
        }
        self.process_input(line_symbols, max_line_width, trim);
    }

    pub fn next_line<'lend>(&'lend mut self) -> Option<WrappedLine<'lend, 'a>> {
        let line = self.wrapped_lines.pop_front()?;
        self.replace_current_line(line);
        Some(WrappedLine {
            line: &self.current_line,
        })
    }

    fn process_input(
        &mut self,
        line_symbols: impl IntoIterator<Item = StyledGrapheme<'a>>,
        max_line_width: u16,
        trim: bool,
    ) {
        let mut pending_line = self.pending_line_pool.pop().unwrap_or_default();
        let mut line_width = 0;
        let mut word_width = 0;
        let mut whitespace_width = 0;
        let mut non_whitespace_previous = false;

        self.pending_word.clear();
        self.pending_whitespace.clear();
        pending_line.clear();

        for grapheme in line_symbols {
            let is_whitespace = styled_grapheme_is_whitespace(&grapheme);
            let symbol_width = grapheme.symbol.width() as u16;

            if symbol_width > max_line_width {
                continue;
            }

            let word_found = non_whitespace_previous && is_whitespace;
            let trimmed_overflow =
                pending_line.is_empty() && trim && word_width + symbol_width > max_line_width;
            let whitespace_overflow =
                pending_line.is_empty() && trim && whitespace_width + symbol_width > max_line_width;
            let untrimmed_overflow = pending_line.is_empty()
                && !trim
                && word_width + whitespace_width + symbol_width > max_line_width;

            if word_found || trimmed_overflow || whitespace_overflow || untrimmed_overflow {
                if !pending_line.is_empty() || !trim {
                    pending_line.extend(self.pending_whitespace.drain(..));
                    line_width += whitespace_width;
                }

                pending_line.append(&mut self.pending_word);
                line_width += word_width;

                self.pending_whitespace.clear();
                whitespace_width = 0;
                word_width = 0;
            }

            let line_full = line_width >= max_line_width;
            let pending_word_overflow = symbol_width > 0
                && line_width
                    .saturating_add(whitespace_width)
                    .saturating_add(word_width)
                    .saturating_add(symbol_width)
                    > max_line_width;

            if line_full || pending_word_overflow {
                let mut remaining_width = u16::saturating_sub(max_line_width, line_width);

                self.wrapped_lines.push_back(mem::take(&mut pending_line));
                line_width = 0;

                while let Some(grapheme) = self.pending_whitespace.front() {
                    let width = grapheme.symbol.width() as u16;

                    if width > remaining_width {
                        break;
                    }

                    whitespace_width -= width;
                    remaining_width -= width;
                    self.pending_whitespace.pop_front();
                }

                if is_whitespace && self.pending_whitespace.is_empty() {
                    continue;
                }
            }

            if is_whitespace {
                whitespace_width += symbol_width;
                self.pending_whitespace.push_back(grapheme);
            } else {
                word_width += symbol_width;
                self.pending_word.push(grapheme);
            }

            non_whitespace_previous = !is_whitespace;
        }

        if pending_line.is_empty()
            && self.pending_word.is_empty()
            && !self.pending_whitespace.is_empty()
        {
            self.wrapped_lines.push_back(vec![]);
        }
        if !pending_line.is_empty() || !trim {
            pending_line.extend(self.pending_whitespace.drain(..));
        }
        pending_line.append(&mut self.pending_word);

        if !pending_line.is_empty() {
            self.wrapped_lines.push_back(pending_line);
        } else {
            self.recycle_line(pending_line);
        }
        if self.wrapped_lines.is_empty() {
            self.wrapped_lines.push_back(vec![]);
        }
    }

    fn replace_current_line(&mut self, line: Vec<StyledGrapheme<'a>>) {
        let cache = mem::replace(&mut self.current_line, line);
        self.recycle_line(cache);
    }
}

#[derive(Debug, Default, Clone)]
pub struct WordWrapper<'a, O, I>
where
    O: Iterator<Item = I>,
    I: Iterator<Item = StyledGrapheme<'a>>,
{
    input_lines: O,
    max_line_width: u16,
    trim: bool,
    inner: ReusableWordWrapper<'a>,
}

impl<'a, O, I> WordWrapper<'a, O, I>
where
    O: Iterator<Item = I>,
    I: Iterator<Item = StyledGrapheme<'a>>,
{
    pub const fn new(lines: O, max_line_width: u16, trim: bool) -> Self {
        Self {
            input_lines: lines,
            max_line_width,
            trim,
            inner: ReusableWordWrapper::new(),
        }
    }
}

impl<'a, O, I> LineComposer<'a> for WordWrapper<'a, O, I>
where
    O: Iterator<Item = I>,
    I: Iterator<Item = StyledGrapheme<'a>>,
{
    fn next_line<'lend>(&'lend mut self) -> Option<WrappedLine<'lend, 'a>> {
        if self.max_line_width == 0 {
            return None;
        }

        loop {
            if let Some(line) = self.inner.wrapped_lines.pop_front() {
                self.inner.replace_current_line(line);
                return Some(WrappedLine {
                    line: &self.inner.current_line,
                });
            }

            let line_symbols = self.input_lines.next()?;
            self.inner
                .process_input(line_symbols, self.max_line_width, self.trim);
        }
    }
}
