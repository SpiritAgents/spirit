use serde::{Deserialize, Serialize};

use crate::ports::ApprovalLevel;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingMcpResource {
    pub server: String,
    pub display_name: String,
    pub uri: String,
    pub mime_type: Option<String>,
    pub read_at_unix_ms: u128,
    pub content: String,
}

impl PendingMcpResource {
    pub fn short_label(&self) -> String {
        format!("{} -> {}", self.server, self.uri)
    }
}

#[derive(Default)]
pub struct SessionModel {
    pending_image_paths: Vec<String>,
    pending_mcp_resources: Vec<PendingMcpResource>,
    loop_enabled: bool,
    approval_level: ApprovalLevel,
}

impl SessionModel {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn pending_image_paths(&self) -> &[String] {
        &self.pending_image_paths
    }

    pub fn pending_mcp_resources(&self) -> &[PendingMcpResource] {
        &self.pending_mcp_resources
    }

    pub fn loop_enabled(&self) -> bool {
        self.loop_enabled
    }

    pub fn set_loop_enabled(&mut self, enabled: bool) {
        self.loop_enabled = enabled;
    }

    pub fn approval_level(&self) -> ApprovalLevel {
        self.approval_level
    }

    pub fn set_approval_level(&mut self, approval_level: ApprovalLevel) {
        self.approval_level = approval_level;
    }

    pub fn add_pending_image(&mut self, path: String) {
        self.pending_image_paths.push(path);
    }

    pub fn clear_pending_images(&mut self) -> usize {
        let cleared = self.pending_image_paths.len();
        self.pending_image_paths.clear();
        cleared
    }

    pub fn add_pending_mcp_resource(&mut self, resource: PendingMcpResource) {
        self.pending_mcp_resources.push(resource);
    }

    pub fn clear_pending_mcp_resources(&mut self) -> usize {
        let cleared = self.pending_mcp_resources.len();
        self.pending_mcp_resources.clear();
        cleared
    }
}
