use anyhow::{Result, anyhow};
use rust_i18n::t;
use serde_json::json;
use std::path::Path;

use crate::{
    adapters::DefaultAppPaths,
    daemon::{config::call_config_rpc, domain_error_code},
    ports::{AppPaths, SessionLookup, ThreadSessionListItem, find_session_by_id},
};

pub enum SessionCommand {
    List { json: bool },
    Export { id: String },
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
        SessionCommand::Export { id } => {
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
            println!("{}", serde_json::to_string_pretty(&exported)?);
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

#[cfg(test)]
mod tests {
    use super::{format_utc_timestamp, session_list_line};
    use crate::ports::ThreadSessionListItem;

    #[test]
    fn utc_timestamps_format_as_civil_dates() {
        assert_eq!(format_utc_timestamp(0), "1970-01-01 00:00 UTC");
        assert_eq!(format_utc_timestamp(1_700_000_000), "2023-11-14 22:13 UTC");
        assert_eq!(format_utc_timestamp(951_782_400), "2000-02-29 00:00 UTC");
        assert_eq!(format_utc_timestamp(-1), "1969-12-31 23:59 UTC");
    }

    #[test]
    fn session_list_lines_show_id_time_title_and_workspace() {
        let line = session_list_line(&ThreadSessionListItem {
            session_id: "0b6f7d1e-0000-4000-8000-000000000001".to_string(),
            display_name: "Fixture".to_string(),
            workspace_root: "/workspace".to_string(),
            modified_at_unix_ms: 1_700_000_000_000,
        });
        let fields = line.split("  ").collect::<Vec<_>>();
        assert_eq!(fields.len(), 4);
        assert_eq!(fields[0], "0b6f7d1e-0000-4000-8000-000000000001");
        assert_eq!(fields[1], "2023-11-14 22:13 UTC");
        assert_eq!(fields[2], "Fixture");
        assert_eq!(fields[3], "/workspace");
    }
}
