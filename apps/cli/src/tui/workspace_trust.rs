use super::*;

use crate::host_protocol::WorkspaceCapabilityTrustDecision;

impl TuiShell {
    /// Enable interactive workspace trust prompts and start deferred sessionStart
    /// without blocking the outer TUI event loop.
    pub fn run_deferred_session_start(&mut self) -> Result<()> {
        self.runtime.set_interactive_workspace_trust(true);
        let source = if self.runtime.session().llm_history().is_empty() {
            "startup"
        } else {
            "resume"
        };
        self.runtime
            .start_session_start(source)
            .context(t!("tui.workspace_trust.session_start_failed").into_owned())?;
        self.sync_workspace_capability_trust_prompt();
        Ok(())
    }

    /// Promotes the next queued workspace capability trust request into the
    /// active bottom form so the outer event loop renders and drives it safely.
    pub(super) fn sync_workspace_capability_trust_prompt(&mut self) {
        if matches!(
            self.forms.active.as_ref().map(|form| &form.kind),
            Some(BottomFormKind::WorkspaceCapabilityTrust { .. })
        ) {
            return;
        }
        let Some(pending) = self.runtime.take_pending_workspace_trust_request() else {
            return;
        };
        if self.forms.suspended.is_none() {
            self.forms.suspended = self.forms.active.take();
        }
        self.forms.active = Some(workspace_trust_form::new_form(
            pending.request_id,
            &pending.request,
        ));
    }

    pub(super) fn complete_workspace_trust_form(
        &mut self,
        decision: WorkspaceCapabilityTrustDecision,
    ) {
        let Some(form) = self.forms.active.take() else {
            return;
        };
        let BottomFormKind::WorkspaceCapabilityTrust { request_id, .. } = form.kind else {
            self.forms.active = Some(form);
            return;
        };
        self.forms.active = self.forms.suspended.take();
        self.runtime
            .reply_workspace_capability_trust(&request_id, decision);
        self.sync_workspace_capability_trust_prompt();
    }

    pub(super) fn deny_pending_workspace_trust_on_shutdown(&mut self) {
        if matches!(
            self.forms.active.as_ref().map(|form| &form.kind),
            Some(BottomFormKind::WorkspaceCapabilityTrust { .. })
        ) && let Some(form) = self.forms.active.take()
            && let BottomFormKind::WorkspaceCapabilityTrust { request_id, .. } = form.kind
        {
            self.forms.active = self.forms.suspended.take();
            self.runtime.reply_workspace_capability_trust(
                &request_id,
                WorkspaceCapabilityTrustDecision::Deny,
            );
        }
        self.runtime.deny_all_pending_workspace_trust_requests();
    }
}
