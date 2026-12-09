import Foundation
import Observation

@Observable
@MainActor
final class ConversationStore {
    static let showcaseThreadID = UUID(uuidString: "00000000-0000-4000-8000-000000000001")!
    private static let draftThreadKey = UUID(uuidString: "00000000-0000-4000-8000-000000000000")!

    private(set) var itemsByThreadID: [UUID: [ConversationItem]]
    private(set) var activeStreamingRunIDByThreadKey: [UUID: UUID] = [:]
    private(set) var pendingApprovalByThreadKey: [UUID: PendingApprovalRequest] = [:]
    private(set) var pendingQuestionsByThreadKey: [UUID: PendingQuestionsRequest] = [:]
    @ObservationIgnored private var activeDemoTasks: [UUID: Task<Void, Never>] = [:]

    init(itemsByThreadID: [UUID: [ConversationItem]] = [:]) {
        self.itemsByThreadID = itemsByThreadID
    }

    func items(for threadID: UUID?) -> [ConversationItem] {
        itemsByThreadID[key(for: threadID)] ?? []
    }

    func isStreaming(for threadID: UUID?) -> Bool {
        activeStreamingRunIDByThreadKey[key(for: threadID)] != nil
    }

    func pendingApproval(for threadID: UUID?) -> PendingApprovalRequest? {
        pendingApprovalByThreadKey[key(for: threadID)]
    }

    func pendingQuestions(for threadID: UUID?) -> PendingQuestionsRequest? {
        pendingQuestionsByThreadKey[key(for: threadID)]
    }

    func clearDraft() {
        let draftKey = Self.draftThreadKey
        activeDemoTasks[draftKey]?.cancel()
        activeDemoTasks[draftKey] = nil
        activeStreamingRunIDByThreadKey[draftKey] = nil
        pendingApprovalByThreadKey[draftKey] = nil
        pendingQuestionsByThreadKey[draftKey] = nil
        itemsByThreadID[draftKey] = []
    }

    func abortStreaming(in threadID: UUID?) {
        let storageKey = key(for: threadID)
        activeDemoTasks[storageKey]?.cancel()
        activeDemoTasks[storageKey] = nil
        activeStreamingRunIDByThreadKey[storageKey] = nil
        pendingApprovalByThreadKey[storageKey] = nil
        pendingQuestionsByThreadKey[storageKey] = nil
        settleInFlightItems(in: storageKey)
    }

    @discardableResult
    func sendMessage(_ rawText: String, in threadID: UUID?) -> UUID? {
        let trimmed = rawText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }

        let storageKey = key(for: threadID)
        activeDemoTasks[storageKey]?.cancel()
        pendingApprovalByThreadKey[storageKey] = nil
        pendingQuestionsByThreadKey[storageKey] = nil
        settleInFlightItems(in: storageKey)

        let userItem = UserMessageItem(text: trimmed, isNewlySent: true)
        append(.userMessage(userItem), to: storageKey)

        let runID = UUID()
        activeStreamingRunIDByThreadKey[storageKey] = runID

        if PendingQuestionsRequest.matchesDemoKeyword(in: trimmed) {
            let task = Task { [weak self] in
                guard let self else { return }
                defer {
                    if self.activeStreamingRunIDByThreadKey[storageKey] == runID {
                        self.activeStreamingRunIDByThreadKey[storageKey] = nil
                    }
                }
                await self.runDemoQuestionsRequest(in: storageKey)
            }
            activeDemoTasks[storageKey] = task
            return userItem.id
        }

        if let demoApprovalKind = ApprovalDemoKind.match(in: trimmed) {
            let task = Task { [weak self] in
                guard let self else { return }
                defer {
                    if self.activeStreamingRunIDByThreadKey[storageKey] == runID {
                        self.activeStreamingRunIDByThreadKey[storageKey] = nil
                    }
                }
                await self.runDemoApprovalRequest(kind: demoApprovalKind, in: storageKey)
            }
            activeDemoTasks[storageKey] = task
            return userItem.id
        }

        let task = Task { [weak self] in
            guard let self else { return }
            defer {
                if self.activeStreamingRunIDByThreadKey[storageKey] == runID {
                    self.activeStreamingRunIDByThreadKey[storageKey] = nil
                }
            }
            await self.runDemoReply(for: trimmed, in: storageKey)
        }
        activeDemoTasks[storageKey] = task
        return userItem.id
    }

    func resolveApproval(_ decision: ApprovalDecision, in threadID: UUID?) {
        let storageKey = key(for: threadID)
        guard let pending = pendingApprovalByThreadKey.removeValue(forKey: storageKey) else {
            return
        }

        activeDemoTasks[storageKey]?.cancel()
        settleInFlightItems(in: storageKey)

        if case .guidance(let guidance) = decision {
            let trimmed = guidance.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty {
                append(.userMessage(UserMessageItem(text: trimmed, isNewlySent: true)), to: storageKey)
            }
        }

        let runID = UUID()
        activeStreamingRunIDByThreadKey[storageKey] = runID

        let task = Task { [weak self] in
            guard let self else { return }
            defer {
                if self.activeStreamingRunIDByThreadKey[storageKey] == runID {
                    self.activeStreamingRunIDByThreadKey[storageKey] = nil
                }
            }
            await self.runDemoApprovalResolution(for: pending, decision: decision, in: storageKey)
        }
        activeDemoTasks[storageKey] = task
    }

    func submitQuestions(_ answerGroups: [AskQuestionAnswerGroup], in threadID: UUID?) {
        let storageKey = key(for: threadID)
        guard pendingQuestionsByThreadKey.removeValue(forKey: storageKey) != nil else {
            return
        }

        activeDemoTasks[storageKey]?.cancel()
        settleInFlightItems(in: storageKey)

        let countLabel = answerGroups.count == 1 ? "1 question" : "\(answerGroups.count) questions"
        append(
            .toolCall(
                ToolCallItem(
                    toolName: "ask_questions",
                    phase: .succeeded,
                    runningHeadlineKey: "tool.ask_questions_running",
                    finishedHeadlineKey: "tool.ask_questions_succeeded",
                    detail: countLabel,
                    body: .askQuestions(groups: answerGroups),
                    isNewlyArrived: true
                )
            ),
            to: storageKey
        )

        let runID = UUID()
        activeStreamingRunIDByThreadKey[storageKey] = runID
        let task = Task { [weak self] in
            guard let self else { return }
            defer {
                if self.activeStreamingRunIDByThreadKey[storageKey] == runID {
                    self.activeStreamingRunIDByThreadKey[storageKey] = nil
                }
            }
            let answeredCount = answerGroups.filter { !$0.answers.isEmpty }.count
            let reply = answeredCount > 0
                ? "Thanks — recorded your answers across **\(answeredCount)/\(answerGroups.count)** questions. Tap the `Asked` card above anytime to review them."
                : "Received your submission with no selected options. Proceeding with the default setup."
            await self.streamShortReply(reply, in: storageKey)
        }
        activeDemoTasks[storageKey] = task
    }

    func skipQuestions(in threadID: UUID?) {
        let storageKey = key(for: threadID)
        guard pendingQuestionsByThreadKey.removeValue(forKey: storageKey) != nil else {
            return
        }

        activeDemoTasks[storageKey]?.cancel()
        settleInFlightItems(in: storageKey)

        let runID = UUID()
        activeStreamingRunIDByThreadKey[storageKey] = runID
        let task = Task { [weak self] in
            guard let self else { return }
            defer {
                if self.activeStreamingRunIDByThreadKey[storageKey] == runID {
                    self.activeStreamingRunIDByThreadKey[storageKey] = nil
                }
            }
            await self.streamShortReply(
                "Skipped the questions — I will proceed with sensible defaults and you can adjust anytime.",
                in: storageKey
            )
        }
        activeDemoTasks[storageKey] = task
    }

    private func key(for threadID: UUID?) -> UUID {
        threadID ?? Self.draftThreadKey
    }

    private func append(_ item: ConversationItem, to storageKey: UUID) {
        var list = itemsByThreadID[storageKey] ?? []
        list.append(item)
        itemsByThreadID[storageKey] = list
    }

    private func updateItem(id: UUID, in storageKey: UUID, mutate: (inout ConversationItem) -> Void) {
        guard var list = itemsByThreadID[storageKey],
              let index = list.firstIndex(where: { $0.id == id })
        else {
            return
        }
        mutate(&list[index])
        itemsByThreadID[storageKey] = list
    }

    private func settleInFlightItems(in storageKey: UUID) {
        guard var list = itemsByThreadID[storageKey] else { return }
        var didChange = false

        for index in list.indices {
            switch list[index] {
            case .thought(var thought) where thought.isLive:
                thought.isLive = false
                list[index] = .thought(thought)
                didChange = true

            case .toolCall(var tool) where tool.phase == .running:
                tool.phase = .failed
                list[index] = .toolCall(tool)
                didChange = true

            case .assistantMessage(var message) where message.isStreaming:
                message.isStreaming = false
                list[index] = .assistantMessage(message)
                didChange = true

            default:
                break
            }
        }

        if didChange {
            itemsByThreadID[storageKey] = list
        }
    }

    // MARK: - Demo Questions Flow

    private func runDemoQuestionsRequest(in storageKey: UUID) async {
        try? await Task.sleep(for: .milliseconds(220))
        guard !Task.isCancelled else { return }

        let thoughtID = UUID()
        append(
            .thought(
                ThoughtItem(
                    id: thoughtID,
                    text: "Before proceeding, I want to clarify a few preferences using a quick multi-step question form.",
                    isLive: true,
                    isNewlyArrived: true
                )
            ),
            to: storageKey
        )

        try? await Task.sleep(for: .milliseconds(220))
        guard !Task.isCancelled else { return }

        updateItem(id: thoughtID, in: storageKey) { item in
            if case .thought(var thought) = item {
                thought.isLive = false
                item = .thought(thought)
            }
        }

        pendingQuestionsByThreadKey[storageKey] = PendingQuestionsRequest.demoSample()
    }

    private func streamShortReply(_ markdown: String, in storageKey: UUID) async {
        try? await Task.sleep(for: .milliseconds(160))
        guard !Task.isCancelled else { return }

        let assistantID = UUID()
        append(
            .assistantMessage(
                AssistantMessageItem(id: assistantID, markdown: "", isStreaming: true)
            ),
            to: storageKey
        )

        let tokens = Self.splitIntoStreamingTokens(markdown)
        var accumulated = ""
        for token in tokens {
            guard !Task.isCancelled else { return }
            accumulated += token
            let snapshot = accumulated
            updateItem(id: assistantID, in: storageKey) { item in
                if case .assistantMessage(var msg) = item {
                    msg.markdown = snapshot
                    item = .assistantMessage(msg)
                }
            }
            try? await Task.sleep(for: .milliseconds(22))
        }

        guard !Task.isCancelled else { return }
        updateItem(id: assistantID, in: storageKey) { item in
            if case .assistantMessage(var msg) = item {
                msg.isStreaming = false
                item = .assistantMessage(msg)
            }
        }
    }

    // MARK: - Demo Approval Flow

    private func runDemoApprovalRequest(kind: ApprovalDemoKind, in storageKey: UUID) async {
        try? await Task.sleep(for: .milliseconds(220))
        guard !Task.isCancelled else { return }

        let thoughtID = UUID()
        append(
            .thought(
                ThoughtItem(
                    id: thoughtID,
                    text: "Preparing `\(kind.buildRequest().toolName)` and requesting your approval before running it.",
                    isLive: true,
                    isNewlyArrived: true
                )
            ),
            to: storageKey
        )

        try? await Task.sleep(for: .milliseconds(240))
        guard !Task.isCancelled else { return }

        updateItem(id: thoughtID, in: storageKey) { item in
            if case .thought(var thought) = item {
                thought.isLive = false
                item = .thought(thought)
            }
        }

        pendingApprovalByThreadKey[storageKey] = kind.buildRequest()
    }

    private func runDemoApprovalResolution(
        for request: PendingApprovalRequest,
        decision: ApprovalDecision,
        in storageKey: UUID
    ) async {
        try? await Task.sleep(for: .milliseconds(160))
        guard !Task.isCancelled else { return }

        let replyMarkdown: String
        switch decision {
        case .allow:
            replyMarkdown = "Approved **\(request.title)** (`\(request.toolName)`). The simulated action completed cleanly."
        case .alwaysAllow:
            replyMarkdown = "Saved **Always Allow** for **\(request.title)** (`\(request.toolName)`) and completed the simulated action."
        case .deny:
            replyMarkdown = "Understood — skipped **\(request.title)** (`\(request.toolName)`). Let me know if you want to take a different approach."
        case .guidance(let note):
            replyMarkdown = "Got your guidance (“\(note)”). I skipped **\(request.title)** and will adjust the next step accordingly."
        }

        let assistantID = UUID()
        append(
            .assistantMessage(
                AssistantMessageItem(id: assistantID, markdown: "", isStreaming: true)
            ),
            to: storageKey
        )

        let tokens = Self.splitIntoStreamingTokens(replyMarkdown)
        var accumulated = ""
        for token in tokens {
            guard !Task.isCancelled else { return }
            accumulated += token
            let snapshot = accumulated
            updateItem(id: assistantID, in: storageKey) { item in
                if case .assistantMessage(var msg) = item {
                    msg.markdown = snapshot
                    item = .assistantMessage(msg)
                }
            }
            try? await Task.sleep(for: .milliseconds(22))
        }

        guard !Task.isCancelled else { return }
        updateItem(id: assistantID, in: storageKey) { item in
            if case .assistantMessage(var msg) = item {
                msg.isStreaming = false
                item = .assistantMessage(msg)
            }
        }
    }

    // MARK: - Demo Streaming Turn

    private func runDemoReply(for prompt: String, in storageKey: UUID) async {
        do {
            try await Task.sleep(for: .milliseconds(260))
        } catch {
            return
        }

        // 1. Live Thought streaming
        let thoughtID = UUID()
        append(
            .thought(
                ThoughtItem(
                    id: thoughtID,
                    text: "",
                    isLive: true,
                    isNewlyArrived: true
                )
            ),
            to: storageKey
        )

        let thoughtSegments = [
            "Inspecting the workspace structure and relevant conversation components first. ",
            "I will read `README.md`, run a quick Code Mode batch to locate and update the target configuration, ",
            "and verify everything with a local test pass before summarizing the findings."
        ]

        for segment in thoughtSegments {
            guard !Task.isCancelled else { return }
            updateItem(id: thoughtID, in: storageKey) { item in
                if case .thought(var thought) = item {
                    thought.text += segment
                    item = .thought(thought)
                }
            }
            try? await Task.sleep(for: .milliseconds(240))
        }

        guard !Task.isCancelled else { return }
        updateItem(id: thoughtID, in: storageKey) { item in
            if case .thought(var thought) = item {
                thought.isLive = false
                item = .thought(thought)
            }
        }

        try? await Task.sleep(for: .milliseconds(160))
        guard !Task.isCancelled else { return }

        // 2. Tool 1: Read README.md
        let readToolID = UUID()
        append(
            .toolCall(
                ToolCallItem(
                    id: readToolID,
                    toolName: "read_file",
                    phase: .running,
                    runningHeadlineKey: "tool.read_running",
                    finishedHeadlineKey: "tool.read_succeeded",
                    detail: "README.md",
                    body: .readFile(
                        path: "README.md",
                        lineRange: "L1–L18",
                        content: """
                        # Spirit iOS

                        Native SwiftUI client for Spirit, connecting to a Spirit host through Remote Control.

                        ## Architecture
                        - `Spirit/`: SwiftUI app entry point, navigation drawer, conversation stream, and Liquid Glass controls.
                        - `Packages/SpiritCore`: Pure-Swift domain state, pairing parser, and transport protocol.
                        """
                    ),
                    isNewlyArrived: true
                )
            ),
            to: storageKey
        )

        try? await Task.sleep(for: .milliseconds(420))
        guard !Task.isCancelled else { return }
        updateItem(id: readToolID, in: storageKey) { item in
            if case .toolCall(var tool) = item {
                tool.phase = .succeeded
                item = .toolCall(tool)
            }
        }

        try? await Task.sleep(for: .milliseconds(140))
        guard !Task.isCancelled else { return }

        // 3. Tool 2: Foreground Code Mode Execute unwrapped into the unified process group
        let executeToolID = UUID()
        let executeCallID = executeToolID.uuidString
        append(
            .toolCall(
                ToolCallItem(
                    id: executeToolID,
                    toolName: "execute",
                    toolCallID: executeCallID,
                    phase: .running,
                    runningHeadlineKey: "tool.execute_running",
                    finishedHeadlineKey: "tool.execute_succeeded",
                    body: .execute(output: nil),
                    isNewlyArrived: true
                )
            ),
            to: storageKey
        )

        try? await Task.sleep(for: .milliseconds(220))
        guard !Task.isCancelled else { return }

        append(
            .toolCall(
                ToolCallItem(
                    toolName: "grep",
                    parentToolCallID: executeCallID,
                    phase: .succeeded,
                    runningHeadlineKey: "tool.search_running",
                    finishedHeadlineKey: "tool.search_succeeded",
                    detail: "ConversationStream in apps/ios/**",
                    body: .textOutput(
                        input: nil,
                        output: """
                        apps/ios/Spirit/Conversation/ConversationView.swift:42:  ConversationProcessGrouper.buildRenderItems(...)
                        apps/ios/Spirit/Conversation/ConversationStore.swift:18:  func sendMessage(_ rawText: String)
                        """
                    )
                )
            ),
            to: storageKey
        )

        try? await Task.sleep(for: .milliseconds(260))
        guard !Task.isCancelled else { return }

        append(
            .toolCall(
                ToolCallItem(
                    toolName: "edit_file",
                    parentToolCallID: executeCallID,
                    phase: .succeeded,
                    runningHeadlineKey: "tool.edit_running",
                    finishedHeadlineKey: "tool.edit_succeeded",
                    detail: "ConversationView.swift",
                    lineDelta: ToolLineDelta(added: 3, removed: 1),
                    body: .fileDiff(
                        path: "apps/ios/Spirit/Conversation/ConversationView.swift",
                        lines: [
                            DiffLine(kind: .hunk, text: "@@ -36,4 +36,6 @@"),
                            DiffLine(kind: .context, text: "            ScrollView {"),
                            DiffLine(kind: .removed, text: "-                Color.clear.frame(height: 1)"),
                            DiffLine(kind: .added, text: "+                ProcessGroupCardView("),
                            DiffLine(kind: .added, text: "+                    group: group, items: currentItems"),
                            DiffLine(kind: .added, text: "+                )"),
                            DiffLine(kind: .context, text: "            }"),
                        ]
                    )
                )
            ),
            to: storageKey
        )

        try? await Task.sleep(for: .milliseconds(160))
        guard !Task.isCancelled else { return }
        updateItem(id: executeToolID, in: storageKey) { item in
            if case .toolCall(var tool) = item {
                tool.phase = .succeeded
                item = .toolCall(tool)
            }
        }

        try? await Task.sleep(for: .milliseconds(160))
        guard !Task.isCancelled else { return }

        // 4. Streaming Markdown Assistant Reply
        let assistantID = UUID()
        append(
            .assistantMessage(
                AssistantMessageItem(id: assistantID, markdown: "", isStreaming: true)
            ),
            to: storageKey
        )

        let fullMarkdown = """
        Here is a quick walkthrough of how the native conversation stream handles **“\(prompt)”** and mirrors Spirit Web’s structure on iOS.

        ### Key Highlights

        - **Neutral user bubbles**: Right-aligned rounded cards using iOS semantic fills (`secondarySystemFill`) that rise from beneath the Liquid Glass composer on send.
        - **Unified process groups**: Adjacent foreground Code Mode runs, interleaved thoughts, and regular tools merge into a single collapsed summary showing direct category counts (such as `2 Explored, 1 Edited`) without an `Executed` prefix.
        - **Flat chronological expansion**: Tap any process group or tool header to inspect every thought and tool call inline—disclosure arrows only appear once expanded so long threads stay calm and readable.

        ```swift
        struct StreamingRevealTextRenderer: TextRenderer {
            var revealedCount: Double
            var animatableData: Double {
                get { revealedCount }
                set { revealedCount = newValue }
            }
        }
        ```

        > Tap the process summary above to expand the interleaved thought and tool calls flat in chronological order.

        Everything is running locally with demo data for now; once we wire up Remote Control RPC, the exact same timeline components will stream live host events directly.
        """

        let tokens = Self.splitIntoStreamingTokens(fullMarkdown)
        var accumulated = ""
        for token in tokens {
            guard !Task.isCancelled else { return }
            accumulated += token
            let snapshot = accumulated
            updateItem(id: assistantID, in: storageKey) { item in
                if case .assistantMessage(var msg) = item {
                    msg.markdown = snapshot
                    item = .assistantMessage(msg)
                }
            }
            let delayMs = token.contains("\n") ? 48 : 26
            try? await Task.sleep(for: .milliseconds(delayMs))
        }

        guard !Task.isCancelled else { return }
        updateItem(id: assistantID, in: storageKey) { item in
            if case .assistantMessage(var msg) = item {
                msg.isStreaming = false
                item = .assistantMessage(msg)
            }
        }
    }

    private static func splitIntoStreamingTokens(_ text: String) -> [String] {
        var result: [String] = []
        var current = ""
        for char in text {
            current.append(char)
            if char == " " || char == "\n" || current.count >= 6 {
                result.append(current)
                current = ""
            }
        }
        if !current.isEmpty {
            result.append(current)
        }
        return result
    }

    // MARK: - Always-Pinned Showcase Thread

    static func previewSample() -> ConversationStore {
        ConversationStore(itemsByThreadID: [
            showcaseThreadID: buildShowcaseItems(),
        ])
    }

    static func buildShowcaseItems() -> [ConversationItem] {
        let foregroundExecuteID = UUID()
        let foregroundExecuteCallID = foregroundExecuteID.uuidString
        let backgroundExecuteID = UUID()
        let backgroundExecuteCallID = backgroundExecuteID.uuidString

        return [
            .userMessage(
                UserMessageItem(
                    text: "Show me all native Spirit iOS tool cards, unified Process Groups, Ask Questions, and Markdown rendering."
                )
            ),
            .thought(
                ThoughtItem(
                    text: """
                    Preparing a complete gallery of every tool call surface supported by Spirit Web, adapted for native iOS:

                    - **File tools**: `read_file`, `create_file`, `edit_file`, `delete_file`
                    - **Workspace discovery & shell**: `grep`, `glob`, `ls`, `shell`, `get_diagnostics`
                    - **Unified Process Groups**: adjacent foreground Code Mode runs unwrap and merge with thoughts and regular tools under aggregated category counts
                    - **Interactive & integrations**: `ask_questions`, MCP `tool_call`, `web_fetch`, and dreams
                    """,
                    isLive: false
                )
            ),
            .toolCall(
                ToolCallItem(
                    toolName: "read_file",
                    phase: .succeeded,
                    runningHeadlineKey: "tool.read_running",
                    finishedHeadlineKey: "tool.read_succeeded",
                    detail: "README.md · L1–L14",
                    body: .readFile(
                        path: "apps/ios/README.md",
                        lineRange: "L1–L14",
                        content: """
                        # Spirit iOS

                        Native SwiftUI client for Spirit, connecting to a Spirit host through Remote Control.

                        ## Structure
                        - `Spirit.xcodeproj`: Synchronized folder groups (`Spirit/`, `SpiritTests/`).
                        - `Packages/SpiritCore`: Pure-Swift domain logic and unit tests.
                        """
                    )
                )
            ),
            .toolCall(
                ToolCallItem(
                    toolName: "grep",
                    phase: .succeeded,
                    runningHeadlineKey: "tool.search_running",
                    finishedHeadlineKey: "tool.search_succeeded",
                    detail: "scrollEdgeEffectStyle in apps/ios/**",
                    body: .textOutput(
                        input: nil,
                        output: """
                        apps/ios/Spirit/Sidebar/SidebarView.swift:92:        .scrollEdgeEffectStyle(.soft, for: [.top, .bottom])
                        apps/ios/Spirit/Conversation/ConversationView.swift:83:            .scrollEdgeEffectStyle(.soft, for: [.top, .bottom])
                        """
                    )
                )
            ),
            .toolCall(
                ToolCallItem(
                    toolName: "glob",
                    phase: .succeeded,
                    runningHeadlineKey: "tool.match_running",
                    finishedHeadlineKey: "tool.match_succeeded",
                    detail: "apps/ios/Spirit/**/*.swift",
                    body: .textOutput(
                        input: nil,
                        output: """
                        apps/ios/Spirit/ContentView.swift
                        apps/ios/Spirit/Conversation/ConversationView.swift
                        apps/ios/Spirit/Conversation/ConversationComposerView.swift
                        apps/ios/Spirit/Navigation/SidebarDrawerContainer.swift
                        apps/ios/Spirit/Sidebar/SidebarView.swift
                        """
                    )
                )
            ),
            .toolCall(
                ToolCallItem(
                    toolName: "ls",
                    phase: .succeeded,
                    runningHeadlineKey: "tool.ls_running",
                    finishedHeadlineKey: "tool.ls_succeeded",
                    detail: "apps/ios/Spirit",
                    body: .textOutput(
                        input: nil,
                        output: """
                        directories: 5
                        files: 3

                        Brand/
                        Conversation/
                        Navigation/
                        Pairing/
                        Settings/
                        Sidebar/
                        """
                    )
                )
            ),
            .toolCall(
                ToolCallItem(
                    toolName: "shell",
                    phase: .succeeded,
                    runningHeadlineKey: "tool.run_shell_running",
                    finishedHeadlineKey: "tool.run_shell_succeeded",
                    detail: "Run SpiritCore tests · swift test",
                    body: .shell(
                        command: "swift test --package-path apps/ios/Packages/SpiritCore",
                        output: """
                        Building for debugging...
                        Build complete! (0.42s)
                        Test Suite 'All tests' passed.
                        Executed 5 tests, with 0 failures in 0.008 seconds.
                        """,
                        exitCode: 0
                    )
                )
            ),
            .toolCall(
                ToolCallItem(
                    toolName: "create_file",
                    phase: .succeeded,
                    runningHeadlineKey: "tool.create_running",
                    finishedHeadlineKey: "tool.create_succeeded",
                    detail: "docs/ios-timeline-notes.md",
                    lineDelta: ToolLineDelta(added: 5, removed: 0),
                    body: .fileDiff(
                        path: "docs/ios-timeline-notes.md",
                        lines: [
                            DiffLine(kind: .added, text: "+# iOS Timeline Notes"),
                            DiffLine(kind: .added, text: "+"),
                            DiffLine(kind: .added, text: "+- Keep collapsed tool rows chevron-free."),
                            DiffLine(kind: .added, text: "+- Merge foreground Code Mode runs into unified process groups."),
                            DiffLine(kind: .added, text: "+- Expand flat in chronological order without raw script display."),
                        ]
                    )
                )
            ),
            .toolCall(
                ToolCallItem(
                    toolName: "edit_file",
                    phase: .succeeded,
                    runningHeadlineKey: "tool.edit_running",
                    finishedHeadlineKey: "tool.edit_succeeded",
                    detail: "ConversationComposerView.swift",
                    lineDelta: ToolLineDelta(added: 3, removed: 1),
                    body: .fileDiff(
                        path: "apps/ios/Spirit/Conversation/ConversationComposerView.swift",
                        lines: [
                            DiffLine(kind: .hunk, text: "@@ -88,4 +88,6 @@"),
                            DiffLine(kind: .context, text: "        let glassEffect = UIGlassEffect(style: .regular)"),
                            DiffLine(kind: .removed, text: "-        glassEffect.isInteractive = false"),
                            DiffLine(kind: .added, text: "+        glassEffect.isInteractive = true"),
                            DiffLine(kind: .added, text: "+        effectView.cornerConfiguration = .capsule(maximumRadius: 24)"),
                            DiffLine(kind: .context, text: "        return effectView"),
                        ]
                    )
                )
            ),
            .toolCall(
                ToolCallItem(
                    toolName: "delete_file",
                    phase: .succeeded,
                    runningHeadlineKey: "tool.delete_running",
                    finishedHeadlineKey: "tool.delete_succeeded",
                    detail: "tmp/scratch-render.log",
                    lineDelta: ToolLineDelta(added: 0, removed: 3),
                    body: .fileDiff(
                        path: "tmp/scratch-render.log",
                        lines: [
                            DiffLine(kind: .removed, text: "-[10:01:02] frame ok"),
                            DiffLine(kind: .removed, text: "-[10:01:03] frame ok"),
                            DiffLine(kind: .removed, text: "-[10:01:04] cleanup"),
                        ]
                    )
                )
            ),
            .toolCall(
                ToolCallItem(
                    toolName: "get_diagnostics",
                    phase: .succeeded,
                    runningHeadlineKey: "tool.diagnostics_running",
                    finishedHeadlineKey: "tool.diagnostics_succeeded",
                    detail: "ConversationView.swift",
                    resultDetailKey: "tool.diagnostics_no_issues",
                    body: .diagnostics(output: "No errors or warnings")
                )
            ),
            .toolCall(
                ToolCallItem(
                    toolName: "get_diagnostics",
                    phase: .succeeded,
                    runningHeadlineKey: "tool.diagnostics_running",
                    finishedHeadlineKey: "tool.diagnostics_succeeded",
                    detail: "SidebarDrawerContainer.swift",
                    resultDetailText: "2 issues",
                    body: .diagnostics(
                        output: """
                        Diagnostics for SidebarDrawerContainer.swift (2 shown):
                        error: Value of type 'ConcentricRectangle' has no member 'strokeBorder'
                        warning: Immutable value 'previousOffset' was never used
                        """
                    )
                )
            ),
            .toolCall(
                ToolCallItem(
                    toolName: "get_diagnostics",
                    phase: .failed,
                    runningHeadlineKey: "tool.diagnostics_running",
                    finishedHeadlineKey: "tool.diagnostics_succeeded",
                    detail: "SpiritCore",
                    resultDetailText: "Language server timed out",
                    resultDetailFailed: true,
                    body: .diagnostics(
                        output: "[tool error] diagnostics timed out after 4000 ms waiting for sourcekit-lsp"
                    )
                )
            ),
            // Foreground Code Mode execute — unwrapped flat into the surrounding process group
            .toolCall(
                ToolCallItem(
                    id: foregroundExecuteID,
                    toolName: "execute",
                    toolCallID: foregroundExecuteCallID,
                    phase: .succeeded,
                    runningHeadlineKey: "tool.execute_running",
                    finishedHeadlineKey: "tool.execute_succeeded",
                    body: .execute(output: "{\n  \"packageLines\": 9,\n  \"references\": 2\n}")
                )
            ),
            .toolCall(
                ToolCallItem(
                    toolName: "read_file",
                    parentToolCallID: foregroundExecuteCallID,
                    phase: .succeeded,
                    runningHeadlineKey: "tool.read_running",
                    finishedHeadlineKey: "tool.read_succeeded",
                    detail: "Package.swift",
                    body: .readFile(
                        path: "apps/ios/Packages/SpiritCore/Package.swift",
                        lineRange: "L1–L18",
                        content: """
                        // swift-tools-version: 6.0
                        import PackageDescription

                        let package = Package(
                            name: "SpiritCore",
                            platforms: [.iOS(.v18), .macOS(.v15)],
                            products: [.library(name: "SpiritCore", targets: ["SpiritCore"])],
                            targets: [.target(name: "SpiritCore")]
                        )
                        """
                    )
                )
            ),
            .toolCall(
                ToolCallItem(
                    toolName: "grep",
                    parentToolCallID: foregroundExecuteCallID,
                    phase: .succeeded,
                    runningHeadlineKey: "tool.search_running",
                    finishedHeadlineKey: "tool.search_succeeded",
                    detail: "RemoteControlPairing in apps/ios/**",
                    body: .textOutput(
                        input: nil,
                        output: """
                        apps/ios/Packages/SpiritCore/Sources/SpiritCore/RemoteControlPairing.swift:4: public struct RemoteControlPairing
                        apps/ios/Packages/SpiritCore/Tests/SpiritCoreTests/RemoteControlPairingTests.swift:6: let parsed = try RemoteControlPairing.parse(url)
                        """
                    )
                )
            ),
            .toolCall(
                ToolCallItem(
                    toolName: "edit_file",
                    parentToolCallID: foregroundExecuteCallID,
                    phase: .succeeded,
                    runningHeadlineKey: "tool.edit_running",
                    finishedHeadlineKey: "tool.edit_succeeded",
                    detail: "ConversationView.swift",
                    lineDelta: ToolLineDelta(added: 2, removed: 1),
                    body: .fileDiff(
                        path: "apps/ios/Spirit/Conversation/ConversationView.swift",
                        lines: [
                            DiffLine(kind: .hunk, text: "@@ -48,3 +48,4 @@"),
                            DiffLine(kind: .context, text: "            .scrollDismissesKeyboard(.interactively)"),
                            DiffLine(kind: .removed, text: "-            .safeAreaInset(edge: .bottom) {"),
                            DiffLine(kind: .added, text: "+            .safeAreaBar(edge: .bottom, spacing: 0) {"),
                            DiffLine(kind: .added, text: "+                ConversationComposerView(text: $composerText)"),
                            DiffLine(kind: .context, text: "            }"),
                        ]
                    )
                )
            ),
            .toolCall(
                ToolCallItem(
                    toolName: "ask_questions",
                    phase: .succeeded,
                    runningHeadlineKey: "tool.ask_questions_running",
                    finishedHeadlineKey: "tool.ask_questions_succeeded",
                    detail: "3 questions",
                    body: .askQuestions(
                        groups: [
                            AskQuestionAnswerGroup(
                                question: "How should tool details expand in the mobile timeline?",
                                answers: ["Inline flat expansion"]
                            ),
                            AskQuestionAnswerGroup(
                                question: "Which visual touches should be enabled?",
                                answers: ["Soft progressive edge blur", "Blur-fade card reveal"]
                            ),
                            AskQuestionAnswerGroup(
                                question: "Optional follow-up note",
                                answers: []
                            ),
                        ]
                    )
                )
            ),
            .toolCall(
                ToolCallItem(
                    toolName: "tool_call",
                    phase: .succeeded,
                    runningHeadlineKey: "tool.lazy_call_running",
                    finishedHeadlineKey: "tool.lazy_call_succeeded",
                    detail: "notes / search_notes",
                    body: .mcpTool(
                        server: "notes",
                        toolName: "search_notes",
                        inputJSON: """
                        {
                          "query": "Liquid Glass composer",
                          "limit": 5
                        }
                        """,
                        output: """
                        {
                          "results": [
                            { "id": "n-12", "title": "iOS 26 Composer Morph Notes" },
                            { "id": "n-19", "title": "Scroll Edge Effect Findings" }
                          ]
                        }
                        """
                    )
                )
            ),
            .toolCall(
                ToolCallItem(
                    toolName: "web_fetch",
                    phase: .succeeded,
                    runningHeadlineKey: "tool.fetch_running",
                    finishedHeadlineKey: "tool.fetch_succeeded",
                    detail: "https://example.com/docs/timeline-spec",
                    body: .textOutput(
                        input: nil,
                        output: """
                        Timeline Specification

                        Collapsed tool headers remain calm and monochromatic; tapping any card reveals structured details inline.
                        """
                    )
                )
            ),
            .toolCall(
                ToolCallItem(
                    toolName: "dream_read",
                    phase: .succeeded,
                    runningHeadlineKey: "tool.dream_read_running",
                    finishedHeadlineKey: "tool.dream_read_succeeded",
                    detail: "ios-conversation-polish",
                    body: .textOutput(
                        input: nil,
                        output: """
                        # iOS Conversation Polish

                        - Show disclosure chevrons only while expanded.
                        - Merge foreground Code Mode runs into unified process groups with direct category count headers.
                        """
                    )
                )
            ),
            .assistantMessage(
                AssistantMessageItem(
                    markdown: """
                    All **Spirit Web** tool card types are displayed above inside a unified **Process Group**.

                    ## Included Surfaces

                    1. **Unified Process Groups** — Adjacent foreground Code Mode runs, interleaved thoughts, and regular tools merge under aggregated category counts (without an `Executed` prefix) and expand flat in chronological order.
                    2. **File & Diff Tools** — `Read`, `Created`, `Edited`, and `Deleted` with line-delta badges (`+N -M`) and color-coded diff rows.
                    3. **Structured Cards** — `Ask Questions` Q/A groups, `Diagnostics` status tiers, `Shell` output, and `MCP` Input/Output blocks.

                    | Surface | Collapsed | Expanded |
                    | --- | --- | --- |
                    | Process Group | Category counts, no arrow | Flat chronological thoughts & tools |
                    | Standalone Execute | Child counts or output status | Flat child tools or output only |
                    | Tool Call | Header + Detail contrast | Inline detail card + arrow |

                    > Tap the process summary above to expand every tool card inline.
                    """,
                    isStreaming: false
                )
            ),
            // Turn 2: Standalone backgrounded execute card (stays outside linear process groups)
            .userMessage(
                UserMessageItem(
                    text: "Show a standalone background Code Mode task as well."
                )
            ),
            .toolCall(
                ToolCallItem(
                    id: backgroundExecuteID,
                    toolName: "execute",
                    toolCallID: backgroundExecuteCallID,
                    phase: .succeeded,
                    runningHeadlineKey: "tool.execute_running",
                    finishedHeadlineKey: "tool.execute_succeeded",
                    body: .execute(output: nil),
                    isBackgroundTask: true
                )
            ),
            .toolCall(
                ToolCallItem(
                    toolName: "grep",
                    parentToolCallID: backgroundExecuteCallID,
                    phase: .succeeded,
                    runningHeadlineKey: "tool.search_running",
                    finishedHeadlineKey: "tool.search_succeeded",
                    detail: "ProcessSummaryFormatter in apps/ios/**",
                    body: .textOutput(
                        input: nil,
                        output: "apps/ios/Spirit/Conversation/ConversationProcessGroups.swift:145: enum ProcessSummaryFormatter"
                    )
                )
            ),
            .toolCall(
                ToolCallItem(
                    toolName: "edit_file",
                    parentToolCallID: backgroundExecuteCallID,
                    phase: .succeeded,
                    runningHeadlineKey: "tool.edit_running",
                    finishedHeadlineKey: "tool.edit_succeeded",
                    detail: "ProcessGroupCardView.swift",
                    lineDelta: ToolLineDelta(added: 4, removed: 0),
                    body: .fileDiff(
                        path: "apps/ios/Spirit/Conversation/ProcessGroupCardView.swift",
                        lines: [
                            DiffLine(kind: .added, text: "+struct StandaloneExecuteCardView: View {"),
                            DiffLine(kind: .added, text: "+    let tool: ToolCallItem"),
                            DiffLine(kind: .added, text: "+    let children: [ToolCallItem]"),
                            DiffLine(kind: .added, text: "+}"),
                        ]
                    )
                )
            ),
            .assistantMessage(
                AssistantMessageItem(
                    markdown: "Backgrounded Code Mode tasks remain standalone outside linear process groups, promoting their child category counts (`1 Explored, 1 Edited`) directly to the header without showing raw script source.",
                    isStreaming: false
                )
            ),
        ]
    }
}
