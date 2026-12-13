use anyhow::Result;
use std::{
    path::Path,
    process::{Command, Stdio},
};

use crate::daemon::entry::{resolve_node_path, resolve_server_entry};

fn build_serve_command(node: &Path, entry: &Path) -> Command {
    let mut command = Command::new(node);
    command
        .arg(entry)
        .arg("serve")
        .stdin(Stdio::inherit())
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit());
    command
}

/// `spirit serve` — foreground Spirit Server daemon. stdio is inherited so
/// daemon logs (stderr) stream straight into the user's terminal; the
/// daemon never speaks a protocol over stdio.
pub fn run_serve() -> Result<()> {
    let workspace_root = std::env::current_dir()?;
    let entry = resolve_server_entry(&workspace_root)?;
    let node = resolve_node_path();
    let status = build_serve_command(&node, &entry).status()?;
    if !status.success() {
        std::process::exit(status.code().unwrap_or(1));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::build_serve_command;
    use std::path::Path;

    #[test]
    fn serve_command_invokes_entry_with_explicit_serve_subcommand() {
        let cmd = build_serve_command(Path::new("node"), Path::new("/app/server/entry.js"));
        let args: Vec<&str> = cmd
            .get_args()
            .map(|arg| arg.to_str().expect("utf-8 arg"))
            .collect();
        assert_eq!(args, vec!["/app/server/entry.js", "serve"]);
    }
}
