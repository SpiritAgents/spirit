import Foundation

enum ApprovalDecision: Equatable, Sendable {
    case allow
    case alwaysAllow
    case deny
    case guidance(String)
}

enum AutomationApprovalLevel: Equatable, Sendable {
    case `default`
    case autoApproval
    case bypassApproval

    var titleKey: String.LocalizationValue {
        switch self {
        case .default: "approval.level.default"
        case .autoApproval: "approval.level.auto"
        case .bypassApproval: "approval.level.bypass"
        }
    }

    var systemImage: String {
        switch self {
        case .default: "checkmark.shield"
        case .autoApproval: "bolt.shield"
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
    let toolName: String
    let title: String
    let body: ApprovalPreviewBody
    let autoReviewBlockReason: String?
    let hookMessage: String?
    let canAlwaysAllow: Bool

    init(
        id: UUID = UUID(),
        toolName: String,
        title: String,
        body: ApprovalPreviewBody,
        autoReviewBlockReason: String? = nil,
        hookMessage: String? = nil,
        canAlwaysAllow: Bool = false
    ) {
        self.id = id
        self.toolName = toolName
        self.title = title
        self.body = body
        self.autoReviewBlockReason = autoReviewBlockReason
        self.hookMessage = hookMessage
        self.canAlwaysAllow = canAlwaysAllow
    }
}

/// Maps Composer demo keywords to every approval card state supported by Spirit Web.
enum ApprovalDemoKind: String, CaseIterable, Sendable {
    case hookShell
    case compoundShell
    case shell
    case hookReadFile
    case readFile
    case listDirectory
    case createFile
    case editFile
    case deleteFile
    case applyPatch
    case createPlan
    case createAutomation
    case webFetch
    case mcpAccess
    case mcpToolCall

    /// Matches user composer text against demo trigger keywords (longest/most-specific phrases first).
    static func match(in rawText: String) -> ApprovalDemoKind? {
        let normalized = rawText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !normalized.isEmpty else { return nil }

        let rules: [(keywords: [String], kind: ApprovalDemoKind)] = [
            (["hook shell", "hook-shell", "钩子命令"], .hookShell),
            (["shell script", "heredoc", "compound shell", "复合命令"], .compoundShell),
            (["hook read", "hook-read", "钩子读取"], .hookReadFile),
            (["mcp access", "mcp-access", "资源授权", "资源"], .mcpAccess),
            (["create plan", "plan", "计划"], .createPlan),
            (["create automation", "automation", "自动化"], .createAutomation),
            (["apply patch", "patch", "补丁"], .applyPatch),
            (["create file", "create", "创建文件", "新建文件"], .createFile),
            (["edit file", "edit", "编辑"], .editFile),
            (["delete file", "delete", "删除"], .deleteFile),
            (["web fetch", "fetch", "网页"], .webFetch),
            (["read file", "read", "读取"], .readFile),
            (["ls", "list dir", "目录"], .listDirectory),
            (["mcp", "tool_call", "工具调用"], .mcpToolCall),
            (["shell", "命令", "approval", "审批"], .shell),
        ]

        for rule in rules {
            if rule.keywords.contains(where: { normalized.contains($0) }) {
                return rule.kind
            }
        }
        return nil
    }

    func buildRequest() -> PendingApprovalRequest {
        let defaultAutoReview =
            "Auto-review could not prove this call is read-only, so a manual decision is required."

        switch self {
        case .shell:
            return PendingApprovalRequest(
                toolName: "shell",
                title: "Preview the top of the README",
                body: .shellCommand("cat README.md | head -50"),
                autoReviewBlockReason: defaultAutoReview,
                canAlwaysAllow: true
            )

        case .compoundShell:
            return PendingApprovalRequest(
                toolName: "shell",
                title: "Compare JSON output across runtimes",
                body: .shellCommand(
                    """
                    python3 - <<'PY' && node -e "console.log(JSON.stringify({ runtime: 'node', ok: true }))"
                    import json
                    print(json.dumps({ "runtime": "python", "ok": True }))
                    PY
                    """
                ),
                autoReviewBlockReason:
                    "Auto-review could not confirm the heredoc boundary handling in this compound command, so a manual decision is required.",
                canAlwaysAllow: true
            )

        case .hookShell:
            return PendingApprovalRequest(
                toolName: "shell",
                title: "Verify the desktop build",
                body: .shellCommand("pnpm run build:desktop"),
                autoReviewBlockReason: defaultAutoReview,
                hookMessage:
                    "Workspace hook pre-build-guard asks for confirmation before running build commands.",
                canAlwaysAllow: true
            )

        case .readFile:
            return PendingApprovalRequest(
                toolName: "read_file",
                title: String(localized: "approval.title.read_file_outside_workspace"),
                body: .fileContent(
                    ApprovalFileContentPreview(
                        relativePath: "/etc/hosts",
                        content: """
                        ##
                        # Host Database
                        #
                        # localhost is used to configure the loopback interface
                        ##
                        127.0.0.1\tlocalhost
                        255.255.255.255\tbroadcasthost
                        ::1\t\tlocalhost
                        """,
                        isDirectoryListing: false
                    )
                ),
                autoReviewBlockReason: defaultAutoReview,
                canAlwaysAllow: true
            )

        case .hookReadFile:
            return PendingApprovalRequest(
                toolName: "read_file",
                title: String(localized: "approval.title.read_file_outside_workspace"),
                body: .fileContent(
                    ApprovalFileContentPreview(
                        relativePath: "/var/log/system.log",
                        content: """
                        [12:01:04] daemon: checkpoint written
                        [12:01:05] daemon: idle
                        [12:01:06] daemon: rotating log segment
                        [12:01:07] daemon: idle
                        """,
                        isDirectoryListing: false
                    )
                ),
                autoReviewBlockReason: defaultAutoReview,
                hookMessage:
                    "Workspace hook audit-outside-reads asks for confirmation before reading files outside the workspace.",
                canAlwaysAllow: true
            )

        case .listDirectory:
            let dirPath = "/opt/spirit-tools"
            return PendingApprovalRequest(
                toolName: "ls",
                title: String(format: String(localized: "approval.title.list_directory"), dirPath),
                body: .fileContent(
                    ApprovalFileContentPreview(
                        relativePath: dirPath,
                        content: """
                        bin/
                        share/
                        CHANGELOG.md
                        README.md
                        """,
                        isDirectoryListing: true
                    )
                ),
                autoReviewBlockReason: defaultAutoReview,
                canAlwaysAllow: true
            )

        case .createFile:
            return PendingApprovalRequest(
                toolName: "create_file",
                title: String(localized: "approval.title.create_file"),
                body: .fileDiffs([
                    ApprovalFileDiffPreview(
                        relativePath: "docs/approval-form-preview-notes.md",
                        lines: [
                            DiffLine(kind: .added, text: "+# Approval Form Preview Notes"),
                            DiffLine(kind: .added, text: "+"),
                            DiffLine(kind: .added, text: "+- Keep the card chrome consistent across tools."),
                            DiffLine(kind: .added, text: "+- File changes render as a diff preview frame."),
                            DiffLine(kind: .added, text: "+- Tall content scrolls cleanly inside a capped frame."),
                        ]
                    ),
                ]),
                autoReviewBlockReason: defaultAutoReview,
                canAlwaysAllow: false
            )

        case .editFile:
            return PendingApprovalRequest(
                toolName: "edit_file",
                title: String(localized: "approval.title.edit_file"),
                body: .fileDiffs([
                    ApprovalFileDiffPreview(
                        relativePath: "apps/ios/Spirit/Conversation/ConversationComposerView.swift",
                        lines: [
                            DiffLine(kind: .hunk, text: "@@ -86,5 +86,5 @@"),
                            DiffLine(kind: .context, text: "            Button(action: onSelectModel) {"),
                            DiffLine(kind: .context, text: "                Text(modelName)"),
                            DiffLine(kind: .removed, text: "-                    .foregroundStyle(.secondary)"),
                            DiffLine(kind: .added, text: "+                    .foregroundStyle(.primary)"),
                            DiffLine(kind: .context, text: "            }"),
                        ]
                    ),
                ]),
                autoReviewBlockReason: defaultAutoReview,
                canAlwaysAllow: false
            )

        case .deleteFile:
            return PendingApprovalRequest(
                toolName: "delete_file",
                title: String(localized: "approval.title.delete_file"),
                body: .fileDiffs([
                    ApprovalFileDiffPreview(
                        relativePath: "tmp/approval-preview-scratch.log",
                        lines: [
                            DiffLine(kind: .removed, text: "-[12:01:04] render frame ok"),
                            DiffLine(kind: .removed, text: "-[12:01:05] render frame ok"),
                            DiffLine(kind: .removed, text: "-[12:01:06] warn: dropped 2 frames"),
                            DiffLine(kind: .removed, text: "-[12:01:07] render frame ok"),
                        ]
                    ),
                ]),
                autoReviewBlockReason: defaultAutoReview,
                canAlwaysAllow: false
            )

        case .applyPatch:
            return PendingApprovalRequest(
                toolName: "apply_patch",
                title: String(localized: "approval.title.edit_file"),
                body: .fileDiffs([
                    ApprovalFileDiffPreview(
                        relativePath: "packages/web/src/hooks/use-conversation-demo.ts",
                        lines: [
                            DiffLine(kind: .hunk, text: "@@ -1,3 +1,3 @@"),
                            DiffLine(kind: .removed, text: "-import { useMemo } from \"react\";"),
                            DiffLine(kind: .added, text: "+import { useMemo, useState } from \"react\";"),
                            DiffLine(kind: .context, text: " import { resolveAlpha } from \"@/lib/alpha\";"),
                            DiffLine(kind: .hunk, text: "@@ -18,3 +18,3 @@"),
                            DiffLine(kind: .context, text: "   const summary = useMemo(() => rows.join(\" · \"), [rows]);"),
                            DiffLine(kind: .removed, text: "-  return { rows, summary, beta: resolveBeta(input) };"),
                            DiffLine(kind: .added, text: "+  return { rows, summary, beta: resolveBeta(input, { strict: true }) };"),
                        ]
                    ),
                ]),
                autoReviewBlockReason: defaultAutoReview,
                canAlwaysAllow: false
            )

        case .createPlan:
            return PendingApprovalRequest(
                toolName: "create_plan",
                title: String(localized: "approval.title.create_plan"),
                body: .fileDiffs([
                    ApprovalFileDiffPreview(
                        relativePath: "plans/approval-form-style-polish.md",
                        lines: [
                            DiffLine(kind: .added, text: "+# Plan: Approval Form Style Polish"),
                            DiffLine(kind: .added, text: "+"),
                            DiffLine(kind: .added, text: "+## Goals"),
                            DiffLine(kind: .added, text: "+- Every file approval renders a capped preview frame."),
                            DiffLine(kind: .added, text: "+- Shell approvals show the exact pending command."),
                            DiffLine(kind: .added, text: "+- Hook-gated approvals surface hook messages inline."),
                            DiffLine(kind: .added, text: "+- Guidance input lets the user deny with instructions."),
                        ]
                    ),
                ]),
                autoReviewBlockReason: defaultAutoReview,
                canAlwaysAllow: false
            )

        case .createAutomation:
            return PendingApprovalRequest(
                toolName: "create_automation",
                title: String(
                    format: String(localized: "approval.title.create_automation_daily"),
                    "Nightly Session Sweep",
                    "09:00"
                ),
                body: .automation(
                    overview: """
                    Read the sessions that finished since the last run, summarize what each one changed, and file a short report in the automation's thread. Flag sessions that ended with unresolved approval prompts so a human can sweep them in the morning.
                    """,
                    level: .default
                ),
                autoReviewBlockReason: defaultAutoReview,
                canAlwaysAllow: false
            )

        case .webFetch:
            let url = "https://github.com/SpiritAgents/spirit/releases"
            return PendingApprovalRequest(
                toolName: "web_fetch",
                title: String(format: String(localized: "approval.title.fetch_web_page"), url),
                body: .none,
                autoReviewBlockReason: defaultAutoReview,
                canAlwaysAllow: false
            )

        case .mcpToolCall:
            return PendingApprovalRequest(
                toolName: "tool_call",
                title: "Notes · search_notes",
                body: .mcpArgumentsJSON(
                    """
                    {
                      "query": "approval preview",
                      "limit": 5
                    }
                    """
                ),
                autoReviewBlockReason: defaultAutoReview,
                canAlwaysAllow: false
            )

        case .mcpAccess:
            let subject = "https://example.com"
            return PendingApprovalRequest(
                toolName: "tool_call",
                title: String(format: String(localized: "approval.title.use_resource"), subject),
                body: .none,
                autoReviewBlockReason: defaultAutoReview,
                canAlwaysAllow: false
            )
        }
    }
}
