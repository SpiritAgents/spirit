import AVFoundation
import Foundation
import SpiritCore
import SwiftUI
import Testing
import UIKit
@testable import Spirit

@Test("App UI strings are localized for all 10 Spirit locales")
func appStringsLocalizedForAllSupportedLocales() throws {
    let expectedLocalizations = [
        "en",
        "zh-Hans",
        "zh-Hant",
        "ja",
        "ko",
        "de",
        "fr",
        "es",
        "pt-BR",
        "ru",
    ]
    let keys = [
        "common.cancel",
        "common.close",
        "common.copy",
        "common.delete",
        "common.ok",
        "common.save",
        "common.search",
        "pairing.camera_permission.message",
        "pairing.camera_permission.open_settings",
        "pairing.camera_permission.title",
        "pairing.continue",
        "pairing.enter_link_manually",
        "pairing.error.rejected",
        "pairing.error.unreachable",
        "pairing.instructions.cli_intro",
        "pairing.instructions.client_cli",
        "pairing.instructions.client_desktop",
        "pairing.instructions.client_picker",
        "pairing.instructions.desktop_intro",
        "pairing.instructions.desktop_pair",
        "pairing.instructions.desktop_remote_control",
        "pairing.instructions.title",
        "pairing.manual.connect",
        "pairing.manual.placeholder",
        "pairing.manual.subtitle",
        "pairing.manual.title",
        "pairing.retry",
        "pairing.scan_pairing_code",
        "pairing.scanner.hint",
        "pairing.scanner.invalid_code",
        "pairing.status.connecting",
        "pairing.status.failed",
        "pairing.status.waiting_approval",
        "pairing.status.waiting_approval_hint",
        "conversation.fork",
        "conversation.fork_failed",
        "conversation.more_actions",
        "conversation.toggle_sidebar",
        "conversation.thinking_active",
        "conversation.thinking_idle",
        "composer.accept_prediction",
        "composer.press_space_to_accept",
        "composer.follow_up",
        "composer.generate_image",
        "composer.generate_video",
        "composer.read_only",
        "composer.placeholder_empty_session",
        "composer.add",
        "composer.send",
        "composer.abort",
        "model_picker.search_placeholder",
        "media.image_failed",
        "media.video_failed",
        "media.unavailable",
        "media.view_image",
        "approval.eyebrow",
        "approval.allow",
        "approval.always_allow",
        "approval.deny",
        "approval.more_options",
        "approval.guidance_placeholder",
        "approval.send_guidance",
        "approval.level.default",
        "approval.level.bypass",
        "questions.eyebrow",
        "questions.previous",
        "questions.next",
        "questions.skip",
        "questions.custom_answer_placeholder",
        "questions.continue",
        "questions.submit",
        "attach.photos",
        "attach.camera",
        "attach.files",
        "attach.camera_unavailable_title",
        "attach.camera_unavailable_message",
        "attach.mode.plan",
        "attach.mode.plan_summary",
        "attach.mode.ask",
        "attach.mode.ask_summary",
        "attach.mode.debug",
        "attach.mode.debug_summary",
        "attach.mode.loop",
        "attach.mode.loop_summary",
        "sidebar.pinned",
        "sidebar.pin_thread",
        "sidebar.unpin_thread",
        "sidebar.rename_thread",
        "sidebar.no_workspace",
        "sidebar.new_thread",
        "settings.title",
        "settings.device.connecting",
        "settings.device.offline",
        "settings.device.online",
        "settings.device.unauthorized",
        "settings.devices.connect",
        "settings.devices.title",
        "settings.general",
        "settings.general.language",
        "settings.general.composer",
        "settings.general.composer_predictions",
        "settings.general.composer_predictions_description",
        "settings.general.save_failed",
        "settings.appearance",
        "settings.appearance.system",
        "settings.appearance.light",
        "settings.appearance.dark",
        "settings.notifications",
        "settings.models",
        "settings.agents",
        "settings.skills",
        "settings.rules",
        "settings.mcps",
        "settings.hooks",
        "settings.developer",
        "tool.read",
        "tool.read_running",
        "tool.read_succeeded",
        "tool.create",
        "tool.create_running",
        "tool.create_succeeded",
        "tool.edit",
        "tool.edit_running",
        "tool.edit_succeeded",
        "tool.delete",
        "tool.delete_running",
        "tool.delete_succeeded",
        "tool.search",
        "tool.search_running",
        "tool.search_succeeded",
        "tool.match",
        "tool.match_running",
        "tool.match_succeeded",
        "tool.ls",
        "tool.ls_running",
        "tool.ls_succeeded",
        "tool.run_shell",
        "tool.run_shell_running",
        "tool.run_shell_succeeded",
        "tool.execute",
        "tool.execute_running",
        "tool.execute_succeeded",
        "tool.execute_output_empty",
        "tool.failed",
        "tool.ask_questions",
        "tool.ask_questions_running",
        "tool.ask_questions_succeeded",
        "tool.ask_questions_no_selection",
        "tool.diagnostics",
        "tool.diagnostics_running",
        "tool.diagnostics_succeeded",
        "tool.lazy_call",
        "tool.lazy_call_running",
        "tool.lazy_call_succeeded",
        "tool.fetch",
        "tool.fetch_running",
        "tool.fetch_succeeded",
        "tool.dream_read",
        "tool.dream_read_running",
        "tool.dream_read_succeeded",
        "tool.input",
        "tool.output",
        "tool.shell_output_empty",
        "process.separator",
        "process.summary_with_more",
        "process.explored_one",
        "process.explored_other",
        "process.viewed_one",
        "process.viewed_other",
        "process.created_one",
        "process.created_other",
        "process.edited_one",
        "process.edited_other",
        "process.deleted_one",
        "process.deleted_other",
        "process.asked_one",
        "process.asked_other",
        "process.diagnosed_one",
        "process.diagnosed_other",
        "process.ran_one",
        "process.ran_other",
        "process.delegated_one",
        "process.delegated_other",
        "process.other_one",
        "process.other_other",
        "process.thought_one",
        "process.thought_other",
    ]

    let unspacedCjkLocales: Set<String> = ["zh-Hans", "zh-Hant", "ja"]
    let cjkBoundaryPattern = #"(?:[\p{Han}\p{Hiragana}\p{Katakana}][ \t]+(?:%(?:\d+\$)?[-+#0]*(?:\d+)?(?:\.\d+)?(?:hh?|ll?|q|L|z|t|j)?[@a-zA-Z]|[\p{Latin}\p{N}])|(?:%(?:\d+\$)?[-+#0]*(?:\d+)?(?:\.\d+)?(?:hh?|ll?|q|L|z|t|j)?[@a-zA-Z]|[\p{Latin}\p{N}])[ \t]+[\p{Han}\p{Hiragana}\p{Katakana}])"#
    let cjkBoundaryRegex = try NSRegularExpression(pattern: cjkBoundaryPattern)

    for localization in expectedLocalizations {
        let path = try #require(
            Bundle.main.path(forResource: localization, ofType: "lproj"),
            "Missing .lproj bundle for \(localization)"
        )
        let bundle = try #require(Bundle(path: path))
        for key in keys {
            let value = bundle.localizedString(forKey: key, value: "__MISSING__", table: nil)
            #expect(value != "__MISSING__" && value != key, "Missing translation for \(key) in \(localization)")
            if unspacedCjkLocales.contains(localization) {
                let range = NSRange(value.startIndex..<value.endIndex, in: value)
                #expect(
                    cjkBoundaryRegex.firstMatch(in: value, range: range) == nil,
                    "Unexpected manual ASCII space at CJK boundary for \(key) in \(localization): \(value)"
                )
            }
        }
    }
}

@Test("ThreadListStore groups pinned, workspace, and no-workspace threads and handles mutations")
@MainActor
func threadListStoreGroupingAndActions() {
    let t1 = ThreadItem(title: "Alpha", workspaceName: "Spirit", modifiedAt: Date(timeIntervalSince1970: 300))
    let t2 = ThreadItem(title: "Beta", workspaceName: "Spirit", modifiedAt: Date(timeIntervalSince1970: 200))
    let t3 = ThreadItem(title: "Scratchpad", workspaceName: nil, modifiedAt: Date(timeIntervalSince1970: 100))
    let store = ThreadListStore(threads: [t1, t2, t3], selectedThreadID: t1.id)

    #expect(store.pinnedThreads.isEmpty)
    #expect(store.workspaceGroups.count == 1)
    #expect(store.workspaceGroups.first?.threads.map(\.id) == [t1.id, t2.id])
    #expect(store.noWorkspaceThreads.map(\.id) == [t3.id])

    // Pin moves thread out of workspace group into Pinned
    store.togglePin(threadID: t1.id, now: Date(timeIntervalSince1970: 500))
    #expect(store.pinnedThreads.map(\.id) == [t1.id])
    #expect(store.workspaceGroups.first?.threads.map(\.id) == [t2.id])

    // Unpin restores thread back to its workspace group
    store.togglePin(threadID: t1.id)
    #expect(store.pinnedThreads.isEmpty)
    #expect(store.workspaceGroups.first?.threads.map(\.id) == [t1.id, t2.id])

    // Rename trims whitespace and ignores empty strings
    store.renameThread(threadID: t2.id, to: "  Renamed Beta  ")
    #expect(store.threads.first(where: { $0.id == t2.id })?.title == "Renamed Beta")
    store.renameThread(threadID: t2.id, to: "   ")
    #expect(store.threads.first(where: { $0.id == t2.id })?.title == "Renamed Beta")

    // Delete removes thread and clears active selection when deleting active thread
    store.deleteThread(threadID: t1.id)
    #expect(store.selectedThreadID == nil)
    #expect(store.threads.contains(where: { $0.id == t1.id }) == false)
}

@Test("SpiritMarkdownParser parses headings, lists, blockquotes, tables, and fenced code via swift-markdown")
func markdownBlockParserCoverage() {
    let sample = """
    # Heading

    Intro paragraph with **bold** and `code`.

    - First item
    - Second item

    1. Step one
    2. Step two

    > Quoted note

    ```swift
    let x = 1
    ```

    | Col A | Col B |
    | --- | --- |
    | One | Two |
    """

    let blocks = SpiritMarkdownParser.parse(sample)
    #expect(blocks.count == 7)
    #expect(blocks[0] == .heading(level: 1, inlines: [.text("Heading")]))
    #expect(blocks[5] == .codeBlock(language: "swift", code: "let x = 1"))
    if case .table(_, let headers, let rows) = blocks[6] {
        #expect(headers.count == 2)
        #expect(rows.count == 1)
    } else {
        Issue.record("Expected table at index 6")
    }
}

@Test("ConversationStore preserves optimistic user bubble IDs across snapshot confirmation and clears pending cards")
@MainActor
func conversationStoreSnapshotAndOptimisticIdentity() throws {
    let store = ConversationStore()
    let sessionID = "sess-alpha"

    let optimisticID = try #require(store.appendOptimisticUserMessage("Hello Spirit", in: sessionID))
    #expect(store.isStreaming(for: sessionID) == true)
    #expect(store.items(for: sessionID).count == 1)

    let confirmedSnapshot = RemoteDesktopSnapshot(
        sessionListRevision: 1,
        workspaceRoot: "/Users/dev/project",
        userHomeDirectory: "/Users/dev",
        workspaceBinding: "project",
        runtimeReady: true,
        runtimeError: nil,
        config: RemoteConfigSnapshot(),
        conversation: RemoteConversationSnapshot(
            revision: 2,
            messages: [
                RemoteConversationMessageSnapshot(
                    id: 101,
                    role: "user",
                    content: "Hello Spirit",
                    tool: nil,
                    aux: nil,
                    pending: false,
                    queued: false
                ),
                RemoteConversationMessageSnapshot(
                    id: 102,
                    role: "assistant",
                    content: "Hi there!",
                    tool: nil,
                    aux: nil,
                    pending: false,
                    queued: false
                ),
            ],
            pendingAuxState: nil,
            pendingToolApproval: nil,
            pendingQuestions: nil,
            isBusy: false
        ),
        activeSession: RemoteActiveSessionSnapshot(
            sessionId: sessionID,
            displayName: "Hello Spirit",
            kind: nil,
            readOnly: nil,
            draft: false,
            sideChat: nil
        )
    )

    store.applySnapshot(confirmedSnapshot)
    let items = store.items(for: sessionID)
    #expect(items.count == 2)
    #expect(store.isStreaming(for: sessionID) == false)
    if case .userMessage(let userMsg) = items[0] {
        #expect(userMsg.id == optimisticID)
    } else {
        Issue.record("Expected first item to be userMessage with preserved optimistic UUID")
    }
}

@Test("ConversationProcessGrouper mirrors Spirit Web foreground merging, elision, standalone executes, and summary counts")
func conversationProcessGrouperWebParity() throws {
    let enBundlePath = try #require(Bundle.main.path(forResource: "en", ofType: "lproj"))
    let enBundle = try #require(Bundle(path: enBundlePath))
    let zhBundlePath = try #require(Bundle.main.path(forResource: "zh-Hans", ofType: "lproj"))
    let zhBundle = try #require(Bundle(path: zhBundlePath))

    func makeTool(
        _ name: String,
        callID: String = UUID().uuidString,
        parentID: String? = nil,
        phase: ToolCallPhase = .succeeded,
        body: ToolCallBody = .textOutput(input: nil, output: "ok"),
        isBackground: Bool = false,
        isMcpApp: Bool = false
    ) -> ConversationItem {
        .toolCall(
            ToolCallItem(
                toolName: name,
                toolCallID: callID,
                parentToolCallID: parentID,
                phase: phase,
                headlineKey: "tool.execute",
                body: body,
                isBackgroundTask: isBackground,
                isMcpApp: isMcpApp
            )
        )
    }

    // 1. Adjacent foreground execute runs + interleaved thought + regular tool merge into ONE live group,
    //    eliding outer execute shells and promoting counts directly without an "Executed" prefix.
    let exec1ID = "exec-1"
    let exec2ID = "exec-2"
    let liveItems: [ConversationItem] = [
        .userMessage(UserMessageItem(text: "Investigate and fix")),
        .thought(ThoughtItem(text: "Checking files first", isLive: false)),
        makeTool("read_file"),
        makeTool("execute", callID: exec1ID, body: .execute(output: "raw")),
        makeTool("grep", parentID: exec1ID),
        makeTool("todo_write", parentID: exec1ID), // hidden tool must not count or render
        .thought(ThoughtItem(text: "Now patching", isLive: false)),
        makeTool("execute", callID: exec2ID, phase: .running, body: .execute(output: nil)),
        makeTool("edit_file", parentID: exec2ID, phase: .running),
        .thought(ThoughtItem(text: "Streaming next thought...", isLive: true)), // trailing live thought joins the live group
    ]

    let liveRender = ConversationProcessGrouper.buildRenderItems(from: liveItems, scopeKey: "live")
    #expect(liveRender.count == 2) // userMessage, live processGroup
    if case .processGroup(let group) = liveRender[1] {
        #expect(group.sealed == false)
        #expect(group.isRunning == true)
        #expect(group.toolCounts[.explore] == 2) // read_file + grep
        #expect(group.toolCounts[.edit] == 1)    // edit_file
        #expect(group.elidedItemIndices == Set([3, 7])) // both foreground execute shells elided
        #expect(group.renderableIndices == [1, 2, 4, 6, 8, 9]) // flat chronological order, todo_write skipped

        let enSummary = ProcessSummaryFormatter.formatGroupSummary(group: group, items: liveItems, bundle: enBundle)
        #expect(enSummary == "2 Explored, 1 Edited")
        let zhSummary = ProcessSummaryFormatter.formatGroupSummary(group: group, items: liveItems, bundle: zhBundle)
        #expect(zhSummary == "2次探索、1次编辑")
    } else {
        Issue.record("Expected live processGroup at index 1")
    }

    // 2. Category cap at 3 + locale-native summary_with_more template (no hardcoded spaces in CJK on iOS)
    let jaBundlePath = try #require(Bundle.main.path(forResource: "ja", ofType: "lproj"))
    let jaBundle = try #require(Bundle(path: jaBundlePath))
    let deBundlePath = try #require(Bundle.main.path(forResource: "de", ofType: "lproj"))
    let deBundle = try #require(Bundle(path: deBundlePath))
    let manyCategoriesItems: [ConversationItem] = [
        .userMessage(UserMessageItem(text: "Many tools")),
        makeTool("read_file"),
        makeTool("shell"),
        makeTool("create_file"),
        makeTool("edit_file"),
        .assistantMessage(AssistantMessageItem(markdown: "Done.")),
    ]
    let manyRender = ConversationProcessGrouper.buildRenderItems(from: manyCategoriesItems, scopeKey: "many")
    if case .processGroup(let group) = manyRender[1] {
        #expect(group.sealed == true)
        #expect(
            ProcessSummaryFormatter.formatGroupSummary(group: group, items: manyCategoriesItems, bundle: enBundle)
                == "1 Explored, 1 Ran, 1 Created, and more"
        )
        #expect(
            ProcessSummaryFormatter.formatGroupSummary(group: group, items: manyCategoriesItems, bundle: zhBundle)
                == "1次探索、1次运行、1次创建等"
        )
        #expect(
            ProcessSummaryFormatter.formatGroupSummary(group: group, items: manyCategoriesItems, bundle: jaBundle)
                == "1件探索、1回実行、1件作成など"
        )
        #expect(
            ProcessSummaryFormatter.formatGroupSummary(group: group, items: manyCategoriesItems, bundle: deBundle)
                == "1 Erkundet, 1 Ausgeführt, 1 Erstellt und mehr"
        )
    } else {
        Issue.record("Expected sealed processGroup for manyCategoriesItems")
    }

    // 3. Lone thought before assistant message stays exposed (not wrapped in a process group)
    let loneThoughtItems: [ConversationItem] = [
        .userMessage(UserMessageItem(text: "Explain")),
        .thought(ThoughtItem(text: "Quick thought", isLive: false)),
        .assistantMessage(AssistantMessageItem(markdown: "Answer.")),
    ]
    let loneRender = ConversationProcessGrouper.buildRenderItems(from: loneThoughtItems, scopeKey: "lone")
    #expect(loneRender.count == 3)
    if case .item(let idx, _) = loneRender[1] {
        #expect(idx == 1)
    } else {
        Issue.record("Expected lone thought to remain an individual item")
    }

    // Regular tools group before any body text arrives, and the tail group bridges the wait for the model.
    var settledItems: [ConversationItem] = [
        .userMessage(UserMessageItem(text: "Look around")),
        .thought(ThoughtItem(text: "Where to start", isLive: false)),
        makeTool("read_file"),
    ]
    func processGroups(_ items: [ConversationItem], isBusy: Bool) -> [ConversationProcessGroup] {
        ConversationProcessGrouper.buildRenderItems(from: items, scopeKey: "tail", isBusy: isBusy).compactMap {
            if case .processGroup(let group) = $0 { return group }
            return nil
        }
    }
    let busyGroup = try #require(processGroups(settledItems, isBusy: true).first)
    #expect(busyGroup.itemIndices == [1, 2])
    #expect(busyGroup.isRunning == false)
    #expect(busyGroup.awaitingModel == true)
    #expect(processGroups(settledItems, isBusy: false).map(\.awaitingModel) == [false])
    settledItems.append(.thought(ThoughtItem(text: "", isLive: true)))
    #expect(processGroups(settledItems, isBusy: true).map(\.itemIndices) == [[1, 2, 3]])
    settledItems[3] = .assistantMessage(AssistantMessageItem(markdown: "Found it."))
    let sealedGroup = try #require(processGroups(settledItems, isBusy: true).first)
    #expect(sealedGroup.id == busyGroup.id)
    #expect(sealedGroup.awaitingModel == false)

    // 4. Concurrently running foreground executes stay standalone; subagent splits surrounding groups
    let par1ID = "par-1"
    let par2ID = "par-2"
    let concurrentItems: [ConversationItem] = [
        .userMessage(UserMessageItem(text: "Run in parallel")),
        makeTool("execute", callID: par1ID, phase: .running, body: .execute(output: nil)),
        makeTool("read_file", parentID: par1ID),
        makeTool("execute", callID: par2ID, phase: .running, body: .execute(output: nil)),
        makeTool("grep", parentID: par2ID),
        makeTool("subagent"),
    ]
    let concurrentRender = ConversationProcessGrouper.buildRenderItems(from: concurrentItems, scopeKey: "par")
    #expect(concurrentRender.count == 4) // user, standalone par1, standalone par2, subagent
    if case .standaloneExecute(_, _, let c1) = concurrentRender[1],
       case .standaloneExecute(_, _, let c2) = concurrentRender[2]
    {
        #expect(c1.count == 1)
        #expect(c2.count == 1)
    } else {
        Issue.record("Expected two standalone execute groups for concurrent running foreground executes")
    }

    // 5. Zero-child failed foreground execute is NOT elided and marks group failed
    let failedExecItems: [ConversationItem] = [
        .userMessage(UserMessageItem(text: "Run script")),
        makeTool("execute", callID: "fail-1", phase: .failed, body: .execute(output: "ReferenceError")),
        .assistantMessage(AssistantMessageItem(markdown: "Script failed.")),
    ]
    let failedRender = ConversationProcessGrouper.buildRenderItems(from: failedExecItems, scopeKey: "fail")
    if case .processGroup(let group) = failedRender[1] {
        #expect(group.isFailed == true)
        #expect(group.elidedItemIndices.isEmpty)
        #expect(group.hasNonElidedExecute == true)
        #expect(
            ProcessSummaryFormatter.formatGroupSummary(group: group, items: failedExecItems, bundle: enBundle)
                == "Execute"
        )
    } else {
        Issue.record("Expected failed zero-child execute processGroup")
    }
}

@Test("ConversationScrollEngine handles send-to-top, cancellable compensation, and threshold follow")
func conversationScrollEngineSendAndFollow() {
    var engine = ConversationScrollEngine()
    engine.updateViewport(viewportHeight: 650, scrollTop: 300, isUserDriven: false, isActivelyDragging: false)
    _ = engine.updateBaseContentHeight(950, isUserInteracting: false)

    // 1. User sends a message below existing content -> scrolls bubble to top with bottom compensation
    let sentID = UUID()
    engine.beginSend(userMessageID: sentID)
    _ = engine.updateBaseContentHeight(1020, isUserInteracting: false)
    let sendCommand = engine.handleSentBubbleLayout(messageID: sentID, bubbleTopY: 960)

    #expect(sendCommand == .scrollTo(y: 952, kind: .sendToTop))
    #expect(engine.ceilingScrollTop == 952)
    // compensation = 952 + 650 - 1020 = 582
    #expect(engine.compensationHeight == 582)

    // ScrollView finishes animating to target
    engine.updateViewport(viewportHeight: 650, scrollTop: 952, isUserDriven: false, isActivelyDragging: false)

    // 2. Agent grows content while still above the follow threshold (74pt above composer):
    //    compensation shrinks monotonically, viewport does not move yet.
    let phaseACmd1 = engine.updateBaseContentHeight(1200, isUserInteracting: false)
    #expect(phaseACmd1 == nil)
    #expect(engine.compensationHeight == 402) // 952 + 650 - 1200

    let phaseACmd2 = engine.updateBaseContentHeight(1520, isUserInteracting: false)
    #expect(phaseACmd2 == nil)
    #expect(engine.compensationHeight == 82) // still > 74 threshold

    // 3. Agent crosses the 74pt follow threshold (952 + 650 - 74 = 1528):
    //    smoothly follows while keeping a 74pt cancellable runway.
    let phaseBCmd = engine.updateBaseContentHeight(1580, isUserInteracting: false)
    #expect(phaseBCmd == .scrollTo(y: 1004, kind: .streamFollow)) // 1580 + 74 - 650 = 1004
    #expect(engine.ceilingScrollTop == 1004)
    #expect(engine.compensationHeight == 74)
    engine.updateViewport(viewportHeight: 650, scrollTop: 1004, isUserDriven: false, isActivelyDragging: false)

    // 4. Bottom rubber-band overscroll bounce-back must NOT disable auto-follow or eat compensation
    engine.updateViewport(viewportHeight: 650, scrollTop: 1026, isUserDriven: true, isActivelyDragging: true)
    engine.updateViewport(viewportHeight: 650, scrollTop: 1004, isUserDriven: true, isActivelyDragging: false)
    #expect(engine.isFollowingTail == true)
    #expect(engine.compensationHeight == 74)

    // 5. User scrolls upward -> releases follow and irreversibly cancels compensation
    engine.updateViewport(viewportHeight: 650, scrollTop: 954, isUserDriven: true, isActivelyDragging: true)
    #expect(engine.isFollowingTail == false)
    #expect(engine.ceilingScrollTop == 954)
    #expect(engine.compensationHeight == 24) // 954 + 650 - 1580

    // Scroll further up to 850 so all remaining compensation is cleared
    engine.updateViewport(viewportHeight: 650, scrollTop: 850, isUserDriven: true, isActivelyDragging: true)
    #expect(engine.compensationHeight == 0)
    #expect(engine.ceilingScrollTop == 0)

    // Further streaming does NOT fight the user while disengaged
    let whileReadingHistory = engine.updateBaseContentHeight(1640, isUserInteracting: false)
    #expect(whileReadingHistory == nil)
    #expect(engine.compensationHeight == 0)
    #expect(engine.ceilingScrollTop == 0)

    // 6. User scrolls back down near bottom (maxScrollTop = 1640 - 650 = 990) -> re-arms follow
    engine.updateViewport(viewportHeight: 650, scrollTop: 960, isUserDriven: true, isActivelyDragging: true)
    #expect(engine.isFollowingTail == true)

    let resumedCmd = engine.updateBaseContentHeight(1680, isUserInteracting: false)
    #expect(resumedCmd == .scrollTo(y: 1104, kind: .streamFollow)) // 1680 + 74 - 650
    #expect(engine.compensationHeight == 74)
}

@Test("ConversationScrollEngine adds no compensation on first turn until streaming crosses threshold")
func conversationScrollEngineEmptyThreadFirstTurn() {
    var engine = ConversationScrollEngine()
    engine.updateViewport(viewportHeight: 650, scrollTop: 0, isUserDriven: false, isActivelyDragging: false)

    let firstID = UUID()
    engine.beginSend(userMessageID: firstID)
    _ = engine.updateBaseContentHeight(72, isUserInteracting: false)
    let sendCmd = engine.handleSentBubbleLayout(messageID: firstID, bubbleTopY: 8)

    #expect(sendCmd == nil)
    #expect(engine.ceilingScrollTop == 0)
    #expect(engine.compensationHeight == 0)

    // Still above 650 - 74 = 576 -> no scroll, no compensation
    #expect(engine.updateBaseContentHeight(560, isUserInteracting: false) == nil)
    #expect(engine.compensationHeight == 0)

    // Crosses threshold -> starts following smoothly
    let followCmd = engine.updateBaseContentHeight(610, isUserInteracting: false)
    #expect(followCmd == .scrollTo(y: 34, kind: .streamFollow)) // 610 + 74 - 650
    #expect(engine.compensationHeight == 74)
}

@Test("ScrollPosition.scrollTo(y:) uses content-relative coordinates under safeAreaBar")
@MainActor
func scrollPositionCoordinateSystemMatchesNormalizedScrollTop() async throws {
    @MainActor
    final class Probe {
        var latestMetrics: ConversationScrollMetrics?
        var latestRawOffsetY: CGFloat?
        var latestContentHeight: CGFloat?
        var scrollTo: ((CGFloat) -> Void)?
    }

    struct ProbeView: View {
        let probe: Probe
        @State private var position = ScrollPosition(edge: .top)

        var body: some View {
            ScrollView(.vertical) {
                Color.clear
                    .frame(height: 2400)
            }
            .scrollPosition($position)
            .onScrollGeometryChange(for: ScrollGeometry.self) { $0 } action: { _, geometry in
                probe.latestMetrics = ConversationScrollMetrics(geometry: geometry)
                probe.latestRawOffsetY = geometry.contentOffset.y
                probe.latestContentHeight = geometry.contentSize.height
            }
            .safeAreaBar(edge: .top, spacing: 0) {
                Color.clear.frame(height: 56)
            }
            .onAppear {
                probe.scrollTo = { y in
                    position.scrollTo(y: y)
                }
            }
        }
    }

    let probe = Probe()
    let scene = try #require(
        UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
    )
    let window = UIWindow(windowScene: scene)
    window.frame = scene.effectiveGeometry.coordinateSpace.bounds
    let host = UIHostingController(rootView: ProbeView(probe: probe))
    window.rootViewController = host
    window.makeKeyAndVisible()
    host.view.layoutIfNeeded()

    try await Task.sleep(for: .milliseconds(250))
    let initial = try #require(probe.latestMetrics)
    #expect(initial.topInset >= 56)
    #expect(abs(initial.scrollTop) < 2.0)

    probe.scrollTo?(320)
    try await Task.sleep(for: .milliseconds(250))
    let scrolled = try #require(probe.latestMetrics)
    #expect(
        abs(scrolled.scrollTop - 320) < 2.0,
        "Expected normalized scrollTop ≈ 320 (topInset=\(scrolled.topInset), rawOffsetY=\(String(describing: probe.latestRawOffsetY)), contentHeight=\(String(describing: probe.latestContentHeight))), got \(scrolled.scrollTop)"
    )

    window.isHidden = true
}

@Test("ConversationScrollController commits bottom compensation before send-to-top scrollTo(y:)")
@MainActor
func sendToTopCompensationCommitsBeforeScrollOnSimulator() async throws {
    @MainActor
    final class Probe {
        let controller = ConversationScrollController()
        var latestMetrics: ConversationScrollMetrics?
        var addSentMessage: ((UUID) -> Void)?
    }

    struct ProbeView: View {
        let probe: Probe
        @State private var position = ScrollPosition(edge: .top)
        @State private var sentMessageID: UUID? = nil

        var body: some View {
            ScrollView(.vertical) {
                VStack(alignment: .leading, spacing: 0) {
                    VStack(alignment: .leading, spacing: 0) {
                        Color.clear.frame(height: 960)
                        if let sentMessageID {
                            Color.clear
                                .frame(height: 52)
                                .onGeometryChange(for: CGFloat.self) { proxy in
                                    proxy.frame(in: .named("probe-scroll")).minY
                                } action: { _, bubbleTopY in
                                    probe.controller.handleSentBubbleLayout(
                                        messageID: sentMessageID,
                                        bubbleTopY: bubbleTopY
                                    )
                                }
                        }
                    }
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { _, height in
                        probe.controller.updateBaseContentHeight(height)
                    }

                    Color.clear
                        .frame(height: probe.controller.compensationHeight)
                        .transaction { $0.animation = nil }
                }
                .coordinateSpace(name: "probe-scroll")
            }
            .scrollPosition($position)
            .onScrollPhaseChange { _, phase in
                probe.controller.updateScrollPhase(phase)
            }
            .onScrollGeometryChange(for: ConversationScrollMetrics.self) {
                ConversationScrollMetrics(geometry: $0)
            } action: { _, metrics in
                probe.latestMetrics = metrics
                probe.controller.updateScrollMetrics(metrics)
            }
            .safeAreaBar(edge: .top, spacing: 0) {
                Color.clear.frame(height: 56)
            }
            .safeAreaBar(edge: .bottom, spacing: 0) {
                Color.clear.frame(height: 64)
            }
            .onAppear {
                probe.controller.onScrollCommand = { command in
                    if case .scrollTo(let y, _) = command {
                        withAnimation(.spring(duration: 0.25, bounce: 0.0)) {
                            position.scrollTo(y: y)
                        }
                    }
                }
                probe.addSentMessage = { id in
                    probe.controller.beginSend(userMessageID: id)
                    sentMessageID = id
                }
            }
        }
    }

    let probe = Probe()
    let scene = try #require(
        UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
    )
    let window = UIWindow(windowScene: scene)
    window.frame = scene.effectiveGeometry.coordinateSpace.bounds
    let host = UIHostingController(rootView: ProbeView(probe: probe))
    window.rootViewController = host
    window.makeKeyAndVisible()
    host.view.layoutIfNeeded()

    try await Task.sleep(for: .milliseconds(200))
    let initial = try #require(probe.latestMetrics)
    #expect(initial.viewportHeight > 400)

    let messageID = UUID()
    probe.addSentMessage?(messageID)

    // Allow layout + compensation commit + 0.25s spring animation to settle
    try await Task.sleep(for: .milliseconds(550))
    let settled = try #require(probe.latestMetrics)
    // bubbleTopY == 960 -> targetScrollTop == 952 (far beyond old maxScrollTop ~ 960 - viewportHeight)
    #expect(probe.controller.compensationHeight > 300)
    #expect(
        abs(settled.scrollTop - 952) < 3.0,
        "Expected send-to-top to reach 952 without premature clamping, got \(settled.scrollTop) (comp=\(probe.controller.compensationHeight))"
    )

    window.isHidden = true
}

@Test("ModelPickerStore groups models by provider, filters by model or provider, and updates selection")
@MainActor
func modelPickerStoreFilteringAndSelection() {
    let groups = [
        ModelProviderGroup(
            id: "alpha",
            providerName: "Provider Alpha",
            models: [
                ModelOption(id: "alpha/fast", name: "Alpha Fast", providerName: "Provider Alpha"),
                ModelOption(id: "alpha/deep", name: "Alpha Deep", providerName: "Provider Alpha"),
            ]
        ),
        ModelProviderGroup(
            id: "beta",
            providerName: "Provider Beta",
            models: [
                ModelOption(id: "beta/core", name: "Beta Core", providerName: "Provider Beta"),
            ]
        ),
    ]

    let store = ModelPickerStore(groups: groups, selectedModelID: "beta/core")
    #expect(store.selectedModelName == "Beta Core")

    // Empty or whitespace query returns all groups unchanged
    #expect(store.filteredGroups(matching: "   ").count == 2)

    // Matching by model name filters down to the single matching model
    let byModel = store.filteredGroups(matching: "deep")
    #expect(byModel.count == 1)
    #expect(byModel.first?.providerName == "Provider Alpha")
    #expect(byModel.first?.models.map(\.id) == ["alpha/deep"])

    // Matching by provider name includes all models under that provider
    let byProvider = store.filteredGroups(matching: "Alpha")
    #expect(byProvider.count == 1)
    #expect(byProvider.first?.models.map(\.id) == ["alpha/fast", "alpha/deep"])

    // No match returns empty
    #expect(store.filteredGroups(matching: "nonexistent").isEmpty)

    // Selection updates active model name
    store.selectModel("alpha/fast")
    #expect(store.selectedModelID == "alpha/fast")
    #expect(store.selectedModelName == "Alpha Fast")

    // Missing selectedModelID prefers fallbackActiveModelName even when catalog groups are non-empty
    store.applyCatalog(
        groups: groups,
        activeModelID: "gamma/archived",
        fallbackName: "Gamma Archived"
    )
    #expect(store.selectedModelName == "Gamma Archived")

    // Missing selectedModelID with empty fallback falls back to first catalog model
    let fallbackStore = ModelPickerStore(groups: groups, selectedModelID: "gamma/archived")
    #expect(fallbackStore.selectedModelName == "Alpha Fast")

    // Empty catalog falls back to fallbackActiveModelName, or empty string when unset
    let emptyCatalogStore = ModelPickerStore()
    #expect(emptyCatalogStore.selectedModelName == "")
    emptyCatalogStore.applyActiveModel(id: "gamma/archived", fallbackName: "Gamma Archived")
    #expect(emptyCatalogStore.selectedModelName == "Gamma Archived")
}

@Test("PendingApprovalCardView hugs single-line shell command and stays onscreen inside safeAreaBar")
@MainActor
func pendingApprovalCardHugsSingleLineShellCommandOnSimulator() async throws {
    @MainActor
    final class Probe {
        var cardFrame: CGRect = .zero
        var showApproval: ((Bool) -> Void)?
    }

    struct ProbeView: View {
        let probe: Probe
        @State private var draft = ""
        @State private var pending: PendingApprovalRequest? = nil

        var body: some View {
            ScrollView(.vertical) {
                Color.clear.frame(height: 1200)
            }
            .safeAreaBar(edge: .bottom, spacing: 0) {
                Group {
                    if let pending {
                        PendingApprovalCardView(
                            request: pending,
                            onDecision: { _ in }
                        )
                        .onGeometryChange(for: CGRect.self) { proxy in
                            proxy.frame(in: .global)
                        } action: { _, frame in
                            probe.cardFrame = frame
                        }
                        .transition(.move(edge: .bottom).combined(with: .opacity))
                    } else {
                        ConversationComposerView(text: $draft)
                            .transition(.move(edge: .bottom).combined(with: .opacity))
                    }
                }
                .animation(
                    .spring(response: 0.36, dampingFraction: 0.86, blendDuration: 0),
                    value: pending?.id
                )
            }
            .onAppear {
                probe.showApproval = { show in
                    pending = show
                        ? PendingApprovalRequest(
                            toolName: "shell",
                            title: "Preview the top of the README",
                            body: .shellCommand("cat README.md | head -50"),
                            canAlwaysAllow: true
                        )
                        : nil
                }
            }
        }
    }

    let probe = Probe()
    let scene = try #require(
        UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
    )
    let window = UIWindow(windowScene: scene)
    window.frame = scene.effectiveGeometry.coordinateSpace.bounds
    let host = UIHostingController(rootView: ProbeView(probe: probe))
    window.rootViewController = host
    window.makeKeyAndVisible()
    host.view.layoutIfNeeded()

    // Start with Composer visible, then swap to PendingApprovalCardView just like the live app
    try await Task.sleep(for: .milliseconds(200))
    probe.showApproval?(true)
    try await Task.sleep(for: .milliseconds(350))

    let windowHeight = window.bounds.height
    let bottomSafeInset = window.safeAreaInsets.bottom

    // 1. Card must hug the 1-line shell command with 3 stacked action buttons (~260–405pt)
    #expect(
        probe.cardFrame.height > 260 && probe.cardFrame.height < 405,
        "Expected compact card height hugging 1-line command inside safeAreaBar, got frame=\(probe.cardFrame)"
    )
    // 2. Bottom of card (including guidance input row) must stay completely above bottom safe area
    #expect(
        probe.cardFrame.maxY <= windowHeight - bottomSafeInset + 2.0,
        "Approval card overflowed bottom of screen: cardFrame=\(probe.cardFrame), windowHeight=\(windowHeight), bottomSafeInset=\(bottomSafeInset)"
    )

    window.isHidden = true
}

@Test("QuestionFormState handles single-select, multi-select, custom answers, pagination, and remote payload assembly")
func pendingQuestionsFormAndPayloadAssembly() {
    let request = PendingQuestionsRequest(
        requestID: "qr-1",
        toolCallID: "tc-1",
        title: "Setup",
        questions: [
            PendingQuestionItem(
                id: "q-density",
                title: "Choose density",
                allowMultiple: false,
                options: [
                    QuestionOptionItem(id: "cozy", label: "Cozy", summary: "Balanced"),
                    QuestionOptionItem(id: "compact", label: "Compact", summary: "Tighter"),
                ]
            ),
            PendingQuestionItem(
                id: "q-surfaces",
                title: "Choose surfaces",
                allowMultiple: true,
                options: [
                    QuestionOptionItem(id: "approvals", label: "Approvals"),
                    QuestionOptionItem(id: "questions", label: "Questions"),
                ]
            ),
            PendingQuestionItem(
                id: "q-summary",
                title: "Collapse summary?",
                allowMultiple: false,
                options: [
                    QuestionOptionItem(id: "yes", label: "Yes"),
                    QuestionOptionItem(id: "no", label: "No"),
                ]
            ),
        ]
    )

    var state = QuestionFormState(request: request)
    #expect(state.currentIndex == 0)
    #expect(state.canGoPrevious == false)
    #expect(state.canGoNext == true)
    #expect(state.isLastQuestion == false)

    // Page 1: single-select replaces previous choice
    state.selectSingleOption("cozy", in: "q-density")
    state.selectSingleOption("compact", in: "q-density")
    #expect(state.isOptionSelected("cozy", in: request.questions[0]) == false)
    #expect(state.isOptionSelected("compact", in: request.questions[0]) == true)

    // Move forward to page 2 (multi-select)
    #expect(state.goToNext() == true)
    #expect(state.direction == .forward)
    #expect(state.currentIndex == 1)
    state.toggleMultiOption("approvals", in: "q-surfaces")
    state.toggleMultiOption("questions", in: "q-surfaces")
    state.setCustomText("Keyboard shortcuts", in: "q-surfaces")
    #expect(state.isOptionSelected("approvals", in: request.questions[1]) == true)
    #expect(state.isOptionSelected("questions", in: request.questions[1]) == true)
    #expect(state.draft(for: "q-surfaces").hasCustomAnswer == true)

    // Toggle off one multi-select option
    state.toggleMultiOption("approvals", in: "q-surfaces")
    #expect(state.isOptionSelected("approvals", in: request.questions[1]) == false)

    // Move forward to final page and backward again
    #expect(state.goToNext() == true)
    #expect(state.isLastQuestion == true)
    #expect(state.goToPrevious() == true)
    #expect(state.direction == .backward)
    #expect(state.currentIndex == 1)

    let remoteAnswers = state.buildRemoteAnswers()
    #expect(remoteAnswers.count == 3)
    #expect(remoteAnswers[0] == RemoteAskQuestionsAnswerPayload(questionId: "q-density", selectedOptionIds: ["compact"], customText: nil))
    #expect(remoteAnswers[1] == RemoteAskQuestionsAnswerPayload(questionId: "q-surfaces", selectedOptionIds: ["questions"], customText: "Keyboard shortcuts"))
    #expect(remoteAnswers[2] == RemoteAskQuestionsAnswerPayload(questionId: "q-summary", selectedOptionIds: [], customText: nil))
}

@Test("AppAppearance maps system, light, and dark to expected SwiftUI and UIKit styles")
func appAppearanceStyleMappings() {
    #expect(AppAppearance.allCases == [.system, .light, .dark])
    #expect(AppAppearance.system.colorScheme == nil)
    #expect(AppAppearance.system.userInterfaceStyle == .unspecified)
    #expect(AppAppearance.light.colorScheme == .light)
    #expect(AppAppearance.light.userInterfaceStyle == .light)
    #expect(AppAppearance.dark.colorScheme == .dark)
    #expect(AppAppearance.dark.userInterfaceStyle == .dark)
}

@Test("AppearanceSettingsView updates checkmark and window style across consecutive switches")
@MainActor
func appearanceSettingsUpdatesCheckmarkAcrossConsecutiveSwitchesOnSimulator() async throws {
    UserDefaults.standard.set(AppAppearance.system.rawValue, forKey: AppAppearance.storageKey)
    defer { UserDefaults.standard.removeObject(forKey: AppAppearance.storageKey) }

    @MainActor
    final class Probe {
        var openSheet: (() -> Void)?
        var pushAppearance: (() -> Void)?
        var latestColorScheme: ColorScheme?
    }

    struct TestRoot: View {
        let probe: Probe
        @AppStorage(AppAppearance.storageKey) private var appearanceRawValue = AppAppearance.system.rawValue
        @Environment(\.colorScheme) private var colorScheme
        @State private var showSheet = false
        @State private var isAppearancePushed = false

        private var appearance: AppAppearance {
            AppAppearance(rawValue: appearanceRawValue) ?? .system
        }

        var body: some View {
            Color(.systemBackground)
                .onAppear {
                    appearance.applyToConnectedWindows()
                    probe.latestColorScheme = colorScheme
                    probe.openSheet = { showSheet = true }
                    probe.pushAppearance = { isAppearancePushed = true }
                }
                .onChange(of: appearanceRawValue) { _, _ in
                    appearance.applyToConnectedWindows()
                }
                .onChange(of: colorScheme) { _, next in
                    probe.latestColorScheme = next
                }
                .sheet(isPresented: $showSheet) {
                    NavigationStack {
                        List {
                            NavigationLink(isActive: $isAppearancePushed) {
                                AppearanceSettingsView()
                            } label: {
                                Text("Appearance")
                            }
                        }
                        .listStyle(.insetGrouped)
                    }
                }
        }
    }

    func collectTopCells(in root: UIView) -> [UICollectionViewCell] {
        var cvs: [UICollectionView] = []
        func walk(_ v: UIView) {
            if let c = v as? UICollectionView, !c.isHidden, c.alpha > 0.01 { cvs.append(c) }
            for s in v.subviews { walk(s) }
        }
        walk(root)
        guard let topCV = cvs.last else { return [] }
        return topCV.visibleCells.sorted { $0.frame.minY < $1.frame.minY }
    }

    func checkedRowIndex(in cells: [UICollectionViewCell]) -> Int? {
        func countSublayers(_ layer: CALayer) -> Int {
            var count = 1
            for child in layer.sublayers ?? [] {
                count += countSublayers(child)
            }
            return count
        }

        let counts = cells.map { countSublayers($0.layer) }
        guard let maxCount = counts.max(),
              counts.filter({ $0 == maxCount }).count == 1
        else {
            return nil
        }
        return counts.firstIndex(of: maxCount)
    }

    let probe = Probe()
    let scene = try #require(
        UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
    )
    let window = UIWindow(windowScene: scene)
    window.frame = scene.effectiveGeometry.coordinateSpace.bounds
    let host = UIHostingController(rootView: TestRoot(probe: probe))
    window.rootViewController = host
    window.makeKeyAndVisible()
    try await Task.sleep(for: .milliseconds(200))

    probe.openSheet?()
    try await Task.sleep(for: .milliseconds(450))
    probe.pushAppearance?()
    try await Task.sleep(for: .milliseconds(550))

    let sheetView = try #require(host.presentedViewController?.view)

    // Switch 1: System -> Dark
    UserDefaults.standard.set(AppAppearance.dark.rawValue, forKey: AppAppearance.storageKey)
    try await Task.sleep(for: .milliseconds(350))
    #expect(window.overrideUserInterfaceStyle == .dark)
    #expect(probe.latestColorScheme == .dark)
    let cellsDark = collectTopCells(in: sheetView)
    #expect(cellsDark.count == 3)
    #expect(checkedRowIndex(in: cellsDark) == 2)

    // Switch 2: Dark -> Light (same page, consecutive switch)
    UserDefaults.standard.set(AppAppearance.light.rawValue, forKey: AppAppearance.storageKey)
    try await Task.sleep(for: .milliseconds(350))
    #expect(window.overrideUserInterfaceStyle == .light)
    #expect(probe.latestColorScheme == .light)
    let cellsLight = collectTopCells(in: sheetView)
    #expect(checkedRowIndex(in: cellsLight) == 1)

    // Switch 3: Light -> System (same page, consecutive switch)
    UserDefaults.standard.set(AppAppearance.system.rawValue, forKey: AppAppearance.storageKey)
    try await Task.sleep(for: .milliseconds(350))
    #expect(window.overrideUserInterfaceStyle == .unspecified)
    let cellsSystem = collectTopCells(in: sheetView)
    #expect(checkedRowIndex(in: cellsSystem) == 0)

    window.overrideUserInterfaceStyle = .unspecified
    window.isHidden = true
}

@Test("ConversationThreadHeaderInfo hides on empty sessions and resolves title and workspace on non-empty sessions")
func conversationThreadHeaderInfoResolution() throws {
    let enBundlePath = try #require(Bundle.main.path(forResource: "en", ofType: "lproj"))
    let enBundle = try #require(Bundle(path: enBundlePath))

    let workspaceThread = ThreadItem(title: "Tool Cards Showcase", workspaceName: "Spirit")
    let noWorkspaceThread = ThreadItem(title: "Quick Notes", workspaceName: nil)
    let sampleItems: [ConversationItem] = [
        .userMessage(UserMessageItem(text: "Build header pill\nSecond line")),
    ]

    // Empty session never shows the header card, even when a thread is selected
    #expect(
        ConversationThreadHeaderInfo.resolve(
            items: [],
            selectedThread: workspaceThread,
            bundle: enBundle
        ) == nil
    )

    // Non-empty selected thread shows its title and workspace
    #expect(
        ConversationThreadHeaderInfo.resolve(
            items: sampleItems,
            selectedThread: workspaceThread,
            bundle: enBundle
        ) == ConversationThreadHeaderInfo(title: "Tool Cards Showcase", workspace: "Spirit")
    )

    // Non-empty thread without workspace falls back to localized No Workspace
    #expect(
        ConversationThreadHeaderInfo.resolve(
            items: sampleItems,
            selectedThread: noWorkspaceThread,
            bundle: enBundle
        ) == ConversationThreadHeaderInfo(title: "Quick Notes", workspace: "No Workspace")
    )

    // Non-empty draft session uses the first line of the first user prompt
    #expect(
        ConversationThreadHeaderInfo.resolve(
            items: sampleItems,
            selectedThread: nil,
            bundle: enBundle
        ) == ConversationThreadHeaderInfo(title: "Build header pill", workspace: "No Workspace")
    )

    // Active session AI-generated display name takes precedence over initial prompt once ready
    #expect(
        ConversationThreadHeaderInfo.resolve(
            items: sampleItems,
            selectedThread: nil,
            activeSessionDisplayName: "Header Pill Layout",
            fallbackWorkspaceName: "Spirit",
            bundle: enBundle
        ) == ConversationThreadHeaderInfo(title: "Header Pill Layout", workspace: "Spirit")
    )
}

@Test("ConversationWorkspaceBarState shows workspace label only on empty focused threads")
func conversationWorkspaceBarStateResolution() throws {
    let enBundlePath = try #require(Bundle.main.path(forResource: "en", ofType: "lproj"))
    let enBundle = try #require(Bundle(path: enBundlePath))

    #expect(
        ConversationWorkspaceBarState.resolveLabel(
            isThreadEmpty: true,
            isComposerFocused: true,
            workspaceName: "spirit",
            bundle: enBundle
        ) == "spirit"
    )
    #expect(
        ConversationWorkspaceBarState.resolveLabel(
            isThreadEmpty: true,
            isComposerFocused: true,
            workspaceName: nil,
            bundle: enBundle
        ) == "No Workspace"
    )
    #expect(
        ConversationWorkspaceBarState.resolveLabel(
            isThreadEmpty: true,
            isComposerFocused: false,
            workspaceName: "spirit",
            bundle: enBundle
        ) == nil
    )
    #expect(
        ConversationWorkspaceBarState.resolveLabel(
            isThreadEmpty: false,
            isComposerFocused: true,
            workspaceName: "spirit",
            bundle: enBundle
        ) == nil
    )
}

@Test("DeviceStore persists devices and tokens, updates existing origin, switches selection, and removes devices")
@MainActor
func deviceStoreSelectionAndFallback() throws {
    let credentials = InMemoryDeviceCredentialStore()
    let alpha = ManagedDevice(
        name: "Host Alpha",
        origin: URL(string: "http://host-alpha.local:7788/"),
        kind: .laptop,
        status: .online
    )
    let beta = ManagedDevice(
        name: "Host Beta",
        origin: URL(string: "http://host-beta.local:7788/"),
        kind: .desktop,
        status: .offline
    )
    let store = DeviceStore(devices: [alpha, beta], credentialStore: credentials)

    #expect(store.selectedDevice == alpha)
    #expect(store.selectedDeviceID == alpha.id)

    store.selectDevice(beta.id)
    #expect(store.selectedDevice == beta)
    #expect(store.selectedDeviceID == beta.id)

    store.selectDevice(UUID())
    #expect(store.selectedDevice == beta)

    // Saving a device from a parsed pairing code strips `.local`, persists token, and selects it
    let token1 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef0123456789_"
    let token2 = "zyxwvutsrqponmlkjihgfedcba9876543210_-ABCDE"
    let firstCode = try #require(SpiritPairingCodeParser.parse("http://Host-Gamma.local:7788/?token=\(token1)"))
    let addedFirst = try store.savePairedDevice(from: firstCode)
    #expect(addedFirst.name == "Host Gamma")
    #expect(store.selectedDevice == addedFirst)
    #expect(store.devices.count == 3)
    #expect(store.token(for: addedFirst.id) == token1)

    // Re-pairing the same origin updates its token in place instead of creating a duplicate
    let repairedCode = try #require(SpiritPairingCodeParser.parse("http://Host-Gamma.local:7788/?token=\(token2)"))
    let updated = try store.savePairedDevice(from: repairedCode)
    #expect(updated.id == addedFirst.id)
    #expect(store.devices.count == 3)
    #expect(store.token(for: updated.id) == token2)

    let ipCode = try #require(SpiritPairingCodeParser.parse("http://127.0.0.1:7788/?token=\(token1)"))
    let addedIP = try store.savePairedDevice(from: ipCode)
    #expect(addedIP.name == "127.0.0.1")
    #expect(store.selectedDevice == addedIP)

    // Reloading a fresh DeviceStore restores persisted registry and tokens
    let reloaded = DeviceStore(credentialStore: credentials)
    #expect(reloaded.devices.count == 4)
    #expect(reloaded.selectedDeviceID == addedIP.id)
    #expect(reloaded.token(for: addedIP.id) == token1)

    // Removing the selected device deletes its token and falls back to remaining devices
    reloaded.removeDevice(addedIP.id)
    #expect(reloaded.devices.count == 3)
    #expect(reloaded.token(for: addedIP.id) == nil)
    #expect(reloaded.selectedDevice != nil)
}

@Test("SpiritPairingCodeParser validates real Spirit Remote Control pairing URLs and rejects malformed payloads")
func spiritPairingCodeParserValidation() {
    let validToken = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef0123456789_"
    #expect(validToken.count == 43)

    let httpLocal = SpiritPairingCodeParser.parse("http://127.0.0.1:7788/?token=\(validToken)")
    #expect(httpLocal?.origin.absoluteString == "http://127.0.0.1:7788/")
    #expect(httpLocal?.token == validToken)

    let httpsHost = SpiritPairingCodeParser.parse("  HTTPS://host.example.test/?token=\(validToken)\n")
    #expect(httpsHost?.origin.absoluteString == "https://host.example.test/")
    #expect(httpsHost?.token == validToken)

    let noTrailingSlash = SpiritPairingCodeParser.parse("https://host.example.test?token=\(validToken)")
    #expect(noTrailingSlash?.origin.absoluteString == "https://host.example.test/")

    // Reject wrong lengths, invalid base64url chars, non-root paths, extra params, fragments, or credentials
    #expect(SpiritPairingCodeParser.parse("http://127.0.0.1:7788/?token=short") == nil)
    #expect(SpiritPairingCodeParser.parse("http://127.0.0.1:7788/?token=\(validToken)x") == nil)
    #expect(SpiritPairingCodeParser.parse("http://127.0.0.1:7788/?token=\(String(repeating: "+", count: 43))") == nil)
    #expect(SpiritPairingCodeParser.parse("http://127.0.0.1:7788/api?token=\(validToken)") == nil)
    #expect(SpiritPairingCodeParser.parse("http://127.0.0.1:7788/?token=\(validToken)&extra=1") == nil)
    #expect(SpiritPairingCodeParser.parse("http://127.0.0.1:7788/?token=\(validToken)#frag") == nil)
    #expect(SpiritPairingCodeParser.parse("http://user:pass@127.0.0.1:7788/?token=\(validToken)") == nil)
    #expect(SpiritPairingCodeParser.parse("ftp://127.0.0.1:7788/?token=\(validToken)") == nil)
    #expect(SpiritPairingCodeParser.parse("not a url") == nil)
}

@Test("CameraPermissionGateState maps AVAuthorizationStatus directly without transient mismatch")
func cameraPermissionGateStateMapping() {
    #expect(CameraPermissionGateState.initial(for: .authorized) == .scanning)
    #expect(CameraPermissionGateState.initial(for: .notDetermined) == .requestingPermission)
    #expect(CameraPermissionGateState.initial(for: .denied) == .permissionDenied)
    #expect(CameraPermissionGateState.initial(for: .restricted) == .permissionDenied)
}

@Test("InfoPlist permission usage descriptions are localized for all 10 Spirit locales")
func infoPlistUsageDescriptionsLocalizedForAllSupportedLocales() throws {
    let expectedLocalizations = [
        "en",
        "zh-Hans",
        "zh-Hant",
        "ja",
        "ko",
        "de",
        "fr",
        "es",
        "pt-BR",
        "ru",
    ]
    let keys = [
        "NSCameraUsageDescription",
        "NSLocalNetworkUsageDescription",
    ]
    let unspacedCjkLocales: Set<String> = ["zh-Hans", "zh-Hant", "ja"]
    let cjkBoundaryPattern = #"(?:[\p{Han}\p{Hiragana}\p{Katakana}][ \t]+(?:%(?:\d+\$)?[-+#0]*(?:\d+)?(?:\.\d+)?(?:hh?|ll?|q|L|z|t|j)?[@a-zA-Z]|[\p{Latin}\p{N}])|(?:%(?:\d+\$)?[-+#0]*(?:\d+)?(?:\.\d+)?(?:hh?|ll?|q|L|z|t|j)?[@a-zA-Z]|[\p{Latin}\p{N}])[ \t]+[\p{Han}\p{Hiragana}\p{Katakana}])"#
    let cjkBoundaryRegex = try NSRegularExpression(pattern: cjkBoundaryPattern)

    for localization in expectedLocalizations {
        let path = try #require(
            Bundle.main.path(forResource: localization, ofType: "lproj"),
            "Missing .lproj bundle for \(localization)"
        )
        let bundle = try #require(Bundle(path: path))
        for key in keys {
            let value = bundle.localizedString(forKey: key, value: "__MISSING__", table: "InfoPlist")
            #expect(value != "__MISSING__" && value != key, "Missing InfoPlist translation for \(key) in \(localization)")
            if unspacedCjkLocales.contains(localization) {
                let range = NSRange(value.startIndex..<value.endIndex, in: value)
                #expect(
                    cjkBoundaryRegex.firstMatch(in: value, range: range) == nil,
                    "Unexpected manual ASCII space at CJK boundary for \(key) in \(localization): \(value)"
                )
            }
        }
    }
}

@Test("Thread search matches terms across workspaces, pinned threads and normalized titles")
@MainActor
func searchThreadsByWords() {
    let store = ThreadListStore(threads: [
        ThreadItem(id: "first", title: "Fix ＡＰＩ", workspaceName: "Core", pinnedAt: .now),
        ThreadItem(id: "second", title: "Fix API", workspaceName: "Web"),
        ThreadItem(id: "third", title: "Review", workspaceRoot: "/repo/core"),
    ])
    #expect(store.matchingThreads(SearchQuery("api  CORE")).map(\.id) == ["first"])
    #expect(store.matchingThreads(SearchQuery("core review")).map(\.id) == ["third"])
    #expect(store.matchingThreads(SearchQuery("fix")).count == 2)
}

@Test("Streaming Markdown agrees with full parsing through list continuations, references and rewrites")
func incrementalMarkdownMatchesFullDocument() {
    let stream = SpiritMarkdownParser.Stream()
    var source = ""
    for delta in [
        "See [guide][ref]\n\n", "# Update\n\n", "First 👋\n\n", "- Alpha\n\n", "- Beta\n",
        "  - Nested\n\n", "    More\n\n", "    Detail\n\n", "End\n\n", "```swift\n", "let a = 1\n",
        "\n", "```\n\n", "Table\n", "---\n\n", "[ref]", ": /guide\n",
    ] {
        source += delta
        #expect(stream.parse(source, streaming: true) == SpiritMarkdownParser.parse(source))
    }
    #expect(stream.parse(source, streaming: true).first == .paragraph(inlines: [
        .text("See "), .link(destination: "/guide", children: [.text("guide")]),
    ]))
    for text in ["One\n\nTwo\n\nThree\n\nFour", "Revised\n\nText", "A\r\n\r\nB"] {
        #expect(stream.parse(text, streaming: true) == SpiritMarkdownParser.parse(text))
    }
    #expect(stream.parse(source, streaming: false) == SpiritMarkdownParser.parse(source))
}
