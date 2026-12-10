import Foundation

enum ApprovalDecision: Equatable, Sendable {
    case allow
    case alwaysAllow
    case deny
    case guidance(String)
}

enum AutomationApprovalLevel: Equatable, Sendable {
    case `default`
    case bypassApproval

    var titleKey: String.LocalizationValue {
        switch self {
        case .default: "approval.level.default"
        case .bypassApproval: "approval.level.bypass"
        }
    }

    var systemImage: String {
        switch self {
        case .default: "checkmark.shield"
        case .bypassApproval: "exclamationmark.shield"
        }
    }
}

struct ApprovalFileContentPreview: Equatable, Sendable {
    let relativePath: String
    let content: String
    let isDirectoryListing: Bool

    var fileName: String {
        (relativePath as NSString).lastPathComponent
    }

    var directoryLabel: String {
        let dir = (relativePath as NSString).deletingLastPathComponent
        return dir == "." || dir == "/" && relativePath == "/" ? "" : dir
    }

    var lines: [String] {
        let normalized = content.replacingOccurrences(of: "\r\n", with: "\n")
        let trimmedTrailingNewline = normalized.hasSuffix("\n")
            ? String(normalized.dropLast())
            : normalized
        return trimmedTrailingNewline.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
    }
}

struct ApprovalFileDiffPreview: Identifiable, Equatable, Sendable {
    let id: String
    let relativePath: String
    let lines: [DiffLine]
    let lineDelta: ToolLineDelta

    init(relativePath: String, lines: [DiffLine]) {
        self.id = relativePath
        self.relativePath = relativePath
        self.lines = lines
        let added = lines.reduce(0) { $0 + ($1.kind == .added ? 1 : 0) }
        let removed = lines.reduce(0) { $0 + ($1.kind == .removed ? 1 : 0) }
        self.lineDelta = ToolLineDelta(added: added, removed: removed)
    }

    var fileName: String {
        (relativePath as NSString).lastPathComponent
    }

    var directoryLabel: String {
        let dir = (relativePath as NSString).deletingLastPathComponent
        return dir == "." ? "" : dir
    }
}

enum ApprovalPreviewBody: Equatable, Sendable {
    case none
    case shellCommand(String)
    case fileContent(ApprovalFileContentPreview)
    case fileDiffs([ApprovalFileDiffPreview])
    case mcpArgumentsJSON(String)
    case automation(overview: String, level: AutomationApprovalLevel)
    case plainText(String)
}

struct PendingApprovalRequest: Identifiable, Equatable, Sendable {
    let id: UUID
    let requestID: String?
    let toolName: String
    let title: String
    let body: ApprovalPreviewBody
    let autoReviewBlockReason: String?
    let hookMessage: String?
    let canAlwaysAllow: Bool

    init(
        id: UUID = UUID(),
        requestID: String? = nil,
        toolName: String,
        title: String,
        body: ApprovalPreviewBody,
        autoReviewBlockReason: String? = nil,
        hookMessage: String? = nil,
        canAlwaysAllow: Bool = false
    ) {
        self.id = id
        self.requestID = requestID
        self.toolName = toolName
        self.title = title
        self.body = body
        self.autoReviewBlockReason = autoReviewBlockReason
        self.hookMessage = hookMessage
        self.canAlwaysAllow = canAlwaysAllow
    }
}
