import Foundation

enum GeneratedMediaKind: String, Decodable, Sendable {
    case image
    case video

    /// The paired host owns the asset. Never navigate to a URL from a tool result.
    func basename(for reference: String) -> String? {
        let path = reference.trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: "\\", with: "/")
        let parts = path.components(separatedBy: "/")
        let managed = ["spirit", "spirit-dev"].contains { scheme in
            path.lowercased().hasPrefix("\(scheme)://generated/\(rawValue)/") && parts.count == 5
        }
        let absolute = path.hasPrefix("/") || path.range(of: #"^[A-Za-z]:/"#, options: .regularExpression) != nil
        guard managed || (absolute && parts.dropLast().last == "generated-\(rawValue)s"),
              let name = parts.last,
              name.wholeMatch(of: /[A-Za-z0-9_-]+\.[A-Za-z0-9]+/) != nil
        else { return nil }
        return name
    }
}

struct GeneratedMedia: Equatable, Sendable {
    let kind: GeneratedMediaKind
    let references: [String]
    let aspectRatio: CGFloat
    let progress: String
    let failure: String?

    init?(tool: RemoteToolBlockSnapshot, progress: String) {
        guard let kind = tool.artifact else { return nil }
        self.kind = kind
        self.progress = progress
        failure = tool.phase == "failed" ? tool.outputExcerpt ?? "" : nil
        let paths = kind == .image ? tool.imagePaths : tool.videoPaths
        var seen = Set<String>()
        var assets = (paths ?? []).map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty && seen.insert($0).inserted }
        if assets.isEmpty, failure == nil { assets.append("") }
        references = assets
        aspectRatio = Self.requestedRatio(tool.argsExcerpt) ?? (kind == .image ? 1 : 16 / 9)
    }

    private static func requestedRatio(_ excerpt: String?) -> CGFloat? {
        guard let excerpt, let object = try? JSONSerialization.jsonObject(with: Data(excerpt.utf8)) as? [String: Any],
              let args = object["arguments"] as? [String: Any]
        else { return nil }
        for key in ["size", "aspect_ratio"] {
            if let value = args[key] as? String,
               let match = value.wholeMatch(of: /([1-9][0-9]{0,4})[x:]([1-9][0-9]{0,4})/),
               let width = Double(match.1), let height = Double(match.2) {
                return min(3, max(0.5, width / height))
            }
        }
        return nil
    }
}
