import SwiftUI

struct ConversationThreadHeaderInfo: Equatable, Sendable {
    let title: String
    let workspace: String

    static func resolve(
        items: [ConversationItem],
        selectedThread: ThreadItem?,
        activeSessionDisplayName: String? = nil,
        fallbackWorkspaceName: String? = nil,
        bundle: Bundle = .main
    ) -> ConversationThreadHeaderInfo? {
        guard !items.isEmpty else { return nil }

        let title: String
        if let activeTitle = activeSessionDisplayName?.trimmingCharacters(in: .whitespacesAndNewlines),
           !activeTitle.isEmpty
        {
            title = activeTitle
        } else if let selectedTitle = selectedThread?.title.trimmingCharacters(in: .whitespacesAndNewlines),
                  !selectedTitle.isEmpty
        {
            title = selectedTitle
        } else if let firstPrompt = firstUserPromptTitle(in: items) {
            title = firstPrompt
        } else {
            title = bundle.localizedString(forKey: "sidebar.new_thread", value: nil, table: nil)
        }

        let workspace: String
        if let rawWorkspace = selectedThread?.workspaceName?.trimmingCharacters(in: .whitespacesAndNewlines),
           !rawWorkspace.isEmpty
        {
            workspace = rawWorkspace
        } else if let fallback = fallbackWorkspaceName?.trimmingCharacters(in: .whitespacesAndNewlines),
                  !fallback.isEmpty
        {
            workspace = fallback
        } else {
            workspace = bundle.localizedString(forKey: "sidebar.no_workspace", value: nil, table: nil)
        }

        return ConversationThreadHeaderInfo(title: title, workspace: workspace)
    }

    private static func firstUserPromptTitle(in items: [ConversationItem]) -> String? {
        for item in items {
            if case .userMessage(let message) = item {
                let firstLine = message.text
                    .split(whereSeparator: \.isNewline)
                    .first
                    .map { String($0).trimmingCharacters(in: .whitespacesAndNewlines) } ?? ""
                if !firstLine.isEmpty {
                    return firstLine
                }
            }
        }
        return nil
    }
}

struct ConversationThreadHeaderPill: View {
    let info: ConversationThreadHeaderInfo

    var body: some View {
        VStack(spacing: 1) {
            Text(info.title)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(.primary)
                .lineLimit(1)
                .truncationMode(.tail)

            Text(info.workspace)
                .font(.caption2)
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .truncationMode(.middle)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 5)
        .frame(minHeight: 44)
        .glassEffect(.regular, in: .capsule)
        .accessibilityElement(children: .combine)
    }
}
