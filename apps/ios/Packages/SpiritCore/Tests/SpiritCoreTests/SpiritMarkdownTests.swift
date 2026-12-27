import SpiritCore
import Testing

@Test("SpiritMarkdownParser parses CommonMark and GFM blocks via swift-markdown")
func parsesStandardMarkdownBlocks() {
    let source = """
    # Heading One

    Paragraph with **bold**, *italic*, ~~strike~~, `inline()`, and [link](https://example.com).

    - [x] Done task
    - [ ] Open task
      - Nested child item

    3. Third item
    4. Fourth item

    > Quoted *emphasis*

    ```swift
    let answer = 42
    ```

    | Left | Center | Right |
    | :--- | :---: | ---: |
    | A | B | C |

    ---
    """

    let blocks = SpiritMarkdownParser.parse(source)
    #expect(blocks.count == 8)

    #expect(blocks[0] == .heading(level: 1, inlines: [.text("Heading One")]))

    if case .paragraph(let inlines) = blocks[1] {
        #expect(inlines.contains(.strong([.text("bold")])))
        #expect(inlines.contains(.emphasis([.text("italic")])))
        #expect(inlines.contains(.strikethrough([.text("strike")])))
        #expect(inlines.contains(.code("inline()")))
        #expect(inlines.contains(.link(destination: "https://example.com", children: [.text("link")])))
    } else {
        Issue.record("Expected paragraph at index 1")
    }

    if case .unorderedList(let items) = blocks[2] {
        #expect(items.count == 2)
        #expect(items[0].checkbox == .checked)
        #expect(items[1].checkbox == .unchecked)
        #expect(items[1].blocks.count == 2)
        if case .unorderedList(let nested) = items[1].blocks[1] {
            #expect(nested.count == 1)
        } else {
            Issue.record("Expected nested unorderedList inside second item")
        }
    } else {
        Issue.record("Expected unorderedList at index 2")
    }

    if case .orderedList(let startIndex, let items) = blocks[3] {
        #expect(startIndex == 3)
        #expect(items.count == 2)
    } else {
        Issue.record("Expected orderedList at index 3")
    }

    if case .blockquote(let quotedBlocks) = blocks[4] {
        #expect(quotedBlocks.count == 1)
    } else {
        Issue.record("Expected blockquote at index 4")
    }

    #expect(blocks[5] == .codeBlock(language: "swift", code: "let answer = 42"))

    if case .table(let alignments, let headers, let rows) = blocks[6] {
        #expect(alignments == [.leading, .center, .trailing])
        #expect(headers.count == 3)
        #expect(rows.count == 1)
    } else {
        Issue.record("Expected table at index 6")
    }

    #expect(blocks[7] == .thematicBreak)
}

@Test("SpiritMarkdownParser handles unclosed fenced code blocks while streaming")
func handlesUnclosedStreamingCodeFence() {
    let streamingSource = """
    Starting snippet:

    ```swift
    func greet() {
        print("hello")
    """

    let blocks = SpiritMarkdownParser.parse(streamingSource)
    #expect(blocks.count == 2)
    #expect(blocks[1] == .codeBlock(language: "swift", code: "func greet() {\n    print(\"hello\")"))
}
