import SwiftUI

struct ProcessGroupCardView: View {
    let group: ConversationProcessGroup
    let items: [ConversationItem]

    @State private var manualExpanded = false
    @State private var autoOpenedForApproval = false

    private static var expandAnimation: Animation {
        .spring(response: 0.32, dampingFraction: 0.88)
    }

    private var renderableIndices: [Int] {
        group.renderableIndices
    }

    private var isInteractive: Bool {
        !renderableIndices.isEmpty
    }

    private var isExpanded: Bool {
        isInteractive && (manualExpanded || autoOpenedForApproval)
    }

    private var summary: String {
        ProcessSummaryFormatter.formatGroupSummary(group: group, items: items)
    }

    var body: some View {
        if !summary.isEmpty {
            VStack(alignment: .leading, spacing: 0) {
                headerRow

                if isExpanded {
                    VStack(alignment: .leading, spacing: 12) {
                        ForEach(renderableIndices, id: \.self) { index in
                            if items.indices.contains(index) {
                                groupChildRow(items[index])
                            }
                        }
                    }
                    .padding(.top, 12)
                    .padding(.bottom, 4)
                    .transition(.blurReplace)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .onAppear {
                autoOpenedForApproval = group.awaitsUser
            }
            .onChange(of: group.awaitsUser) { _, awaitsUser in
                withAnimation(Self.expandAnimation) {
                    if awaitsUser {
                        if !manualExpanded {
                            autoOpenedForApproval = true
                        }
                    } else if autoOpenedForApproval {
                        autoOpenedForApproval = false
                    }
                }
            }
        }
    }

    private var headerRow: some View {
        Button {
            guard isInteractive else { return }
            withAnimation(Self.expandAnimation) {
                autoOpenedForApproval = false
                manualExpanded.toggle()
            }
        } label: {
            HStack(alignment: .center, spacing: 6) {
                headerLabel
                    .lineLimit(isExpanded ? nil : 1)
                    .truncationMode(.tail)

                if isExpanded && isInteractive {
                    Image(systemName: "chevron.down")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(.tertiary)
                        .transition(.opacity.combined(with: .scale(scale: 0.85)))
                }

                Spacer(minLength: 0)
            }
            .padding(.vertical, 4)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!isInteractive)
    }

    @ViewBuilder
    private var headerLabel: some View {
        if group.isRunning || group.awaitingModel {
            HStack(alignment: .firstTextBaseline, spacing: 5) {
                ShimmerText(text: summary, active: true)

                if group.isFailed {
                    Text("tool.failed")
                        .font(.subheadline)
                        .foregroundStyle(.tertiary)
                }
            }
        } else {
            Text(composedHeaderAttributedString)
                .font(.subheadline)
        }
    }

    private var composedHeaderAttributedString: AttributedString {
        var combined = AttributedString(summary)
        combined.foregroundColor = Color.secondary

        if group.isFailed {
            let failedLabel = String(localized: "tool.failed")
            var suffix = AttributedString(" \(failedLabel)")
            suffix.foregroundColor = Color(.tertiaryLabel)
            combined.append(suffix)
        }

        return combined
    }

    @ViewBuilder
    private func groupChildRow(_ item: ConversationItem) -> some View {
        switch item {
        case .thought(let thought):
            ThoughtCardView(item: thought)
        case .toolCall(let tool):
            ToolCallCardView(tool: tool)
        case .userMessage, .assistantMessage:
            EmptyView()
        }
    }
}

/// Standalone Code Mode `execute` card (used for backgrounded execute tasks and concurrently
/// running foreground executes). Promotes aggregated child category counts to the header without
/// an "Executed" prefix and renders flat child tools or execution output without QuickJS source.
struct StandaloneExecuteCardView: View {
    let tool: ToolCallItem
    let children: [ToolCallItem]

    @State private var manualExpanded = false
    @State private var autoOpenedForApproval = false

    private static var expandAnimation: Animation {
        .spring(response: 0.32, dampingFraction: 0.88)
    }

    private var visibleChildren: [ToolCallItem] {
        children.filter { !ProcessToolCategory.hiddenToolNames.contains($0.toolName) }
    }

    private var hasChildren: Bool {
        !visibleChildren.isEmpty
    }

    private var hasOutputPanel: Bool {
        tool.body.hasExpandableContent
    }

    private var canExpand: Bool {
        hasChildren || hasOutputPanel
    }

    private var isRunning: Bool {
        tool.phase.showsShimmer
    }

    private var awaitsUser: Bool {
        visibleChildren.contains { $0.awaitsUser }
    }

    private var isExpanded: Bool {
        canExpand && (manualExpanded || autoOpenedForApproval)
    }

    private var headlineText: String {
        if hasChildren {
            let summary = ProcessSummaryFormatter.formatToolSummary(for: visibleChildren)
            if !summary.isEmpty {
                return summary
            }
        }
        return String(localized: String.LocalizationValue(tool.activeHeadlineKey))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            headerRow

            if isExpanded {
                expandedBody
                    .padding(.top, hasChildren ? 12 : 8)
                    .padding(.bottom, 4)
                    .transition(.blurReplace)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .blurFadeArrival(tool.isNewlyArrived)
        .onAppear {
            autoOpenedForApproval = awaitsUser
        }
        .onChange(of: awaitsUser) { _, nextAwaitsUser in
            withAnimation(Self.expandAnimation) {
                if nextAwaitsUser {
                    if !manualExpanded {
                        autoOpenedForApproval = true
                    }
                } else if autoOpenedForApproval {
                    autoOpenedForApproval = false
                }
            }
        }
    }

    private var headerRow: some View {
        Button {
            guard canExpand else { return }
            withAnimation(Self.expandAnimation) {
                autoOpenedForApproval = false
                manualExpanded.toggle()
            }
        } label: {
            HStack(alignment: .center, spacing: 6) {
                headerLabel
                    .lineLimit(isExpanded ? nil : 1)
                    .truncationMode(.tail)

                if isExpanded && canExpand {
                    Image(systemName: "chevron.down")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(.tertiary)
                        .transition(.opacity.combined(with: .scale(scale: 0.85)))
                }

                Spacer(minLength: 0)
            }
            .padding(.vertical, 4)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!canExpand)
    }

    @ViewBuilder
    private var headerLabel: some View {
        if isRunning {
            ShimmerText(text: headlineText, active: true)
        } else {
            Text(composedHeaderAttributedString)
                .font(.subheadline)
        }
    }

    private var composedHeaderAttributedString: AttributedString {
        var combined = AttributedString(headlineText)
        combined.foregroundColor = Color.secondary

        if tool.phase == .failed && !tool.isTaskNotification {
            let failedLabel = String(localized: "tool.failed")
            var suffix = AttributedString(" \(failedLabel)")
            suffix.foregroundColor = Color(.tertiaryLabel)
            combined.append(suffix)
        }

        return combined
    }

    @ViewBuilder
    private var expandedBody: some View {
        if hasChildren {
            VStack(alignment: .leading, spacing: 12) {
                ForEach(visibleChildren) { child in
                    ToolCallCardView(tool: child)
                }
            }
        } else if case .execute(let output) = tool.body {
            ExecuteOutputCard(output: output)
        }
    }
}

struct ExecuteOutputCard: View {
    let output: String?

    var body: some View {
        let trimmed = output?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if trimmed.isEmpty {
            let shape = RoundedRectangle(cornerRadius: 10, style: .continuous)
            Text("tool.execute_output_empty")
                .font(.caption.monospaced())
                .foregroundStyle(.tertiary)
                .padding(10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(shape.fill(Color(.secondarySystemFill).opacity(0.45)))
                .overlay(shape.stroke(Color(.separator).opacity(0.30), lineWidth: 0.5))
        } else {
            ToolMonospaceCard(text: trimmed)
        }
    }
}
