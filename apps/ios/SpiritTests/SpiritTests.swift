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
        "common.copy",
        "common.delete",
        "common.ok",
        "common.save",
        "common.search",
        "pairing.scan_pairing_code",
        "pairing.skip",
        "conversation.toggle_sidebar",
        "conversation.thinking_active",
        "conversation.thinking_idle",
        "composer.placeholder_empty_session",
        "composer.add",
        "composer.send",
        "composer.abort",
        "model_picker.search_placeholder",
        "approval.eyebrow",
        "approval.allow",
        "approval.always_allow",
        "approval.deny",
        "approval.more_options",
        "approval.guidance_placeholder",
        "approval.send_guidance",
        "approval.level.default",
        "approval.level.auto",
        "approval.level.bypass",
        "approval.title.read_file",
        "approval.title.read_file_outside_workspace",
        "approval.title.create_file",
        "approval.title.edit_file",
        "approval.title.delete_file",
        "approval.title.apply_patch",
        "approval.title.create_plan",
        "approval.title.list_directory",
        "approval.title.fetch_web_page",
        "approval.title.use_resource",
        "approval.title.create_automation_daily",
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
        "sidebar.tool_cards_showcase",
        "settings.title",
        "settings.general",
        "settings.general.language",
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
        "tool.read_running",
        "tool.read_succeeded",
        "tool.create_running",
        "tool.create_succeeded",
        "tool.edit_running",
        "tool.edit_succeeded",
        "tool.delete_running",
        "tool.delete_succeeded",
        "tool.search_running",
        "tool.search_succeeded",
        "tool.match_running",
        "tool.match_succeeded",
        "tool.ls_running",
        "tool.ls_succeeded",
        "tool.run_shell_running",
        "tool.run_shell_succeeded",
        "tool.execute_running",
        "tool.execute_succeeded",
        "tool.execute_show_code",
        "tool.execute_show_tool_calls",
        "tool.ask_questions_running",
        "tool.ask_questions_succeeded",
        "tool.ask_questions_no_selection",
        "tool.diagnostics_running",
        "tool.diagnostics_succeeded",
        "tool.diagnostics_no_issues",
        "tool.lazy_call_running",
        "tool.lazy_call_succeeded",
        "tool.fetch_running",
        "tool.fetch_succeeded",
        "tool.dream_read_running",
        "tool.dream_read_succeeded",
        "tool.input",
        "tool.output",
        "tool.shell_output_empty",
    ]

    for localization in expectedLocalizations {
        let path = try #require(
            Bundle.main.path(forResource: localization, ofType: "lproj"),
            "Missing .lproj bundle for \(localization)"
        )
        let bundle = try #require(Bundle(path: path))
        for key in keys {
            let value = bundle.localizedString(forKey: key, value: "__MISSING__", table: nil)
            #expect(value != "__MISSING__" && value != key, "Missing translation for \(key) in \(localization)")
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

    store.togglePin(threadID: t1.id, now: Date(timeIntervalSince1970: 500))
    #expect(store.pinnedThreads.map(\.id) == [t1.id])
    #expect(store.workspaceGroups.first?.threads.map(\.id) == [t2.id])

    store.togglePin(threadID: t1.id)
    #expect(store.pinnedThreads.isEmpty)
    #expect(store.workspaceGroups.first?.threads.map(\.id) == [t1.id, t2.id])

    store.renameThread(threadID: t2.id, to: "  Renamed Beta  ")
    #expect(store.threads.first(where: { $0.id == t2.id })?.title == "Renamed Beta")
    store.renameThread(threadID: t2.id, to: "   ")
    #expect(store.threads.first(where: { $0.id == t2.id })?.title == "Renamed Beta")

    store.deleteThread(threadID: t1.id)
    #expect(store.selectedThreadID == nil)
    #expect(store.threads.contains(where: { $0.id == t1.id }) == false)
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

@Test("ConversationStore provides pinned showcase thread with Execute children and Ask Questions")
@MainActor
func conversationStoreShowcaseAndSend() {
    let threadStore = ThreadListStore.previewSample()
    #expect(threadStore.pinnedThreads.first?.id == ConversationStore.showcaseThreadID)
    #expect(threadStore.pinnedThreads.first?.isAlwaysPinned == true)

    threadStore.togglePin(threadID: ConversationStore.showcaseThreadID)
    threadStore.deleteThread(threadID: ConversationStore.showcaseThreadID)
    #expect(threadStore.pinnedThreads.contains(where: { $0.id == ConversationStore.showcaseThreadID }))

    let conversationStore = ConversationStore.previewSample()
    let showcase = conversationStore.items(for: ConversationStore.showcaseThreadID)
    #expect(showcase.contains(where: {
        if case .toolCall(let tool) = $0, case .execute(_, _, let children) = tool.body {
            return !children.isEmpty
        }
        return false
    }))
    #expect(showcase.contains(where: {
        if case .toolCall(let tool) = $0, case .askQuestions(let groups) = tool.body {
            return !groups.isEmpty
        }
        return false
    }))
}

@Test("ConversationStore.abortStreaming cancels in-flight streaming and settles active items")
@MainActor
func conversationStoreAbortStreamingSettlesItems() async throws {
    let store = ConversationStore()
    let threadID = UUID()

    let sentID = store.sendMessage("Test prompt", in: threadID)
    #expect(sentID != nil)
    #expect(store.isStreaming(for: threadID) == true)

    try await Task.sleep(for: .milliseconds(360))
    #expect(store.items(for: threadID).count >= 2)

    store.abortStreaming(in: threadID)
    #expect(store.isStreaming(for: threadID) == false)

    let countAfterAbort = store.items(for: threadID).count
    for item in store.items(for: threadID) {
        switch item {
        case .thought(let thought):
            #expect(thought.isLive == false)
        case .toolCall(let tool):
            #expect(tool.phase != .running)
        case .assistantMessage(let message):
            #expect(message.isStreaming == false)
        case .userMessage:
            break
        }
    }

    try await Task.sleep(for: .milliseconds(350))
    #expect(store.items(for: threadID).count == countAfterAbort)
}

@Test("ConversationScrollEngine handles send-to-top, cancellable compensation, and threshold follow")
func conversationScrollEngineSendAndFollow() {
    var engine = ConversationScrollEngine()
    engine.updateViewport(viewportHeight: 650, scrollTop: 300, isUserDriven: false, isActivelyDragging: false)
    _ = engine.updateBaseContentHeight(950, isUserInteracting: false)

    let sentID = UUID()
    engine.beginSend(userMessageID: sentID)
    _ = engine.updateBaseContentHeight(1020, isUserInteracting: false)
    let sendCommand = engine.handleSentBubbleLayout(messageID: sentID, bubbleTopY: 960)

    #expect(sendCommand == .scrollTo(y: 952, kind: .sendToTop))
    #expect(engine.ceilingScrollTop == 952)
    #expect(engine.compensationHeight == 582)

    engine.updateViewport(viewportHeight: 650, scrollTop: 952, isUserDriven: false, isActivelyDragging: false)

    let phaseACmd1 = engine.updateBaseContentHeight(1200, isUserInteracting: false)
    #expect(phaseACmd1 == nil)
    #expect(engine.compensationHeight == 402)

    let phaseACmd2 = engine.updateBaseContentHeight(1520, isUserInteracting: false)
    #expect(phaseACmd2 == nil)
    #expect(engine.compensationHeight == 82)

    let phaseBCmd = engine.updateBaseContentHeight(1580, isUserInteracting: false)
    #expect(phaseBCmd == .scrollTo(y: 1004, kind: .streamFollow))
    #expect(engine.ceilingScrollTop == 1004)
    #expect(engine.compensationHeight == 74)
    engine.updateViewport(viewportHeight: 650, scrollTop: 1004, isUserDriven: false, isActivelyDragging: false)

    engine.updateViewport(viewportHeight: 650, scrollTop: 1026, isUserDriven: true, isActivelyDragging: true)
    engine.updateViewport(viewportHeight: 650, scrollTop: 1004, isUserDriven: true, isActivelyDragging: false)
    #expect(engine.isFollowingTail == true)
    #expect(engine.compensationHeight == 74)

    engine.updateViewport(viewportHeight: 650, scrollTop: 954, isUserDriven: true, isActivelyDragging: true)
    #expect(engine.isFollowingTail == false)
    #expect(engine.ceilingScrollTop == 954)
    #expect(engine.compensationHeight == 24)

    engine.updateViewport(viewportHeight: 650, scrollTop: 850, isUserDriven: true, isActivelyDragging: true)
    #expect(engine.compensationHeight == 0)
    #expect(engine.ceilingScrollTop == 0)

    let whileReadingHistory = engine.updateBaseContentHeight(1640, isUserInteracting: false)
    #expect(whileReadingHistory == nil)
    #expect(engine.compensationHeight == 0)
    #expect(engine.ceilingScrollTop == 0)

    engine.updateViewport(viewportHeight: 650, scrollTop: 960, isUserDriven: true, isActivelyDragging: true)
    #expect(engine.isFollowingTail == true)

    let resumedCmd = engine.updateBaseContentHeight(1680, isUserInteracting: false)
    #expect(resumedCmd == .scrollTo(y: 1104, kind: .streamFollow))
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

    #expect(engine.updateBaseContentHeight(560, isUserInteracting: false) == nil)
    #expect(engine.compensationHeight == 0)

    let followCmd = engine.updateBaseContentHeight(610, isUserInteracting: false)
    #expect(followCmd == .scrollTo(y: 34, kind: .streamFollow))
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

    #expect(store.filteredGroups(matching: "   ").count == 2)

    let byModel = store.filteredGroups(matching: "deep")
    #expect(byModel.count == 1)
    #expect(byModel.first?.providerName == "Provider Alpha")
    #expect(byModel.first?.models.map(\.id) == ["alpha/deep"])

    let byProvider = store.filteredGroups(matching: "Alpha")
    #expect(byProvider.count == 1)
    #expect(byProvider.first?.models.map(\.id) == ["alpha/fast", "alpha/deep"])

    #expect(store.filteredGroups(matching: "nonexistent").isEmpty)

    store.selectModel("alpha/fast")
    #expect(store.selectedModelID == "alpha/fast")
    #expect(store.selectedModelName == "Alpha Fast")
}

@Test("ApprovalDemoKind matches every Spirit Web approval variant and ConversationStore resolves decisions")
@MainActor
func approvalDemoKeywordMatchingAndResolution() async throws {
    #expect(ApprovalDemoKind.match(in: "hook shell") == .hookShell)
    #expect(ApprovalDemoKind.match(in: "compound shell heredoc") == .compoundShell)
    #expect(ApprovalDemoKind.match(in: "shell") == .shell)
    #expect(ApprovalDemoKind.match(in: "hook read") == .hookReadFile)
    #expect(ApprovalDemoKind.match(in: "读取文件") == .readFile)
    #expect(ApprovalDemoKind.match(in: "ls") == .listDirectory)
    #expect(ApprovalDemoKind.match(in: "create file") == .createFile)
    #expect(ApprovalDemoKind.match(in: "编辑") == .editFile)
    #expect(ApprovalDemoKind.match(in: "删除") == .deleteFile)
    #expect(ApprovalDemoKind.match(in: "补丁") == .applyPatch)
    #expect(ApprovalDemoKind.match(in: "计划") == .createPlan)
    #expect(ApprovalDemoKind.match(in: "自动化") == .createAutomation)
    #expect(ApprovalDemoKind.match(in: "fetch") == .webFetch)
    #expect(ApprovalDemoKind.match(in: "mcp access") == .mcpAccess)
    #expect(ApprovalDemoKind.match(in: "mcp") == .mcpToolCall)
    #expect(ApprovalDemoKind.match(in: "hello normal chat") == nil)

    for kind in ApprovalDemoKind.allCases {
        let req = kind.buildRequest()
        #expect(!req.title.isEmpty)
        #expect(!req.toolName.isEmpty)
    }

    let store = ConversationStore()
    let threadID = UUID()
    store.sendMessage("read", in: threadID)
    for _ in 0..<40 where store.pendingApproval(for: threadID) == nil {
        try await Task.sleep(for: .milliseconds(50))
    }

    let pending = try #require(store.pendingApproval(for: threadID))
    #expect(pending.toolName == "read_file")
    #expect(pending.canAlwaysAllow == true)
    #expect(store.isStreaming(for: threadID) == false)

    store.resolveApproval(.guidance("Read only the first 5 lines"), in: threadID)
    #expect(store.pendingApproval(for: threadID) == nil)
    #expect(store.items(for: threadID).contains(where: {
        if case .userMessage(let msg) = $0 {
            return msg.text == "Read only the first 5 lines"
        }
        return false
    }))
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
                    pending = show ? ApprovalDemoKind.shell.buildRequest() : nil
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
    probe.showApproval?(true)
    try await Task.sleep(for: .milliseconds(350))

    let windowHeight = window.bounds.height
    let bottomSafeInset = window.safeAreaInsets.bottom

    #expect(
        probe.cardFrame.height > 260 && probe.cardFrame.height < 405,
        "Expected compact card height hugging 1-line command inside safeAreaBar, got frame=\(probe.cardFrame)"
    )
    #expect(
        probe.cardFrame.maxY <= windowHeight - bottomSafeInset + 2.0,
        "Approval card overflowed bottom of screen: cardFrame=\(probe.cardFrame), windowHeight=\(windowHeight), bottomSafeInset=\(bottomSafeInset)"
    )

    window.isHidden = true
}

@Test("QuestionFormState handles single-select, multi-select, custom answers, pagination, and store flow")
@MainActor
func pendingQuestionsFormAndStoreFlow() async throws {
    #expect(PendingQuestionsRequest.matchesDemoKeyword(in: "question") == true)
    #expect(PendingQuestionsRequest.matchesDemoKeyword(in: "Question please") == true)
    #expect(PendingQuestionsRequest.matchesDemoKeyword(in: "shell") == false)

    let request = PendingQuestionsRequest.demoSample()
    var state = QuestionFormState(request: request)
    #expect(state.currentIndex == 0)
    #expect(state.canGoPrevious == false)
    #expect(state.canGoNext == true)
    #expect(state.isLastQuestion == false)

    state.selectSingleOption("cozy", in: request.questions[0].id)
    state.selectSingleOption("compact", in: request.questions[0].id)
    #expect(state.isOptionSelected("cozy", in: request.questions[0]) == false)
    #expect(state.isOptionSelected("compact", in: request.questions[0]) == true)

    #expect(state.goToNext() == true)
    #expect(state.direction == .forward)
    #expect(state.currentIndex == 1)
    state.toggleMultiOption("approvals", in: request.questions[1].id)
    state.toggleMultiOption("questions", in: request.questions[1].id)
    state.setCustomText("Keyboard shortcuts", in: request.questions[1].id)
    #expect(state.isOptionSelected("approvals", in: request.questions[1]) == true)
    #expect(state.isOptionSelected("questions", in: request.questions[1]) == true)
    #expect(state.draft(for: request.questions[1].id).hasCustomAnswer == true)

    state.toggleMultiOption("approvals", in: request.questions[1].id)
    #expect(state.isOptionSelected("approvals", in: request.questions[1]) == false)

    #expect(state.goToNext() == true)
    #expect(state.isLastQuestion == true)
    #expect(state.goToPrevious() == true)
    #expect(state.direction == .backward)
    #expect(state.currentIndex == 1)

    let groups = state.buildAnswerGroups()
    #expect(groups.count == 3)
    #expect(groups[0].answers == ["Compact"])
    #expect(groups[1].answers == ["Question Forms", "Keyboard shortcuts"])

    let store = ConversationStore()
    let threadID = UUID()
    store.sendMessage("question", in: threadID)
    for _ in 0..<40 where store.pendingQuestions(for: threadID) == nil {
        try await Task.sleep(for: .milliseconds(50))
    }

    #expect(store.pendingQuestions(for: threadID) != nil)
    #expect(store.isStreaming(for: threadID) == false)

    store.submitQuestions(groups, in: threadID)
    #expect(store.pendingQuestions(for: threadID) == nil)
    #expect(store.items(for: threadID).contains(where: {
        if case .toolCall(let tool) = $0, case .askQuestions(let recorded) = tool.body {
            return recorded == groups
        }
        return false
    }))
}
