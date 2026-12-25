import CryptoKit
import Foundation
import SpiritCore

struct MappedRemoteSession: Identifiable, Equatable, Sendable {
    let id: String
    let title: String
    let workspaceRoot: String
    let workspaceName: String?
    let modifiedAt: Date
    let pinnedAt: Date?
    let isBusy: Bool
    let isBlocked: Bool
}

enum RemoteSnapshotMapper {
    // MARK: - Deterministic Stable UUIDs

    /// Produces a stable UUID from a logical entity key so SwiftUI list identity and expanded
    /// card state survive streaming snapshot replacements without flickering.
    static func stableUUID(namespace: String, key: String) -> UUID {
        let digest = SHA256.hash(data: Data("\(namespace)::\(key)".utf8))
        var bytes = Array(digest.prefix(16))
        bytes[6] = (bytes[6] & 0x0F) | 0x50
        bytes[8] = (bytes[8] & 0x3F) | 0x80
        return UUID(uuid: (
            bytes[0], bytes[1], bytes[2], bytes[3],
            bytes[4], bytes[5], bytes[6], bytes[7],
            bytes[8], bytes[9], bytes[10], bytes[11],
            bytes[12], bytes[13], bytes[14], bytes[15]
        ))
    }

    // MARK: - Sessions & Workspaces

    static func workspaceDisplayName(
        workspaceRoot: String?,
        userHomeDirectory: String?,
        workspaceBinding: String? = nil
    ) -> String? {
        if workspaceBinding == "none" {
            return nil
        }
        let normalizedRoot = normalizePath(workspaceRoot)
        guard !normalizedRoot.isEmpty else { return nil }
        let normalizedHome = normalizePath(userHomeDirectory)
        if !normalizedHome.isEmpty && normalizedRoot == normalizedHome {
            return nil
        }
        let lastComponent = normalizedRoot
            .split(whereSeparator: { $0 == "/" || $0 == "\\" })
            .last
            .map(String.init)
        return (lastComponent?.isEmpty == false ? lastComponent! : normalizedRoot)
    }

    static func mapSessions(
        _ items: [RemoteSessionListItem],
        userHomeDirectory: String?
    ) -> [MappedRemoteSession] {
        items.map { item in
            let title = item.displayName.trimmingCharacters(in: .whitespacesAndNewlines)
            let workspaceName = workspaceDisplayName(
                workspaceRoot: item.workspaceRoot,
                userHomeDirectory: userHomeDirectory
            )
            return MappedRemoteSession(
                id: item.sessionId,
                title: title.isEmpty ? item.sessionId : title,
                workspaceRoot: item.workspaceRoot,
                workspaceName: workspaceName,
                modifiedAt: Date(timeIntervalSince1970: item.modifiedAtUnixMs / 1000.0),
                pinnedAt: item.pinnedAtUnixMs.map { Date(timeIntervalSince1970: $0 / 1000.0) },
                isBusy: item.isBusy == true,
                isBlocked: item.isBlocked == true
            )
        }
    }

    private static func normalizePath(_ path: String?) -> String {
        guard let path else { return "" }
        var trimmed = path.trimmingCharacters(in: .whitespacesAndNewlines)
        while trimmed.count > 1 && (trimmed.hasSuffix("/") || trimmed.hasSuffix("\\")) {
            trimmed.removeLast()
        }
        return trimmed
    }

    // MARK: - Conversation Timeline

    struct TimelineCache {
        fileprivate var messages: [RemoteConversationMessageSnapshot] = []
        fileprivate var items: [ConversationItem] = []
        fileprivate var rows: [Range<Int>] = []
    }

    static func mapConversationItems(from snapshot: RemoteConversationSnapshot) -> [ConversationItem] {
        var cache = TimelineCache()
        return mapConversationItems(from: snapshot, cache: &cache)
    }

    static func mapConversationItems(
        from snapshot: RemoteConversationSnapshot, cache: inout TimelineCache
    ) -> [ConversationItem] {
        // Reuse completed rows while the current timeline is streaming.
        var result: [ConversationItem] = []
        var rows: [Range<Int>] = []
        rows.reserveCapacity(snapshot.messages.count)
        var hasLiveThought = false

        for (listIndex, message) in snapshot.messages.enumerated() {
            let first = result.count
            defer { rows.append(first..<result.count) }
            if message.queued == true { continue }
            if !message.pending, cache.messages.indices.contains(listIndex), cache.messages[listIndex] == message {
                result.append(contentsOf: cache.items[cache.rows[listIndex]])
                continue
            }

            if message.role == "user" {
                let text = message.content.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !text.isEmpty else { continue }
                result.append(
                    .userMessage(
                        UserMessageItem(
                            id: stableUUID(namespace: "user", key: "\(message.id)"),
                            text: message.content,
                            isNewlySent: false
                        )
                    )
                )
                continue
            }

            if let thinking = message.aux?.thinking?.trimmingCharacters(in: .whitespacesAndNewlines),
               !thinking.isEmpty
            {
                let isLive = message.pending && message.content.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && message.tool == nil
                if isLive {
                    hasLiveThought = true
                }
                result.append(
                    .thought(
                        ThoughtItem(
                            id: stableUUID(namespace: "thought", key: "\(message.id)"),
                            text: thinking,
                            isLive: isLive,
                            isNewlyArrived: false
                        )
                    )
                )
            }

            if let tool = message.tool {
                result.append(.toolCall(mapToolCall(tool, messageID: message.id)))
            }

            let trimmedContent = message.content.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmedContent.isEmpty {
                result.append(
                    .assistantMessage(
                        AssistantMessageItem(
                            id: stableUUID(namespace: "assistant", key: "\(message.id)"),
                            markdown: message.content,
                            isStreaming: message.pending,
                            isError: message.aux?.turnError == true
                        )
                    )
                )
            }
        }

        cache.messages = snapshot.messages
        cache.rows = rows
        cache.items = result
        if !hasLiveThought,
           let pendingAux = snapshot.pendingAuxState,
           pendingAux.kind == "thinking"
        {
            let liveText = pendingAux.detailText?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            result.append(
                .thought(
                    ThoughtItem(
                        id: stableUUID(namespace: "pending-aux", key: "live-thinking"),
                        text: liveText,
                        isLive: true,
                        isNewlyArrived: false
                    )
                )
            )
        }

        return result
    }

    // MARK: - Tool Call Mapping

    static func mapToolCall(
        _ tool: RemoteToolBlockSnapshot,
        messageID: Int,
        locale: String = Bundle.main.preferredLocalizations.first ?? "en"
    ) -> ToolCallItem {
        let phase: ToolCallPhase = switch tool.phase {
        case "preview", "pending-approval", "running":
            .running
        case "failed":
            .failed
        default:
            .succeeded
        }

        let mcpAction = tool.toolName == "tool_call" ? tool.mcpToolAction.flatMap(McpToolAction.init(rawValue:)) : nil
        let verb = mcpAction.map { (key: $0.headlineKey, isKnown: true) } ?? headlineVerb(for: tool.toolName)
        let callID = tool.toolCallId ?? "msg-\(messageID)-\(tool.toolName)"
        let stableID = stableUUID(namespace: "tool", key: "\(messageID)::\(callID)")
        let lineDelta = tool.editLineDelta.map { ToolLineDelta(added: $0.added, removed: $0.removed) }
        let copy = localizedValue(in: tool.toolCardHeadlines, locale: locale)
        let headlineOverride: String?
        if mcpAction == nil, let copy {
            headlineOverride = copy.text(for: phase)
        } else {
            headlineOverride = verb.isKnown ? nil : trimmedNonEmpty(tool.headline)
        }
        let resultDetail = trimmedNonEmpty(tool.mcpToolDetails.flatMap { exactLocalizedValue(in: $0, locale: locale) })
            ?? trimmedNonEmpty(tool.resultDetail)

        // The host supplies the extension's running verb even for completed assets still loading.
        let progress = copy?.text(for: .running) ?? tool.headline
        return ToolCallItem(
            id: stableID,
            toolName: tool.toolName,
            toolCallID: callID,
            parentToolCallID: tool.parentToolCallId,
            phase: phase,
            headlineKey: verb.key,
            headlineOverride: headlineOverride,
            mcpAction: mcpAction,
            detail: trimmedNonEmpty(tool.headlineDetail),
            resultDetail: resultDetail,
            resultDetailFailed: tool.resultDetailTone == "failed",
            lineDelta: lineDelta,
            media: GeneratedMedia(tool: tool, progress: progress),
            body: mapToolBody(tool),
            isBackgroundTask: tool.backgroundTask != nil,
            isTaskNotification: tool.taskNotification != nil,
            isMcpApp: tool.hasMcpApp,
            awaitsUser: tool.phase == "pending-approval",
            isNewlyArrived: false
        )
    }

    private static func headlineVerb(for toolName: String) -> (key: String, isKnown: Bool) {
        switch toolName {
        case "read_file": ("tool.read", true)
        case "create_file": ("tool.create", true)
        case "edit_file", "apply_patch": ("tool.edit", true)
        case "delete_file": ("tool.delete", true)
        case "grep": ("tool.search", true)
        case "glob": ("tool.match", true)
        case "ls": ("tool.ls", true)
        case "shell": ("tool.run_shell", true)
        case "execute": ("tool.execute", true)
        case "ask_questions": ("tool.ask_questions", true)
        case "get_diagnostics", "lsp_diagnostics", "diagnostics": ("tool.diagnostics", true)
        case "web_fetch": ("tool.fetch", true)
        case "dream_read": ("tool.dream_read", true)
        default: ("tool.lazy_call", false)
        }
    }

    private static func trimmedNonEmpty(_ value: String?) -> String? {
        guard let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else {
            return nil
        }
        return trimmed
    }

    // MARK: - Host-Supplied Localization

    /// The host keys copy by its own UI locales, so `zh-Hans` has to match `zh-Hans-CN`
    /// before any other `zh` entry is considered.
    private static func exactLocalizedValue<Value>(in values: [String: Value], locale: String) -> Value? {
        let target = locale.lowercased()
        let sorted = values.sorted { $0.key < $1.key }
        return sorted.first { $0.key.lowercased() == target }?.value
            ?? sorted.first { $0.key.lowercased().hasPrefix("\(target)-") }?.value
    }

    private static func localizedValue<Value>(in values: [String: Value]?, locale: String) -> Value? {
        guard let values, !values.isEmpty else { return nil }
        if let match = exactLocalizedValue(in: values, locale: locale) {
            return match
        }
        if let primary = locale.split(separator: "-").first,
           let match = exactLocalizedValue(in: values, locale: String(primary))
        {
            return match
        }
        return exactLocalizedValue(in: values, locale: "en-US")
            ?? exactLocalizedValue(in: values, locale: "en")
            ?? values.min { $0.key < $1.key }?.value
    }

    private static func mapToolBody(_ tool: RemoteToolBlockSnapshot) -> ToolCallBody {
        if tool.suppressExpand == true {
            return .textOutput(input: nil, output: "")
        }

        let joinedDetails = tool.detailLines.joined(separator: "\n")
        let outputText = (tool.outputExcerpt?.isEmpty == false ? tool.outputExcerpt : nil) ?? joinedDetails

        switch tool.toolName {
        case "execute":
            let out = outputText.trimmingCharacters(in: .whitespacesAndNewlines)
            return .execute(output: out.isEmpty ? nil : outputText)

        case "shell":
            let command = extractJSONStringField("command", from: tool.argsExcerpt) ?? tool.headlineDetail ?? ""
            return .shell(command: command, output: outputText, exitCode: nil)

        case "read_file":
            let path = extractJSONStringField("path", from: tool.argsExcerpt) ?? tool.headlineDetail ?? ""
            return .readFile(path: path, lineRange: nil, content: outputText)

        case "create_file", "edit_file", "delete_file", "apply_patch":
            let path = tool.fileChangeDiff?.path
                ?? tool.headlineDetail
                ?? extractJSONStringField("path", from: tool.fileToolDiffArgumentsJson ?? tool.argsExcerpt)
                ?? ""
            if let diff = tool.fileChangeDiff {
                let built = SpiritLineDiffBuilder.build(before: diff.before, after: diff.after)
                return .fileDiff(path: path, lines: mapDiffLines(built.lines))
            }
            if let argsJSON = tool.fileToolDiffArgumentsJson ?? tool.argsExcerpt,
               let parsed = parseFileToolDiff(
                   toolName: tool.toolName,
                   argsJSON: argsJSON,
                   deleteBaseline: tool.deleteFileBaselineText
               )
            {
                return .fileDiff(path: path, lines: parsed)
            }
            return .textOutput(input: tool.argsExcerpt, output: outputText)

        case "ask_questions":
            let groups = parseAskQuestionsGroups(from: tool)
            if !groups.isEmpty {
                return .askQuestions(groups: groups)
            }
            return .textOutput(input: tool.argsExcerpt, output: outputText)

        case "get_diagnostics", "lsp_diagnostics", "diagnostics":
            return .diagnostics(output: outputText)

        case "tool_call":
            let server = extractJSONStringField("server", from: tool.argsExcerpt) ?? "MCP"
            let name = extractJSONStringField("tool", from: tool.argsExcerpt) ?? (tool.headlineDetail ?? tool.toolName)
            return .mcpTool(server: server, toolName: name, inputJSON: tool.argsExcerpt ?? "", output: outputText)

        default:
            return .textOutput(input: tool.argsExcerpt, output: outputText)
        }
    }

    private static func mapDiffLines(_ lines: [SpiritDiffLine]) -> [DiffLine] {
        lines.map { line in
            let kind: DiffLine.Kind = switch line.kind {
            case .hunk: .hunk
            case .context: .context
            case .added: .added
            case .removed: .removed
            }
            return DiffLine(kind: kind, text: line.text)
        }
    }

    private static func parseFileToolDiff(
        toolName: String,
        argsJSON: String,
        deleteBaseline: String?
    ) -> [DiffLine]? {
        guard let data = argsJSON.data(using: .utf8),
              let dict = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        else {
            if toolName == "delete_file", let deleteBaseline, !deleteBaseline.isEmpty {
                let built = SpiritLineDiffBuilder.build(before: deleteBaseline, after: "")
                return mapDiffLines(built.lines)
            }
            return nil
        }

        switch toolName {
        case "create_file":
            guard let content = dict["content"] as? String else { return nil }
            return mapDiffLines(SpiritLineDiffBuilder.build(before: "", after: content).lines)
        case "edit_file":
            if let oldText = (dict["old_text"] as? String) ?? (dict["oldText"] as? String),
               let newText = (dict["new_text"] as? String) ?? (dict["newText"] as? String)
            {
                return mapDiffLines(SpiritLineDiffBuilder.build(before: oldText, after: newText).lines)
            }
            return nil
        case "delete_file":
            guard let deleteBaseline, !deleteBaseline.isEmpty else { return nil }
            return mapDiffLines(SpiritLineDiffBuilder.build(before: deleteBaseline, after: "").lines)
        default:
            return nil
        }
    }

    private static func parseAskQuestionsGroups(from tool: RemoteToolBlockSnapshot) -> [AskQuestionAnswerGroup] {
        guard let output = tool.outputExcerpt,
              let data = output.data(using: .utf8),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let answers = json["answers"] as? [[String: Any]]
        else {
            return []
        }

        var titleByID: [String: String] = [:]
        var optionLabelsByQuestionID: [String: [String: String]] = [:]
        if let args = tool.argsExcerpt,
           let argsData = args.data(using: .utf8),
           let argsJSON = try? JSONSerialization.jsonObject(with: argsData) as? [String: Any],
           let questions = argsJSON["questions"] as? [[String: Any]]
        {
            for q in questions {
                guard let qid = q["id"] as? String else { continue }
                if let title = q["title"] as? String {
                    titleByID[qid] = title
                }
                if let options = q["options"] as? [[String: Any]] {
                    var labels: [String: String] = [:]
                    for opt in options {
                        if let oid = opt["id"] as? String, let label = opt["label"] as? String {
                            labels[oid] = label
                        }
                    }
                    optionLabelsByQuestionID[qid] = labels
                }
            }
        }

        return answers.compactMap { entry in
            guard let qid = entry["questionId"] as? String else { return nil }
            let questionTitle = titleByID[qid] ?? qid
            let labels = optionLabelsByQuestionID[qid] ?? [:]
            var renderedAnswers: [String] = []
            if let selectedIDs = entry["selectedOptionIds"] as? [String] {
                for oid in selectedIDs {
                    renderedAnswers.append(labels[oid] ?? oid)
                }
            }
            if let custom = (entry["customText"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
               !custom.isEmpty
            {
                renderedAnswers.append(custom)
            }
            return AskQuestionAnswerGroup(question: questionTitle, answers: renderedAnswers)
        }
    }

    private static func extractJSONStringField(_ field: String, from raw: String?) -> String? {
        guard let raw,
              let data = raw.data(using: .utf8),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let value = json[field] as? String
        else {
            return nil
        }
        return value
    }

    // MARK: - Pending Approval

    static func mapPendingApproval(_ snapshot: RemotePendingToolApprovalSnapshot) -> PendingApprovalRequest {
        let stableKey = snapshot.requestId ?? "\(snapshot.toolName)::\(snapshot.prompt)"
        let stableID = stableUUID(namespace: "approval", key: stableKey)
        let trimmedToolName = snapshot.toolName.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedPrompt = snapshot.prompt.trimmingCharacters(in: .whitespacesAndNewlines)

        let body: ApprovalPreviewBody
        if let levelRaw = snapshot.requestedApprovalLevel {
            let level: RequestedApprovalLevel = levelRaw == "bypass-approval" ? .bypassApproval : .default
            body = .requestedLevel(prompt: snapshot.prompt, level: level)
        } else if let diffs = snapshot.fileDiffPreviews, !diffs.isEmpty {
            body = .fileDiffs(
                diffs.map { diff in
                    let built = SpiritLineDiffBuilder.build(before: diff.original, after: diff.modified)
                    return ApprovalFileDiffPreview(
                        relativePath: diff.relativePath,
                        lines: mapDiffLines(built.lines)
                    )
                }
            )
        } else if let fileContent = snapshot.fileContentPreview {
            body = .fileContent(
                ApprovalFileContentPreview(
                    relativePath: fileContent.relativePath,
                    content: fileContent.content,
                    isDirectoryListing: fileContent.directory == true
                )
            )
        } else if let shell = trimmedNonEmpty(snapshot.shellCommand) {
            body = .shellCommand(shell)
        } else if let mcpJSON = trimmedNonEmpty(snapshot.mcpToolCallArgumentsJson) {
            body = .mcpArgumentsJSON(mcpJSON)
        } else if !trimmedPrompt.isEmpty {
            body = .plainText(trimmedPrompt)
        } else {
            body = .none
        }

        let title = trimmedToolName.isEmpty ? trimmedPrompt : trimmedToolName
        return PendingApprovalRequest(
            id: stableID,
            requestID: snapshot.requestId,
            toolName: snapshot.toolName,
            title: title,
            primaryText: trimmedNonEmpty(snapshot.primaryText),
            body: body,
            hookMessage: snapshot.hookMessage,
            canAlwaysAllow: snapshot.hasRememberTarget
        )
    }

    // MARK: - Pending Questions

    static func mapPendingQuestions(_ snapshot: RemotePendingQuestionsSnapshot) -> PendingQuestionsRequest {
        let stableKey = snapshot.requestId ?? snapshot.toolCallId
        let stableID = stableUUID(namespace: "questions", key: stableKey)
        return PendingQuestionsRequest(
            id: stableID,
            requestID: snapshot.requestId,
            toolCallID: snapshot.toolCallId,
            title: snapshot.request.title ?? "",
            questions: snapshot.request.questions.map { q in
                PendingQuestionItem(
                    id: q.id,
                    title: q.title,
                    allowMultiple: q.allowMultiple,
                    options: q.options.map { opt in
                        QuestionOptionItem(id: opt.id, label: opt.label, summary: opt.summary)
                    }
                )
            }
        )
    }

    // MARK: - Model Catalog

    static func mapModelGroups(
        instances: [RemoteProviderInspectedInstance]?,
        snapshotModels: [RemoteModelProfileSnapshot],
        snapshotProviders: [RemoteProviderConfigEntry]
    ) -> [ModelProviderGroup] {
        var groups: [ModelProviderGroup] = []

        if let instances {
            for instance in instances {
                guard instance.canSelectModels else { continue }
                let providerTitle = instance.displayTitle
                let options = (instance.models ?? []).filter(instance.supportsConversation).map { model in
                    let displayName = model.profile?.displayName?.trimmingCharacters(in: .whitespacesAndNewlines)
                    let name = (displayName?.isEmpty == false ? displayName! : model.name)
                    let ref = RemoteModelRef(providerId: instance.id, name: model.name)
                    return ModelOption(
                        id: ref.compositeID,
                        providerID: instance.id,
                        modelName: model.name,
                        name: name,
                        providerName: providerTitle
                    )
                }
                if !options.isEmpty {
                    groups.append(
                        ModelProviderGroup(
                            id: instance.id,
                            providerName: providerTitle,
                            models: modelsInDisplayOrder(options)
                        )
                    )
                }
            }
            return groups
        }

        // Only use bootstrap labels until the inspected catalog is available.
        let providerLabelByID: [String: String] = Dictionary(
            uniqueKeysWithValues: snapshotProviders.map { entry in
                let label = entry.label?.trimmingCharacters(in: .whitespacesAndNewlines)
                let title = (label?.isEmpty == false ? label! : nil) ?? entry.provider ?? entry.id
                return (entry.id, title)
            }
        )

        var fallbackByProvider: [String: [ModelOption]] = [:]
        var fallbackOrder: [String] = []
        for model in snapshotModels {
            let providerTitle = providerLabelByID[model.providerId] ?? model.providerId
            if fallbackByProvider[model.providerId] == nil {
                fallbackOrder.append(model.providerId)
            }
            let option = ModelOption(
                id: model.ref.compositeID,
                providerID: model.providerId,
                modelName: model.name,
                name: model.name,
                providerName: providerTitle
            )
            fallbackByProvider[model.providerId, default: []].append(option)
        }

        for providerID in fallbackOrder {
            guard let models = fallbackByProvider[providerID], !models.isEmpty else { continue }
            let providerTitle = providerLabelByID[providerID] ?? providerID
            groups.append(
                ModelProviderGroup(
                    id: providerID,
                    providerName: providerTitle,
                    models: modelsInDisplayOrder(models)
                )
            )
        }

        return groups
    }

    /// Case-insensitive title order, matching `modelsInDisplayOrder` in `packages/api`.
    private static func modelsInDisplayOrder(_ models: [ModelOption]) -> [ModelOption] {
        models.sorted { lhs, rhs in
            let left = lhs.name.lowercased()
            let right = rhs.name.lowercased()
            return left == right ? lhs.modelName < rhs.modelName : left < right
        }
    }
}
