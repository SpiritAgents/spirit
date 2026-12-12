use super::super::*;
use serde::de::DeserializeOwned;

impl TuiShell {
    fn call_and_format_host_rpc<T: DeserializeOwned>(
        &mut self,
        method: &str,
        params: serde_json::Value,
        format: impl FnOnce(&T) -> String,
    ) {
        match self.runtime.call_host_rpc(method, params) {
            Ok(raw) => match serde_json::from_value(raw) {
                Ok(parsed) => self.push_agent_message(format(&parsed)),
                Err(err) => self.push_agent_message(err.to_string()),
            },
            Err(err) => self.push_agent_message(err.to_string()),
        }
    }

    pub(crate) fn handle_automation_slash(&mut self, args: &[&str]) {
        match args {
            [] | ["list"] => self.call_and_format_host_rpc(
                "host.listAutomations",
                serde_json::json!({}),
                crate::parity_cli::format_automations_list,
            ),
            ["run", rest @ ..] if !rest.is_empty() => {
                let selector = rest.join(" ");
                self.call_and_format_host_rpc(
                    "host.runAutomation",
                    serde_json::json!({ "id": selector }),
                    crate::parity_cli::format_automation_run_started,
                );
            }
            ["toggle", rest @ ..] if !rest.is_empty() => {
                let (selector_parts, explicit_enabled) = match rest.last().copied() {
                    Some("on") | Some("enable") if rest.len() >= 2 => {
                        (&rest[..rest.len() - 1], Some(true))
                    }
                    Some("off") | Some("disable") if rest.len() >= 2 => {
                        (&rest[..rest.len() - 1], Some(false))
                    }
                    _ => (rest, None),
                };
                let mut params = serde_json::json!({ "id": selector_parts.join(" ") });
                if let Some(flag) = explicit_enabled {
                    params["enabled"] = serde_json::Value::Bool(flag);
                }
                self.call_and_format_host_rpc(
                    "host.toggleAutomation",
                    params,
                    crate::parity_cli::format_automation_toggled,
                );
            }
            _ => self.push_agent_message(t!("cli.automation.usage").into_owned()),
        }
    }

    pub(crate) fn handle_task_slash(&mut self, args: &[&str]) {
        match args {
            [] | ["list"] => self.call_and_format_host_rpc(
                "host.listWorkspaceTasks",
                serde_json::json!({}),
                crate::parity_cli::format_tasks_list,
            ),
            ["run", rest @ ..] if !rest.is_empty() => {
                let task = rest.join(" ");
                self.call_and_format_host_rpc(
                    "host.runWorkspaceTask",
                    serde_json::json!({ "task": task }),
                    crate::parity_cli::format_task_run_result,
                );
            }
            _ => self.push_agent_message(t!("cli.task.usage").into_owned()),
        }
    }

    pub(crate) fn handle_git_slash(&mut self, args: &[&str]) {
        match args {
            [] | ["status"] => self.call_and_format_host_rpc(
                "host.gitStatus",
                serde_json::json!({}),
                crate::parity_cli::format_git_status,
            ),
            ["worktrees"] => self.call_and_format_host_rpc(
                "host.gitWorktrees",
                serde_json::json!({}),
                crate::parity_cli::format_git_worktrees,
            ),
            _ => self.push_agent_message(t!("cli.git.usage").into_owned()),
        }
    }
}
