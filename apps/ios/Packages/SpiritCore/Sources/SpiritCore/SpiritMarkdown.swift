import Foundation
import Markdown

public enum MarkdownInlineSpan: Equatable, Sendable {
    case text(String)
    case strong([MarkdownInlineSpan])
    case emphasis([MarkdownInlineSpan])
    case strikethrough([MarkdownInlineSpan])
    case code(String)
    case link(destination: String?, children: [MarkdownInlineSpan])
    case lineBreak
    case softBreak

    public var plainText: String {
        switch self {
        case .text(let value), .code(let value):
            value
        case .strong(let children), .emphasis(let children), .strikethrough(let children):
            children.map(\.plainText).joined()
        case .link(_, let children):
            children.map(\.plainText).joined()
        case .lineBreak:
            "\n"
        case .softBreak:
            " "
        }
    }
}

public enum MarkdownTableAlignment: Equatable, Sendable {
    case leading
    case center
    case trailing
}

public struct MarkdownListItem: Equatable, Sendable {
    public enum Checkbox: Equatable, Sendable {
        case checked
        case unchecked
    }

    public let checkbox: Checkbox?
    public let blocks: [MarkdownBlock]

    public init(checkbox: Checkbox? = nil, blocks: [MarkdownBlock]) {
        self.checkbox = checkbox
        self.blocks = blocks
    }
}

public enum MarkdownBlock: Equatable, Sendable {
    case heading(level: Int, inlines: [MarkdownInlineSpan])
    case paragraph(inlines: [MarkdownInlineSpan])
    case unorderedList(items: [MarkdownListItem])
    case orderedList(startIndex: UInt, items: [MarkdownListItem])
    case blockquote(blocks: [MarkdownBlock])
    case codeBlock(language: String?, code: String)
    case table(
        alignments: [MarkdownTableAlignment],
        headers: [[MarkdownInlineSpan]],
        rows: [[[MarkdownInlineSpan]]]
    )
    case thematicBreak
}

/// Parses CommonMark + GitHub Flavored Markdown using Apple's official `swift-markdown` AST.
public enum SpiritMarkdownParser {
    public static func parse(_ source: String) -> [MarkdownBlock] {
        guard !source.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            return []
        }
        let document = Document(parsing: source)
        return convertBlockChildren(document.children)
    }

    /// Per-message cache for append-only streaming. Reparse the final two
    /// top-level nodes since a new list item can merge a trailing paragraph.
    public final class Stream {
        private var previous = ""
        private var prefix: [MarkdownBlock] = []
        private var offset = 0

        public init() {}

        public func parse(_ source: String, streaming: Bool) -> [MarkdownBlock] {
            // A later definition may turn text anywhere in the document into a link.
            // Use the complete parser for definitions and non-LF source locations.
            guard streaming, !source.contains("]:"), !source.utf8.contains(13) else {
                reset()
                return SpiritMarkdownParser.parse(source)
            }
            if !source.utf8.starts(with: previous.utf8) { reset() }
            previous = source
            let start = source.utf8.index(source.utf8.startIndex, offsetBy: offset)
            let tail = String(source[start...])
            let document = Document(parsing: tail)
            let children = Array(document.children)
            let keep = max(0, children.count - 2)
            var result = prefix
            for (index, child) in children.enumerated() {
                if index == keep, keep > 0, let line = child.range?.lowerBound.line, line > 1 {
                    var boundary = tail.utf8.startIndex
                    for _ in 1..<line {
                        guard let newline = tail.utf8[boundary...].firstIndex(of: 10) else {
                            reset()
                            return SpiritMarkdownParser.parse(source)
                        }
                        boundary = tail.utf8.index(after: newline)
                    }
                    offset += tail.utf8.distance(from: tail.utf8.startIndex, to: boundary)
                    prefix = result
                }
                result.append(contentsOf: convertBlock(child))
            }
            return result
        }

        private func reset() {
            previous = ""
            offset = 0
            prefix = []
        }
    }

    private static func convertBlockChildren(_ children: MarkupChildren) -> [MarkdownBlock] {
        var blocks: [MarkdownBlock] = []
        for child in children {
            blocks.append(contentsOf: convertBlock(child))
        }
        return blocks
    }

    private static func convertBlock(_ markup: any Markup) -> [MarkdownBlock] {
        switch markup {
        case let heading as Heading:
            return [.heading(level: heading.level, inlines: convertInlineChildren(heading.children))]

        case let paragraph as Paragraph:
            return [.paragraph(inlines: convertInlineChildren(paragraph.children))]

        case let unorderedList as UnorderedList:
            let items = Array(unorderedList.listItems.map(convertListItem))
            return [.unorderedList(items: items)]

        case let orderedList as OrderedList:
            let items = Array(orderedList.listItems.map(convertListItem))
            return [.orderedList(startIndex: orderedList.startIndex, items: items)]

        case let quote as BlockQuote:
            return [.blockquote(blocks: convertBlockChildren(quote.children))]

        case let codeBlock as CodeBlock:
            var trimmedCode = codeBlock.code
            if trimmedCode.hasSuffix("\n") {
                trimmedCode.removeLast()
            }
            let language = codeBlock.language?.trimmingCharacters(in: .whitespacesAndNewlines)
            return [.codeBlock(language: language?.isEmpty == true ? nil : language, code: trimmedCode)]

        case let table as Table:
            let alignments: [MarkdownTableAlignment] = table.columnAlignments.map { alignment in
                switch alignment {
                case .center: .center
                case .right: .trailing
                case .left, .none: .leading
                }
            }
            let headers = Array(table.head.cells.map { convertInlineChildren($0.children) })
            let rows = Array(table.body.rows.map { row in
                Array(row.cells.map { convertInlineChildren($0.children) })
            })
            return [.table(alignments: alignments, headers: headers, rows: rows)]

        case is ThematicBreak:
            return [.thematicBreak]

        case let htmlBlock as HTMLBlock:
            let trimmed = htmlBlock.rawHTML.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty else { return [] }
            return [.paragraph(inlines: [.text(trimmed)])]

        default:
            return convertBlockChildren(markup.children)
        }
    }

    private static func convertListItem(_ item: ListItem) -> MarkdownListItem {
        let checkbox: MarkdownListItem.Checkbox? = switch item.checkbox {
        case .checked: .checked
        case .unchecked: .unchecked
        case .none: nil
        }
        return MarkdownListItem(
            checkbox: checkbox,
            blocks: convertBlockChildren(item.children)
        )
    }

    private static func convertInlineChildren(_ children: MarkupChildren) -> [MarkdownInlineSpan] {
        var spans: [MarkdownInlineSpan] = []
        for child in children {
            spans.append(contentsOf: convertInline(child))
        }
        return spans
    }

    private static func convertInline(_ markup: any Markup) -> [MarkdownInlineSpan] {
        switch markup {
        case let text as Text:
            return [.text(text.string)]

        case let strong as Strong:
            return [.strong(convertInlineChildren(strong.children))]

        case let emphasis as Emphasis:
            return [.emphasis(convertInlineChildren(emphasis.children))]

        case let strikethrough as Strikethrough:
            return [.strikethrough(convertInlineChildren(strikethrough.children))]

        case let code as InlineCode:
            return [.code(code.code)]

        case let link as Link:
            let children = convertInlineChildren(link.children)
            if children.isEmpty, let dest = link.destination {
                return [.link(destination: dest, children: [.text(dest)])]
            }
            return [.link(destination: link.destination, children: children)]

        case let image as Image:
            let label = image.plainText
            return label.isEmpty ? [] : [.text(label)]

        case is LineBreak:
            return [.lineBreak]

        case is SoftBreak:
            return [.softBreak]

        case let html as InlineHTML:
            return [.text(html.rawHTML)]

        default:
            return convertInlineChildren(markup.children)
        }
    }
}
