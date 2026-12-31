use std::{
    fs::{self, File},
    io::{self, BufRead, BufReader, Write},
    path::Path,
};

use anyhow::{Result, bail};
use clap::Subcommand;
use serde_json::Value;

#[derive(Subcommand)]
pub enum DebugCommand {
    /// Show recent streaming samples and outcomes from a local session
    Stream {
        session_id: String,
        /// Emit the entire retained session timeline as JSON Lines
        #[arg(long)]
        json: bool,
    },
}

impl DebugCommand {
    pub fn run(&self) -> Result<()> {
        let Self::Stream { session_id, json } = self;
        let directory = spirit::daemon::resolve_server_data_dir().join("logs/stream-diagnostics");
        inspect(&directory, session_id, *json, io::stdout().lock())
    }
}

fn inspect(directory: &Path, session: &str, json: bool, mut out: impl Write) -> Result<()> {
    let mut paths = Vec::new();
    for file in fs::read_dir(directory)? {
        let file = file?;
        let name = file.file_name();
        let name = name.to_string_lossy();
        if name.starts_with("stream-") && name.ends_with(".jsonl") && file.file_type()?.is_file() {
            paths.push(file.path());
        }
    }
    paths.sort();
    // Buffered samples can arrive after newer events. Keep raw lines for the full
    // timeline and retain only the newest twelve records for the summary.
    let mut rows = Vec::new();
    for path in paths {
        let file = match File::open(path) {
            Ok(file) => file,
            Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
            Err(e) => return Err(e.into()),
        };
        for line in BufReader::new(file).split(b'\n') {
            // A writer can be midway through the last line.
            let line = line?;
            let Ok(row) = serde_json::from_slice::<Value>(&line) else {
                continue;
            };
            if row["sessionId"].as_str() != Some(session) {
                continue;
            }
            let at = row["at"].as_u64().unwrap_or_default();
            let entry = (at, line.into_boxed_slice());
            if json {
                rows.push(entry);
            } else {
                let index = rows.partition_point(|(time, _)| *time <= at);
                rows.insert(index, entry);
                if rows.len() > 12 {
                    rows.remove(0);
                }
            }
        }
    }
    if rows.is_empty() {
        bail!("No retained stream diagnostics for this session");
    }
    if json {
        rows.sort_by_key(|(at, _)| *at);
        for (_, line) in rows {
            out.write_all(&line)?;
            out.write_all(b"\n")?;
        }
    } else {
        for (_, line) in rows {
            write_summary(&mut out, &serde_json::from_slice(&line)?)?;
        }
    }
    Ok(())
}

fn write_summary(out: &mut impl Write, row: &Value) -> io::Result<()> {
    let text = |path: &str| {
        row.pointer(path)
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .unwrap_or("-")
            .escape_default()
    };
    let count = |path: &str| {
        row.pointer(path)
            .and_then(Value::as_u64)
            .unwrap_or_default()
    };
    let age = |path: &str| match count(path) {
        0 => "-".to_string(),
        time => format!("{}ms", count("/at").saturating_sub(time)),
    };
    writeln!(
        out,
        "{}  {}  {}  {}  {}ms",
        count("/at"),
        text("/requestId"),
        text("/purpose"),
        text("/kind"),
        count("/durationMs")
    )?;
    if row["kind"] == "dispatch" {
        return writeln!(out, "  Dispatched tool #{}", count("/toolIndex") + 1);
    }
    if row["kind"] == "start" {
        return Ok(());
    }
    if row["kind"] == "http" {
        return writeln!(
            out,
            "  HTTP #{}  {}  {}",
            count("/httpId"),
            count("/status"),
            text("/state")
        );
    }
    if row.get("transport").is_some() {
        writeln!(
            out,
            "  SSE #{}  HTTP {}  {}  {} bytes  last byte {}  last frame {}  terminal {}",
            count("/attempt"),
            count("/transport/status"),
            text("/transport/state"),
            count("/transport/bytes"),
            age("/transport/lastByteAt"),
            age("/transport/lastFrameAt"),
            text("/transport/terminal")
        )?;
        if let Some(frames) = row["transport"]["frames"].as_object() {
            let counts = frames
                .iter()
                .map(|(name, n)| {
                    format!(
                        "{}={}",
                        name.escape_default(),
                        n.as_u64().unwrap_or_default()
                    )
                })
                .collect::<Vec<_>>();
            writeln!(out, "  Frames  {}", counts.join("  "))?;
        }
    } else if count("/http/pending") > 0 {
        writeln!(out, "  Waiting for HTTP headers")?;
    }
    if row["kind"] == "attempt" {
        return Ok(());
    }
    writeln!(
        out,
        "  SDK {} (last {})  provider {} (last {})  queue {}/{} consumed  oldest {}",
        count("/sdk/total"),
        age("/sdk/lastAt"),
        count("/provider/total"),
        age("/provider/lastAt"),
        count("/queue/consumed"),
        count("/queue/enqueued"),
        age("/queue/oldestAt")
    )?;
    writeln!(
        out,
        "  Poll {} for {}  timeout {}  last check {} ago  outcome {}  finish {}",
        text("/poll/phase"),
        age("/poll/since"),
        text("/timeout/decision"),
        age("/timeout/checkedAt"),
        text("/outcome"),
        text("/finishReason")
    )?;
    if let Some(tools) = row["tools"].as_array() {
        for tool in tools {
            writeln!(
                out,
                "  Tool {} chars  +{} ({} whitespace)  complete={}  dispatched={}",
                tool["chars"],
                tool["newChars"],
                tool["newWhitespace"],
                tool["complete"],
                tool["dispatched"]
            )?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn orders_late_samples_and_keeps_read_order_for_ties() {
        let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&dir).unwrap();
        let record = |at: u64, id: &str| {
            format!(
                "{}\n",
                serde_json::json!({"sessionId":"here", "at":at, "requestId":id, "kind":"start"})
            )
        };
        let first: String = (2..=13).map(|at| record(at, &at.to_string())).collect();
        fs::write(dir.join("stream-1234567890123-1.jsonl"), first).unwrap();
        fs::write(
            dir.join("stream-1234567890124-2.jsonl"),
            record(1, "late") + &record(3, "tie"),
        )
        .unwrap();
        let mut json = vec![];
        let mut summary = vec![];
        inspect(&dir, "here", true, &mut json).unwrap();
        inspect(&dir, "here", false, &mut summary).unwrap();
        fs::remove_dir_all(&dir).unwrap();

        let ids: Vec<_> = serde_json::Deserializer::from_slice(&json)
            .into_iter::<Value>()
            .map(|row| row.unwrap()["requestId"].as_str().unwrap().to_owned())
            .collect();
        let expected = [
            "late", "2", "3", "tie", "4", "5", "6", "7", "8", "9", "10", "11", "12", "13",
        ];
        assert_eq!(ids, expected);
        let summary = String::from_utf8(summary).unwrap();
        let recent: Vec<_> = summary
            .lines()
            .map(|line| line.split_whitespace().nth(1).unwrap())
            .collect();
        assert_eq!(recent, expected[2..]);
    }

    #[test]
    fn filters_sessions_and_ignores_partial_last_record() {
        let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&dir).unwrap();
        fs::write(dir.join("stream-1234567890123-1.jsonl"),concat!(
            "{\"sessionId\":\"other\"}\n",
            "{\"sessionId\":\"here\",\"kind\":\"end\",\"timeout\":{\"decision\":\"expired\"}}\n",
            "{\"sessionId\":\"here\""
        )).unwrap();
        let mut out = vec![];
        inspect(&dir, "here", true, &mut out).unwrap();
        assert_eq!(
            serde_json::from_slice::<Value>(&out).unwrap()["sessionId"],
            "here"
        );
        out.clear();
        inspect(&dir, "here", false, &mut out).unwrap();
        fs::remove_dir_all(&dir).unwrap();
        assert!(String::from_utf8(out).unwrap().contains("timeout expired"));
    }
}
