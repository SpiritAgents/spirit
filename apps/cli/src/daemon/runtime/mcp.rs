use anyhow::{Result, anyhow};
use serde_json::{Value, json};
use std::path::PathBuf;

use crate::{logging, ports::McpStatusSnapshot};

use super::{DaemonRuntime, RpcScope};

impl DaemonRuntime {
    fn mcp_call(&mut self, action: &str, params: Value) -> Result<Value> {
        if self.session_id.is_some() {
            return self.call_daemon(
                "session.mcp",
                Some(json!({ "action": action, "params": params })),
            );
        }
        // Host-only connections use the workspace-scoped shared MCP service.
        self.call_rpc(
            RpcScope::Host,
            "host.mcp",
            json!({
                "action": action,
                "params": params,
            }),
        )
    }

    pub fn read_mcp_resource_value(&mut self, server: &str, uri: &str) -> Result<Value> {
        self.mcp_call("readMcpResource", json!({ "server": server, "uri": uri }))
    }

    pub fn get_mcp_prompt_value(
        &mut self,
        server: &str,
        prompt: &str,
        args_json: Option<&str>,
    ) -> Result<Value> {
        let mut params = json!({ "server": server, "prompt": prompt });
        if let Some(args_json) = args_json {
            params["argsJson"] = Value::String(args_json.to_string());
        }
        self.mcp_call("getMcpPrompt", params)
    }

    pub fn call_mcp_tool_value(
        &mut self,
        server: &str,
        tool_name: &str,
        args_json: Option<&str>,
    ) -> Result<Value> {
        let mut params = json!({ "server": server, "tool": tool_name });
        if let Some(args_json) = args_json {
            params["argsJson"] = Value::String(args_json.to_string());
        }
        self.mcp_call("callMcpTool", params)
    }

    pub fn list_mcp_servers(&mut self) -> Result<Vec<crate::mcp_types::ManagedMcpServer>> {
        let value = self.mcp_call("listMcpServers", Value::Null)?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn inspect_mcp_server(
        &mut self,
        name: &str,
    ) -> Result<crate::mcp_types::McpServerInspection> {
        let value = self.mcp_call("inspectMcpServer", json!({ "name": name }))?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn list_mcp_tools(
        &mut self,
        name: &str,
    ) -> Result<Vec<crate::mcp_types::McpDiscoveredTool>> {
        let value = self.mcp_call("listMcpTools", json!({ "name": name }))?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn list_mcp_resources(
        &mut self,
        name: &str,
    ) -> Result<Vec<crate::mcp_types::McpDiscoveredResource>> {
        let value = self.mcp_call("listMcpResources", json!({ "name": name }))?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn list_mcp_prompts(
        &mut self,
        name: &str,
    ) -> Result<Vec<crate::mcp_types::McpDiscoveredPrompt>> {
        let value = self.mcp_call("listMcpPrompts", json!({ "name": name }))?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn list_cached_mcp_prompts(
        &mut self,
        name: &str,
    ) -> Result<Vec<crate::mcp_types::McpDiscoveredPrompt>> {
        let value = self.mcp_call("listCachedMcpPrompts", json!({ "name": name }))?;
        Ok(serde_json::from_value(value)?)
    }

    pub fn attach_mcp_resource(&mut self, server: &str, uri: &str) -> Result<String> {
        let value = self.call_daemon(
            "session.attachMcpResource",
            Some(json!({ "server": server, "uri": uri })),
        )?;
        let label = value
            .get("label")
            .and_then(Value::as_str)
            .ok_or_else(|| anyhow!("session.attachMcpResource did not return label"))?
            .to_string();
        self.sync_snapshot_remote()?;
        Ok(label)
    }

    pub fn clear_pending_mcp_resources(&mut self) -> usize {
        let cleared = match self.call_daemon("session.clearPendingMcpResources", None) {
            Ok(value) => value.get("cleared").and_then(Value::as_u64).unwrap_or(0) as usize,
            Err(err) => {
                self.handle_daemon_error(err);
                return 0;
            }
        };
        if let Err(err) = self.sync_snapshot_remote() {
            self.handle_daemon_error(err);
        }
        cleared
    }

    pub fn apply_mcp_prompt(
        &mut self,
        server: &str,
        prompt: &str,
        args_json: Option<&str>,
        user_message: Option<&str>,
    ) -> Result<String> {
        let mut params = json!({ "server": server, "prompt": prompt });
        if let Some(args_json) = args_json {
            params["argsJson"] = Value::String(args_json.to_string());
        }
        if let Some(user_message) = user_message {
            params["userMessage"] = Value::String(user_message.to_string());
        }
        let value = self.call_daemon("session.applyMcpPrompt", Some(params))?;
        self.mark_turn_started();
        let notice = value
            .get("notice")
            .and_then(Value::as_str)
            .ok_or_else(|| anyhow!("session.applyMcpPrompt did not return notice"))?
            .to_string();
        Ok(notice)
    }

    pub fn add_mcp_server(
        &mut self,
        scope: crate::mcp::McpScope,
        name: &str,
        config: crate::mcp::McpServerConfig,
    ) -> Result<PathBuf> {
        let scope = match scope {
            crate::mcp::McpScope::User => "user",
            crate::mcp::McpScope::Workspace => "workspace",
        };
        let value = self.mcp_call(
            "addMcpServer",
            json!({ "scope": scope, "name": name, "config": config }),
        )?;
        let path = value
            .get("path")
            .and_then(Value::as_str)
            .map(PathBuf::from)
            .ok_or_else(|| anyhow!("addMcpServer did not return a path"))?;
        Ok(path)
    }

    pub fn initialize_mcp_config(&mut self, force: bool, config: Value) -> Result<PathBuf> {
        let value = self.mcp_call(
            "initializeMcpConfig",
            json!({ "scope": "user", "force": force, "config": config }),
        )?;
        value
            .get("path")
            .and_then(Value::as_str)
            .map(PathBuf::from)
            .ok_or_else(|| anyhow!("initializeMcpConfig did not return a path"))
    }

    pub fn set_mcp_server_enabled(&mut self, name: &str, enabled: bool) -> Result<PathBuf> {
        let value = self.mcp_call(
            "setMcpServerEnabled",
            json!({ "name": name, "enabled": enabled }),
        )?;
        value
            .get("path")
            .and_then(Value::as_str)
            .map(PathBuf::from)
            .ok_or_else(|| anyhow!("setMcpServerEnabled did not return a path"))
    }

    pub fn read_mcp_config(&mut self) -> Result<crate::mcp::LoadedMcpConfig> {
        let value = self.mcp_call("readMcpConfig", Value::Null)?;
        Ok(crate::mcp::LoadedMcpConfig {
            user_path: crate::mcp::user_mcp_config_path(),
            workspace_path: crate::mcp::workspace_mcp_config_path(&self.session_workspace_root),
            config: crate::mcp::parse_shared_config(value["merged"].clone())?,
        })
    }

    pub fn execute_mcp_tool(
        &mut self,
        server: &str,
        tool_name: &str,
        args_json: Option<&str>,
    ) -> Result<()> {
        let mut inner = json!({ "server": server, "tool": tool_name });
        if let Some(args_json) = args_json {
            inner["argsJson"] = Value::String(args_json.to_string());
        }
        let value = self.mcp_call("startManualMcpTool", inner)?;
        self.handle_manual_tool_command_bridge_response(&value)?;
        Ok(())
    }

    pub fn mcp_status_snapshot(&mut self) -> Result<McpStatusSnapshot> {
        let value = match self.mcp_call("mcpStatusSnapshot", Value::Null) {
            Ok(value) => value,
            Err(err) => {
                logging::log_event(&format!(
                    "[daemon-runtime] read mcpStatusSnapshot failed: {}",
                    err
                ));
                return Err(err);
            }
        };
        serde_json::from_value(value).map_err(Into::into)
    }
}
