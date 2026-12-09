use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

use crate::ports::ArchivedLlmMessage;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanMetadata {
    pub path: PathBuf,
    pub exists: bool,
    #[serde(default = "default_agent_mode")]
    pub agent_mode: String,
    #[serde(default)]
    pub plan_mode: bool,
}

fn default_agent_mode() -> String {
    "agent".to_string()
}

pub(crate) fn bootstrap_plan_metadata() -> PlanMetadata {
    PlanMetadata {
        path: PathBuf::new(),
        exists: false,
        agent_mode: "agent".to_string(),
        plan_mode: false,
    }
}

impl PlanMetadata {
    pub fn agent_mode(&self) -> &str {
        match self.agent_mode.as_str() {
            "agent" | "plan" | "ask" | "debug" => self.agent_mode.as_str(),
            _ if self.plan_mode => "plan",
            _ => "agent",
        }
    }
}

pub fn plan_metadata_snapshot(agent_mode: &str, active_plan_path: Option<&Path>) -> PlanMetadata {
    let path = active_plan_path
        .filter(|candidate| !candidate.as_os_str().is_empty())
        .map(PathBuf::from)
        .unwrap_or_default();
    let plan_mode = agent_mode == "plan";
    PlanMetadata {
        exists: !path.as_os_str().is_empty() && path.exists(),
        path,
        agent_mode: agent_mode.to_string(),
        plan_mode,
    }
}

pub fn parse_create_plan_path_from_tool_output(output: &str) -> Option<String> {
    output
        .lines()
        .find_map(|line| line.strip_prefix("path: "))
        .map(str::trim)
        .filter(|path| !path.is_empty())
        .filter(|_| output.contains("[plan]"))
        .map(str::to_string)
}

pub fn extract_active_plan_path_from_archived_llm_history(
    history: &[ArchivedLlmMessage],
) -> Option<PathBuf> {
    for message in history.iter().rev() {
        if message.role != "tool" && message.role != "assistant" {
            continue;
        }
        if let Some(path) = parse_create_plan_path_from_tool_output(&message.text_content()) {
            return Some(PathBuf::from(path));
        }
    }
    None
}
