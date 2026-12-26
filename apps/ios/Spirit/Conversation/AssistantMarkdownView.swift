import SpiritCore
import SwiftUI
import UIKit

// MARK: - Inline AST to AttributedString

private enum MarkdownInlineRenderer {
    static func attributedString(
        from spans: [MarkdownInlineSpan],
        baseFont: Font
    ) -> AttributedString {
        var result = AttributedString()
        for span in spans {
            result.append(render(span, baseFont: baseFont, bold: false, italic: false, strikethrough: false))
        }
        return result
    }

    private static func render(
        _ span: MarkdownInlineSpan,
        baseFont: Font,
        bold: Bool,
        italic: Bool,
        strikethrough: Bool
    ) -> AttributedString {
        switch span {
        case .text(let value):
            var attr = AttributedString(value)
            attr.font = styledFont(base: baseFont, bold: bold, italic: italic)
            if strikethrough {
                attr.strikethroughStyle = .single
            }
            return attr

        case .strong(let children):
            var result = AttributedString()
            for child in children {
                result.append(render(child, baseFont: baseFont, bold: true, italic: italic, strikethrough: strikethrough))
            }
            return result

        case .emphasis(let children):
            var result = AttributedString()
            for child in children {
                result.append(render(child, baseFont: baseFont, bold: bold, italic: true, strikethrough: strikethrough))
            }
            return result

        case .strikethrough(let children):
            var result = AttributedString()
            for child in children {
                result.append(render(child, baseFont: baseFont, bold: bold, italic: italic, strikethrough: true))
            }
            return result

        case .code(let value):
            var attr = AttributedString(value)
            attr.font = .callout.monospaced()
            attr.backgroundColor = Color(.tertiarySystemFill)
            if strikethrough {
                attr.strikethroughStyle = .single
            }
            return attr

        case .link(let destination, let children):
            var result = AttributedString()
            for child in children {
                result.append(render(child, baseFont: baseFont, bold: bold, italic: italic, strikethrough: strikethrough))
            }
            if let destination, let url = URL(string: destination) {
                result.link = url
                result.underlineStyle = .single
            }
            return result

        case .lineBreak:
            return AttributedString("\n")

        case .softBreak:
            return AttributedString(" ")
        }
    }

    private static func styledFont(base: Font, bold: Bool, italic: Bool) -> Font {
        var font = base
        if bold {
            font = font.bold()
        }
        if italic {
            font = font.italic()
        }
        return font
    }
}

// MARK: - Native Streaming TextRenderer

private struct StreamingRevealTextRenderer: TextRenderer {
    var revealedCount: Double
    let fadeWindow: Double = 8.0

    var animatableData: Double {
        get { revealedCount }
        set { revealedCount = newValue }
    }

    func draw(layout: Text.Layout, in ctx: inout GraphicsContext) {
        var sliceIndex = 0.0
        for line in layout {
            for run in line {
                for slice in run {
                    let progress = min(max((revealedCount - sliceIndex) / fadeWindow, 0), 1)
                    if progress > 0.001 {
                        var sliceContext = ctx
                        sliceContext.opacity = progress
                        if progress < 0.999 {
                            sliceContext.addFilter(.blur(radius: (1 - progress) * 2.2))
                        }
                        sliceContext.draw(slice)
                    }
                    sliceIndex += 1
                }
            }
        }
    }
}

private struct StreamingInlineMarkdownText: View {
    let spans: [MarkdownInlineSpan]
    let font: Font
    let foregroundStyle: Color
    let isStreaming: Bool

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var revealing: Bool
    @State private var revealedCount: Double

    private static let fadeWindow: Double = 8.0

    private var plainLength: Int {
        spans.reduce(0) { $0 + $1.plainText.count }
    }

    init(spans: [MarkdownInlineSpan], font: Font, foregroundStyle: Color, isStreaming: Bool) {
        self.spans = spans
        self.font = font
        self.foregroundStyle = foregroundStyle
        self.isStreaming = isStreaming
        let initialLength = spans.reduce(0) { $0 + $1.plainText.count }
        _revealing = State(initialValue: isStreaming)
        _revealedCount = State(initialValue: isStreaming ? 0 : Double(initialLength) + Self.fadeWindow)
    }

    var body: some View {
        let rendered = MarkdownInlineRenderer.attributedString(from: spans, baseFont: font)
        let targetCount = Double(max(rendered.characters.count, plainLength)) + Self.fadeWindow

        Group {
            if revealing && !reduceMotion {
                Text(rendered)
                    .font(font)
                    .foregroundStyle(foregroundStyle)
                    .lineSpacing(4)
                    .textRenderer(StreamingRevealTextRenderer(revealedCount: revealedCount))
            } else {
                Text(rendered)
                    .font(font)
                    .foregroundStyle(foregroundStyle)
                    .lineSpacing(4)
                    .textSelection(.enabled)
            }
        }
        .task(id: isStreaming) {
            guard isStreaming else {
                // Let the last glyphs finish fading before enabling text selection.
                guard revealing else { return }
                if !reduceMotion {
                    withAnimation(.easeOut(duration: 0.24)) { revealedCount = targetCount }
                    try? await Task.sleep(for: .milliseconds(240))
                    guard !Task.isCancelled else { return }
                }
                revealing = false
                return
            }
            revealing = true
            withAnimation(.easeOut(duration: 0.28)) { revealedCount = targetCount }
        }
        .onChange(of: targetCount) { _, count in
            if isStreaming {
                withAnimation(.easeOut(duration: 0.24)) { revealedCount = count }
            } else if !revealing {
                revealedCount = count
            }
        }
    }
}

// MARK: - Assistant Markdown View

struct AssistantMarkdownView: View, Equatable {
    enum Tone {
        case primary
        case muted
        case error
    }

    let markdown: String
    var isStreaming: Bool = false
    var tone: Tone = .primary
    @State private var parser = SpiritMarkdownParser.Stream()

    nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.markdown == rhs.markdown && lhs.isStreaming == rhs.isStreaming && lhs.tone == rhs.tone
    }

    private var bodyFont: Font {
        tone == .muted ? .subheadline : .body
    }

    private var bodyColor: Color {
        switch tone {
        case .primary: .primary
        case .muted: .secondary
        case .error: Color.red.opacity(0.9)
        }
    }

    var body: some View {
        let blocks = parser.parse(markdown, streaming: isStreaming)
        MarkdownBlocksView(
            blocks: blocks,
            bodyFont: bodyFont,
            bodyColor: bodyColor,
            blockSpacing: tone == .muted ? 8 : 12,
            isStreaming: isStreaming
        )
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct MarkdownBlocksView: View {
    let blocks: [MarkdownBlock]
    let bodyFont: Font
    let bodyColor: Color
    let blockSpacing: CGFloat
    let isStreaming: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: blockSpacing) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { index, block in
                let streamBlock = isStreaming && index == blocks.count - 1
                blockView(block, isStreamingBlock: streamBlock)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder
    private func blockView(_ block: MarkdownBlock, isStreamingBlock: Bool) -> some View {
        switch block {
        case .heading(let level, let inlines):
            StreamingInlineMarkdownText(
                spans: inlines,
                font: headingFont(for: level),
                foregroundStyle: bodyColor,
                isStreaming: isStreamingBlock
            )
            .padding(.top, level <= 2 ? 4 : 2)

        case .paragraph(let inlines):
            StreamingInlineMarkdownText(
                spans: inlines,
                font: bodyFont,
                foregroundStyle: bodyColor,
                isStreaming: isStreamingBlock
            )

        case .unorderedList(let items):
            VStack(alignment: .leading, spacing: 6) {
                ForEach(Array(items.enumerated()), id: \.offset) { itemIndex, item in
                    let isTail = isStreamingBlock && itemIndex == items.count - 1
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        listBullet(for: item.checkbox)
                        MarkdownBlocksView(
                            blocks: item.blocks,
                            bodyFont: bodyFont,
                            bodyColor: bodyColor,
                            blockSpacing: 6,
                            isStreaming: isTail
                        )
                    }
                }
            }

        case .orderedList(let startIndex, let items):
            VStack(alignment: .leading, spacing: 6) {
                ForEach(Array(items.enumerated()), id: \.offset) { itemIndex, item in
                    let isTail = isStreamingBlock && itemIndex == items.count - 1
                    let number = Int(startIndex) + itemIndex
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text("\(number).")
                            .font(bodyFont.monospacedDigit())
                            .foregroundStyle(.secondary)
                        MarkdownBlocksView(
                            blocks: item.blocks,
                            bodyFont: bodyFont,
                            bodyColor: bodyColor,
                            blockSpacing: 6,
                            isStreaming: isTail
                        )
                    }
                }
            }

        case .blockquote(let quotedBlocks):
            HStack(alignment: .top, spacing: 10) {
                RoundedRectangle(cornerRadius: 1.5, style: .continuous)
                    .fill(Color(.separator))
                    .frame(width: 2.5)
                MarkdownBlocksView(
                    blocks: quotedBlocks,
                    bodyFont: bodyFont,
                    bodyColor: .secondary,
                    blockSpacing: 6,
                    isStreaming: isStreamingBlock
                )
            }
            .padding(.vertical, 2)

        case .codeBlock(let language, let code):
            MarkdownCodeBlockView(language: language, code: code)

        case .table(let alignments, let headers, let rows):
            MarkdownTableView(alignments: alignments, headers: headers, rows: rows)

        case .thematicBreak:
            Divider()
                .padding(.vertical, 2)
        }
    }

    @ViewBuilder
    private func listBullet(for checkbox: MarkdownListItem.Checkbox?) -> some View {
        switch checkbox {
        case .checked:
            Image(systemName: "checkmark.square.fill")
                .font(.subheadline)
                .foregroundStyle(.secondary)
        case .unchecked:
            Image(systemName: "square")
                .font(.subheadline)
                .foregroundStyle(.tertiary)
        case .none:
            Text("•")
                .font(bodyFont)
                .foregroundStyle(.secondary)
        }
    }

    private func headingFont(for level: Int) -> Font {
        switch level {
        case 1: return .title3.weight(.semibold)
        case 2: return .headline.weight(.semibold)
        default: return .subheadline.weight(.semibold)
        }
    }
}

private struct MarkdownCodeBlockView: View {
    let language: String?
    let code: String

    @State private var copied = false

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 12, style: .continuous)

        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(language ?? "code")
                    .font(.caption.monospaced())
                    .foregroundStyle(.secondary)
                Spacer()
                Button {
                    UIPasteboard.general.string = code
                    withAnimation(.easeInOut(duration: 0.16)) {
                        copied = true
                    }
                    Task {
                        try? await Task.sleep(for: .seconds(1.5))
                        withAnimation(.easeInOut(duration: 0.16)) {
                            copied = false
                        }
                    }
                } label: {
                    Image(systemName: copied ? "checkmark" : "doc.on.doc")
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(.secondary)
                        .frame(width: 28, height: 24)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("common.copy")
            }
            .padding(.horizontal, 12)
            .padding(.top, 8)
            .padding(.bottom, 6)

            Divider()
                .opacity(0.45)

            ScrollView(.horizontal, showsIndicators: false) {
                Text(code)
                    .font(.footnote.monospaced())
                    .foregroundStyle(.primary)
                    .textSelection(.enabled)
                    .padding(12)
            }
        }
        .background(shape.fill(Color(.secondarySystemFill).opacity(0.55)))
        .overlay(shape.stroke(Color(.separator).opacity(0.35), lineWidth: 0.5))
    }
}

private struct MarkdownTableView: View {
    let alignments: [MarkdownTableAlignment]
    let headers: [[MarkdownInlineSpan]]
    let rows: [[[MarkdownInlineSpan]]]

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 10, style: .continuous)

        ScrollView(.horizontal, showsIndicators: false) {
            Grid(alignment: .leading, horizontalSpacing: 16, verticalSpacing: 0) {
                GridRow {
                    ForEach(Array(headers.enumerated()), id: \.offset) { colIndex, header in
                        Text(MarkdownInlineRenderer.attributedString(from: header, baseFont: .footnote.weight(.semibold)))
                            .foregroundStyle(.secondary)
                            .padding(.vertical, 8)
                            .gridColumnAlignment(columnAlignment(at: colIndex))
                    }
                }

                Divider()
                    .gridCellUnsizedAxes(.horizontal)

                ForEach(Array(rows.enumerated()), id: \.offset) { rowIndex, row in
                    GridRow {
                        ForEach(0..<headers.count, id: \.self) { colIndex in
                            let cell = colIndex < row.count ? row[colIndex] : []
                            Text(MarkdownInlineRenderer.attributedString(from: cell, baseFont: .footnote))
                                .foregroundStyle(.primary)
                                .padding(.vertical, 8)
                                .gridColumnAlignment(columnAlignment(at: colIndex))
                        }
                    }
                    if rowIndex < rows.count - 1 {
                        Divider()
                            .opacity(0.4)
                            .gridCellUnsizedAxes(.horizontal)
                    }
                }
            }
            .padding(.horizontal, 12)
        }
        .background(shape.fill(Color(.secondarySystemFill).opacity(0.35)))
        .overlay(shape.stroke(Color(.separator).opacity(0.35), lineWidth: 0.5))
    }

    private func columnAlignment(at index: Int) -> HorizontalAlignment {
        guard index < alignments.count else { return .leading }
        switch alignments[index] {
        case .leading: return .leading
        case .center: return .center
        case .trailing: return .trailing
        }
    }
}
