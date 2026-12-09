import Foundation

enum ProcessToolCategory: String, CaseIterable, Hashable, Sendable {
    case explore
    case view
    case create
    case edit
    case delete
    case ask
    case diagnose
    case generate
    case run
    case delegate
    case other

    static let defaultOrder: [ProcessToolCategory] = [
        .explore,
        .view,
        .create,
        .edit,
        .delete,
        .ask,
        .diagnose,
        .generate,
        .run,
        .delegate,
        .other,
    ]

    private static let exploreTools: Set<String> = [
        "read_file",
        "ls",
        "grep",
        "glob",
        "web_fetch",
        "web_search",
        "dream_read",
        "dream_list",
        "todo_list",
    ]

    private static let createTools: Set<String> = [
        "create_file",
        "create_plan",
        "create_automation",
    ]

    private static let editTools: Set<String> = [
        "edit_file",
        "todo_write",
        "dream_update",
        "dream_record",
    ]

    private static let deleteTools: Set<String> = [
        "delete_file",
        "dream_delete",
    ]

    static let hiddenToolNames: Set<String> = [
        "finish_task",
        "todo_write",
    ]

    static let excludedFromProcessGroupToolNames: Set<String> = hiddenToolNames.union(["subagent"])

    static func isCountable(_ tool: ToolCallItem) -> Bool {
        !hiddenToolNames.contains(tool.toolName) && tool.toolName != ConversationProcessGrouper.executeToolName
    }

    static func classify(_ tool: ToolCallItem) -> ProcessToolCategory {
        let name = tool.toolName
        if hiddenToolNames.contains(name) || name == ConversationProcessGrouper.executeToolName {
            return .other
        }
        if name == "subagent" { return .delegate }
        if name == "generate_image" || name == "generate_video" { return .generate }
        if name == "ask_questions" { return .ask }
        if name == "get_diagnostics" { return .diagnose }
        if name == "shell" { return .run }
        if exploreTools.contains(name) { return .explore }
        if name == "apply_patch" {
            if tool.finishedHeadlineKey == "tool.create_succeeded" || tool.runningHeadlineKey == "tool.create_running" {
                return .create
            }
            if tool.finishedHeadlineKey == "tool.delete_succeeded" || tool.runningHeadlineKey == "tool.delete_running" {
                return .delete
            }
            return .edit
        }
        if createTools.contains(name) { return .create }
        if editTools.contains(name) { return .edit }
        if deleteTools.contains(name) { return .delete }
        return .other
    }

    var oneLocalizationKey: String {
        switch self {
        case .explore: "process.explored_one"
        case .view: "process.viewed_one"
        case .create: "process.created_one"
        case .edit: "process.edited_one"
        case .delete: "process.deleted_one"
        case .ask: "process.asked_one"
        case .diagnose: "process.diagnosed_one"
        case .generate: "process.generated_one"
        case .run: "process.ran_one"
        case .delegate: "process.delegated_one"
        case .other: "process.other_one"
        }
    }

    var otherLocalizationKey: String {
        switch self {
        case .explore: "process.explored_other"
        case .view: "process.viewed_other"
        case .create: "process.created_other"
        case .edit: "process.edited_other"
        case .delete: "process.deleted_other"
        case .ask: "process.asked_other"
        case .diagnose: "process.diagnosed_other"
        case .generate: "process.generated_other"
        case .run: "process.ran_other"
        case .delegate: "process.delegated_other"
        case .other: "process.other_other"
        }
    }
}

struct ProcessToolCounts: Equatable, Sendable {
    var counts: [ProcessToolCategory: Int]

    init(counts: [ProcessToolCategory: Int] = [:]) {
        var initialized: [ProcessToolCategory: Int] = [:]
        for category in ProcessToolCategory.defaultOrder {
            initialized[category] = counts[category] ?? 0
        }
        self.counts = initialized
    }

    subscript(_ category: ProcessToolCategory) -> Int {
        get { counts[category] ?? 0 }
        set { counts[category] = newValue }
    }

    var hasAnyCount: Bool {
        counts.values.contains { $0 > 0 }
    }

    static func aggregate(_ tools: [ToolCallItem]) -> ProcessToolCounts {
        var result = ProcessToolCounts()
        for tool in tools {
            let category = ProcessToolCategory.classify(tool)
            result[category] += 1
        }
        return result
    }

    static func categoryOrder(for tools: [ToolCallItem]) -> [ProcessToolCategory] {
        var seen: Set<ProcessToolCategory> = []
        var order: [ProcessToolCategory] = []
        for tool in tools {
            let category = ProcessToolCategory.classify(tool)
            if seen.insert(category).inserted {
                order.append(category)
            }
        }
        return order
    }
}

enum ProcessSummaryFormatter {
    static let maxVisibleCategories = 3

    static func formatCategoryLabel(
        _ category: ProcessToolCategory,
        count: Int,
        bundle: Bundle = .main
    ) -> String {
        let key = count == 1 ? category.oneLocalizationKey : category.otherLocalizationKey
        let format = localizedString(key, bundle: bundle)
        return String(format: format, locale: Locale.current, Int64(count))
    }

    static func formatToolSummary(
        counts: ProcessToolCounts,
        categoryOrder: [ProcessToolCategory]? = nil,
        maxVisibleCategories: Int = maxVisibleCategories,
        bundle: Bundle = .main
    ) -> String {
        let baseOrder = categoryOrder ?? ProcessToolCategory.defaultOrder
        let activeCategories = baseOrder.filter { counts[$0] > 0 }
        guard !activeCategories.isEmpty else { return "" }

        let visibleCategories = activeCategories.prefix(maxVisibleCategories)
        let separator = localizedString("process.separator", bundle: bundle)
        let labels = visibleCategories.map { category in
            formatCategoryLabel(category, count: counts[category], bundle: bundle)
        }
        let summary = labels.joined(separator: separator)

        if activeCategories.count > maxVisibleCategories {
            let format = localizedString("process.summary_with_more", bundle: bundle)
            return String(format: format, locale: Locale.current, summary)
        }
        return summary
    }

    static func formatToolSummary(
        for tools: [ToolCallItem],
        maxVisibleCategories: Int = maxVisibleCategories,
        bundle: Bundle = .main
    ) -> String {
        let countable = tools.filter(ProcessToolCategory.isCountable)
        guard !countable.isEmpty else { return "" }
        let counts = ProcessToolCounts.aggregate(countable)
        let order = ProcessToolCounts.categoryOrder(for: countable)
        return formatToolSummary(
            counts: counts,
            categoryOrder: order,
            maxVisibleCategories: maxVisibleCategories,
            bundle: bundle
        )
    }

    static func formatGroupSummary(
        group: ConversationProcessGroup,
        items: [ConversationItem],
        bundle: Bundle = .main
    ) -> String {
        let countableTools: [ToolCallItem] = group.itemIndices.compactMap { index in
            guard items.indices.contains(index),
                  case .toolCall(let tool) = items[index],
                  ProcessToolCategory.isCountable(tool)
            else {
                return nil
            }
            return tool
        }
        let order = ProcessToolCounts.categoryOrder(for: countableTools)
        let toolSummary = formatToolSummary(
            counts: group.toolCounts,
            categoryOrder: order,
            bundle: bundle
        )
        if !toolSummary.isEmpty {
            return toolSummary
        }

        if group.isRunning {
            return localizedString("tool.execute_running", bundle: bundle)
        }
        if group.isFailed {
            return localizedString("tool.execute", bundle: bundle)
        }
        if group.hasNonElidedExecute {
            return localizedString("tool.execute_succeeded", bundle: bundle)
        }

        let thoughtCount = group.itemIndices.reduce(into: 0) { partialResult, index in
            guard items.indices.contains(index),
                  case .thought(let thought) = items[index],
                  !thought.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            else {
                return
            }
            partialResult += 1
        }
        if thoughtCount > 0 {
            let key = thoughtCount == 1 ? "process.thought_one" : "process.thought_other"
            let format = localizedString(key, bundle: bundle)
            return String(format: format, locale: Locale.current, Int64(thoughtCount))
        }
        return ""
    }

    private static func localizedString(_ key: String, bundle: Bundle) -> String {
        bundle.localizedString(forKey: key, value: nil, table: nil)
    }
}

struct ConversationProcessGroup: Identifiable, Equatable, Sendable {
    let id: String
    let itemIndices: [Int]
    let elidedItemIndices: Set<Int>
    let toolCounts: ProcessToolCounts
    let sealed: Bool
    let isRunning: Bool
    let awaitsUser: Bool
    let isFailed: Bool
    let hasNonElidedExecute: Bool

    var renderableIndices: [Int] {
        if elidedItemIndices.isEmpty {
            return itemIndices
        }
        return itemIndices.filter { !elidedItemIndices.contains($0) }
    }
}

enum ConversationRenderItem: Identifiable, Equatable, Sendable {
    case item(index: Int, id: UUID)
    case processGroup(ConversationProcessGroup)
    case standaloneExecute(index: Int, id: UUID, children: [ToolCallItem])

    var id: String {
        switch self {
        case .item(_, let itemID):
            return "item:\(itemID.uuidString)"
        case .processGroup(let group):
            return group.id
        case .standaloneExecute(_, let itemID, _):
            return "standalone-execute:\(itemID.uuidString)"
        }
    }
}

/// Groups adjacent foreground Code Mode `execute` runs, interleaved thoughts, and regular tools
/// into unified collapsed-by-default process groups matching Spirit Web's timeline semantics.
enum ConversationProcessGrouper {
    static let executeToolName = "execute"

    static func isForegroundExecute(_ tool: ToolCallItem) -> Bool {
        tool.toolName == executeToolName && !tool.isTaskNotification && !tool.isBackgroundTask
    }

    static func isRunningForegroundExecute(_ tool: ToolCallItem) -> Bool {
        isForegroundExecute(tool) && tool.phase.showsShimmer
    }

    static func isBackgroundExecute(_ tool: ToolCallItem) -> Bool {
        tool.toolName == executeToolName && !tool.isTaskNotification && tool.isBackgroundTask
    }

    static func isStandaloneExecute(
        _ tool: ToolCallItem,
        concurrentRunningForegroundIDs: Set<String>
    ) -> Bool {
        guard tool.toolName == executeToolName, !tool.isTaskNotification else { return false }
        if tool.isBackgroundTask { return true }
        return concurrentRunningForegroundIDs.contains(tool.toolCallID)
    }

    static func collectStandaloneExecuteChildTools(
        from items: [ConversationItem]
    ) -> [String: [ToolCallItem]] {
        let runningForegroundIDs: [String] = items.compactMap { item in
            guard case .toolCall(let tool) = item, isRunningForegroundExecute(tool) else {
                return nil
            }
            return tool.toolCallID
        }
        let concurrentRunningIDs: Set<String> = runningForegroundIDs.count >= 2
            ? Set(runningForegroundIDs)
            : []

        var childrenByParentID: [String: [ToolCallItem]] = [:]
        for item in items {
            guard case .toolCall(let tool) = item,
                  isStandaloneExecute(tool, concurrentRunningForegroundIDs: concurrentRunningIDs)
            else {
                continue
            }
            childrenByParentID[tool.toolCallID] = []
        }
        guard !childrenByParentID.isEmpty else { return childrenByParentID }

        for item in items {
            guard case .toolCall(let tool) = item,
                  let parentID = tool.parentToolCallID,
                  childrenByParentID[parentID] != nil
            else {
                continue
            }
            childrenByParentID[parentID]?.append(tool)
        }
        return childrenByParentID
    }

    static func buildRenderItems(
        from items: [ConversationItem],
        scopeKey: String
    ) -> [ConversationRenderItem] {
        let standaloneChildrenByID = collectStandaloneExecuteChildTools(from: items)

        var unwrappedForegroundExecuteIDs: Set<String> = []
        var runningForegroundExecuteID: String?
        for item in items {
            guard case .toolCall(let tool) = item,
                  isForegroundExecute(tool),
                  standaloneChildrenByID[tool.toolCallID] == nil
            else {
                continue
            }
            unwrappedForegroundExecuteIDs.insert(tool.toolCallID)
            if isRunningForegroundExecute(tool) {
                runningForegroundExecuteID = tool.toolCallID
            }
        }

        var foregroundExecuteIDsWithChildren: Set<String> = []
        if !unwrappedForegroundExecuteIDs.isEmpty {
            for item in items {
                guard case .toolCall(let tool) = item,
                      let parentID = tool.parentToolCallID,
                      unwrappedForegroundExecuteIDs.contains(parentID)
                else {
                    continue
                }
                foregroundExecuteIDsWithChildren.insert(parentID)
            }
        }

        func isAssistantBodyText(_ item: ConversationItem) -> Bool {
            if case .assistantMessage(let assistant) = item {
                return !assistant.markdown.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            }
            return false
        }

        func isSkippedChild(_ item: ConversationItem) -> Bool {
            guard case .toolCall(let tool) = item else { return false }
            if ProcessToolCategory.hiddenToolNames.contains(tool.toolName) {
                return true
            }
            if let parentID = tool.parentToolCallID, standaloneChildrenByID[parentID] != nil {
                return true
            }
            return false
        }

        func isElidedForegroundExecute(_ item: ConversationItem) -> Bool {
            guard case .toolCall(let tool) = item, isForegroundExecute(tool) else {
                return false
            }
            if tool.phase == .failed {
                return false
            }
            if foregroundExecuteIDsWithChildren.contains(tool.toolCallID) {
                return true
            }
            if tool.phase.showsShimmer {
                return true
            }
            return !tool.body.hasExpandableContent
        }

        func isProcessEligible(_ item: ConversationItem) -> Bool {
            switch item {
            case .userMessage, .assistantMessage:
                return false
            case .thought(let thought):
                return !thought.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            case .toolCall(let tool):
                if tool.isTaskNotification || tool.isMcpApp {
                    return false
                }
                if tool.toolName == executeToolName {
                    if tool.isBackgroundTask || standaloneChildrenByID[tool.toolCallID] != nil {
                        return false
                    }
                    return true
                }
                return !ProcessToolCategory.excludedFromProcessGroupToolNames.contains(tool.toolName)
            }
        }

        func isPendingAuxThinking(_ item: ConversationItem) -> Bool {
            if case .thought(let thought) = item {
                return thought.isLive && !thought.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            }
            return false
        }

        func lastUserIndexBefore(_ idx: Int) -> Int {
            guard idx > 0 else { return -1 }
            for cursor in stride(from: idx - 1, through: 0, by: -1) {
                if case .userMessage = items[cursor] {
                    return cursor
                }
            }
            return -1
        }

        func hasAssistantBodyBeforeInTurn(_ idx: Int) -> Bool {
            let start = max(0, lastUserIndexBefore(idx) + 1)
            guard start < idx else { return false }
            for cursor in start..<idx where isAssistantBodyText(items[cursor]) {
                return true
            }
            return false
        }

        func hasAssistantBodyLaterInTurn(_ idx: Int) -> Bool {
            guard idx + 1 < items.count else { return false }
            for cursor in (idx + 1)..<items.count {
                if case .userMessage = items[cursor] { break }
                if isAssistantBodyText(items[cursor]) { return true }
            }
            return false
        }

        func nextAssistantBodyIndexInTurn(_ idx: Int) -> Int? {
            guard idx + 1 < items.count else { return nil }
            for cursor in (idx + 1)..<items.count {
                let candidate = items[cursor]
                if case .userMessage = candidate { break }
                if isAssistantBodyText(candidate) { return cursor }
                if case .toolCall = candidate,
                   !isElidedForegroundExecute(candidate),
                   !isSkippedChild(candidate)
                {
                    return nil
                }
            }
            return nil
        }

        func shouldExposeLoneThinking(_ indices: [Int], runStart: Int) -> Bool {
            guard indices.count == 1,
                  !hasAssistantBodyBeforeInTurn(runStart),
                  case .thought(let thought) = items[indices[0]],
                  !thought.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            else {
                return false
            }
            return true
        }

        func shouldExposeSandwichedThinking(_ indices: [Int], runStart: Int) -> Bool {
            guard indices.count == 1,
                  case .thought(let thought) = items[indices[0]],
                  !thought.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                  hasAssistantBodyBeforeInTurn(runStart)
            else {
                return false
            }
            return nextAssistantBodyIndexInTurn(runStart) != nil
        }

        func collectToolCounts(_ indices: [Int]) -> ProcessToolCounts {
            let tools: [ToolCallItem] = indices.compactMap { idx in
                guard case .toolCall(let tool) = items[idx],
                      ProcessToolCategory.isCountable(tool)
                else {
                    return nil
                }
                return tool
            }
            return ProcessToolCounts.aggregate(tools)
        }

        func runHasCodeModeActivity(_ indices: [Int]) -> Bool {
            indices.contains { idx in
                guard case .toolCall(let tool) = items[idx] else { return false }
                if isForegroundExecute(tool) { return true }
                if let parentID = tool.parentToolCallID, unwrappedForegroundExecuteIDs.contains(parentID) {
                    return true
                }
                return false
            }
        }

        func runHasNonElidedExecute(_ indices: [Int]) -> Bool {
            indices.contains { idx in
                guard case .toolCall(let tool) = items[idx] else { return false }
                return isForegroundExecute(tool) && !isElidedForegroundExecute(items[idx])
            }
        }

        func runContainsRunningForegroundExecute(_ indices: [Int]) -> Bool {
            guard let runningID = runningForegroundExecuteID else { return false }
            return indices.contains { idx in
                guard case .toolCall(let tool) = items[idx] else { return false }
                return tool.toolCallID == runningID || tool.parentToolCallID == runningID
            }
        }

        func runHasToolActivity(_ indices: [Int]) -> Bool {
            collectToolCounts(indices).hasAnyCount
                || runHasNonElidedExecute(indices)
                || runContainsRunningForegroundExecute(indices)
        }

        func makeTopLevelRenderItem(at idx: Int) -> ConversationRenderItem {
            if case .toolCall(let tool) = items[idx],
               let children = standaloneChildrenByID[tool.toolCallID]
            {
                let visibleChildren = children.filter {
                    !ProcessToolCategory.hiddenToolNames.contains($0.toolName)
                }
                return .standaloneExecute(index: idx, id: tool.id, children: visibleChildren)
            }
            return .item(index: idx, id: items[idx].id)
        }

        struct DraftGroup {
            let groupID: String
            let indices: [Int]
            let elidedIndices: Set<Int>
            let toolCounts: ProcessToolCounts
            let sealed: Bool
        }

        enum DraftEntry {
            case topLevel(ConversationRenderItem)
            case group(DraftGroup)
        }

        var draftEntries: [DraftEntry] = []
        var pendingAuxIndices: [Int] = []
        var index = 0

        func pushDraftGroup(_ indices: [Int], runStart: Int, sealed: Bool) {
            guard !indices.isEmpty else { return }
            let elided = Set(indices.filter { isElidedForegroundExecute(items[$0]) })
            draftEntries.append(
                .group(
                    DraftGroup(
                        groupID: "\(scopeKey):process:\(runStart)",
                        indices: indices,
                        elidedIndices: elided,
                        toolCounts: collectToolCounts(indices),
                        sealed: sealed
                    )
                )
            )
        }

        while index < items.count {
            let current = items[index]
            if isSkippedChild(current) {
                index += 1
                continue
            }

            if !isProcessEligible(current) {
                let isTool: Bool
                if case .toolCall = current { isTool = true } else { isTool = false }

                if isTool, pendingAuxIndices.count == 1 {
                    let auxIdx = pendingAuxIndices[0]
                    draftEntries.append(.topLevel(makeTopLevelRenderItem(at: auxIdx)))
                    pendingAuxIndices = []
                } else if (isAssistantBodyText(current) || isTool), !pendingAuxIndices.isEmpty {
                    pushDraftGroup(pendingAuxIndices, runStart: pendingAuxIndices[0], sealed: true)
                    pendingAuxIndices = []
                }
                draftEntries.append(.topLevel(makeTopLevelRenderItem(at: index)))
                index += 1
                continue
            }

            let runStart = index
            var runIndices: [Int] = []
            while index < items.count {
                let candidate = items[index]
                if isSkippedChild(candidate) {
                    index += 1
                    continue
                }
                if !isProcessEligible(candidate) {
                    break
                }
                runIndices.append(index)
                index += 1
            }

            let sealed = hasAssistantBodyLaterInTurn(runStart)

            if !sealed {
                if !runHasCodeModeActivity(runIndices) {
                    pendingAuxIndices = []
                    for idx in runIndices {
                        draftEntries.append(.topLevel(makeTopLevelRenderItem(at: idx)))
                    }
                    continue
                }

                var trailingPendingThinking: [Int] = []
                while let last = runIndices.last, isPendingAuxThinking(items[last]) {
                    trailingPendingThinking.insert(runIndices.removeLast(), at: 0)
                }

                let combined = pendingAuxIndices + runIndices
                pendingAuxIndices = []
                if !combined.isEmpty, runHasToolActivity(combined) {
                    pushDraftGroup(combined, runStart: combined[0], sealed: false)
                } else {
                    for idx in combined where !isElidedForegroundExecute(items[idx]) {
                        draftEntries.append(.topLevel(makeTopLevelRenderItem(at: idx)))
                    }
                }
                for idx in trailingPendingThinking {
                    draftEntries.append(.topLevel(makeTopLevelRenderItem(at: idx)))
                }
                continue
            }

            let auxOnly = !runHasToolActivity(runIndices)
            if auxOnly {
                let visibleAux = runIndices.filter { !isElidedForegroundExecute(items[$0]) }
                if visibleAux.isEmpty {
                    continue
                }
                if shouldExposeLoneThinking(visibleAux, runStart: visibleAux[0])
                    || shouldExposeSandwichedThinking(visibleAux, runStart: visibleAux[0])
                {
                    draftEntries.append(.topLevel(makeTopLevelRenderItem(at: visibleAux[0])))
                } else {
                    pendingAuxIndices.append(contentsOf: visibleAux)
                }
                continue
            }

            let combined = pendingAuxIndices + runIndices
            pendingAuxIndices = []
            pushDraftGroup(combined, runStart: runStart, sealed: true)
        }

        if pendingAuxIndices.count == 1,
           shouldExposeLoneThinking(pendingAuxIndices, runStart: pendingAuxIndices[0])
        {
            draftEntries.append(.topLevel(makeTopLevelRenderItem(at: pendingAuxIndices[0])))
        } else if !pendingAuxIndices.isEmpty {
            pushDraftGroup(pendingAuxIndices, runStart: pendingAuxIndices[0], sealed: true)
        }

        var activeExecuteEntryIndex = -1
        if runningForegroundExecuteID != nil {
            for entryIdx in stride(from: draftEntries.count - 1, through: 0, by: -1) {
                if case .group(let draft) = draftEntries[entryIdx],
                   runContainsRunningForegroundExecute(draft.indices)
                {
                    activeExecuteEntryIndex = entryIdx
                    break
                }
            }
        }

        var finalized: [ConversationRenderItem] = []
        for (entryIdx, entry) in draftEntries.enumerated() {
            switch entry {
            case .topLevel(let renderItem):
                finalized.append(renderItem)

            case .group(let draft):
                let ownsActiveExecute = entryIdx == activeExecuteEntryIndex
                let hasCountableTools = draft.toolCounts.hasAnyCount
                let hasNonElidedExec = runHasNonElidedExecute(draft.indices)

                if !ownsActiveExecute && !hasCountableTools && !hasNonElidedExec {
                    let visible = draft.indices.filter { !isElidedForegroundExecute(items[$0]) }
                    if visible.isEmpty { continue }
                    if !draft.sealed
                        || shouldExposeLoneThinking(visible, runStart: visible[0])
                        || shouldExposeSandwichedThinking(visible, runStart: visible[0])
                    {
                        for idx in visible {
                            finalized.append(makeTopLevelRenderItem(at: idx))
                        }
                        continue
                    }
                }

                let hasRunningTool = draft.indices.contains { idx in
                    guard case .toolCall(let tool) = items[idx] else { return false }
                    return ProcessToolCategory.isCountable(tool) && tool.phase.showsShimmer
                }
                let isRunning = ownsActiveExecute || hasRunningTool
                let awaitsUser = draft.indices.contains { idx in
                    if case .toolCall(let tool) = items[idx] { return tool.awaitsUser }
                    return false
                }

                var lastForegroundExecutePhase: ToolCallPhase?
                for idx in draft.indices {
                    if case .toolCall(let tool) = items[idx], isForegroundExecute(tool) {
                        lastForegroundExecutePhase = tool.phase
                    }
                }
                let isFailed = !isRunning && lastForegroundExecutePhase == .failed

                finalized.append(
                    .processGroup(
                        ConversationProcessGroup(
                            id: draft.groupID,
                            itemIndices: draft.indices,
                            elidedItemIndices: draft.elidedIndices,
                            toolCounts: draft.toolCounts,
                            sealed: draft.sealed,
                            isRunning: isRunning,
                            awaitsUser: awaitsUser,
                            isFailed: isFailed,
                            hasNonElidedExecute: hasNonElidedExec
                        )
                    )
                )
            }
        }

        return finalized
    }
}
