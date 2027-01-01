use serde::de::DeserializeOwned;
use serde_json::{Map, Value, json};
use spirit::{
    ask_questions::{AskQuestionsRequest, AskQuestionsResult, AskQuestionsStatus},
    host_protocol::{
        CliExtensionAuthor, CliExtensionCliUiHookEntry, CliExtensionDesktopCssEntry,
        CliExtensionSettingEntry, ConnectFormFieldKind, ConnectFormFieldTarget, EFFORT_TOKENS,
        PatchField, ProviderAuthBeginRequest, ProviderAuthBeginResponse,
        ProviderAuthCancelResponse, ProviderAuthPollRequest, ProviderAuthPollResponse,
        ProviderAuthorizationStep, ProviderConnectRequest, ProviderConnectResponse,
        ProviderListCatalogResponse, ProviderListInstancesResponse, ProviderManualModelsAddRequest,
        ProviderManualModelsAddResponse, ProviderModelsListResponse, ProviderModelsRefreshResponse,
        ProviderModelsUpdatePreferencesRequest, ProviderModelsUpdatePreferencesResponse,
        SessionAbortOutcome, SessionAbortRequest, SessionAbortResponse,
        SessionTurnFinishedNotification, SessionTurnStopReason, SetActiveModelOption,
        WorkspaceCapabilityTrustDecision, WorkspaceCapabilityTrustRequest,
        is_connect_form_field_visible, normalize_effort_token,
    },
    ports::{
        ArchivedLlmMessage, AssistantAuxArchiveEntry, ChatArchive, LlmContentPart,
        McpStatusSnapshot, McpStatusState, SubagentSessionStatus, SubagentSessionSummary,
        ThreadSessionListItem,
    },
    rewind::{
        ConversationMessageRole, ConversationMessageSnapshot, HostFileChangeKind,
        HostFileRewindWarning, HostTodoRecord, ToolBlockSnapshotPhase, TurnErrorDetailSnapshot,
    },
    session::PendingMcpResource,
    thread_timeline::build_persisted_timeline,
    view::{AssistantAuxKind, PendingAssistantAux},
};

const FIXTURES_JSON: &str =
    include_str!("../../../packages/api/src/protocol-contract-fixtures.json");

fn load_fixtures() -> Value {
    serde_json::from_str(FIXTURES_JSON).expect("parse protocol-contract-fixtures.json")
}

fn parse_section<T: DeserializeOwned>(root: &Value, section: &str, key: &str) -> T {
    let value = root
        .get(section)
        .and_then(|obj| obj.get(key))
        .unwrap_or_else(|| panic!("missing fixture {section}.{key}"))
        .clone();
    serde_json::from_value(value)
        .unwrap_or_else(|err| panic!("failed to deserialize {section}.{key}: {err}"))
}

#[test]
fn domain_error_and_turn_error_detail_contract() {
    let root = load_fixtures();
    let rpc_error = &root["domainError"]["rpcError"];
    assert_eq!(rpc_error["code"].as_i64(), Some(-32000));
    assert_eq!(
        rpc_error["data"]["domainError"]["code"].as_str(),
        Some("session_not_found")
    );
    assert_eq!(
        rpc_error["data"]["domainError"]["params"]["sessionId"].as_str(),
        Some("session-contract-01")
    );
    assert_eq!(
        root["domainError"]["payload"],
        rpc_error["data"]["domainError"]
    );

    let detail: TurnErrorDetailSnapshot = parse_section(&root, "domainError", "turnErrorDetail");
    assert_eq!(detail.code.as_deref(), Some("rate_limit_exceeded"));
    assert_eq!(detail.status, Some(429));
    assert_eq!(detail.param.as_deref(), Some("max_output_tokens"));
    assert_eq!(detail.request_id.as_deref(), Some("req-contract-429"));
    assert_eq!(detail.provider_id.as_deref(), Some("local-gateway"));
}

#[test]
fn session_timeline_rewind_and_archive_contract() {
    let root = load_fixtures();

    let approval_levels: Vec<String> = parse_section(&root, "session", "approvalLevels");
    assert_eq!(approval_levels, vec!["default", "bypass-approval"]);
    for level in &approval_levels {
        let archive: ChatArchive = serde_json::from_value(json!({
            "messages": [],
            "assistantAux": [],
            "llmHistory": [],
            "approvalLevel": level,
        }))
        .unwrap_or_else(|err| {
            panic!("failed to deserialize ChatArchive with approvalLevel={level}: {err}")
        });
        let round_trip = serde_json::to_value(&archive).expect("serialize ChatArchive");
        assert_eq!(round_trip["approvalLevel"].as_str(), Some(level.as_str()));
    }

    let list_item: ThreadSessionListItem = parse_section(&root, "session", "storedSessionListItem");
    assert_eq!(list_item.session_id, "session-contract-01");
    assert_eq!(list_item.display_name, "Protocol Contract Fixture");
    assert_eq!(list_item.workspace_root, "/workspace/sample-project");
    assert_eq!(list_item.modified_at_unix_ms, 1_760_000_005_000);

    let messages: Vec<ConversationMessageSnapshot> =
        parse_section(&root, "session", "conversationMessages");
    assert_eq!(messages.len(), 7);
    assert_eq!(messages[0].role, ConversationMessageRole::User);
    assert_eq!(messages[1].role, ConversationMessageRole::Assistant);
    let shell_tool = messages[1].tool.as_ref().expect("shell tool block present");
    assert_eq!(shell_tool.tool_call_id.as_deref(), Some("call-shell-1"));
    assert_eq!(
        shell_tool.parent_tool_call_id.as_deref(),
        Some("call-exec-0")
    );
    assert_eq!(
        shell_tool
            .tool_card_headlines
            .as_ref()
            .and_then(|map| map.get("en-US"))
            .map(|copy| copy.default.as_str()),
        Some("Workspace Shell")
    );
    assert_eq!(shell_tool.phase, ToolBlockSnapshotPhase::Succeeded);
    assert_eq!(
        shell_tool
            .metadata
            .get("headlineDetail")
            .and_then(Value::as_str),
        Some("pnpm --filter @spiritagent/api run test")
    );
    assert_eq!(shell_tool.image_paths.len(), 1);
    assert_eq!(shell_tool.video_paths.len(), 1);

    let aux = messages[2].aux.as_ref().expect("assistant aux present");
    assert_eq!(aux.turn_error, Some(true));
    assert_eq!(
        aux.turn_error_detail
            .as_ref()
            .and_then(|detail| detail.status),
        Some(429)
    );

    let phases: Vec<ToolBlockSnapshotPhase> = messages
        .iter()
        .filter_map(|msg| msg.tool.as_ref().map(|tool| tool.phase))
        .collect();
    assert_eq!(
        phases,
        vec![
            ToolBlockSnapshotPhase::Succeeded,
            ToolBlockSnapshotPhase::Preview,
            ToolBlockSnapshotPhase::PendingApproval,
            ToolBlockSnapshotPhase::Running,
            ToolBlockSnapshotPhase::Failed,
        ]
    );

    let timeline = build_persisted_timeline(&messages);
    assert_eq!(timeline.len(), 1);
    assert!(timeline[0].user_row.is_some());

    let todos: Vec<HostTodoRecord> = parse_section(&root, "session", "hostTodoRecords");
    assert_eq!(todos.len(), 3);
    assert_eq!(todos[0].status, "pending");
    assert_eq!(todos[1].status, "in_progress");
    assert_eq!(todos[2].status, "completed");
    assert_eq!(todos[2].completed_at_unix_ms, Some(1_760_000_004_000));

    let warnings: Vec<HostFileRewindWarning> =
        parse_section(&root, "session", "fileRewindWarnings");
    assert_eq!(warnings.len(), 3);
    assert_eq!(warnings[0].action, HostFileChangeKind::CreateFile);
    assert_eq!(warnings[1].action, HostFileChangeKind::EditFile);
    assert_eq!(warnings[2].action, HostFileChangeKind::DeleteFile);
    assert_eq!(warnings[2].change_id, None);

    let subagents: Vec<SubagentSessionSummary> =
        parse_section(&root, "session", "subagentSessionSummaries");
    assert_eq!(subagents.len(), 4);
    assert_eq!(subagents[0].status, SubagentSessionStatus::Running);
    assert_eq!(subagents[1].status, SubagentSessionStatus::Completed);
    assert_eq!(subagents[2].status, SubagentSessionStatus::Failed);
    assert_eq!(subagents[3].status, SubagentSessionStatus::Blocked);

    let llm_history: Vec<ArchivedLlmMessage> =
        parse_section(&root, "session", "archivedLlmMessages");
    assert_eq!(llm_history.len(), 3);
    assert!(matches!(
        &llm_history[0].content[1],
        LlmContentPart::Image { path } if path == "/workspace/sample-project/diagram.png"
    ));
    assert_eq!(
        llm_history[1]
            .tool_calls
            .as_ref()
            .map(|calls| calls[0].id.as_str()),
        Some("call-read-1")
    );
    assert_eq!(llm_history[2].tool_call_id.as_deref(), Some("call-read-1"));

    let aux_entries: Vec<AssistantAuxArchiveEntry> =
        parse_section(&root, "session", "assistantAuxArchiveEntries");
    assert_eq!(aux_entries.len(), 1);
    assert_eq!(aux_entries[0].message_index, 1);

    let pending_aux: Vec<PendingAssistantAux> =
        parse_section(&root, "session", "pendingAssistantAux");
    assert_eq!(pending_aux.len(), 2);
    assert_eq!(pending_aux[0].kind, AssistantAuxKind::Thinking);
    assert_eq!(pending_aux[1].kind, AssistantAuxKind::Compacting);

    let pending_resource: PendingMcpResource =
        parse_section(&root, "session", "pendingMcpResource");
    assert_eq!(pending_resource.server, "docs-server");
    assert_eq!(pending_resource.mime_type.as_deref(), Some("text/markdown"));

    let mcp_statuses: Vec<McpStatusSnapshot> =
        parse_section(&root, "session", "mcpStatusSnapshots");
    assert_eq!(
        mcp_statuses.iter().map(|s| s.state).collect::<Vec<_>>(),
        vec![
            McpStatusState::Idle,
            McpStatusState::Loading,
            McpStatusState::Ready,
            McpStatusState::Error,
        ]
    );
    assert_eq!(
        mcp_statuses[3].last_error.as_deref(),
        Some("Server handshake timed out")
    );

    let abort_requests: Vec<SessionAbortRequest> =
        parse_section(&root, "session", "sessionAbortRequests");
    assert_eq!(abort_requests.len(), 2);
    assert_eq!(abort_requests[0].session_id, "session-contract-01");
    assert_eq!(abort_requests[0].client_turn_id, None);
    assert_eq!(
        abort_requests[1].client_turn_id.as_deref(),
        Some("turn-contract-02")
    );

    let abort_responses: Vec<SessionAbortResponse> =
        parse_section(&root, "session", "sessionAbortResponses");
    assert_eq!(
        abort_responses
            .iter()
            .map(|r| (r.ok, r.outcome, r.client_turn_id.as_deref()))
            .collect::<Vec<_>>(),
        vec![
            (
                true,
                SessionAbortOutcome::AbortedActive,
                Some("turn-contract-01")
            ),
            (
                true,
                SessionAbortOutcome::CancelledQueued,
                Some("turn-contract-02")
            ),
            (true, SessionAbortOutcome::NoOp, None),
        ]
    );

    let turn_finished: Vec<SessionTurnFinishedNotification> =
        parse_section(&root, "session", "sessionTurnFinishedNotifications");
    assert_eq!(turn_finished.len(), 3);
    assert_eq!(
        turn_finished[0].stop_reason,
        SessionTurnStopReason::Completed
    );
    assert_eq!(
        turn_finished[0].client_turn_id.as_deref(),
        Some("turn-contract-01")
    );
    assert_eq!(turn_finished[0].queued, None);
    assert_eq!(
        turn_finished[1].stop_reason,
        SessionTurnStopReason::Cancelled
    );
    assert_eq!(
        turn_finished[1].client_turn_id.as_deref(),
        Some("turn-contract-02")
    );
    assert_eq!(turn_finished[1].queued, Some(true));
    assert_eq!(turn_finished[2].stop_reason, SessionTurnStopReason::Failed);
}

#[test]
fn provider_catalog_instances_models_and_auth_contract() {
    let root = load_fixtures();

    let effort_tokens: Vec<String> = parse_section(&root, "provider", "effortTokens");
    let expected_efforts: Vec<String> = EFFORT_TOKENS.iter().map(|s| (*s).to_string()).collect();
    assert_eq!(effort_tokens, expected_efforts);
    for token in &effort_tokens {
        assert_eq!(normalize_effort_token(token), Some(token.as_str()));
    }

    let catalog: ProviderListCatalogResponse =
        parse_section(&root, "provider", "listCatalogResponse");
    assert_eq!(catalog.items.len(), 1);
    let contribution = &catalog.items[0];
    assert_eq!(contribution.provider_id, "local-gateway");
    assert_eq!(contribution.catalog_ttl_ms, Some(300_000));
    assert_eq!(contribution.connect_form.fields.len(), 5);
    assert_eq!(
        contribution.connect_form.fields[0].kind,
        ConnectFormFieldKind::Url
    );
    assert_eq!(
        contribution.connect_form.fields[2].target,
        ConnectFormFieldTarget::Credential
    );

    let mut form_values = Map::new();
    form_values.insert("authMode".to_string(), json!("token"));
    assert!(is_connect_form_field_visible(
        &contribution.connect_form.fields[2],
        &form_values
    ));
    assert!(is_connect_form_field_visible(
        &contribution.connect_form.fields[3],
        &form_values
    ));
    form_values.insert("authMode".to_string(), json!("oauth"));
    assert!(!is_connect_form_field_visible(
        &contribution.connect_form.fields[2],
        &form_values
    ));
    assert!(is_connect_form_field_visible(
        &contribution.connect_form.fields[3],
        &form_values
    ));

    let instances: ProviderListInstancesResponse =
        parse_section(&root, "provider", "listInstancesResponse");
    assert_eq!(instances.instances.len(), 2);
    let primary = &instances.instances[0];
    assert_eq!(primary.status, "ready");
    assert!(primary.credentials_configured);
    assert_eq!(primary.models.len(), 2);
    assert!(primary.models[0].in_catalog);
    assert!(!primary.models[0].is_manual);
    assert_eq!(
        primary.models[0]
            .preferences
            .as_ref()
            .and_then(|prefs| prefs.effort.as_deref()),
        Some("high")
    );
    assert_eq!(
        primary.catalog.as_ref().map(|catalog| (
            catalog.state.as_str(),
            catalog.refreshing,
            catalog.stale
        )),
        Some(("ready", false, Some(false)))
    );
    let first_profile = primary.models[0]
        .profile
        .as_ref()
        .expect("resolved profile present");
    assert_eq!(first_profile.context_length, Some(200_000));
    assert_eq!(first_profile.apply_patch, Some(true));
    assert!(
        first_profile
            .thinking
            .as_ref()
            .is_some_and(|thinking| thinking.switchable && !thinking.always)
    );
    assert!(!primary.models[1].in_catalog);
    assert!(primary.models[1].is_manual);
    let second_profile = primary.models[1]
        .profile
        .as_ref()
        .expect("second profile present");
    assert!(
        second_profile
            .thinking
            .as_ref()
            .is_some_and(|thinking| thinking.always && !thinking.switchable)
    );
    assert_eq!(
        primary.models[1].knobs_error_field.as_deref(),
        Some("effort")
    );
    assert_eq!(instances.instances[1].status, "unavailable");
    assert!(!instances.instances[1].credentials_configured);
    assert_eq!(
        instances.instances[1].unavailable_reason.as_deref(),
        Some("instance-disabled")
    );
    assert_eq!(
        instances
            .active_model
            .as_ref()
            .map(|m| (m.provider_id.as_str(), m.name.as_str())),
        Some(("local-gateway", "studio-reasoner-v1"))
    );

    let connect_req: ProviderConnectRequest = parse_section(&root, "provider", "connectRequest");
    assert!(matches!(
        &connect_req.set_active_model,
        Some(SetActiveModelOption::Ref(model))
            if model.provider_id == "team-gateway" && model.name == "studio-reasoner-v1"
    ));
    let channels = connect_req
        .credential_channels
        .as_ref()
        .expect("credential channels present");
    assert_eq!(
        channels.get("apiKey").and_then(|slot| slot.env.as_deref()),
        Some("SPIRIT_GATEWAY_API_KEY")
    );
    assert_eq!(
        channels
            .get("backupKey")
            .and_then(|slot| slot.keyring.as_ref())
            .map(|kr| kr.service.as_str()),
        Some("spirit-test-service")
    );

    assert_eq!(
        connect_req
            .manual_models
            .as_ref()
            .map(|models| models.len()),
        Some(1)
    );
    assert_eq!(connect_req.prime_catalog, Some(true));

    let connect_res: ProviderConnectResponse = parse_section(&root, "provider", "connectResponse");
    assert_eq!(connect_res.instance.id, "team-gateway");
    assert_eq!(
        connect_res.instance.credential_slots,
        vec!["apiKey", "backupKey"]
    );
    assert_eq!(connect_res.instance.manual_models.len(), 1);
    assert_eq!(
        connect_res.instance.manual_models[0].name,
        "studio-manual-v1"
    );

    let models_list: ProviderModelsListResponse =
        parse_section(&root, "provider", "modelsListResponse");
    assert_eq!(models_list.instance_id, "team-gateway");
    assert_eq!(models_list.models.len(), 1);
    assert!(models_list.models[0].in_catalog);
    assert!(!models_list.models[0].is_manual);
    assert_eq!(
        models_list.catalog.as_ref().and_then(|c| c.stale),
        Some(false)
    );

    let models_refresh: ProviderModelsRefreshResponse =
        parse_section(&root, "provider", "modelsRefreshResponse");
    assert_eq!(models_refresh.models.len(), 1);
    assert!(models_refresh.models[0].in_catalog);
    assert_eq!(
        models_refresh.catalog.as_ref().map(|c| c.state.as_str()),
        Some("ready")
    );

    let manual_add_req: ProviderManualModelsAddRequest =
        parse_section(&root, "provider", "manualModelsAddRequest");
    assert_eq!(
        manual_add_req.set_active_model,
        Some(SetActiveModelOption::Bool(true))
    );
    assert_eq!(manual_add_req.models.len(), 1);
    assert_eq!(manual_add_req.models[0].name, "studio-manual-v2");

    let manual_add_res: ProviderManualModelsAddResponse =
        parse_section(&root, "provider", "manualModelsAddResponse");
    assert_eq!(manual_add_res.added, vec!["studio-manual-v2"]);
    assert_eq!(manual_add_res.instance.manual_models.len(), 1);

    let prefs_update_req: ProviderModelsUpdatePreferencesRequest =
        parse_section(&root, "provider", "modelsUpdatePreferencesRequest");
    assert_eq!(prefs_update_req.instance_id, "team-gateway");
    assert_eq!(prefs_update_req.model_name, "studio-fast-v1");
    assert_eq!(
        prefs_update_req.patch.effort,
        PatchField::Set("high".to_string())
    );
    assert_eq!(prefs_update_req.patch.service_tier, PatchField::Clear);
    assert_eq!(prefs_update_req.patch.thinking_enabled, PatchField::Omit);
    assert_eq!(prefs_update_req.patch.mode, PatchField::Omit);
    assert_eq!(prefs_update_req.patch.profile, PatchField::Omit);
    assert_eq!(
        serde_json::to_value(&prefs_update_req).expect("serialize modelsUpdatePreferencesRequest"),
        root["provider"]["modelsUpdatePreferencesRequest"]
    );

    let prefs_update_res: ProviderModelsUpdatePreferencesResponse =
        parse_section(&root, "provider", "modelsUpdatePreferencesResponse");
    assert_eq!(prefs_update_res.model_name, "studio-fast-v1");
    assert_eq!(
        prefs_update_res
            .preferences
            .as_ref()
            .and_then(|prefs| prefs.effort.as_deref()),
        Some("high")
    );
    assert_eq!(
        prefs_update_res
            .preferences
            .as_ref()
            .and_then(|prefs| prefs.service_tier.as_deref()),
        None
    );
    assert_eq!(
        prefs_update_res
            .instance
            .model_preferences
            .get("studio-fast-v1")
            .and_then(|prefs| prefs.effort.as_deref()),
        Some("high")
    );

    let auth_begin_req: ProviderAuthBeginRequest =
        parse_section(&root, "provider", "authBeginRequest");
    assert_eq!(auth_begin_req.loopback_available, Some(true));

    let auth_begin_res: ProviderAuthBeginResponse =
        parse_section(&root, "provider", "authBeginResponse");
    assert_eq!(auth_begin_res.status, "running");
    assert!(matches!(
        auth_begin_res.step,
        Some(ProviderAuthorizationStep::OpenUrl {
            requires_loopback: Some(true),
            ..
        })
    ));

    let auth_poll_req: ProviderAuthPollRequest =
        parse_section(&root, "provider", "authPollRequest");
    assert_eq!(auth_poll_req.advance, Some(true));
    assert_eq!(
        auth_poll_req.authorization_code.as_deref(),
        Some("temporary-code")
    );

    let auth_poll_res: ProviderAuthPollResponse =
        parse_section(&root, "provider", "authPollResponse");
    assert_eq!(auth_poll_res.status, "completed");
    assert!(matches!(
        &auth_poll_res.step,
        Some(ProviderAuthorizationStep::Completed { account_label, credential_slots, .. })
            if account_label.as_deref() == Some("team@example.invalid")
                && credential_slots == &vec!["oauthToken".to_string()]
    ));

    let auth_cancel_res: ProviderAuthCancelResponse =
        parse_section(&root, "provider", "authCancelResponse");
    assert!(auth_cancel_res.ok);

    let steps: Vec<ProviderAuthorizationStep> =
        parse_section(&root, "provider", "authorizationSteps");
    assert_eq!(steps.len(), 8);
    assert!(
        matches!(&steps[6], ProviderAuthorizationStep::InstallRequired { request_id, .. } if request_id == "request-1")
    );
    assert!(
        matches!(&steps[7], ProviderAuthorizationStep::Installing { name } if name == "Model CLI")
    );
    assert!(matches!(
        steps[4],
        ProviderAuthorizationStep::Waiting { .. }
    ));
    assert!(
        matches!(&steps[5], ProviderAuthorizationStep::AuthorizationCode { url, .. } if url == "https://auth.example.invalid/code")
    );
    assert!(matches!(
        steps[0],
        ProviderAuthorizationStep::OpenUrl { .. }
    ));
    assert!(matches!(
        &steps[1],
        ProviderAuthorizationStep::DeviceCode { user_code, expires_in_seconds: Some(600), .. }
            if user_code == "ABCD-1234"
    ));
    assert!(matches!(
        steps[2],
        ProviderAuthorizationStep::Completed { .. }
    ));
    assert!(matches!(
        &steps[3],
        ProviderAuthorizationStep::Failed { code, .. } if code.as_deref() == Some("auth_timeout")
    ));
}

#[test]
fn interaction_and_cli_public_contract() {
    let root = load_fixtures();

    let ask_req: AskQuestionsRequest = parse_section(&root, "interaction", "askQuestionsRequest");
    assert_eq!(ask_req.title.as_deref(), Some("Deployment Target"));
    assert_eq!(ask_req.questions.len(), 1);
    assert!(ask_req.questions[0].allow_multiple);
    assert_eq!(ask_req.questions[0].options.len(), 2);

    let ask_results: Vec<AskQuestionsResult> =
        parse_section(&root, "interaction", "askQuestionsResults");
    assert_eq!(ask_results.len(), 2);
    assert_eq!(ask_results[0].status, AskQuestionsStatus::Answered);
    assert_eq!(ask_results[0].answers[0].question_id, "env");
    assert_eq!(ask_results[1].status, AskQuestionsStatus::Skipped);
    assert!(ask_results[1].answers.is_empty());

    let trust_req: WorkspaceCapabilityTrustRequest =
        parse_section(&root, "interaction", "workspaceCapabilityTrustRequest");
    assert_eq!(trust_req.workspace_root, "/workspace/sample-project");
    assert!(trust_req.hash_changed);
    assert_eq!(trust_req.hooks.len(), 1);
    assert_eq!(trust_req.hooks[0].event, "preToolUse");

    let trust_decisions: Vec<String> =
        parse_section(&root, "interaction", "workspaceCapabilityTrustDecisions");
    assert_eq!(
        trust_decisions,
        vec![
            WorkspaceCapabilityTrustDecision::AllowOnce.as_str(),
            WorkspaceCapabilityTrustDecision::Deny.as_str(),
            WorkspaceCapabilityTrustDecision::AlwaysTrust.as_str(),
        ]
    );

    let tool_requests = root["interaction"]["desktopToolRequests"]
        .as_array()
        .expect("desktopToolRequests array");
    assert_eq!(tool_requests.len(), 5);
    let ask_tool_payload = tool_requests
        .iter()
        .find(|entry| entry["name"].as_str() == Some("ask_questions"))
        .expect("ask_questions tool request present");
    let embedded_ask: AskQuestionsRequest =
        serde_json::from_value(ask_tool_payload.clone()).expect("ask_questions tool payload");
    assert_eq!(embedded_ask.questions[0].id, "env");

    let author: CliExtensionAuthor = parse_section(&root, "cliPublic", "extensionAuthor");
    assert_eq!(author.name, "Spirit Contributors");
    assert_eq!(
        author.email.as_deref(),
        Some("contributors@example.invalid")
    );

    let css: CliExtensionDesktopCssEntry =
        parse_section(&root, "cliPublic", "extensionDesktopCssEntry");
    assert_eq!(css.path, "styles/theme.css");
    assert_eq!(css.media.as_deref(), Some("(prefers-color-scheme: dark)"));

    let hook: CliExtensionCliUiHookEntry =
        parse_section(&root, "cliPublic", "extensionCliUiHookEntry");
    assert_eq!(hook.slot, "status-bar");
    assert_eq!(
        hook.tokens.as_ref().and_then(|t| t.accent.as_deref()),
        Some("#4c8bf5")
    );

    let setting: CliExtensionSettingEntry =
        parse_section(&root, "cliPublic", "extensionSettingEntry");
    assert_eq!(setting.key, "logLevel");
    assert_eq!(setting.r#type, "select");
    assert_eq!(setting.options.as_ref().map(Vec::len), Some(2));
}
