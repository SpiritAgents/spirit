#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ActiveReferenceQuery {
    pub start: usize,
    pub end: usize,
    pub raw: String,
}

pub(crate) fn current_query(input: &str, cursor_chars: usize) -> Option<ActiveReferenceQuery> {
    // A marker can be at the cursor or earlier. Each preceding scalar occupies at
    // most four bytes, so a cursor near the start need not scan a long draft.
    let bytes = input.as_bytes();
    let prefix = bytes
        .get(..=cursor_chars.saturating_mul(4))
        .unwrap_or(bytes);
    if !prefix.contains(&b'@') {
        return None;
    }

    // The byte length is an upper bound on the scalar count. In particular,
    // typing at the end of an ASCII draft needs no second scan.
    let cursor = if cursor_chars >= input.len() {
        input.len()
    } else {
        crate::bidi::char_to_byte_index(input, cursor_chars)
    };
    let start = token_start(input, cursor);
    let end = token_end(input, cursor);
    if start >= end {
        return None;
    }

    let token = &input[start..end];
    if !token.starts_with('@') || token.contains('\n') {
        return None;
    }

    Some(ActiveReferenceQuery {
        start,
        end,
        raw: token.to_string(),
    })
}

pub(crate) fn replace_query(
    input: &str,
    query: &ActiveReferenceQuery,
    path: &str,
    finalize: bool,
) -> (String, usize) {
    let mut replacement = format!("@{}", path);
    let needs_space = match input[query.end..].chars().next() {
        Some(ch) => !ch.is_whitespace(),
        None => true,
    };
    if finalize && needs_space {
        replacement.push(' ');
    }

    let mut next = String::with_capacity(input.len() + replacement.len());
    next.push_str(&input[..query.start]);
    next.push_str(&replacement);
    next.push_str(&input[query.end..]);

    let next_cursor = input[..query.start].chars().count() + replacement.chars().count();
    (next, next_cursor)
}

fn token_start(input: &str, cursor: usize) -> usize {
    input[..cursor]
        .char_indices()
        .rev()
        .find(|(_, ch)| ch.is_whitespace())
        .map(|(idx, ch)| idx + ch.len_utf8())
        .unwrap_or(0)
}

fn token_end(input: &str, cursor: usize) -> usize {
    input[cursor..]
        .char_indices()
        .find(|(_, ch)| ch.is_whitespace())
        .map(|(idx, _)| cursor + idx)
        .unwrap_or(input.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn current_query_tracks_token_under_cursor() {
        assert_eq!(
            current_query("@host_runtime.rs", "@host_runtime.rs".chars().count()),
            Some(ActiveReferenceQuery {
                start: 0,
                end: "@host_runtime.rs".len(),
                raw: "@host_runtime.rs".to_string(),
            })
        );
        assert_eq!(
            current_query("先看 @host_runtime.rs 再说", "先看 @host".chars().count()),
            Some(ActiveReferenceQuery {
                start: "先看 ".len(),
                end: "先看 @host_runtime.rs".len(),
                raw: "@host_runtime.rs".to_string(),
            })
        );
        assert_eq!(
            current_query("@host_runtime.rs ", "@host_runtime.rs ".chars().count()),
            None
        );
        assert_eq!(
            current_query("host_runtime.rs", "host_runtime.rs".chars().count()),
            None
        );
    }

    #[test]
    fn current_query_includes_the_marker_at_the_cursor_and_clamps_past_the_end() {
        let token = "@目录/source.rs";
        for prefix in ["", "👩\u{200d}🚀\u{3000}"] {
            let input = format!("{prefix}{token}");
            for cursor in [prefix.chars().count(), usize::MAX] {
                assert_eq!(
                    current_query(&input, cursor),
                    Some(ActiveReferenceQuery {
                        start: prefix.len(),
                        end: input.len(),
                        raw: token.to_string(),
                    })
                );
            }
        }
    }

    #[test]
    fn replace_query_appends_single_space_when_confirmed() {
        let query = current_query("先看 @host", "先看 @host".chars().count()).unwrap();
        let (next, cursor) = replace_query("先看 @host", &query, "src/host_runtime.rs", true);

        assert_eq!(next, "先看 @src/host_runtime.rs ");
        assert_eq!(cursor, "先看 @src/host_runtime.rs ".chars().count());
    }
}
