use super::*;
use crate::ports::{McpStatusSnapshot, McpStatusState};

const MCP_CONNECTING_POLL_INTERVAL: Duration = Duration::from_secs(2);
const MCP_POST_TRIGGER_POLL_WINDOW: Duration = Duration::from_secs(12);

#[derive(Debug, Default)]
pub(super) struct McpStatusSyncState {
    last_revision: u64,
    last_state: McpStatusState,
    configured_servers: usize,
    last_sync_at: Option<Instant>,
    poll_until: Option<Instant>,
    sync_pending: bool,
}

impl McpStatusSyncState {
    pub(super) fn from_initial_snapshot(snapshot: &McpStatusSnapshot, now: Instant) -> Self {
        Self {
            last_revision: snapshot.revision,
            last_state: snapshot.state,
            configured_servers: snapshot.configured_servers,
            last_sync_at: Some(now),
            poll_until: None,
            sync_pending: false,
        }
    }

    /// Requests an immediate MCP status check plus a bounded follow-up window so
    /// asynchronous daemon refreshes (such as workspace trust approval or extension reload)
    /// are observed even when the first immediate poll still returns the pre-refresh snapshot.
    pub(super) fn request_sync(&mut self, now: Instant) {
        self.sync_pending = true;
        let deadline = now + MCP_POST_TRIGGER_POLL_WINDOW;
        self.poll_until = Some(
            self.poll_until
                .map_or(deadline, |existing| existing.max(deadline)),
        );
    }

    pub(super) fn is_connecting(&self) -> bool {
        matches!(self.last_state, McpStatusState::Loading)
            || (matches!(self.last_state, McpStatusState::Idle) && self.configured_servers > 0)
    }

    pub(super) fn should_poll(&self, now: Instant) -> bool {
        if self.sync_pending {
            return true;
        }
        let in_trigger_window = self.poll_until.is_some_and(|until| now < until);
        if !self.is_connecting() && !in_trigger_window {
            return false;
        }
        self.last_sync_at
            .is_none_or(|last| now.duration_since(last) >= MCP_CONNECTING_POLL_INTERVAL)
    }

    pub(super) fn record_snapshot(&mut self, snapshot: &McpStatusSnapshot, now: Instant) -> bool {
        self.last_state = snapshot.state;
        self.configured_servers = snapshot.configured_servers;
        self.last_sync_at = Some(now);
        self.sync_pending = false;

        let revision_changed = snapshot.revision != self.last_revision;
        if revision_changed {
            self.last_revision = snapshot.revision;
        }
        if (revision_changed && !self.is_connecting())
            || self.poll_until.is_some_and(|until| now >= until)
        {
            self.poll_until = None;
        }
        revision_changed
    }

    /// Records a failed `mcpStatusSnapshot` RPC without overwriting previously observed
    /// state, keeping a bounded retry window when connecting or when a prior revision existed.
    pub(super) fn record_poll_error(&mut self, now: Instant) {
        self.sync_pending = false;
        self.last_sync_at = Some(now);
        if self.last_revision > 0 || self.is_connecting() {
            let deadline = now + MCP_POST_TRIGGER_POLL_WINDOW;
            self.poll_until = self.poll_until.or(Some(deadline));
        }
        if self.poll_until.is_some_and(|until| now >= until) {
            self.poll_until = None;
        }
    }
}

impl TuiShell {
    pub(super) fn push_mcp_usage(&mut self) {
        self.messages.push(ThreadMessage {
            role: MessageRole::Agent,
            content: crate::locale::product_text("tui.mcp.usage").into_owned(),
            sender: None,
            tool_block: None,
        });
    }

    pub(super) fn push_mcp_overview(&mut self) {
        match self.runtime.list_mcp_servers() {
            Ok(servers) if servers.is_empty() => {
                self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!("tui.mcp.no_servers").into_owned(),
                    sender: None,
                    tool_block: None,
                });
            }
            Ok(servers) => {
                let summary = servers
                    .into_iter()
                    .map(|server| {
                        format!(
                            "- {} ({})  state={}  capabilities={}",
                            server.name,
                            server.display_name,
                            server.state.label(),
                            server.capability_summary(),
                        )
                    })
                    .collect::<Vec<_>>()
                    .join("\n");
                self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!("tui.mcp.overview", summary = summary).into_owned(),
                    sender: None,
                    tool_block: None,
                });
            }
            Err(err) => {
                self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!("tui.mcp.overview_read_failed", err = err).into_owned(),
                    sender: None,
                    tool_block: None,
                });
            }
        }
    }

    pub(super) fn resolve_default_mcp_server(&mut self, purpose: &str) -> Option<String> {
        match self.runtime.list_mcp_servers() {
            Ok(servers) if servers.is_empty() => {
                self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!("tui.mcp.no_servers").into_owned(),
                    sender: None,
                    tool_block: None,
                });
                None
            }
            Ok(servers) if servers.len() == 1 => Some(servers[0].name.clone()),
            Ok(servers) => {
                let names = servers
                    .into_iter()
                    .map(|server| server.name)
                    .collect::<Vec<_>>()
                    .join(", ");
                self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!(
                        "tui.mcp.server_required",
                        purpose = purpose,
                        servers = names
                    )
                    .into_owned(),
                    sender: None,
                    tool_block: None,
                });
                None
            }
            Err(err) => {
                self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!("tui.mcp.servers_read_failed", err = err).into_owned(),
                    sender: None,
                    tool_block: None,
                });
                None
            }
        }
    }

    pub(super) fn server_exists(&mut self, name: &str) -> bool {
        self.runtime
            .list_mcp_servers()
            .map(|servers| servers.into_iter().any(|server| server.name == name))
            .unwrap_or(false)
    }

    pub(super) fn sync_mcp_status(&mut self) -> bool {
        self.sync_mcp_status_at(Instant::now())
    }

    pub(super) fn maybe_poll_mcp_status(&mut self, now: Instant) -> bool {
        if !self.mcp_status_sync.should_poll(now) {
            return false;
        }
        self.sync_mcp_status_at(now)
    }

    fn sync_mcp_status_at(&mut self, now: Instant) -> bool {
        let snapshot = match self.runtime.mcp_status_snapshot() {
            Ok(snapshot) => snapshot,
            Err(_) => {
                self.mcp_status_sync.record_poll_error(now);
                return false;
            }
        };
        let prev_revision = self.mcp_status_sync.last_revision;
        if !self.mcp_status_sync.record_snapshot(&snapshot, now) {
            return false;
        }
        logging::log_event(&format!(
            "[mcp] snapshot revision={} prev_revision={} state={:?} configured={} loaded={} cached_tools={} last_error={}",
            snapshot.revision,
            prev_revision,
            snapshot.state,
            snapshot.configured_servers,
            snapshot.loaded_servers,
            snapshot.cached_tools,
            snapshot.last_error.as_deref().unwrap_or("<none>"),
        ));
        self.refresh_prompt_slash_commands(&snapshot);
        true
    }

    pub(super) fn refresh_prompt_slash_commands(&mut self, snapshot: &McpStatusSnapshot) {
        if !matches!(snapshot.state, McpStatusState::Ready) {
            if !self.slash.prompt_commands.is_empty() {
                self.slash.prompt_commands.clear();
                if self.current_slash_query().is_some() {
                    self.refresh_suggestions();
                }
            }
            return;
        }

        let commands = match self.build_prompt_slash_commands() {
            Ok(commands) => commands,
            Err(err) => {
                logging::log_event(&format!("[mcp] refresh prompt slash cache failed: {}", err));
                return;
            }
        };
        let changed = self.slash.prompt_commands != commands;
        self.slash.prompt_commands = commands;
        if changed && self.current_slash_query().is_some() {
            self.refresh_suggestions();
        }
    }

    fn build_prompt_slash_commands(&mut self) -> Result<Vec<slash::PromptSlashCommand>> {
        let prompt_servers = self.runtime.list_mcp_servers()?;
        let mut commands = Vec::new();
        for ManagedMcpServer {
            name,
            enabled,
            capabilities,
            ..
        } in prompt_servers
        {
            if !(enabled && capabilities.prompts) {
                continue;
            }

            let prompts = self.runtime.list_cached_mcp_prompts(&name)?;
            commands.extend(prompts.into_iter().map(|prompt| slash::PromptSlashCommand {
                alias: slash::prompt_slash_alias(&name, &prompt.name),
                server: name.clone(),
                prompt,
            }));
        }

        commands.sort_by(|left, right| left.alias.cmp(&right.alias));
        logging::log_event(&format!(
            "[mcp] refreshed prompt slash cache commands={}",
            commands.len()
        ));
        Ok(commands)
    }

    pub(super) fn apply_mcp_prompt_command(
        &mut self,
        server: &str,
        prompt: &str,
        args_json: Option<&str>,
        user_message: Option<&str>,
    ) -> bool {
        match self
            .runtime
            .apply_mcp_prompt(server, prompt, args_json, user_message)
        {
            Ok(_) => {
                self.apply_runtime_events();
                true
            }
            Err(err) => {
                self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!("tui.mcp.prompt_apply_failed", err = err).into_owned(),
                    sender: None,
                    tool_block: None,
                });
                false
            }
        }
    }

    pub(super) fn resolve_mcp_prompt_definition(
        &mut self,
        server: &str,
        prompt_name: &str,
    ) -> Result<McpDiscoveredPrompt> {
        if let Some(prompt) = self
            .slash
            .prompt_commands
            .iter()
            .find(|candidate| candidate.server == server && candidate.prompt.name == prompt_name)
            .map(|candidate| candidate.prompt.clone())
        {
            return Ok(prompt);
        }

        if let Ok(prompts) = self.runtime.list_mcp_prompts(server)
            && let Some(prompt) = prompts
                .into_iter()
                .find(|prompt| prompt.name == prompt_name)
        {
            return Ok(prompt);
        }

        if let Ok(prompts) = self.runtime.list_cached_mcp_prompts(server)
            && let Some(prompt) = prompts
                .into_iter()
                .find(|prompt| prompt.name == prompt_name)
        {
            return Ok(prompt);
        }

        Err(anyhow!(
            t!(
                "tui.mcp.prompt_not_found",
                server = server,
                prompt = prompt_name
            )
            .into_owned()
        ))
    }
}

pub(super) fn non_empty_opt(input: &str) -> Option<&str> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed)
    }
}

pub(super) enum PromptTail<'a> {
    Empty,
    ArgsJson(&'a str),
    UserMessage(&'a str),
}

pub(super) fn classify_prompt_tail<'a>(
    prompt: &McpDiscoveredPrompt,
    input: &'a str,
) -> PromptTail<'a> {
    let Some(tail) = non_empty_opt(input) else {
        return PromptTail::Empty;
    };

    if !prompt.arguments.is_empty() && looks_like_prompt_args_json(tail) {
        PromptTail::ArgsJson(tail)
    } else {
        PromptTail::UserMessage(tail)
    }
}

fn looks_like_prompt_args_json(input: &str) -> bool {
    serde_json::from_str::<serde_json::Value>(input)
        .map(|value| value.is_object())
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn snapshot(
        revision: u64,
        state: McpStatusState,
        configured_servers: usize,
    ) -> McpStatusSnapshot {
        McpStatusSnapshot {
            revision,
            state,
            configured_servers,
            loaded_servers: usize::from(matches!(state, McpStatusState::Ready)),
            cached_tools: 0,
            last_error: None,
        }
    }

    #[test]
    fn mcp_status_sync_skips_polling_when_idle_ready_or_errored() {
        let start = Instant::now();
        let mut ready = McpStatusSyncState::from_initial_snapshot(
            &snapshot(1, McpStatusState::Ready, 2),
            start,
        );
        assert!(!ready.should_poll(start));
        assert!(!ready.should_poll(start + Duration::from_secs(60)));

        ready.request_sync(start);
        assert!(ready.should_poll(start));
        assert!(!ready.record_snapshot(&snapshot(1, McpStatusState::Ready, 2), start));
        // After the bounded post-trigger window expires, polling stops completely.
        assert!(!ready.should_poll(start + MCP_POST_TRIGGER_POLL_WINDOW));

        let idle_empty =
            McpStatusSyncState::from_initial_snapshot(&snapshot(0, McpStatusState::Idle, 0), start);
        assert!(!idle_empty.should_poll(start + Duration::from_secs(60)));

        let errored = McpStatusSyncState::from_initial_snapshot(
            &snapshot(2, McpStatusState::Error, 1),
            start,
        );
        assert!(!errored.should_poll(start + Duration::from_secs(60)));
    }

    #[test]
    fn mcp_status_sync_polls_through_async_trigger_window_and_distinguishes_errors_from_empty_restart()
     {
        let start = Instant::now();
        let mut state =
            McpStatusSyncState::from_initial_snapshot(&snapshot(0, McpStatusState::Idle, 0), start);

        // Trust approval arms an immediate poll plus a bounded follow-up window.
        state.request_sync(start);
        assert!(state.should_poll(start));
        // Immediate poll races async daemon refresh and returns pre-trust Idle(0).
        assert!(!state.record_snapshot(&snapshot(0, McpStatusState::Idle, 0), start));
        assert!(!state.should_poll(start + Duration::from_millis(500)));
        assert!(state.should_poll(start + MCP_CONNECTING_POLL_INTERVAL));

        // Follow-up poll observes Loading; transient RPC error must not disarm connecting state.
        let t1 = start + MCP_CONNECTING_POLL_INTERVAL;
        assert!(state.record_snapshot(&snapshot(1, McpStatusState::Loading, 1), t1));
        assert!(state.is_connecting());

        let t2 = t1 + MCP_CONNECTING_POLL_INTERVAL;
        state.record_poll_error(t2);
        assert!(
            state.is_connecting(),
            "transient RPC error must not wipe connecting state"
        );
        assert!(state.should_poll(t2 + MCP_CONNECTING_POLL_INTERVAL));

        // Settling on a new Ready revision disarms both connecting and trigger-window polls.
        let t3 = t2 + MCP_CONNECTING_POLL_INTERVAL;
        assert!(state.record_snapshot(&snapshot(2, McpStatusState::Ready, 1), t3));
        assert!(!state.is_connecting());
        assert!(!state.should_poll(t3 + MCP_CONNECTING_POLL_INTERVAL));

        // A genuine daemon restart with 0 configured MCP servers returns revision=0 Idle(0)
        // and must be recorded as a revision change rather than misclassified as an RPC error.
        let t4 = t3 + MCP_CONNECTING_POLL_INTERVAL;
        assert!(state.record_snapshot(&McpStatusSnapshot::default(), t4));
        assert!(!state.is_connecting());
        assert!(!state.should_poll(t4 + MCP_CONNECTING_POLL_INTERVAL));
    }

    #[test]
    fn mcp_status_sync_polls_conservatively_only_while_connecting() {
        let start = Instant::now();
        let mut state = McpStatusSyncState::from_initial_snapshot(
            &snapshot(1, McpStatusState::Loading, 1),
            start,
        );
        assert!(state.is_connecting());
        assert!(!state.should_poll(start + Duration::from_millis(500)));
        assert!(state.should_poll(start + MCP_CONNECTING_POLL_INTERVAL));

        let settled = start + MCP_CONNECTING_POLL_INTERVAL;
        assert!(state.record_snapshot(&snapshot(2, McpStatusState::Ready, 1), settled));
        assert!(!state.is_connecting());
        assert!(!state.should_poll(settled + Duration::from_secs(60)));
    }
}
