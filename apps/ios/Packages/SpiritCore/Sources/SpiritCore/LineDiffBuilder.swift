import Foundation

public struct SpiritDiffLine: Equatable, Sendable {
    public enum Kind: Equatable, Sendable {
        case hunk
        case context
        case added
        case removed
    }

    public let kind: Kind
    public let text: String

    public init(kind: Kind, text: String) {
        self.kind = kind
        self.text = text
    }
}

public struct SpiritLineDiffResult: Equatable, Sendable {
    public let lines: [SpiritDiffLine]
    public let addedCount: Int
    public let removedCount: Int

    public init(lines: [SpiritDiffLine], addedCount: Int, removedCount: Int) {
        self.lines = lines
        self.addedCount = addedCount
        self.removedCount = removedCount
    }
}

public enum SpiritLineDiffBuilder {
    private static let maxLinesForMyers = 2000

    public static func build(
        before: String,
        after: String,
        contextLines: Int = 2
    ) -> SpiritLineDiffResult {
        let oldLines = splitLines(before)
        let newLines = splitLines(after)

        if oldLines.isEmpty && newLines.isEmpty {
            return SpiritLineDiffResult(lines: [], addedCount: 0, removedCount: 0)
        }

        if oldLines.isEmpty {
            let lines = newLines.map { SpiritDiffLine(kind: .added, text: "+\($0)") }
            return SpiritLineDiffResult(lines: lines, addedCount: newLines.count, removedCount: 0)
        }

        if newLines.isEmpty {
            let lines = oldLines.map { SpiritDiffLine(kind: .removed, text: "-\($0)") }
            return SpiritLineDiffResult(lines: lines, addedCount: 0, removedCount: oldLines.count)
        }

        enum EditOp {
            case context(String, oldLine: Int, newLine: Int)
            case removed(String, oldLine: Int)
            case added(String, newLine: Int)

            var isChange: Bool {
                switch self {
                case .context: false
                case .removed, .added: true
                }
            }
        }

        var ops: [EditOp] = []
        var addedCount = 0
        var removedCount = 0

        if oldLines.count + newLines.count <= maxLinesForMyers {
            let diff = newLines.difference(from: oldLines)
            var removedOffsets = Set<Int>()
            var insertedByOffset: [Int: String] = [:]
            for change in diff {
                switch change {
                case .remove(let offset, _, _):
                    removedOffsets.insert(offset)
                case .insert(let offset, let element, _):
                    insertedByOffset[offset] = element
                }
            }

            var oldIdx = 0
            var newIdx = 0
            while oldIdx < oldLines.count || newIdx < newLines.count {
                if oldIdx < oldLines.count, removedOffsets.contains(oldIdx) {
                    ops.append(.removed(oldLines[oldIdx], oldLine: oldIdx + 1))
                    removedCount += 1
                    oldIdx += 1
                } else if newIdx < newLines.count, let inserted = insertedByOffset[newIdx] {
                    ops.append(.added(inserted, newLine: newIdx + 1))
                    addedCount += 1
                    newIdx += 1
                } else if oldIdx < oldLines.count && newIdx < newLines.count {
                    ops.append(.context(oldLines[oldIdx], oldLine: oldIdx + 1, newLine: newIdx + 1))
                    oldIdx += 1
                    newIdx += 1
                } else if oldIdx < oldLines.count {
                    ops.append(.removed(oldLines[oldIdx], oldLine: oldIdx + 1))
                    removedCount += 1
                    oldIdx += 1
                } else {
                    ops.append(.added(newLines[newIdx], newLine: newIdx + 1))
                    addedCount += 1
                    newIdx += 1
                }
            }
        } else {
            // Guard against large-file diff blowup: trim common prefix/suffix and show middle replacement.
            var prefix = 0
            while prefix < oldLines.count && prefix < newLines.count && oldLines[prefix] == newLines[prefix] {
                ops.append(.context(oldLines[prefix], oldLine: prefix + 1, newLine: prefix + 1))
                prefix += 1
            }
            var suffix = 0
            while suffix < (oldLines.count - prefix)
                && suffix < (newLines.count - prefix)
                && oldLines[oldLines.count - 1 - suffix] == newLines[newLines.count - 1 - suffix]
            {
                suffix += 1
            }
            let oldMidEnd = oldLines.count - suffix
            let newMidEnd = newLines.count - suffix
            for i in prefix..<oldMidEnd {
                ops.append(.removed(oldLines[i], oldLine: i + 1))
                removedCount += 1
            }
            for j in prefix..<newMidEnd {
                ops.append(.added(newLines[j], newLine: j + 1))
                addedCount += 1
            }
            for k in 0..<suffix {
                let oi = oldMidEnd + k
                let ni = newMidEnd + k
                ops.append(.context(oldLines[oi], oldLine: oi + 1, newLine: ni + 1))
            }
        }

        let changeIndices = ops.indices.filter { ops[$0].isChange }
        guard !changeIndices.isEmpty else {
            return SpiritLineDiffResult(lines: [], addedCount: 0, removedCount: 0)
        }

        // Merge overlapping context windows into unified hunks.
        let radius = max(0, contextLines)
        var windows: [(start: Int, end: Int)] = []
        for idx in changeIndices {
            let start = max(0, idx - radius)
            let end = min(ops.count - 1, idx + radius)
            if let last = windows.last, start <= last.end + 1 {
                windows[windows.count - 1].end = max(last.end, end)
            } else {
                windows.append((start, end))
            }
        }

        var resultLines: [SpiritDiffLine] = []
        for window in windows {
            let slice = ops[window.start...window.end]
            var oldStart: Int?
            var newStart: Int?
            var oldCount = 0
            var newCount = 0

            for op in slice {
                switch op {
                case .context(_, let ol, let nl):
                    if oldStart == nil { oldStart = ol }
                    if newStart == nil { newStart = nl }
                    oldCount += 1
                    newCount += 1
                case .removed(_, let ol):
                    if oldStart == nil { oldStart = ol }
                    oldCount += 1
                case .added(_, let nl):
                    if newStart == nil { newStart = nl }
                    newCount += 1
                }
            }

            let header = "@@ -\(oldStart ?? 1),\(oldCount) +\(newStart ?? 1),\(newCount) @@"
            resultLines.append(SpiritDiffLine(kind: .hunk, text: header))
            for op in slice {
                switch op {
                case .context(let text, _, _):
                    resultLines.append(SpiritDiffLine(kind: .context, text: " \(text)"))
                case .removed(let text, _):
                    resultLines.append(SpiritDiffLine(kind: .removed, text: "-\(text)"))
                case .added(let text, _):
                    resultLines.append(SpiritDiffLine(kind: .added, text: "+\(text)"))
                }
            }
        }

        return SpiritLineDiffResult(
            lines: resultLines,
            addedCount: addedCount,
            removedCount: removedCount
        )
    }

    private static func splitLines(_ raw: String) -> [String] {
        guard !raw.isEmpty else { return [] }
        let normalized = raw.replacingOccurrences(of: "\r\n", with: "\n")
        let trimmed = normalized.hasSuffix("\n") ? String(normalized.dropLast()) : normalized
        return trimmed.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
    }
}
