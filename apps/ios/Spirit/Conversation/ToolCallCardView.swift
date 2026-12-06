import SwiftUI

struct ToolCallCardView: View {
    let tool: ToolCallItem

    @State private var isExpanded = false
    @State private var showExecuteCode = false

    private static var expandAnimation: Animation {
        .spring(response: 0.32, dampingFraction: 0.88)
    }

    private var canExpand: Bool {
        tool.body.hasExpandableContent
    }

    private var executeChildren: [ToolCallItem] {
        if case .execute(_, _, let children) = tool.body {
            return children
        }
        return []
    }

    private var hasExecuteChildren: Bool {
        !executeChildren.isEmpty
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            headerRow

            if isExpanded && canExpand {
                expandedBody
                    .padding(.top, 8)
                    .padding(.bottom, 4)
                    .transition(.blurReplace)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .blurFadeArrival(tool.isNewlyArrived)
    }

    // MARK: - Header Row

    private var headerRow: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Button {
                guard canExpand else { return }
                withAnimation(Self.expandAnimation) {
                    isExpanded.toggle()
                    if !isExpanded {
                        showExecuteCode = false
                    }
                }
            } label: {
                HStack(alignment: .center, spacing: 6) {
                    summaryText
                        .lineLimit(isExpanded ? nil : 1)
                        .truncationMode(.tail)

                    if let delta = tool.lineDelta {
                        lineDeltaBadge(delta)
                    }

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

            if isExpanded && hasExecuteChildren {
                Button {
                    withAnimation(Self.expandAnimation) {
                        showExecuteCode.toggle()
                    }
                } label: {
                    Image(systemName: showExecuteCode ? "list.bullet.indent" : "chevron.left.forwardslash.chevron.right")
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(.secondary)
                        .frame(width: 28, height: 24)
                        .background(
                            Capsule()
                                .fill(Color(.tertiarySystemFill))
                        )
                        .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(
                    showExecuteCode
                        ? String(localized: "tool.execute_show_tool_calls")
                        : String(localized: "tool.execute_show_code")
                )
                .transition(.opacity.combined(with: .scale(scale: 0.85)))
            }
        }
    }

    @ViewBuilder
    private var summaryText: some View {
        let headline = String(localized: String.LocalizationValue(tool.activeHeadlineKey))
        let resultText = tool.resultDetailKey.map { String(localized: String.LocalizationValue($0)) } ?? tool.resultDetailText

        if tool.phase == .running {
            HStack(alignment: .firstTextBaseline, spacing: 5) {
                ShimmerText(text: headline, active: true)

                if let detail = tool.detail, !detail.isEmpty {
                    Text(detail)
                        .font(.subheadline)
                        .foregroundStyle(.tertiary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
            }
        } else {
            Text(composedSummaryAttributedString(headline: headline, detail: tool.detail, result: resultText))
                .font(.subheadline)
        }
    }

    private func composedSummaryAttributedString(
        headline: String,
        detail: String?,
        result: String?
    ) -> AttributedString {
        var combined = AttributedString(headline)
        combined.foregroundColor = Color.secondary

        if let detail, !detail.isEmpty {
            var detailAttr = AttributedString(" \(detail)")
            detailAttr.foregroundColor = Color(.tertiaryLabel)
            combined.append(detailAttr)
        }

        if let result, !result.isEmpty {
            var resultAttr = AttributedString(" · \(result)")
            resultAttr.foregroundColor = tool.resultDetailFailed
                ? Color.red.opacity(0.85)
                : Color(.tertiaryLabel)
            combined.append(resultAttr)
        }

        return combined
    }

    private func lineDeltaBadge(_ delta: ToolLineDelta) -> some View {
        HStack(spacing: 4) {
            if delta.added > 0 {
                Text("+\(delta.added)")
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(.green)
            }
            if delta.removed > 0 {
                Text("-\(delta.removed)")
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(.red)
            }
        }
        .fixedSize()
    }

    // MARK: - Expanded Body Dispatch

    @ViewBuilder
    private var expandedBody: some View {
        switch tool.body {
        case .readFile(let path, let lineRange, let content):
            VStack(alignment: .leading, spacing: 6) {
                let caption = lineRange.map { "\(path) (\($0))" } ?? path
                Text(caption)
                    .font(.caption2.monospaced())
                    .foregroundStyle(.tertiary)
                    .lineLimit(1)
                    .truncationMode(.middle)
                ToolMonospaceCard(text: content)
            }

        case .fileDiff(_, let lines):
            ToolDiffCard(lines: lines)

        case .shell(let command, let output, _):
            ToolShellCard(command: command, output: output)

        case .execute(let code, let output, let children):
            if children.isEmpty || showExecuteCode {
                VStack(alignment: .leading, spacing: 10) {
                    if !code.isEmpty {
                        VStack(alignment: .leading, spacing: 4) {
                            Text("tool.input")
                                .font(.caption2)
                                .foregroundStyle(.tertiary)
                            ToolMonospaceCard(text: code)
                        }
                    }
                    if let output, !output.isEmpty {
                        VStack(alignment: .leading, spacing: 4) {
                            Text("tool.output")
                                .font(.caption2)
                                .foregroundStyle(.tertiary)
                            ToolMonospaceCard(text: output)
                        }
                    }
                }
                .transition(.blurReplace)
            } else {
                HStack(alignment: .top, spacing: 10) {
                    RoundedRectangle(cornerRadius: 1, style: .continuous)
                        .fill(Color(.separator).opacity(0.45))
                        .frame(width: 1.5)
                        .padding(.vertical, 4)

                    VStack(alignment: .leading, spacing: 8) {
                        ForEach(children) { child in
                            ToolCallCardView(tool: child)
                        }
                    }
                }
                .padding(.leading, 4)
                .transition(.blurReplace)
            }

        case .askQuestions(let groups):
            ToolAskQuestionsCard(groups: groups)

        case .mcpTool(_, _, let inputJSON, let output):
            VStack(alignment: .leading, spacing: 10) {
                if !inputJSON.isEmpty {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("tool.input")
                            .font(.caption2)
                            .foregroundStyle(.tertiary)
                        ToolMonospaceCard(text: inputJSON)
                    }
                }
                if !output.isEmpty {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("tool.output")
                            .font(.caption2)
                            .foregroundStyle(.tertiary)
                        ToolMonospaceCard(text: output)
                    }
                }
            }

        case .diagnostics(let output):
            ToolMonospaceCard(text: output)

        case .textOutput(let input, let output):
            VStack(alignment: .leading, spacing: 10) {
                if let input, !input.isEmpty {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("tool.input")
                            .font(.caption2)
                            .foregroundStyle(.tertiary)
                        ToolMonospaceCard(text: input)
                    }
                }
                if !output.isEmpty {
                    ToolMonospaceCard(text: output)
                }
            }
        }
    }
}

// MARK: - Detail Card Subviews

private struct ToolMonospaceCard: View {
    let text: String

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 10, style: .continuous)

        ScrollView(.horizontal, showsIndicators: false) {
            Text(text)
                .font(.caption.monospaced())
                .foregroundStyle(.secondary)
                .textSelection(.enabled)
                .padding(10)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(shape.fill(Color(.secondarySystemFill).opacity(0.45)))
        .overlay(shape.stroke(Color(.separator).opacity(0.30), lineWidth: 0.5))
    }
}

private struct ToolShellCard: View {
    let command: String
    let output: String

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 10, style: .continuous)

        ScrollView(.horizontal, showsIndicators: false) {
            VStack(alignment: .leading, spacing: 8) {
                if !command.isEmpty {
                    Text("$ \(command)")
                        .font(.caption.monospaced().weight(.medium))
                        .foregroundStyle(.primary.opacity(0.85))
                        .textSelection(.enabled)
                }

                if output.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    Text("tool.shell_output_empty")
                        .font(.caption.monospaced())
                        .foregroundStyle(.tertiary)
                } else {
                    Text(output)
                        .font(.caption.monospaced())
                        .foregroundStyle(.secondary)
                        .textSelection(.enabled)
                }
            }
            .padding(10)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(shape.fill(Color(.secondarySystemFill).opacity(0.45)))
        .overlay(shape.stroke(Color(.separator).opacity(0.30), lineWidth: 0.5))
    }
}

private struct ToolDiffCard: View {
    let lines: [DiffLine]

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 10, style: .continuous)

        ScrollView(.horizontal, showsIndicators: false) {
            VStack(alignment: .leading, spacing: 0) {
                ForEach(lines) { line in
                    Text(line.text)
                        .font(.caption.monospaced())
                        .foregroundStyle(foreground(for: line.kind))
                        .padding(.horizontal, 10)
                        .padding(.vertical, 2)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(background(for: line.kind))
                }
            }
            .padding(.vertical, 6)
            .frame(minWidth: 260, alignment: .leading)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(shape.fill(Color(.secondarySystemFill).opacity(0.45)))
        .overlay(shape.stroke(Color(.separator).opacity(0.30), lineWidth: 0.5))
        .clipShape(shape)
    }

    private func foreground(for kind: DiffLine.Kind) -> Color {
        switch kind {
        case .hunk: return Color(.tertiaryLabel)
        case .context: return .secondary
        case .added: return .green
        case .removed: return .red
        }
    }

    private func background(for kind: DiffLine.Kind) -> Color {
        switch kind {
        case .added: return Color.green.opacity(0.10)
        case .removed: return Color.red.opacity(0.10)
        case .hunk, .context: return .clear
        }
    }
}

private struct ToolAskQuestionsCard: View {
    let groups: [AskQuestionAnswerGroup]

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 10, style: .continuous)

        VStack(alignment: .leading, spacing: 10) {
            ForEach(groups) { group in
                VStack(alignment: .leading, spacing: 2) {
                    Text(group.question)
                        .font(.caption2)
                        .foregroundStyle(.tertiary)

                    if group.answers.isEmpty {
                        Text("tool.ask_questions_no_selection")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    } else {
                        Text(ListFormatter.localizedString(byJoining: group.answers))
                            .font(.subheadline)
                            .foregroundStyle(.primary)
                    }
                }
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(shape.fill(Color(.secondarySystemFill).opacity(0.45)))
        .overlay(shape.stroke(Color(.separator).opacity(0.30), lineWidth: 0.5))
    }
}
