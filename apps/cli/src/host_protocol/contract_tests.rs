//! Protocol contract fixture tests verifying Rust DTO deserialization against
//! canonical TypeScript daemon wire payloads and forward-compatibility with
//! unknown tagged-union variants.

use serde_json::json;

use crate::{
    adapters::stored_session_document,
    host_protocol::{
        BridgeChatArchive, BridgeDesktopTimelineResult, BridgeManualToolCommandStartResult,
        BridgeRuntimeEvent, BridgeRuntimeSnapshot, BridgeToolApprovalPrompt,
        BridgeToolApprovalRequest, ProviderChangedNotification, ProviderListCatalogResponse,
        ProviderListInstancesResponse,
    },
    ports::{ApprovalLevel, ArchivedLlmMessage},
    runtime_sync::RuntimeSyncState,
};

#[test]
fn runtime_event_fixtures_deserialize_canonical_daemon_shapes() {
    let fixtures = [
        json!({ "kind": "begin-assistant-response" }),
        json!({ "kind": "update-pending-assistant-thinking", "text": "Reasoning..." }),
        json!({ "kind": "assistant-thinking-segment-finalized", "text": "Done reasoning" }),
        json!({ "kind": "update-pending-assistant-compaction", "text": "Compacting..." }),
        json!({ "kind": "assistant-chunk", "text": "Hello" }),
        json!({ "kind": "replace-pending-assistant", "text": "Hello world" }),
        json!({ "kind": "assistant-response-completed" }),
        json!({ "kind": "remove-pending-assistant" }),
        json!({
            "kind": "approval-requested",
            "approval": {
                "requestId": "req-1",
                "prompt": {
                    "kind": "tool",
                    "request": {
                        "kind": "shell",
                        "command": "cargo test",
                        "reason": "run tests",
                        "terminal": "zsh"
                    }
                },
                "request": { "command": "cargo test" },
                "rememberTarget": { "kind": "shell", "command": "cargo test" },
                "toolCallId": "tc-1",
                "toolName": "shell",
                "subagentSessionId": null,
                "subagentTitle": null
            }
        }),
        json!({
            "kind": "tool-call-started",
            "toolCallId": "tc-1",
            "toolName": "read_file",
            "request": { "filePath": "src/lib.rs" },
            "parentToolCallId": "exec-1"
        }),
        json!({
            "kind": "streaming-tool-preview",
            "toolCallId": "tc-2",
            "toolName": "edit_file",
            "argumentsJson": "{\"filePath\":\"a.rs\"}"
        }),
        json!({
            "kind": "approval-resolved",
            "toolCallId": "tc-1",
            "toolName": "shell",
            "request": { "command": "cargo test" },
            "decisionKind": "allow"
        }),
        json!({
            "kind": "history-compacted",
            "droppedMessages": 4,
            "summaryPreview": "Compacted 4 messages"
        }),
        json!({
            "kind": "background-task-notification",
            "task": { "id": "task-1", "status": "completed" },
            "content": "Done",
            "restored": false
        }),
        json!({ "kind": "background-task-error", "error": "task crashed" }),
        json!({
            "kind": "tool-execution-finished",
            "execution": {
                "toolCallId": "tc-1",
                "toolName": "read_file",
                "request": { "filePath": "src/lib.rs" },
                "output": "fn main() {}",
                "failed": false
            }
        }),
        json!({ "kind": "tool-execution-ui-updated" }),
        json!({
            "kind": "tool-execution-output-chunk",
            "toolCallId": "tc-1",
            "toolName": "shell",
            "request": { "command": "echo hi" },
            "chunk": "hi\n"
        }),
        json!({
            "kind": "context-usage-updated",
            "usage": { "inputTokens": 100, "outputTokens": 50, "totalTokens": 150 }
        }),
        json!({
            "kind": "providers-changed",
            "reason": "catalog",
            "instanceId": "local-gateway"
        }),
    ];

    for fixture in fixtures {
        let parsed: BridgeRuntimeEvent = serde_json::from_value(fixture.clone())
            .unwrap_or_else(|err| panic!("failed to deserialize event {fixture}: {err}"));
        assert!(
            !matches!(parsed, BridgeRuntimeEvent::Unknown),
            "known event deserialized as Unknown: {fixture}"
        );
    }
}

#[test]
fn unknown_runtime_event_variants_surface_as_unknown_without_dropping_subagent_batch() {
    let batch: Vec<BridgeRuntimeEvent> = serde_json::from_value(json!([
        { "kind": "begin-assistant-response" },
        { "kind": "future-daemon-event-v99", "payload": { "x": 1 } },
        { "kind": "assistant-chunk", "text": "survived" }
    ]))
    .expect("batch with unknown variant must still deserialize");

    assert_eq!(batch.len(), 3);
    assert!(matches!(batch[1], BridgeRuntimeEvent::Unknown));

    let mut sync = RuntimeSyncState::new();
    sync.apply_subagent_bridge_events("child-1", batch);
    let cached = sync
        .subagent_message_cache
        .get("child-1")
        .expect("subagent messages recorded");
    assert_eq!(cached.len(), 1);
    assert_eq!(cached[0].content, "survived");
}

#[test]
fn unknown_approval_prompt_and_request_variants_deserialize_gracefully() {
    let unknown_req: BridgeToolApprovalRequest = serde_json::from_value(json!({
        "kind": "future_tool_v2",
        "extra": true
    }))
    .expect("unknown approval request should deserialize");
    assert!(matches!(unknown_req, BridgeToolApprovalRequest::Unknown));

    let unknown_prompt: BridgeToolApprovalPrompt = serde_json::from_value(json!({
        "kind": "future-prompt-v2",
        "detail": "future"
    }))
    .expect("unknown approval prompt should deserialize");
    assert!(matches!(unknown_prompt, BridgeToolApprovalPrompt::Unknown));
}

#[test]
fn snapshot_archive_timeline_and_provider_dtos_match_wire_contract() {
    let snapshot: BridgeRuntimeSnapshot = serde_json::from_value(json!({
        "pendingUserTurn": null,
        "pendingImagePaths": ["/workspace/a.png"],
        "pendingMcpResources": [],
        "pendingAuxState": null,
        "hasPendingApproval": false,
        "hasPendingManualApproval": false,
        "hasPendingQuestions": false,
        "currentPendingApproval": null,
        "childSessions": [],
        "currentPendingQuestions": null,
        "isBusy": true,
        "loopEnabled": true,
        "approvalLevel": "bypass-approval",
        "backgroundToolStatus": null
    }))
    .expect("snapshot deserializes");
    assert_eq!(snapshot.approval_level, ApprovalLevel::BypassApproval);
    assert!(snapshot.is_busy);

    let archive: BridgeChatArchive = serde_json::from_value(json!({
        "messages": [{ "role": "user", "content": "hi" }],
        "assistantAux": [],
        "llmHistory": [
            { "role": "user", "content": [{ "type": "text", "text": "hi" }] }
        ],
        "loopEnabled": false,
        "approvalLevel": "default",
        "projectedMessages": [
            { "id": 1, "role": "user", "content": "hi", "pending": false }
        ]
    }))
    .expect("archive deserializes");
    assert_eq!(archive.approval_level, ApprovalLevel::Default);
    assert_eq!(archive.projected_messages.as_ref().map(Vec::len), Some(1));

    let timeline: BridgeDesktopTimelineResult = serde_json::from_value(json!({
        "revision": 5,
        "timeline": [],
        "projectedMessages": [
            { "id": 1, "role": "user", "content": "hello", "pending": false }
        ]
    }))
    .expect("desktop timeline result deserializes");
    assert_eq!(timeline.revision, 5);
    assert_eq!(timeline.projected_messages.as_ref().map(Vec::len), Some(1));

    let manual: BridgeManualToolCommandStartResult = serde_json::from_value(json!({
        "kind": "completed",
        "request": { "command": "pwd" },
        "toolName": "shell",
        "output": "/workspace",
        "failed": false,
        "backgroundExecution": false
    }))
    .expect("manual tool command result deserializes");
    assert!(matches!(
        manual,
        BridgeManualToolCommandStartResult::Completed { .. }
    ));

    let catalog: ProviderListCatalogResponse =
        serde_json::from_value(json!({ "items": [] })).expect("provider catalog deserializes");
    assert!(catalog.items.is_empty());

    let instances: ProviderListInstancesResponse =
        serde_json::from_value(json!({ "instances": [] })).expect("provider instances deserialize");
    assert!(instances.instances.is_empty());

    let changed: ProviderChangedNotification = serde_json::from_value(json!({
        "reason": "catalog",
        "instanceId": "local-gateway"
    }))
    .expect("provider changed notification deserializes");
    assert_eq!(changed.reason, "catalog");
    assert_eq!(changed.instance_id.as_deref(), Some("local-gateway"));

    let stored = stored_session_document(json!({
        "sessionId": "sess-contract-1",
        "displayName": "Contract Thread",
        "workspaceRoot": "/workspace",
        "modifiedAtUnixMs": 1_700_000_000_000u64,
        "approvalLevel": "bypass-approval",
        "loopEnabled": true,
        "llmHistory": [
            { "role": "user", "content": [{ "type": "text", "text": "ping" }] }
        ],
        "projectedMessages": [
            { "id": 1, "role": "user", "content": "ping", "pending": false }
        ],
        "rewindableMessageIds": [1]
    }))
    .expect("stored session document deserializes");
    assert_eq!(stored.archive.approval_level, ApprovalLevel::BypassApproval);
    assert_eq!(stored.archive.messages.len(), 1);
}

#[test]
fn archived_llm_message_rejects_legacy_string_content() {
    let legacy = json!({
        "role": "user",
        "content": "legacy flat string"
    });
    assert!(
        serde_json::from_value::<ArchivedLlmMessage>(legacy).is_err(),
        "legacy string-content ArchivedLlmMessage should no longer be accepted"
    );
}
