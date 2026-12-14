use anyhow::{Result, anyhow};
use clap::Subcommand;
use rust_i18n::t;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;

use crate::{
    adapters::DefaultAppPaths,
    daemon::config::call_config_rpc,
    host_protocol::CliHostMetadataSnapshot,
    ports::AppPaths,
    skills::{SkillEntry, SkillScope},
};

#[derive(Subcommand)]
pub enum SkillCommand {
    /// List available skills
    List {
        /// Output the skill list as JSON
        #[arg(long, default_value_t = false)]
        json: bool,
    },
    /// Enable a skill by name or ID
    Enable {
        #[arg(value_name = "name")]
        name: String,
    },
    /// Disable a skill by name or ID
    Disable {
        #[arg(value_name = "name")]
        name: String,
    },
    /// Show details and instructions for a skill
    Show {
        #[arg(value_name = "name")]
        name: String,
    },
}

#[derive(Subcommand)]
pub enum AutomationCommand {
    /// List configured automations
    List {
        /// Output automations as JSON
        #[arg(long, default_value_t = false)]
        json: bool,
    },
    /// Trigger an automation immediately
    Run {
        #[arg(value_name = "id")]
        id: String,
    },
    /// Enable, disable, or toggle an automation
    Toggle {
        #[arg(value_name = "id")]
        id: String,
        #[arg(long, conflicts_with = "disable")]
        enable: bool,
        #[arg(long, conflicts_with = "enable")]
        disable: bool,
    },
}

#[derive(Subcommand)]
pub enum TaskCommand {
    /// List discovered workspace tasks
    List {
        /// Output workspace tasks as JSON
        #[arg(long, default_value_t = false)]
        json: bool,
    },
    /// Run a workspace task by key or label
    Run {
        #[arg(value_name = "task")]
        task: String,
    },
}

#[derive(Subcommand)]
pub enum GitCommand {
    /// Show Git branch and working-tree status
    Status {
        /// Output Git status as JSON
        #[arg(long, default_value_t = false)]
        json: bool,
    },
    /// List Git worktrees for the current repository
    Worktrees {
        /// Output Git worktrees as JSON
        #[arg(long, default_value_t = false)]
        json: bool,
    },
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AutomationListResponse {
    #[serde(default)]
    pub(crate) items: Vec<AutomationListItem>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AutomationListItem {
    pub(crate) id: String,
    pub(crate) title: String,
    #[serde(default)]
    pub(crate) schedule_label: String,
    #[serde(default)]
    pub(crate) enabled: bool,
    #[serde(default)]
    pub(crate) trigger_error: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AutomationToggleResponse {
    pub(crate) id: String,
    pub(crate) title: String,
    pub(crate) enabled: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AutomationRunResponse {
    pub(crate) automation_id: String,
    pub(crate) title: String,
    pub(crate) run_id: String,
    pub(crate) session_id: String,
    pub(crate) status: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkspaceTasksListResponse {
    #[serde(default)]
    pub(crate) trust_status: String,
    #[serde(default)]
    pub(crate) items: Vec<WorkspaceTaskItem>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkspaceTaskItem {
    pub(crate) key: String,
    pub(crate) label: String,
    #[serde(default)]
    pub(crate) detail: Option<String>,
    #[serde(rename = "type", default)]
    pub(crate) task_type: String,
    #[serde(default)]
    pub(crate) command_preview: String,
    #[serde(default)]
    pub(crate) source_file: String,
    #[serde(default)]
    pub(crate) is_background: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkspaceTaskRunResponse {
    pub(crate) key: String,
    pub(crate) label: String,
    pub(crate) exit_code: Option<i32>,
    #[serde(default)]
    pub(crate) stdout: String,
    #[serde(default)]
    pub(crate) stderr: String,
    #[serde(default)]
    pub(crate) timed_out: bool,
    #[serde(default)]
    pub(crate) duration_ms: u64,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GitWorkingTreeLineDelta {
    pub(crate) added: u64,
    pub(crate) removed: u64,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GitWorkingTreeChange {
    pub(crate) path: String,
    #[serde(default)]
    pub(crate) code: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GitStatusResponse {
    pub(crate) is_repository: bool,
    #[serde(default)]
    pub(crate) branch: Option<String>,
    #[serde(default)]
    pub(crate) upstream_remote: Option<String>,
    #[serde(default)]
    pub(crate) upstream_branch: Option<String>,
    #[serde(default)]
    pub(crate) ahead_count: u64,
    #[serde(default)]
    pub(crate) behind_count: u64,
    #[serde(default)]
    pub(crate) has_changes: bool,
    #[serde(default)]
    pub(crate) needs_push: bool,
    #[serde(default)]
    pub(crate) working_tree_line_delta: Option<GitWorkingTreeLineDelta>,
    #[serde(default)]
    pub(crate) is_worktree: bool,
    #[serde(default)]
    pub(crate) worktree_name: Option<String>,
    #[serde(default)]
    pub(crate) primary_repo_root: Option<String>,
    #[serde(default)]
    pub(crate) changes: Vec<GitWorkingTreeChange>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GitWorktreeEntry {
    pub(crate) path: String,
    #[serde(default)]
    pub(crate) branch: Option<String>,
    #[serde(default)]
    pub(crate) head: Option<String>,
    #[serde(default)]
    pub(crate) is_main: bool,
    #[serde(default)]
    pub(crate) is_bare: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GitWorktreesResponse {
    pub(crate) is_repository: bool,
    #[serde(default)]
    pub(crate) primary_repo_root: Option<String>,
    #[serde(default)]
    pub(crate) current_workspace_root: String,
    #[serde(default)]
    pub(crate) worktrees: Vec<GitWorktreeEntry>,
}

pub fn handle_skill_cli(action: SkillCommand) -> Result<()> {
    let workspace_root = DefaultAppPaths::new().workspace_root();
    let raw = call_config_rpc(
        &workspace_root,
        "host.loadCliMetadata",
        json!({ "agentMode": "agent" }),
    )?;
    let metadata: CliHostMetadataSnapshot = serde_json::from_value(raw)?;
    match action {
        SkillCommand::List { json } => {
            if json {
                println!(
                    "{}",
                    serde_json::to_string_pretty(&json!({
                        "skills": metadata.skill_entries,
                        "extensionSkills": metadata.extension_skill_entries,
                    }))?
                );
                return Ok(());
            }
            println!(
                "{}",
                format_skills_list(&metadata.skill_entries, &metadata.extension_skill_entries)
            );
        }
        SkillCommand::Enable { name } => {
            let output = toggle_skill_enabled(&workspace_root, &metadata, &name, true)?;
            println!("{output}");
        }
        SkillCommand::Disable { name } => {
            let output = toggle_skill_enabled(&workspace_root, &metadata, &name, false)?;
            println!("{output}");
        }
        SkillCommand::Show { name } => {
            let output = resolve_and_format_skill_detail(&metadata, &name)?;
            println!("{output}");
        }
    }
    Ok(())
}

pub fn handle_automation_cli(action: AutomationCommand) -> Result<()> {
    let workspace_root = DefaultAppPaths::new().workspace_root();
    match action {
        AutomationCommand::List { json } => {
            let raw = call_config_rpc(&workspace_root, "host.listAutomations", json!({}))?;
            if json {
                println!("{}", serde_json::to_string_pretty(&raw)?);
                return Ok(());
            }
            let parsed: AutomationListResponse = serde_json::from_value(raw)?;
            println!("{}", format_automations_list(&parsed));
        }
        AutomationCommand::Run { id } => {
            let raw = call_config_rpc(
                &workspace_root,
                "host.runAutomation",
                json!({ "id": id.trim() }),
            )?;
            let parsed: AutomationRunResponse = serde_json::from_value(raw)?;
            println!("{}", format_automation_run_started(&parsed));
        }
        AutomationCommand::Toggle {
            id,
            enable,
            disable,
        } => {
            let mut params = json!({ "id": id.trim() });
            if enable {
                params["enabled"] = Value::Bool(true);
            } else if disable {
                params["enabled"] = Value::Bool(false);
            }
            let raw = call_config_rpc(&workspace_root, "host.toggleAutomation", params)?;
            let parsed: AutomationToggleResponse = serde_json::from_value(raw)?;
            println!("{}", format_automation_toggled(&parsed));
        }
    }
    Ok(())
}

pub fn handle_task_cli(action: TaskCommand) -> Result<()> {
    let workspace_root = DefaultAppPaths::new().workspace_root();
    match action {
        TaskCommand::List { json } => {
            let raw = call_config_rpc(&workspace_root, "host.listWorkspaceTasks", json!({}))?;
            if json {
                println!("{}", serde_json::to_string_pretty(&raw)?);
                return Ok(());
            }
            let parsed: WorkspaceTasksListResponse = serde_json::from_value(raw)?;
            println!("{}", format_tasks_list(&parsed));
        }
        TaskCommand::Run { task } => {
            let raw = call_config_rpc(
                &workspace_root,
                "host.runWorkspaceTask",
                json!({ "task": task.trim() }),
            )?;
            let parsed: WorkspaceTaskRunResponse = serde_json::from_value(raw)?;
            println!("{}", format_task_run_result(&parsed));
            if let Some(err) = task_run_failure_error(&parsed) {
                return Err(err);
            }
        }
    }
    Ok(())
}

fn task_run_failure_error(parsed: &WorkspaceTaskRunResponse) -> Option<anyhow::Error> {
    if parsed.timed_out {
        return Some(anyhow!(
            "{}",
            t!(
                "cli.task.run_timed_out",
                label = parsed.label,
                duration_ms = parsed.duration_ms
            )
        ));
    }
    if parsed.exit_code != Some(0) {
        let code = parsed
            .exit_code
            .map(|value| value.to_string())
            .unwrap_or_else(|| "signal".to_string());
        return Some(anyhow!(
            "{}",
            t!(
                "cli.task.run_header",
                label = parsed.label,
                code = code,
                duration_ms = parsed.duration_ms
            )
        ));
    }
    None
}

pub fn handle_git_cli(action: GitCommand) -> Result<()> {
    let workspace_root = DefaultAppPaths::new().workspace_root();
    match action {
        GitCommand::Status { json } => {
            let raw = call_config_rpc(&workspace_root, "host.gitStatus", json!({}))?;
            if json {
                println!("{}", serde_json::to_string_pretty(&raw)?);
                return Ok(());
            }
            let parsed: GitStatusResponse = serde_json::from_value(raw)?;
            println!("{}", format_git_status(&parsed));
        }
        GitCommand::Worktrees { json } => {
            let raw = call_config_rpc(&workspace_root, "host.gitWorktrees", json!({}))?;
            if json {
                println!("{}", serde_json::to_string_pretty(&raw)?);
                return Ok(());
            }
            let parsed: GitWorktreesResponse = serde_json::from_value(raw)?;
            println!("{}", format_git_worktrees(&parsed));
        }
    }
    Ok(())
}

fn scope_label(scope: SkillScope) -> &'static str {
    match scope {
        SkillScope::Workspace => "workspace",
        SkillScope::User => "user",
        SkillScope::Extension => "extension",
    }
}

pub(crate) fn build_skill_toggle_overrides(
    entries: &[SkillEntry],
    selector: &str,
    enabled: bool,
) -> Result<(String, BTreeMap<String, bool>)> {
    let trimmed = selector.trim();
    if trimmed.is_empty() {
        return Err(anyhow!("{}", t!("cli.skill.not_found", name = trimmed)));
    }
    let exact: Vec<&SkillEntry> = entries
        .iter()
        .filter(|entry| entry.source.id == trimmed || entry.source.name == trimmed)
        .collect();
    let matches = if !exact.is_empty() {
        exact
    } else {
        let lower = trimmed.to_lowercase();
        entries
            .iter()
            .filter(|entry| {
                entry.source.name.to_lowercase() == lower || entry.source.id.to_lowercase() == lower
            })
            .collect()
    };
    if matches.is_empty() {
        return Err(anyhow!("{}", t!("cli.skill.not_found", name = trimmed)));
    }
    if matches.len() > 1 {
        let formatted = matches
            .iter()
            .map(|entry| {
                format!(
                    "  {} [{}] ({})",
                    entry.source.name,
                    scope_label(entry.source.scope),
                    entry.source.id
                )
            })
            .collect::<Vec<_>>()
            .join("\n");
        return Err(anyhow!(
            "{}",
            t!("cli.skill.ambiguous", name = trimmed, matches = formatted)
        ));
    }
    let target = matches[0];
    let mut overrides = BTreeMap::new();
    for entry in entries {
        let next = if entry.source.id == target.source.id {
            enabled
        } else {
            entry.enabled
        };
        overrides.insert(entry.source.id.clone(), next);
    }
    Ok((target.source.name.clone(), overrides))
}

fn toggle_skill_enabled(
    workspace_root: &std::path::Path,
    metadata: &CliHostMetadataSnapshot,
    selector: &str,
    enabled: bool,
) -> Result<String> {
    match build_skill_toggle_overrides(&metadata.skill_entries, selector, enabled) {
        Ok((name, overrides)) => {
            call_config_rpc(
                workspace_root,
                "host.writeSkillState",
                json!({ "enabledOverrides": overrides }),
            )?;
            let key = if enabled {
                "cli.skill.toggled_enabled"
            } else {
                "cli.skill.toggled_disabled"
            };
            Ok(t!(key, name = name).into_owned())
        }
        Err(err) => {
            let trimmed = selector.trim();
            if let Some(ext) = metadata.extension_skill_entries.iter().find(|entry| {
                entry.name.eq_ignore_ascii_case(trimmed) || entry.id.eq_ignore_ascii_case(trimmed)
            }) {
                return Err(anyhow!(
                    "{}",
                    t!("cli.skill.extension_toggle_hint", name = ext.name)
                ));
            }
            Err(err)
        }
    }
}

pub(crate) fn format_skills_list(
    skills: &[SkillEntry],
    extension_skills: &[crate::host_protocol::CliExtensionSkillSlashEntry],
) -> String {
    if skills.is_empty() && extension_skills.is_empty() {
        return t!("cli.skill.empty").into_owned();
    }
    let mut lines = Vec::new();
    for entry in skills {
        let state = if entry.enabled { "on" } else { "off" };
        let desc = entry.source.description.trim();
        if desc.is_empty() {
            lines.push(format!(
                "[{}] {} ({})",
                state,
                entry.source.name,
                scope_label(entry.source.scope)
            ));
        } else {
            lines.push(format!(
                "[{}] {} ({}) — {}",
                state,
                entry.source.name,
                scope_label(entry.source.scope),
                desc
            ));
        }
    }
    for entry in extension_skills {
        let desc = entry.description.trim();
        if desc.is_empty() {
            lines.push(format!("[on] {} (extension)", entry.name));
        } else {
            lines.push(format!("[on] {} (extension) — {}", entry.name, desc));
        }
    }
    lines.join("\n")
}

pub(crate) fn resolve_and_format_skill_detail(
    metadata: &CliHostMetadataSnapshot,
    selector: &str,
) -> Result<String> {
    let trimmed = selector.trim();
    if let Some(entry) = metadata.skill_entries.iter().find(|entry| {
        entry.source.id == trimmed
            || entry.source.name == trimmed
            || entry.source.name.eq_ignore_ascii_case(trimmed)
    }) {
        let state = if entry.enabled {
            t!("cli.skill.state_enabled").into_owned()
        } else {
            t!("cli.skill.state_disabled").into_owned()
        };
        let mut lines = vec![
            t!("cli.skill.detail.name", name = entry.source.name).into_owned(),
            t!("cli.skill.detail.id", id = entry.source.id).into_owned(),
            t!(
                "cli.skill.detail.scope",
                scope = scope_label(entry.source.scope)
            )
            .into_owned(),
            t!("cli.skill.detail.state", state = state).into_owned(),
            t!("cli.skill.detail.path", path = entry.source.path.display()).into_owned(),
        ];
        if !entry.source.description.trim().is_empty() {
            lines.push(
                t!(
                    "cli.skill.detail.description",
                    description = entry.source.description.trim()
                )
                .into_owned(),
            );
        }
        if !entry.content.trim().is_empty() {
            lines.push(String::new());
            lines.push(entry.content.trim().to_string());
        }
        return Ok(lines.join("\n"));
    }
    if let Some(entry) = metadata
        .extension_skill_entries
        .iter()
        .find(|entry| entry.id == trimmed || entry.name.eq_ignore_ascii_case(trimmed))
    {
        let mut lines = vec![
            t!("cli.skill.detail.name", name = entry.name).into_owned(),
            t!("cli.skill.detail.id", id = entry.id).into_owned(),
            t!(
                "cli.skill.detail.scope",
                scope = t!("cli.skill.scope_extension")
            )
            .into_owned(),
            t!(
                "cli.skill.detail.state",
                state = t!("cli.skill.state_enabled")
            )
            .into_owned(),
            t!("cli.skill.detail.path", path = entry.path.display()).into_owned(),
        ];
        if !entry.description.trim().is_empty() {
            lines.push(
                t!(
                    "cli.skill.detail.description",
                    description = entry.description.trim()
                )
                .into_owned(),
            );
        }
        if !entry.content.trim().is_empty() {
            lines.push(String::new());
            lines.push(entry.content.trim().to_string());
        }
        return Ok(lines.join("\n"));
    }
    Err(anyhow!("{}", t!("cli.skill.not_found", name = trimmed)))
}

pub(crate) fn format_automations_list(resp: &AutomationListResponse) -> String {
    if resp.items.is_empty() {
        return t!("cli.automation.empty").into_owned();
    }
    resp.items
        .iter()
        .map(|item| {
            let state = if item.enabled { "on" } else { "off" };
            let schedule = if item.schedule_label.trim().is_empty() {
                String::new()
            } else {
                format!(" ({})", item.schedule_label.trim())
            };
            let err_suffix = item
                .trigger_error
                .as_deref()
                .filter(|value| !value.trim().is_empty())
                .map(|value| format!(" [error: {}]", value.trim()))
                .unwrap_or_default();
            format!(
                "[{}] {}  {}{}{}",
                state, item.id, item.title, schedule, err_suffix
            )
        })
        .collect::<Vec<_>>()
        .join("\n")
}

pub(crate) fn format_automation_toggled(resp: &AutomationToggleResponse) -> String {
    let key = if resp.enabled {
        "cli.automation.toggled_enabled"
    } else {
        "cli.automation.toggled_disabled"
    };
    t!(key, title = resp.title, id = resp.id).into_owned()
}

pub(crate) fn format_automation_run_started(resp: &AutomationRunResponse) -> String {
    t!(
        "cli.automation.run_started",
        title = resp.title,
        run_id = resp.run_id,
        session_id = resp.session_id
    )
    .into_owned()
}

pub(crate) fn format_tasks_list(resp: &WorkspaceTasksListResponse) -> String {
    let mut lines = Vec::new();
    if !resp.trust_status.is_empty() && resp.trust_status != "allow" {
        lines.push(t!("cli.task.untrusted_hint", status = resp.trust_status).into_owned());
    }
    if resp.items.is_empty() {
        lines.push(t!("cli.task.empty").into_owned());
        return lines.join("\n");
    }
    for item in &resp.items {
        let bg = if item.is_background { " [bg]" } else { "" };
        let detail = item
            .detail
            .as_deref()
            .filter(|value| !value.trim().is_empty())
            .map(|value| format!(" — {}", value.trim()))
            .unwrap_or_default();
        lines.push(format!(
            "{}  [{}]{}  {}{}",
            item.label, item.task_type, bg, item.command_preview, detail
        ));
    }
    lines.join("\n")
}

pub(crate) fn format_task_run_result(resp: &WorkspaceTaskRunResponse) -> String {
    let mut lines = Vec::new();
    if resp.timed_out {
        lines.push(
            t!(
                "cli.task.run_timed_out",
                label = resp.label,
                duration_ms = resp.duration_ms
            )
            .into_owned(),
        );
    } else {
        let code = resp
            .exit_code
            .map(|value| value.to_string())
            .unwrap_or_else(|| "signal".to_string());
        lines.push(
            t!(
                "cli.task.run_header",
                label = resp.label,
                code = code,
                duration_ms = resp.duration_ms
            )
            .into_owned(),
        );
    }
    if !resp.stdout.trim().is_empty() {
        lines.push(resp.stdout.trim_end().to_string());
    }
    if !resp.stderr.trim().is_empty() {
        lines.push(format!("stderr:\n{}", resp.stderr.trim_end()));
    }
    lines.join("\n")
}

pub(crate) fn format_git_status(resp: &GitStatusResponse) -> String {
    if !resp.is_repository {
        return t!("cli.git.not_repository").into_owned();
    }
    let mut lines = Vec::new();
    let detached = t!("cli.git.detached").into_owned();
    let branch = resp.branch.as_deref().unwrap_or(&detached);
    let mut header = t!("cli.git.branch_header", branch = branch).into_owned();
    if let (Some(remote), Some(upstream)) = (
        resp.upstream_remote.as_deref(),
        resp.upstream_branch.as_deref(),
    ) {
        header.push_str(&format!(" -> {remote}/{upstream}"));
    }
    if resp.ahead_count > 0 || resp.behind_count > 0 {
        header.push_str(&t!(
            "cli.git.ahead_behind",
            ahead = resp.ahead_count,
            behind = resp.behind_count
        ));
    }
    lines.push(header);
    if resp.is_worktree {
        let wt_name = resp.worktree_name.as_deref().unwrap_or("worktree");
        if let Some(primary) = resp.primary_repo_root.as_deref() {
            lines.push(
                t!(
                    "cli.git.worktree_with_primary",
                    name = wt_name,
                    primary = primary
                )
                .into_owned(),
            );
        } else {
            lines.push(t!("cli.git.worktree", name = wt_name).into_owned());
        }
    }
    if let Some(delta) = resp.working_tree_line_delta.as_ref()
        && (delta.added > 0 || delta.removed > 0)
    {
        lines.push(
            t!(
                "cli.git.diff_delta",
                added = delta.added,
                removed = delta.removed
            )
            .into_owned(),
        );
    }
    if !resp.has_changes && resp.changes.is_empty() {
        lines.push(t!("cli.git.clean").into_owned());
    } else {
        for change in &resp.changes {
            let code = if change.code.trim().is_empty() {
                "M"
            } else {
                change.code.trim()
            };
            lines.push(format!("  {code:<2} {}", change.path));
        }
    }
    lines.join("\n")
}

pub(crate) fn format_git_worktrees(resp: &GitWorktreesResponse) -> String {
    if !resp.is_repository {
        return t!("cli.git.not_repository").into_owned();
    }
    if resp.worktrees.is_empty() {
        return t!("cli.git.worktrees_empty").into_owned();
    }
    resp.worktrees
        .iter()
        .map(|entry| {
            let marker = if entry.path == resp.current_workspace_root {
                "*"
            } else {
                " "
            };
            let branch = entry
                .branch
                .as_deref()
                .map(|name| format!("[{name}]"))
                .unwrap_or_else(|| {
                    if entry.is_bare {
                        t!("cli.git.bare").into_owned()
                    } else {
                        t!("cli.git.detached").into_owned()
                    }
                });
            let is_main =
                entry.is_main || resp.primary_repo_root.as_deref() == Some(entry.path.as_str());
            let main_tag = if is_main {
                t!("cli.git.main_tag").into_owned()
            } else {
                String::new()
            };
            format!("{marker} {}  {branch}{main_tag}", entry.path)
        })
        .collect::<Vec<_>>()
        .join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::skills::{SkillPreview, SkillRootKind, SkillSource};
    use std::path::PathBuf;

    fn sample_skill(id: &str, name: &str, scope: SkillScope, enabled: bool) -> SkillEntry {
        SkillEntry {
            source: SkillSource {
                id: id.to_string(),
                scope,
                root_kind: SkillRootKind::WorkspaceSpirit,
                name: name.to_string(),
                description: format!("Description for {name}"),
                short_label: name.to_string(),
                path: PathBuf::from(format!("/repo/.spirit/skills/{name}/SKILL.md")),
            },
            enabled,
            content: format!("# {name}\nInstructions."),
            preview: SkillPreview::default(),
        }
    }

    #[test]
    fn build_skill_toggle_overrides_preserves_other_skills_and_rejects_ambiguous_names() {
        rust_i18n::set_locale("en-US");
        let entries = vec![
            sample_skill("ws:alpha", "alpha", SkillScope::Workspace, true),
            sample_skill("user:beta", "beta", SkillScope::User, false),
        ];

        let (name, overrides) = build_skill_toggle_overrides(&entries, "ALPHA", false).unwrap();
        assert_eq!(name, "alpha");
        assert_eq!(overrides.get("ws:alpha"), Some(&false));
        assert_eq!(overrides.get("user:beta"), Some(&false));

        let dupes = vec![
            sample_skill("ws:dup", "dup", SkillScope::Workspace, true),
            sample_skill("user:dup", "dup", SkillScope::User, true),
        ];
        let err = build_skill_toggle_overrides(&dupes, "dup", false).unwrap_err();
        assert!(err.to_string().contains("Multiple skills match"));
    }

    #[test]
    fn formatters_render_automations_tasks_and_git_snapshots_cleanly() {
        rust_i18n::set_locale("en-US");
        let autos = format_automations_list(&AutomationListResponse {
            items: vec![AutomationListItem {
                id: "auto_1".to_string(),
                title: "Daily Digest".to_string(),
                schedule_label: "Daily 09:00".to_string(),
                enabled: true,
                trigger_error: None,
            }],
        });
        assert!(autos.contains("[on] auto_1  Daily Digest (Daily 09:00)"));

        let tasks = format_tasks_list(&WorkspaceTasksListResponse {
            trust_status: "prompt".to_string(),
            items: vec![WorkspaceTaskItem {
                key: "user:build".to_string(),
                label: "Build".to_string(),
                detail: Some("Run build".to_string()),
                task_type: "shell".to_string(),
                command_preview: "pnpm run build".to_string(),
                source_file: "/home/.spirit/tasks.json".to_string(),
                is_background: false,
            }],
        });
        assert!(tasks.contains("untrusted"));
        assert!(tasks.contains("Build  [shell]  pnpm run build — Run build"));

        let git = format_git_status(&GitStatusResponse {
            is_repository: true,
            branch: Some("main".to_string()),
            upstream_remote: Some("origin".to_string()),
            upstream_branch: Some("main".to_string()),
            ahead_count: 2,
            behind_count: 0,
            has_changes: true,
            needs_push: true,
            working_tree_line_delta: Some(GitWorkingTreeLineDelta {
                added: 10,
                removed: 3,
            }),
            is_worktree: false,
            worktree_name: None,
            primary_repo_root: None,
            changes: vec![
                GitWorkingTreeChange {
                    path: "src/lib.rs".to_string(),
                    code: "M".to_string(),
                },
                serde_json::from_value(json!({
                    "path": "src/new_file.rs",
                    "code": "??"
                }))
                .unwrap(),
            ],
        });
        assert!(git.contains("Branch: main -> origin/main (ahead 2, behind 0)"));
        assert!(git.contains("Diff: +10 -3"));
        assert!(git.contains("  M  src/lib.rs"));
        assert!(git.contains("  ?? src/new_file.rs"));

        let worktrees = format_git_worktrees(&GitWorktreesResponse {
            is_repository: true,
            primary_repo_root: Some("/repo".to_string()),
            current_workspace_root: "/repo-wt".to_string(),
            worktrees: vec![
                GitWorktreeEntry {
                    path: "/repo".to_string(),
                    branch: Some("main".to_string()),
                    head: None,
                    is_main: false,
                    is_bare: false,
                },
                GitWorktreeEntry {
                    path: "/repo-wt".to_string(),
                    branch: Some("feat/x".to_string()),
                    head: None,
                    is_main: false,
                    is_bare: false,
                },
            ],
        });
        assert!(worktrees.contains("  /repo  [main] (main)"));
        assert!(worktrees.contains("* /repo-wt  [feat/x]"));
    }

    #[test]
    fn task_run_failure_error_fails_on_signal_nonzero_and_timeout() {
        rust_i18n::set_locale("en-US");
        let base = WorkspaceTaskRunResponse {
            key: "ws:test".to_string(),
            label: "Test".to_string(),
            exit_code: Some(0),
            stdout: String::new(),
            stderr: String::new(),
            timed_out: false,
            duration_ms: 15,
        };
        assert!(task_run_failure_error(&base).is_none());

        let killed = WorkspaceTaskRunResponse {
            exit_code: None,
            ..base.clone()
        };
        let err = task_run_failure_error(&killed).expect("signal termination must fail");
        assert!(err.to_string().contains("signal"));

        let nonzero = WorkspaceTaskRunResponse {
            exit_code: Some(2),
            ..base.clone()
        };
        let err = task_run_failure_error(&nonzero).expect("non-zero exit must fail");
        assert!(err.to_string().contains("2"));

        let timed_out = WorkspaceTaskRunResponse {
            exit_code: None,
            timed_out: true,
            ..base
        };
        assert!(task_run_failure_error(&timed_out).is_some());
    }
}
