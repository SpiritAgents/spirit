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

/// `spirit serve` inherits stdio so foreground daemon logs reach the terminal.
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
