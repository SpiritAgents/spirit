import Foundation

// MARK: - Error Payloads

struct RemoteApiErrorPayload: Decodable, Sendable {
    let code: String?
    let error: String?
    let pairingId: String?
}

// MARK: - Models & Providers

struct RemoteModelRef: Codable, Equatable, Hashable, Sendable {
    let providerId: String
    let name: String

    var compositeID: String {
        "\(providerId)::\(name)"
    }
}

struct RemoteProviderConfigEntry: Decodable, Equatable, Sendable {
    let id: String
    let label: String?
    let provider: String?
}

struct RemoteModelProfileSnapshot: Decodable, Equatable, Sendable {
    let providerId: String
    let ref: RemoteModelRef
    let name: String
}

struct RemoteConfigSnapshot: Decodable, Equatable, Sendable {
    let providers: [RemoteProviderConfigEntry]
    let models: [RemoteModelProfileSnapshot]
    let activeModel: RemoteModelRef
    let activeApiKeyConfigured: Bool?
    let providerRevision: Int?
    let composerPredictions: Bool?

    enum CodingKeys: String, CodingKey {
        case providers
        case models
        case activeModel
        case activeApiKeyConfigured
        case providerRevision
        case composerPredictions
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        self.providers = (try? container.decode([RemoteProviderConfigEntry].self, forKey: .providers)) ?? []
        self.models = (try? container.decode([RemoteModelProfileSnapshot].self, forKey: .models)) ?? []
        self.activeModel = (try? container.decode(RemoteModelRef.self, forKey: .activeModel))
            ?? RemoteModelRef(providerId: "", name: "")
        self.activeApiKeyConfigured = try? container.decodeIfPresent(Bool.self, forKey: .activeApiKeyConfigured)
        self.composerPredictions = try? container.decodeIfPresent(Bool.self, forKey: .composerPredictions)
        self.providerRevision = try? container.decodeIfPresent(Int.self, forKey: .providerRevision)
    }

    init(
        providers: [RemoteProviderConfigEntry] = [],
        models: [RemoteModelProfileSnapshot] = [],
        activeModel: RemoteModelRef = RemoteModelRef(providerId: "", name: ""),
        activeApiKeyConfigured: Bool? = nil,
        providerRevision: Int? = nil,
        composerPredictions: Bool? = nil
    ) {
        self.providers = providers
        self.models = models
        self.activeModel = activeModel
        self.activeApiKeyConfigured = activeApiKeyConfigured
        self.providerRevision = providerRevision
        self.composerPredictions = composerPredictions
    }
}

struct RemoteProviderContributionSummary: Decodable, Equatable, Sendable {
    let extensionId: String?
    let providerId: String?
    let displayName: String?
    let defaultDisplayName: String?
    var capabilities: [String]?
}

struct RemoteResolvedModelProfile: Decodable, Equatable, Sendable {
    let displayName: String?
    var capabilities: [String]?
}

struct RemoteModelCapability: Decodable, Equatable, Sendable {
    let id: String
    let output: String
}

struct RemoteProviderInspectedModel: Decodable, Equatable, Sendable {
    let name: String
    let profile: RemoteResolvedModelProfile?
    var isManual: Bool?
}

struct RemoteProviderInspectedInstance: Decodable, Equatable, Sendable {
    let id: String
    let extensionId: String?
    let provider: String
    let label: String?
    let enabled: Bool?
    let status: String
    let contribution: RemoteProviderContributionSummary?
    let models: [RemoteProviderInspectedModel]?
    var modelCapabilities: [RemoteModelCapability]?
    var credentialsConfigured: Bool?
    var configErrors: [String]?

    var canSelectModels: Bool {
        enabled == true && status == "ready" && credentialsConfigured == true && configErrors?.isEmpty != false
    }

    func supportsConversation(_ model: RemoteProviderInspectedModel) -> Bool {
        let chat = contribution?.capabilities?.contains("chat") == true
        guard let ids = model.profile?.capabilities else { return chat && model.isManual == true }
        return (chat && ids.contains("languageModel")) || ids.contains { id in
            modelCapabilities?.contains { $0.id == id } == true
        }
    }

    func directMedia(modelName: String) -> GeneratedMediaKind? {
        guard let ids = models?.first(where: { $0.name == modelName })?.profile?.capabilities,
              !ids.contains("languageModel")
        else { return nil }
        for id in ids {
            if let definition = modelCapabilities?.first(where: { $0.id == id }) {
                return GeneratedMediaKind(rawValue: definition.output)
            }
        }
        return nil
    }

    var displayTitle: String {
        if let label = label?.trimmingCharacters(in: .whitespacesAndNewlines), !label.isEmpty {
            return label
        }
        if let name = contribution?.displayName?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty {
            return name
        }
        if let name = contribution?.defaultDisplayName?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty {
            return name
        }
        return provider
    }
}

struct RemoteProviderListInstancesResponse: Decodable, Equatable, Sendable {
    let instances: [RemoteProviderInspectedInstance]
    let activeModel: RemoteModelRef?
}

// MARK: - Sessions

struct RemoteActiveSessionSnapshot: Decodable, Equatable, Sendable {
    let sessionId: String
    let displayName: String
    let kind: String?
    let readOnly: Bool?
    let draft: Bool?
    let sideChat: Bool?
}

struct RemoteSessionListItem: Decodable, Equatable, Sendable {
    let sessionId: String
    let displayName: String
    let modifiedAtUnixMs: Double
    let workspaceRoot: String
    let gitBranch: String?
    let pinnedAtUnixMs: Double?
    let kind: String?
    let readOnly: Bool?
    let isBusy: Bool?
    let isBlocked: Bool?
    let isActive: Bool?
}

// MARK: - Conversation, Tools, Approvals, Questions

struct RemoteEditLineDelta: Decodable, Equatable, Sendable {
    let added: Int
    let removed: Int
}

struct RemoteFileChangeDiff: Decodable, Equatable, Sendable {
    let path: String?
    let before: String
    let after: String
}

struct RemoteBackgroundTaskRecord: Decodable, Equatable, Sendable {
    let id: String?
    let status: String?
}

struct RemoteTaskNotification: Decodable, Equatable, Sendable {
    let eventId: String?
    let origin: String?
    let restored: Bool?
    let outputError: String?
}

struct RemoteToolCardHeadlineCopy: Decodable, Equatable, Sendable {
    let `default`: String
    var running: String?
    var succeeded: String?

    func text(for phase: ToolCallPhase) -> String {
        switch phase {
        case .running: running ?? `default`
        case .succeeded: succeeded ?? `default`
        case .failed: `default`
        }
    }
}

struct RemoteToolBlockSnapshot: Decodable, Equatable, Sendable {
    let toolCallId: String?
    let toolName: String
    let parentToolCallId: String?
    let phase: String
    let headline: String
    let headlineDetail: String?
    let editLineDelta: RemoteEditLineDelta?
    let deleteFileBaselineText: String?
    let fileToolDiffArgumentsJson: String?
    let fileChangeDiff: RemoteFileChangeDiff?
    let detailLines: [String]
    let argsExcerpt: String?
    let outputExcerpt: String?
    let backgroundTask: RemoteBackgroundTaskRecord?
    let taskNotification: RemoteTaskNotification?
    let suppressExpand: Bool?
    let resultDetail: String?
    let resultDetailTone: String?
    let toolCardHeadlines: [String: RemoteToolCardHeadlineCopy]?
    let mcpToolAction: String?
    let mcpToolDetails: [String: String]?
    let hasMcpApp: Bool
    var artifact: GeneratedMediaKind?
    var imagePaths: [String]?
    var videoPaths: [String]?

    enum CodingKeys: String, CodingKey {
        case toolCallId
        case toolName
        case parentToolCallId
        case phase
        case headline
        case headlineDetail
        case editLineDelta
        case deleteFileBaselineText
        case fileToolDiffArgumentsJson
        case fileChangeDiff
        case detailLines
        case argsExcerpt
        case outputExcerpt
        case backgroundTask
        case taskNotification
        case suppressExpand
        case resultDetail
        case resultDetailTone
        case toolCardHeadlines
        case mcpToolAction
        case mcpToolDetails
        case mcpApp
        case artifact
        case imagePaths
        case videoPaths
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        self.toolCallId = try? container.decodeIfPresent(String.self, forKey: .toolCallId)
        self.toolName = (try? container.decode(String.self, forKey: .toolName)) ?? ""
        self.parentToolCallId = try? container.decodeIfPresent(String.self, forKey: .parentToolCallId)
        self.phase = (try? container.decode(String.self, forKey: .phase)) ?? "succeeded"
        self.headline = (try? container.decode(String.self, forKey: .headline)) ?? ""
        self.headlineDetail = try? container.decodeIfPresent(String.self, forKey: .headlineDetail)
        self.editLineDelta = try? container.decodeIfPresent(RemoteEditLineDelta.self, forKey: .editLineDelta)
        self.deleteFileBaselineText = try? container.decodeIfPresent(String.self, forKey: .deleteFileBaselineText)
        self.fileToolDiffArgumentsJson = try? container.decodeIfPresent(String.self, forKey: .fileToolDiffArgumentsJson)
        self.fileChangeDiff = try? container.decodeIfPresent(RemoteFileChangeDiff.self, forKey: .fileChangeDiff)
        self.detailLines = (try? container.decode([String].self, forKey: .detailLines)) ?? []
        self.argsExcerpt = try? container.decodeIfPresent(String.self, forKey: .argsExcerpt)
        self.outputExcerpt = try? container.decodeIfPresent(String.self, forKey: .outputExcerpt)
        self.backgroundTask = try? container.decodeIfPresent(RemoteBackgroundTaskRecord.self, forKey: .backgroundTask)
        self.taskNotification = try? container.decodeIfPresent(RemoteTaskNotification.self, forKey: .taskNotification)
        self.suppressExpand = try? container.decodeIfPresent(Bool.self, forKey: .suppressExpand)
        self.resultDetail = try? container.decodeIfPresent(String.self, forKey: .resultDetail)
        self.resultDetailTone = try? container.decodeIfPresent(String.self, forKey: .resultDetailTone)
        self.toolCardHeadlines = try? container.decodeIfPresent(
            [String: RemoteToolCardHeadlineCopy].self,
            forKey: .toolCardHeadlines
        )
        self.mcpToolAction = try? container.decodeIfPresent(String.self, forKey: .mcpToolAction)
        self.mcpToolDetails = try? container.decodeIfPresent([String: String].self, forKey: .mcpToolDetails)
        self.artifact = try? container.decode(GeneratedMediaKind.self, forKey: .artifact)
        self.imagePaths = try? container.decode([String].self, forKey: .imagePaths)
        self.videoPaths = try? container.decode([String].self, forKey: .videoPaths)
        self.hasMcpApp = container.contains(.mcpApp)
            && (try? container.decodeNil(forKey: .mcpApp)) == false
    }

    init(
        toolCallId: String? = nil,
        toolName: String,
        parentToolCallId: String? = nil,
        phase: String = "succeeded",
        headline: String = "",
        headlineDetail: String? = nil,
        editLineDelta: RemoteEditLineDelta? = nil,
        deleteFileBaselineText: String? = nil,
        fileToolDiffArgumentsJson: String? = nil,
        fileChangeDiff: RemoteFileChangeDiff? = nil,
        detailLines: [String] = [],
        argsExcerpt: String? = nil,
        outputExcerpt: String? = nil,
        backgroundTask: RemoteBackgroundTaskRecord? = nil,
        taskNotification: RemoteTaskNotification? = nil,
        suppressExpand: Bool? = nil,
        resultDetail: String? = nil,
        resultDetailTone: String? = nil,
        toolCardHeadlines: [String: RemoteToolCardHeadlineCopy]? = nil,
        mcpToolAction: String? = nil,
        mcpToolDetails: [String: String]? = nil,
        hasMcpApp: Bool = false
    ) {
        self.toolCallId = toolCallId
        self.toolName = toolName
        self.parentToolCallId = parentToolCallId
        self.phase = phase
        self.headline = headline
        self.headlineDetail = headlineDetail
        self.editLineDelta = editLineDelta
        self.deleteFileBaselineText = deleteFileBaselineText
        self.fileToolDiffArgumentsJson = fileToolDiffArgumentsJson
        self.fileChangeDiff = fileChangeDiff
        self.detailLines = detailLines
        self.argsExcerpt = argsExcerpt
        self.outputExcerpt = outputExcerpt
        self.backgroundTask = backgroundTask
        self.taskNotification = taskNotification
        self.suppressExpand = suppressExpand
        self.resultDetail = resultDetail
        self.resultDetailTone = resultDetailTone
        self.toolCardHeadlines = toolCardHeadlines
        self.mcpToolAction = mcpToolAction
        self.mcpToolDetails = mcpToolDetails
        self.hasMcpApp = hasMcpApp
    }
}

struct RemoteMessageAuxSnapshot: Decodable, Equatable, Sendable {
    let thinking: String?
    let compaction: String?
    let turnError: Bool?
}

struct RemoteConversationMessageSnapshot: Decodable, Equatable, Sendable {
    let id: Int
    let role: String
    let content: String
    let tool: RemoteToolBlockSnapshot?
    let aux: RemoteMessageAuxSnapshot?
    let pending: Bool
    let queued: Bool?
}

struct RemotePendingAssistantAux: Decodable, Equatable, Sendable {
    let kind: String
    let statusText: String
    let detailText: String?
}

struct RemoteFileDiffPreviewPayload: Decodable, Equatable, Sendable {
    let relativePath: String
    let languageId: String?
    let original: String
    let modified: String
    let defaultOpen: Bool?
}

struct RemoteFileContentPreviewPayload: Decodable, Equatable, Sendable {
    let relativePath: String
    let languageId: String?
    let content: String
    let directory: Bool?
    let defaultOpen: Bool?
}

struct RemotePendingToolApprovalSnapshot: Decodable, Equatable, Sendable {
    let requestId: String?
    let toolName: String
    let prompt: String
    var primaryText: String?
    let shellCommand: String?
    let mcpToolCallArgumentsJson: String?
    let fileDiffPreviews: [RemoteFileDiffPreviewPayload]?
    let fileContentPreview: RemoteFileContentPreviewPayload?
    let hookMessage: String?
    let requestedApprovalLevel: String?
    let hasRememberTarget: Bool

    enum CodingKeys: String, CodingKey {
        case requestId
        case toolName
        case prompt
        case primaryText
        case shellCommand
        case mcpToolCallArgumentsJson
        case fileDiffPreviews
        case fileContentPreview
        case hookMessage
        case requestedApprovalLevel
        case rememberTarget
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        self.requestId = try? container.decodeIfPresent(String.self, forKey: .requestId)
        self.toolName = (try? container.decode(String.self, forKey: .toolName)) ?? ""
        self.primaryText = try? container.decode(String.self, forKey: .primaryText)
        self.prompt = (try? container.decode(String.self, forKey: .prompt)) ?? ""
        self.shellCommand = try? container.decodeIfPresent(String.self, forKey: .shellCommand)
        self.mcpToolCallArgumentsJson = try? container.decodeIfPresent(String.self, forKey: .mcpToolCallArgumentsJson)
        self.fileDiffPreviews = try? container.decodeIfPresent([RemoteFileDiffPreviewPayload].self, forKey: .fileDiffPreviews)
        self.fileContentPreview = try? container.decodeIfPresent(RemoteFileContentPreviewPayload.self, forKey: .fileContentPreview)
        self.hookMessage = try? container.decodeIfPresent(String.self, forKey: .hookMessage)
        self.requestedApprovalLevel = try? container.decodeIfPresent(String.self, forKey: .requestedApprovalLevel)
        self.hasRememberTarget = container.contains(.rememberTarget)
            && (try? container.decodeNil(forKey: .rememberTarget)) == false
    }

    init(
        requestId: String? = nil,
        toolName: String,
        prompt: String,
        shellCommand: String? = nil,
        mcpToolCallArgumentsJson: String? = nil,
        fileDiffPreviews: [RemoteFileDiffPreviewPayload]? = nil,
        fileContentPreview: RemoteFileContentPreviewPayload? = nil,
        hookMessage: String? = nil,
        requestedApprovalLevel: String? = nil,
        hasRememberTarget: Bool = false
    ) {
        self.requestId = requestId
        self.toolName = toolName
        self.prompt = prompt
        self.shellCommand = shellCommand
        self.mcpToolCallArgumentsJson = mcpToolCallArgumentsJson
        self.fileDiffPreviews = fileDiffPreviews
        self.fileContentPreview = fileContentPreview
        self.hookMessage = hookMessage
        self.requestedApprovalLevel = requestedApprovalLevel
        self.hasRememberTarget = hasRememberTarget
    }
}

struct RemoteAskQuestionsOptionSpec: Decodable, Equatable, Sendable {
    let id: String
    let label: String
    let summary: String?
}

struct RemoteAskQuestionsQuestionSpec: Decodable, Equatable, Sendable {
    let id: String
    let title: String
    let allowMultiple: Bool
    let options: [RemoteAskQuestionsOptionSpec]
}

struct RemoteAskQuestionsRequestPayload: Decodable, Equatable, Sendable {
    let title: String?
    let questions: [RemoteAskQuestionsQuestionSpec]
}

struct RemotePendingQuestionsSnapshot: Decodable, Equatable, Sendable {
    let requestId: String?
    let toolCallId: String
    let toolName: String
    let request: RemoteAskQuestionsRequestPayload
}

struct RemoteComposerPrediction: Decodable, Equatable, Sendable {
    let sourceTurnId: String
    let suggestion: String
}

// Only presence matters for the native composer. Resource contents can be large.
struct RemotePendingMcpResource: Decodable, Equatable, Sendable {}
struct RemoteSubagentViewer: Decodable, Equatable, Sendable {}

struct RemoteConversationSnapshot: Decodable, Equatable, Sendable {
    let revision: Int
    let messages: [RemoteConversationMessageSnapshot]
    let pendingAuxState: RemotePendingAssistantAux?
    let pendingToolApproval: RemotePendingToolApprovalSnapshot?
    let pendingQuestions: RemotePendingQuestionsSnapshot?
    let isBusy: Bool
    var composerPrediction: RemoteComposerPrediction?
    var pendingImagePaths: [String]?
    var pendingMcpResources: [RemotePendingMcpResource]?
}

struct RemoteDesktopSnapshot: Decodable, Equatable, Sendable {
    let sessionListRevision: Int
    let workspaceRoot: String
    let userHomeDirectory: String?
    let workspaceBinding: String?
    let runtimeReady: Bool?
    let runtimeError: String?
    let config: RemoteConfigSnapshot
    let conversation: RemoteConversationSnapshot
    let activeSession: RemoteActiveSessionSnapshot?
    var subagentViewer: RemoteSubagentViewer?

    func allowsComposerPredictions(for sessionID: String, providers: [RemoteProviderInspectedInstance]) -> Bool {
        guard activeSession?.sessionId == sessionID, !sessionID.isEmpty, activeSession?.readOnly != true,
              config.composerPredictions != false, subagentViewer == nil,
              !conversation.messages.isEmpty, conversation.pendingQuestions == nil,
              conversation.pendingToolApproval == nil, conversation.pendingImagePaths?.isEmpty != false,
              conversation.pendingMcpResources?.isEmpty != false
        else { return false }
        return directMedia(providers: providers) == nil
    }

    func directMedia(providers: [RemoteProviderInspectedInstance]) -> GeneratedMediaKind? {
        let model = config.activeModel
        return providers.first { $0.id == model.providerId }?.directMedia(modelName: model.name)
    }
}

// MARK: - Outbound Command Payloads

struct RemoteApprovalDecisionPayload: Encodable, Equatable, Sendable {
    let kind: String
    let remember: String?
    let userMessage: String?

    static func allow(rememberConfig: Bool = false) -> Self {
        Self(kind: "allow", remember: rememberConfig ? "config" : nil, userMessage: nil)
    }

    static func deny() -> Self {
        Self(kind: "deny", remember: nil, userMessage: nil)
    }

    static func guidance(_ message: String) -> Self {
        Self(kind: "guidance", remember: nil, userMessage: message)
    }
}

struct RemoteAskQuestionsAnswerPayload: Encodable, Equatable, Sendable {
    let questionId: String
    let selectedOptionIds: [String]
    let customText: String?
}

struct RemoteAskQuestionsResultPayload: Encodable, Equatable, Sendable {
    let status: String
    let answers: [RemoteAskQuestionsAnswerPayload]?

    static func answered(_ answers: [RemoteAskQuestionsAnswerPayload]) -> Self {
        Self(status: "answered", answers: answers)
    }

    static func skipped() -> Self {
        Self(status: "skipped", answers: nil)
    }
}
