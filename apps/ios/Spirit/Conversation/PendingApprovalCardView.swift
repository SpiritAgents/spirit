import SwiftUI

struct PendingApprovalCardView: View {
    let request: PendingApprovalRequest
    var onDecision: (ApprovalDecision) -> Void

    @State private var guidanceText = ""
    @FocusState private var isGuidanceFocused: Bool

    private var canSendGuidance: Bool {
        !guidanceText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private var cardShape: RoundedRectangle {
        RoundedRectangle(cornerRadius: 24, style: .continuous)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 10) {
                headerSection
                if let primaryText = request.primaryText {
                    CappedScrollView(axes: .vertical, maxHeight: 108) {
                        Text(primaryText)
                            .font(.footnote)
                            .textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
                previewBodySection
                actionButtonsRow
            }
            .padding(.horizontal, 14)
            .padding(.top, 14)
            .padding(.bottom, 12)

            Rectangle()
                .fill(Color.primary.opacity(0.10))
                .frame(height: 0.5)
                .padding(.horizontal, 14)

            guidanceInputRow
                .padding(.leading, 14)
                .padding(.trailing, 7)
                .padding(.vertical, 7)
        }
        .glassEffect(.regular, in: cardShape)
        .padding(.horizontal, 16)
        .padding(.top, 8)
        .padding(.bottom, 8)
        .onChange(of: request.id) { _, _ in
            guidanceText = ""
            isGuidanceFocused = false
        }
    }

    // MARK: - Header & Reason Notes

    private var headerSection: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("approval.eyebrow")
                .font(.caption.weight(.medium))
                .foregroundStyle(.secondary)

            Text(request.title)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(.primary)
                .lineLimit(3)
                .fixedSize(horizontal: false, vertical: true)

            if !requestsApprovalLevel {
                reasonNotesSection
            }
        }
    }

    private var requestsApprovalLevel: Bool {
        if case .requestedLevel = request.body { return true }
        return false
    }

    @ViewBuilder
    private var reasonNotesSection: some View {
        if let hookMessage = request.hookMessage, !hookMessage.isEmpty {
            reasonNoteRow(text: hookMessage, systemImage: "exclamationmark.circle")
                .padding(.top, 2)
        }
    }

    private func reasonNoteRow(text: String, systemImage: String) -> some View {
        HStack(alignment: .top, spacing: 6) {
            Image(systemName: systemImage)
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(.secondary)
                .padding(.top, 2)

            Text(text)
                .font(.caption)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    // MARK: - Tool-Specific Preview Body

    @ViewBuilder
    private var previewBodySection: some View {
        switch request.body {
        case .none:
            EmptyView()

        case .shellCommand(let command):
            monospacedPreviewBox(command, maxHeight: 152)

        case .mcpArgumentsJSON(let json):
            monospacedPreviewBox(json, maxHeight: 148)

        case .fileContent(let preview):
            if preview.isDirectoryListing {
                directoryListingPreview(preview)
            } else {
                fileContentPreview(preview)
            }

        case .fileDiffs(let previews):
            VStack(alignment: .leading, spacing: 8) {
                let perFrameCap: CGFloat = previews.count > 1 ? 116 : 164
                ForEach(previews) { preview in
                    fileDiffPreview(preview, maxHeight: perFrameCap)
                }
            }

        case .requestedLevel(let prompt, let level):
            VStack(alignment: .leading, spacing: 8) {
                if !prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    CappedScrollView(axes: .vertical, maxHeight: 92) {
                        Text(prompt)
                            .font(.footnote)
                            .foregroundStyle(.primary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }

                reasonNotesSection

                HStack(alignment: .center, spacing: 6) {
                    Image(systemName: level.systemImage)
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(.secondary)

                    Text(String(localized: level.titleKey))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }

        case .plainText(let text):
            if !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                CappedScrollView(axes: .vertical, maxHeight: 96) {
                    Text(text)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }

    private func monospacedPreviewBox(_ text: String, maxHeight: CGFloat) -> some View {
        let shape = RoundedRectangle(cornerRadius: 12, style: .continuous)
        return CappedScrollView(axes: [.horizontal, .vertical], maxHeight: maxHeight) {
            Text(text)
                .font(.system(.caption, design: .monospaced))
                .foregroundStyle(.secondary)
                .textSelection(.enabled)
                .fixedSize(horizontal: true, vertical: true)
                .padding(10)
        }
        .background(shape.fill(Color.primary.opacity(0.035)))
        .overlay(shape.stroke(Color.primary.opacity(0.10), lineWidth: 0.75))
        .clipShape(shape)
        .accessibilityIdentifier("approval-monospaced-preview")
    }

    private func directoryListingPreview(_ preview: ApprovalFileContentPreview) -> some View {
        let shape = RoundedRectangle(cornerRadius: 12, style: .continuous)
        return CappedScrollView(axes: .vertical, maxHeight: 132) {
            VStack(alignment: .leading, spacing: 3) {
                ForEach(Array(preview.lines.enumerated()), id: \.offset) { _, line in
                    Text(line)
                        .font(.system(.caption, design: .monospaced))
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                }
            }
            .padding(10)
        }
        .background(shape.fill(Color.primary.opacity(0.035)))
        .overlay(shape.stroke(Color.primary.opacity(0.10), lineWidth: 0.75))
        .clipShape(shape)
    }

    private func fileContentPreview(_ preview: ApprovalFileContentPreview) -> some View {
        let shape = RoundedRectangle(cornerRadius: 12, style: .continuous)
        let lines = preview.lines

        return VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 6) {
                Image(systemName: "doc.text")
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(.secondary)

                Text(preview.fileName)
                    .font(.caption.weight(.medium))
                    .foregroundStyle(.primary)
                    .lineLimit(1)

                if !preview.directoryLabel.isEmpty {
                    Text(preview.directoryLabel)
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }

                Spacer(minLength: 0)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 7)

            Rectangle()
                .fill(Color.primary.opacity(0.08))
                .frame(height: 0.5)

            CappedScrollView(axes: [.horizontal, .vertical], maxHeight: 156) {
                VStack(alignment: .leading, spacing: 2) {
                    ForEach(Array(lines.enumerated()), id: \.offset) { index, line in
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            Text("\(index + 1)")
                                .font(.system(size: 10, design: .monospaced))
                                .foregroundStyle(.tertiary)
                                .frame(minWidth: 20, alignment: .trailing)

                            Text(line.isEmpty ? " " : line)
                                .font(.system(.caption, design: .monospaced))
                                .foregroundStyle(.primary)
                                .textSelection(.enabled)
                                .fixedSize(horizontal: true, vertical: false)
                        }
                    }
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 8)
            }
        }
        .background(shape.fill(Color.primary.opacity(0.035)))
        .overlay(shape.stroke(Color.primary.opacity(0.10), lineWidth: 0.75))
        .clipShape(shape)
    }

    private func fileDiffPreview(_ preview: ApprovalFileDiffPreview, maxHeight: CGFloat) -> some View {
        let shape = RoundedRectangle(cornerRadius: 12, style: .continuous)

        return VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 6) {
                Image(systemName: "doc.text")
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(.secondary)

                Text(preview.fileName)
                    .font(.caption.weight(.medium))
                    .foregroundStyle(.primary)
                    .lineLimit(1)

                if !preview.directoryLabel.isEmpty {
                    Text(preview.directoryLabel)
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }

                Spacer(minLength: 6)

                HStack(spacing: 4) {
                    if preview.lineDelta.added > 0 {
                        Text("+\(preview.lineDelta.added)")
                            .font(.system(size: 11, weight: .medium, design: .monospaced))
                            .foregroundStyle(.green)
                    }
                    if preview.lineDelta.removed > 0 {
                        Text("-\(preview.lineDelta.removed)")
                            .font(.system(size: 11, weight: .medium, design: .monospaced))
                            .foregroundStyle(.red)
                    }
                }
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 7)

            Rectangle()
                .fill(Color.primary.opacity(0.08))
                .frame(height: 0.5)

            CappedScrollView(axes: [.horizontal, .vertical], maxHeight: maxHeight) {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(preview.lines) { line in
                        Text(line.text.isEmpty ? " " : line.text)
                            .font(.system(.caption, design: .monospaced))
                            .foregroundStyle(diffTextColor(for: line.kind))
                            .fixedSize(horizontal: true, vertical: false)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.horizontal, 10)
                            .padding(.vertical, 2)
                            .background(diffRowFill(for: line.kind))
                    }
                }
                .padding(.vertical, 4)
            }
        }
        .background(shape.fill(Color.primary.opacity(0.035)))
        .overlay(shape.stroke(Color.primary.opacity(0.10), lineWidth: 0.75))
        .clipShape(shape)
    }

    private func diffTextColor(for kind: DiffLine.Kind) -> Color {
        switch kind {
        case .hunk: .secondary
        case .context: .primary
        case .added: .green
        case .removed: .red
        }
    }

    private func diffRowFill(for kind: DiffLine.Kind) -> Color {
        switch kind {
        case .hunk, .context: .clear
        case .added: Color.green.opacity(0.11)
        case .removed: Color.red.opacity(0.11)
        }
    }

    // MARK: - Stacked Capsule Action Buttons

    private var actionButtonsRow: some View {
        VStack(spacing: 8) {
            Button {
                onDecision(.allow)
            } label: {
                Text("approval.allow")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Color.primaryForeground)
                    .frame(maxWidth: .infinity)
                    .frame(height: 40)
                    .background(Capsule().fill(Color.accentColor))
                    .contentShape(Capsule())
            }
            .buttonStyle(.plain)

            if request.canAlwaysAllow {
                Button {
                    onDecision(.alwaysAllow)
                } label: {
                    Text("approval.always_allow")
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(.primary)
                        .frame(maxWidth: .infinity)
                        .frame(height: 40)
                        .background(Capsule().fill(Color.primary.opacity(0.10)))
                        .contentShape(Capsule())
                }
                .buttonStyle(.plain)
            }

            Button {
                onDecision(.deny)
            } label: {
                Text("approval.deny")
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(.primary)
                    .frame(maxWidth: .infinity)
                    .frame(height: 40)
                    .background(Capsule().fill(Color.primary.opacity(0.10)))
                    .contentShape(Capsule())
            }
            .buttonStyle(.plain)
        }
        .padding(.top, 2)
    }

    // MARK: - Bottom Borderless Guidance Input Row

    private var guidanceInputRow: some View {
        HStack(alignment: .bottom, spacing: 8) {
            TextField(
                "",
                text: $guidanceText,
                prompt: Text("approval.guidance_placeholder")
                    .foregroundStyle(.secondary),
                axis: .vertical
            )
            .font(.subheadline)
            .lineLimit(1...4)
            .focused($isGuidanceFocused)
            .padding(.vertical, 7)

            Button(action: submitGuidanceIfPossible) {
                Image(systemName: "arrow.up")
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(canSendGuidance ? Color.primaryForeground : Color.secondary.opacity(0.65))
                    .frame(width: 34, height: 34)
                    .background(
                        Circle()
                            .fill(canSendGuidance ? Color.accentColor : Color.primary.opacity(0.10))
                    )
                    .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .disabled(!canSendGuidance)
            .animation(.easeInOut(duration: 0.16), value: canSendGuidance)
            .accessibilityLabel("approval.send_guidance")
        }
    }

    private func submitGuidanceIfPossible() {
        let trimmed = guidanceText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        guidanceText = ""
        isGuidanceFocused = false
        onDecision(.guidance(trimmed))
    }
}

/// Synchronously hugs short content height up to `maxHeight` via a custom `Layout`,
/// avoiding `ScrollView` ideal-height expansion and multi-pass `.safeAreaBar` sizing glitches.
private struct CappedScrollView<Content: View>: View {
    let axes: Axis.Set
    let maxHeight: CGFloat
    @ViewBuilder let content: () -> Content

    var body: some View {
        CappedHeightLayout(axes: axes, maxHeight: maxHeight) {
            // Subview 0: pure measurement probe (no ScrollView) so ideal height is exact on frame 0.
            content()
                .frame(maxWidth: axes.contains(.horizontal) ? nil : .infinity, alignment: .topLeading)
                .hidden()
                .allowsHitTesting(false)
                .accessibilityHidden(true)

            // Subview 1: actual scrollable presentation constrained to exact capped height.
            ScrollView(axes, showsIndicators: true) {
                content()
                    .frame(maxWidth: axes.contains(.horizontal) ? nil : .infinity, alignment: .topLeading)
            }
            .defaultScrollAnchor(.topLeading)
            .scrollBounceBehavior(.basedOnSize, axes: axes)
        }
    }
}

private struct CappedHeightLayout: Layout {
    let axes: Axis.Set
    let maxHeight: CGFloat

    func sizeThatFits(
        proposal: ProposedViewSize,
        subviews: Subviews,
        cache: inout ()
    ) -> CGSize {
        guard let probe = subviews.first else { return .zero }
        let width = proposal.width ?? 320
        let probeProposal = ProposedViewSize(
            width: axes.contains(.horizontal) ? nil : width,
            height: nil
        )
        let natural = probe.sizeThatFits(probeProposal)
        return CGSize(width: width, height: min(natural.height, maxHeight))
    }

    func placeSubviews(
        in bounds: CGRect,
        proposal: ProposedViewSize,
        subviews: Subviews,
        cache: inout ()
    ) {
        let exact = ProposedViewSize(bounds.size)
        for subview in subviews {
            subview.place(at: bounds.origin, anchor: .topLeading, proposal: exact)
        }
    }
}

#Preview("Shell Approval") {
    VStack {
        Spacer()
        PendingApprovalCardView(
            request: PendingApprovalRequest(
                toolName: "shell",
                title: "Preview README",
                body: .shellCommand("cat README.md | head -50"),
                canAlwaysAllow: true
            ),
            onDecision: { _ in }
        )
    }
    .background(Color(.systemBackground).ignoresSafeArea())
}

#Preview("Edit Diff Approval") {
    VStack {
        Spacer()
        PendingApprovalCardView(
            request: PendingApprovalRequest(
                toolName: "edit_file",
                title: "Edit file",
                body: .fileDiffs([
                    ApprovalFileDiffPreview(
                        relativePath: "src/index.ts",
                        lines: [
                            DiffLine(kind: .removed, text: "-export const version = 1;"),
                            DiffLine(kind: .added, text: "+export const version = 2;"),
                        ]
                    ),
                ]),
                canAlwaysAllow: false
            ),
            onDecision: { _ in }
        )
    }
    .background(Color(.systemBackground).ignoresSafeArea())
}
