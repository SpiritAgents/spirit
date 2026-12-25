import Foundation

enum ConversationItem: Identifiable, Equatable, Sendable {
    case userMessage(UserMessageItem)
    case thought(ThoughtItem)
    case toolCall(ToolCallItem)
    case assistantMessage(AssistantMessageItem)

    var id: UUID {
        switch self {
        case .userMessage(let item): item.id
        case .thought(let item): item.id
        case .toolCall(let item): item.id
        case .assistantMessage(let item): item.id
        }
    }
}

struct UserMessageItem: Identifiable, Equatable, Sendable {
    let id: UUID
    var text: String
    var isNewlySent: Bool

    init(id: UUID = UUID(), text: String, isNewlySent: Bool = false) {
        self.id = id
        self.text = text
        self.isNewlySent = isNewlySent
    }
}

struct ThoughtItem: Identifiable, Equatable, Sendable {
    let id: UUID
    var text: String
    var isLive: Bool
    var isNewlyArrived: Bool

    init(
        id: UUID = UUID(),
        text: String,
        isLive: Bool = false,
        isNewlyArrived: Bool = false
    ) {
        self.id = id
        self.text = text
        self.isLive = isLive
        self.isNewlyArrived = isNewlyArrived
    }
}

enum ToolCallPhase: Equatable, Sendable {
    case running
    case succeeded
    case failed

    var showsShimmer: Bool {
        self == .running
    }
}

struct ToolLineDelta: Equatable, Sendable {
    let added: Int
    let removed: Int
}

struct DiffLine: Identifiable, Equatable, Sendable {
    enum Kind: Equatable, Sendable {
        case hunk
        case context
        case added
        case removed
    }

    let id: UUID
    let kind: Kind
    let text: String

    init(id: UUID = UUID(), kind: Kind, text: String) {
        self.id = id
        self.kind = kind
        self.text = text
    }
}

struct AskQuestionAnswerGroup: Identifiable, Equatable, Sendable {
    let id: UUID
    let question: String
    let answers: [String]

    init(id: UUID = UUID(), question: String, answers: [String]) {
        self.id = id
        self.question = question
        self.answers = answers
    }
}

enum ToolCallBody: Equatable, Sendable {
    case readFile(path: String, lineRange: String?, content: String)
    case fileDiff(path: String, lines: [DiffLine])
    case shell(command: String, output: String, exitCode: Int?)
    case execute(output: String?)
    case askQuestions(groups: [AskQuestionAnswerGroup])
    case mcpTool(server: String, toolName: String, inputJSON: String, output: String)
    case diagnostics(output: String)
    case textOutput(input: String?, output: String)

    var hasExpandableContent: Bool {
        switch self {
        case .readFile(_, _, let content):
            !content.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        case .fileDiff(_, let lines):
            !lines.isEmpty
        case .shell(let command, let output, _):
            !command.isEmpty || !output.isEmpty
        case .execute(let output):
            !(output?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
        case .askQuestions(let groups):
            !groups.isEmpty
        case .mcpTool(_, _, let inputJSON, let output):
            !inputJSON.isEmpty || !output.isEmpty
        case .diagnostics(let output):
            !output.isEmpty
        case .textOutput(let input, let output):
            !(input ?? "").isEmpty || !output.isEmpty
        }
    }
}

/// Semantic verb of an extension-hosted MCP call, which still arrives as `tool_call`.
enum McpToolAction: String, Equatable, Sendable {
    case create
    case edit
    case delete

    var headlineKey: String {
        "tool.\(rawValue)"
    }
}

struct ToolCallItem: Identifiable, Equatable, Sendable {
    let id: UUID
    var toolName: String
    var toolCallID: String
    var parentToolCallID: String?
    var phase: ToolCallPhase
    /// Base verb key; the `_running` and `_succeeded` variants are derived from the phase.
    var headlineKey: String
    var headlineOverride: String?
    var mcpAction: McpToolAction?
    var detail: String?
    var resultDetail: String?
    var resultDetailFailed: Bool
    var lineDelta: ToolLineDelta?
    var media: GeneratedMedia?
    var body: ToolCallBody
    var isBackgroundTask: Bool
    var isTaskNotification: Bool
    var isMcpApp: Bool
    var awaitsUser: Bool
    var isNewlyArrived: Bool

    init(
        id: UUID = UUID(),
        toolName: String,
        toolCallID: String? = nil,
        parentToolCallID: String? = nil,
        phase: ToolCallPhase = .succeeded,
        headlineKey: String,
        headlineOverride: String? = nil,
        mcpAction: McpToolAction? = nil,
        detail: String? = nil,
        resultDetail: String? = nil,
        resultDetailFailed: Bool = false,
        lineDelta: ToolLineDelta? = nil,
        media: GeneratedMedia? = nil,
        body: ToolCallBody,
        isBackgroundTask: Bool = false,
        isTaskNotification: Bool = false,
        isMcpApp: Bool = false,
        awaitsUser: Bool = false,
        isNewlyArrived: Bool = false
    ) {
        self.id = id
        self.toolName = toolName
        self.toolCallID = toolCallID ?? id.uuidString
        self.parentToolCallID = parentToolCallID
        self.phase = phase
        self.headlineKey = headlineKey
        self.headlineOverride = headlineOverride
        self.mcpAction = mcpAction
        self.detail = detail
        self.resultDetail = resultDetail
        self.resultDetailFailed = resultDetailFailed
        self.lineDelta = lineDelta
        self.media = media
        self.body = body
        self.isBackgroundTask = isBackgroundTask
        self.isTaskNotification = isTaskNotification
        self.isMcpApp = isMcpApp
        self.awaitsUser = awaitsUser
        self.isNewlyArrived = isNewlyArrived
    }

    var activeHeadlineKey: String {
        switch phase {
        case .running: "\(headlineKey)_running"
        case .succeeded: "\(headlineKey)_succeeded"
        case .failed: headlineKey
        }
    }
}

struct AssistantMessageItem: Identifiable, Equatable, Sendable {
    let id: UUID
    var markdown: String
    var isStreaming: Bool
    var isError: Bool

    init(id: UUID = UUID(), markdown: String, isStreaming: Bool = false, isError: Bool = false) {
        self.id = id
        self.markdown = markdown
        self.isStreaming = isStreaming
        self.isError = isError
    }
}
