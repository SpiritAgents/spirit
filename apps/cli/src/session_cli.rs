use anyhow::{Result, anyhow};
use clap::Subcommand;
use rust_i18n::t;
use serde_json::{Value, json};
use std::path::Path;

use crate::{
    adapters::DefaultAppPaths,
    daemon::{config::call_config_rpc, domain_error_code},
    ports::{AppPaths, SessionLookup, ThreadSessionListItem, find_session_by_id},
};

#[derive(Subcommand)]
pub enum SessionCommand {
    /// List stored sessions, most recently active first
    List {
        /// Print the session list as JSON
        #[arg(long)]
        json: bool,
    },
    /// Export a stored session (pass `--json` for full structured JSON)
    Export {
        /// Session id, or an unambiguous prefix of it
        #[arg(value_name = "id")]
        id: String,
        /// Print the complete stored session payload as JSON
        #[arg(long)]
        json: bool,
    },
}

/// Every stored session kind, so that the id of any stored session resolves.
const ALL_SESSION_KINDS: [&str; 5] = [
    "default",
    "automation",
    "subagent",
    "dream-collector",
    "side-chat",
];

pub fn handle_session_cli(action: SessionCommand) -> Result<()> {
    let workspace_root = DefaultAppPaths::new().workspace_root();
    match action {
        SessionCommand::List { json } => {
            let listed = call_config_rpc(&workspace_root, "session.listStored", json!({}))?;
            if json {
                println!("{}", serde_json::to_string_pretty(&listed)?);
                return Ok(());
            }
            let sessions: Vec<ThreadSessionListItem> = serde_json::from_value(listed)?;
            if sessions.is_empty() {
                println!("{}", t!("cli.session.empty"));
            }
            for session in &sessions {
                println!("{}", session_list_line(session));
            }
        }
        SessionCommand::Export { id, json } => {
            let session_id = resolve_session_id(&workspace_root, &id)?;
            let exported = call_config_rpc(
                &workspace_root,
                "session.exportStored",
                json!({ "sessionId": session_id }),
            )
            .map_err(|err| {
                if domain_error_code(&err) == Some("session_not_found") {
                    anyhow!("{}", t!("cli.session.not_found", id = id.trim()))
                } else {
                    err
                }
            })?;
            if json {
                println!("{}", serde_json::to_string_pretty(&exported)?);
            } else {
                println!("{}", format_exported_session(&exported));
            }
        }
    }
    Ok(())
}

/// Resolves a full session id or an unambiguous id prefix over every session kind.
fn resolve_session_id(workspace_root: &Path, reference: &str) -> Result<String> {
    let reference = reference.trim();
    if reference.is_empty() {
        return Err(anyhow!("{}", t!("cli.session.not_found", id = reference)));
    }
    let listed = call_config_rpc(
        workspace_root,
        "session.listStored",
        json!({ "kinds": ALL_SESSION_KINDS }),
    )?;
    let sessions: Vec<ThreadSessionListItem> = serde_json::from_value(listed)?;
    match find_session_by_id(&sessions, reference) {
        SessionLookup::Found(session) => Ok(session.session_id.clone()),
        SessionLookup::Ambiguous(matches) => Err(anyhow!(
            "{}",
            t!(
                "cli.session.ambiguous",
                id = reference,
                matches = matches
                    .iter()
                    .map(|session| format!("  {}", session_list_line(session)))
                    .collect::<Vec<_>>()
                    .join("\n")
            )
        )),
        // Sessions without a turn are not listed; a full id may still name one.
        SessionLookup::NotFound => Ok(reference.to_string()),
    }
}

fn session_list_line(session: &ThreadSessionListItem) -> String {
    format!(
        "{}  {}  {}  {}",
        session.session_id,
        format_utc_timestamp(i64::try_from(session.modified_at_unix_ms / 1000).unwrap_or(i64::MAX)),
        session.display_name,
        session.workspace_root
    )
}

/// `YYYY-MM-DD HH:MM UTC`: the standard library has no time zone database, and a fixed zone
/// keeps the listing stable for scripts.
fn format_utc_timestamp(unix_seconds: i64) -> String {
    let days = unix_seconds.div_euclid(86_400);
    let seconds_of_day = unix_seconds.rem_euclid(86_400);
    // Civil date from a day count (proleptic Gregorian), counting eras of 400 years from 0000-03-01.
    let shifted = days + 719_468;
    let era = shifted.div_euclid(146_097);
    let day_of_era = shifted.rem_euclid(146_097);
    let year_of_era =
        (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_index = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month_index + 2) / 5 + 1;
    let month = if month_index < 10 {
        month_index + 3
    } else {
        month_index - 9
    };
    let year = year_of_era + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02} {:02}:{:02} UTC",
        seconds_of_day / 3_600,
        seconds_of_day % 3_600 / 60
    )
}

fn format_exported_session(exported: &Value) -> String {
    let id = exported
        .pointer("/session/id")
        .and_then(Value::as_str)
        .unwrap_or("unknown");
    let title = exported
        .pointer("/session/title")
        .and_then(Value::as_str)
        .unwrap_or("");
    let workspace = exported
        .pointer("/session/workspaceRoot")
        .and_then(Value::as_str)
        .unwrap_or("");
    let mut lines = vec![t!("cli.session.export.session", id = id).into_owned()];
    if !title.is_empty() {
        lines.push(t!("cli.session.export.title", title = title).into_owned());
    }
    if !workspace.is_empty() {
        lines.push(t!("cli.session.export.workspace", workspace = workspace).into_owned());
    }
    if let Some(messages) = exported
        .pointer("/archive/llmHistory")
        .and_then(Value::as_array)
    {
        for msg in messages {
            let role = msg.get("role").and_then(Value::as_str).unwrap_or("unknown");
            let text = msg
                .get("content")
                .and_then(Value::as_array)
                .map(|parts| {
                    parts
                        .iter()
                        .filter_map(|part| part.get("text").and_then(Value::as_str))
                        .collect::<Vec<_>>()
                        .join("\n")
                })
                .unwrap_or_default();
            if !text.trim().is_empty() {
                lines.push(format!("[{role}] {text}"));
            }
        }
    }
    lines.join("\n")
}

#[cfg(test)]
mod tests {
    use super::{format_exported_session, format_utc_timestamp};
    use serde_json::json;

    #[test]
    fn utc_timestamps_format_as_civil_dates() {
        assert_eq!(format_utc_timestamp(0), "1970-01-01 00:00 UTC");
        assert_eq!(format_utc_timestamp(1_700_000_000), "2023-11-14 22:13 UTC");
        assert_eq!(format_utc_timestamp(951_782_400), "2000-02-29 00:00 UTC");
        assert_eq!(format_utc_timestamp(-1), "1969-12-31 23:59 UTC");
    }

    #[test]
    fn format_exported_session_renders_header_and_messages() {
        let exported = json!({
            "session": {
                "id": "sess-1",
                "title": "Demo Session",
                "workspaceRoot": "/repo"
            },
            "archive": {
                "llmHistory": [
                    { "role": "user", "content": [{ "type": "text", "text": "Hello" }] },
                    { "role": "assistant", "content": [{ "type": "text", "text": "Hi there" }] }
                ]
            }
        });
        let text = format_exported_session(&exported);
        assert!(text.contains("Session: sess-1"));
        assert!(text.contains("Title: Demo Session"));
        assert!(text.contains("Workspace: /repo"));
        assert!(text.contains("[user] Hello"));
        assert!(text.contains("[assistant] Hi there"));
    }
}
