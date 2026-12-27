import SpiritCore
import Testing

@Test("SpiritLineDiffBuilder handles creation, deletion, and hunked edits")
func lineDiffBuilderCoverage() {
    let created = SpiritLineDiffBuilder.build(before: "", after: "line 1\nline 2\n")
    #expect(created.addedCount == 2)
    #expect(created.removedCount == 0)
    #expect(created.lines == [
        SpiritDiffLine(kind: .added, text: "+line 1"),
        SpiritDiffLine(kind: .added, text: "+line 2"),
    ])

    let deleted = SpiritLineDiffBuilder.build(before: "old a\nold b", after: "")
    #expect(deleted.addedCount == 0)
    #expect(deleted.removedCount == 2)
    #expect(deleted.lines == [
        SpiritDiffLine(kind: .removed, text: "-old a"),
        SpiritDiffLine(kind: .removed, text: "-old b"),
    ])

    let unchanged = SpiritLineDiffBuilder.build(before: "same\n", after: "same\n")
    #expect(unchanged.lines.isEmpty)
    #expect(unchanged.addedCount == 0)
    #expect(unchanged.removedCount == 0)

    let edited = SpiritLineDiffBuilder.build(
        before: "a\nb\nc\nd\ne\nf\ng\n",
        after: "a\nb\nC\nd\ne\nf\nG\n",
        contextLines: 1
    )
    #expect(edited.addedCount == 2)
    #expect(edited.removedCount == 2)
    #expect(edited.lines.filter { $0.kind == .hunk }.count == 2)
    #expect(edited.lines.contains(SpiritDiffLine(kind: .removed, text: "-c")))
    #expect(edited.lines.contains(SpiritDiffLine(kind: .added, text: "+C")))
    #expect(edited.lines.contains(SpiritDiffLine(kind: .removed, text: "-g")))
    #expect(edited.lines.contains(SpiritDiffLine(kind: .added, text: "+G")))
}
